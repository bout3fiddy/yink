import { createHash } from 'node:crypto'
import { assert, AssertionError } from '../shared/assert'
import type { Time, TimerHandle } from '../shared/time'
import { wake_receiver_valid } from '../shared/wake'
import type { Board } from './board'
import type { BoardRegistry } from './board_registry'
import { receiver_send, wake_frame } from './local_wake'
import type { Disk } from './storage'
import {
  wake_lane,
  tries_max,
  wake_read,
  wake_save,
  wake_slots,
  type WakeRecord,
} from './wake_store'

// No stream credit is retained: the terminal journal ACK advances the wake cursor.
const unseen = new Set<string>()

type Dispatch =
  | { phase: 'reserved' | 'active' | 'retiring' }
  | { phase: 'scheduled'; timer: TimerHandle }
  | { phase: 'blocked'; fault: string }

type Slot = {
  saved: WakeRecord
  cancel: AbortController
  detach: () => void
  state: Dispatch
}

type Environment = {
  registry: BoardRegistry
  disk: Disk
  key: string
  time: Time
  on_fatal: (error: AssertionError) => void
}

export class BoardWake {
  private readonly slots = new Map<string, Slot>()
  private readonly flights = new Map<Promise<void>, Slot>()
  private closed = false

  constructor(private readonly env: Environment) {}

  recover() {
    assert(this.slots.size === 0 && !this.closed, 'restore before admitting external requests')

    const records = wake_read(this.env.disk)

    const current = records.filter(
      (saved) => this.scope(saved.session, saved.member) === saved.scope,
    )

    // A crash after the ownership commit can precede removal of the now-inert registration.
    if (current.length < records.length) wake_save(this.env.disk, current)

    for (const saved of current) {
      const slot = this.reserve(saved)
      assert(slot !== null, 'startup has exclusive access to restored listener slots')
      this.schedule(slot)
    }

    assert(this.slots.size === current.length, 'every current registration is restored')
  }

  private scope(session: string, member = 'initial') {
    const { registry, key } = this.env
    const owner = registry.member_owner(session, member)

    if (!owner) return null

    const term = registry.credential(key, session, owner)
    return createHash('sha256')
      .update(`wake:${registry.generation ?? '-'}:${term}`)
      .digest('hex')
  }

  owns(session: string, member = 'initial') {
    const slot = this.slots.get(wake_lane({ session, member }))
    assert(!slot || slot.saved.session === session, 'a lane belongs to one board')
    assert(!slot || (slot.saved.member ?? 'initial') === member, 'a lane belongs to one member')
    return slot !== undefined
  }

  enable(board: Board, receiver: string, member = 'initial') {
    const session = board.session
    const prior = this.slots.get(wake_lane({ session, member }))

    if (prior)
      return prior.saved.receiver === receiver ? null : 'Disable the existing receiver first.'

    const retiring = [...this.flights.values()].filter((s) => s.cancel.signal.aborted).length

    if (this.closed || this.slots.size + retiring >= wake_slots) {
      return 'Wake capacity reached.'
    }

    const held = [...this.slots.values(), ...this.flights.values()]

    if (held.some((s) => s.saved.receiver === receiver)) return 'Receiver already reserved.'

    if (board.events.outstanding(member).length) {
      return 'Resolve exposed requests with the current listener first.'
    }

    const scope = this.scope(session, member)
    assert(scope !== null, 'registration requires a live binding')
    assert(wake_receiver_valid(receiver), 'register only an exact local receiver name')
    const slot = this.reserve({
      session,
      ...(member !== 'initial' && { member }),
      scope,
      receiver,
      attempt: null,
      tries: 0,
      last_success_ms: null,
      last_error: null,
    })

    if (!slot) return 'Close the current listener first.'

    assert(this.slots.size + retiring <= wake_slots, 'retiring dispatches keep their slots')

    try {
      this.save(slot, slot.saved)
    } catch (error) {
      this.release(slot)
      throw error
    }

    this.schedule(slot)
    return null
  }

  private reserve(saved: WakeRecord): Slot | null {
    assert(
      !this.closed && !this.owns(saved.session, saved.member),
      'never replace a live registration',
    )
    assert(
      this.scope(saved.session, saved.member) === saved.scope,
      'subscribe only under the recorded term',
    )
    const detach = this.env.registry.subscribe(
      saved.session,
      (revoked) => {
        if (!revoked) return this.schedule(slot)

        // The registry has already made this scope unreachable. A failed housekeeping write must
        // not interrupt its remaining handoff/deletion work. Startup also prunes obsolete terms.
        try {
          this.save(slot, null)
        } catch (error) {
          if (error instanceof AssertionError) throw error

          console.error('Wake registration revoked. Check storage; cleanup deferred.')
        } finally {
          this.release(slot)
        }
      },
      saved.member,
    )

    if (!detach) return null

    const slot: Slot = {
      saved,
      detach,
      cancel: new AbortController(),
      state: { phase: 'reserved' },
    }
    this.slots.set(wake_lane(saved), slot)
    assert(this.slots.size <= wake_slots, 'each registration owns one bounded slot')
    return slot
  }

  status(board: Board, member = 'initial') {
    const slot = this.slots.get(wake_lane({ session: board.session, member }))
    const pending = slot && board.events.eligible(member)[0]
    assert(!slot || slot.saved.scope === this.scope(board.session, member), 'report current term')
    return {
      session: board.session,
      receiver: slot?.saved.receiver ?? null,
      enabled: !!slot,
      oldest_pending: pending ? { event: pending.id, created_at_ms: pending.created_at_ms } : null,
      last_success_ms: slot?.saved.last_success_ms ?? null,
      last_error:
        slot?.state.phase === 'blocked' ? slot.state.fault : slot?.saved.last_error ?? null,
    }
  }

  disable(board: Board, member = 'initial') {
    const slot = this.slots.get(wake_lane({ session: board.session, member }))

    if (!slot) return

    // Before returning the listener slot, retire any possible dispatch via the normal journal.
    // A lost disable response is harmless: repeating it cannot create another terminal ACK.
    if (slot.state.phase === 'scheduled') this.env.time.timeout_clear(slot.state.timer)
    slot.state = { phase: 'blocked', fault: 'disable_incomplete' }
    slot.cancel.abort()
    const id = slot.saved.attempt
    const event = id && board.events.outstanding(member).find((item) => item.id === id)

    if (event && !event.unpolled) {
      if (event.state === 'queued') {
        const ack = board.event_ack(event.id, 'received', undefined, member)
        assert(typeof ack !== 'string', 'the operator closes the same unresolved event')
      }

      const result = board.event_ack(
        event.id,
        'failed',
        'Wake stopped; delivery unconfirmed.',
        member,
      )
      assert(typeof result !== 'string', 'an unresolved fenced event can be closed')
    }

    this.save(slot, null)
    this.release(slot)
  }

  private save(slot: Slot, next: WakeRecord | null) {
    assert(this.slots.get(wake_lane(slot.saved)) === slot, 'no revoked writer can replace the file')
    const records = [...this.slots.values()].filter((other) => other !== slot).map((s) => s.saved)

    if (next) {
      assert(next.session === slot.saved.session, 'a commit never moves a registration')
      assert(next.scope === slot.saved.scope, 'a commit cannot renew authority')
      assert(next.receiver === slot.saved.receiver, 'a receiver is immutable until disable')
      records.push(next)
    }

    assert(records.length <= this.slots.size, 'a commit never adds a registration')
    wake_save(this.env.disk, records)

    if (next) slot.saved = next
  }

  private release(slot: Slot) {
    assert(this.slots.get(wake_lane(slot.saved)) === slot, 'release only the owned registration')
    this.slots.delete(wake_lane(slot.saved))
    slot.detach()

    if (slot.state.phase === 'scheduled') this.env.time.timeout_clear(slot.state.timer)
    slot.state = { phase: 'retiring' }
    slot.cancel.abort()
    assert(
      !this.owns(slot.saved.session, slot.saved.member),
      'late results no longer have a destination',
    )
  }

  async close() {
    this.closed = true

    for (const slot of this.slots.values()) this.release(slot)

    assert(this.slots.size === 0, 'shutdown unsubscribes before waiting for dispatches')
    await Promise.all(this.flights.keys())
    assert(this.flights.size === 0, 'all socket cleanup completed before shutdown')
  }

  private schedule(slot: Slot) {
    if (slot.state.phase !== 'reserved' || slot.cancel.signal.aborted) return

    const { last_error, tries } = slot.saved
    assert(!this.closed, 'shutdown cannot schedule a new dispatch')
    const retry = last_error === 'not_started:unavailable'
    assert(!retry || (tries >= 1 && tries <= tries_max), 'a retry waits a bounded time')

    // A stopped attempt can release the lane on a journal change or restart.
    // The timer only inspects an uncertain attempt. It cannot dispatch it again.
    if (last_error && !retry && !slot.saved.attempt) return

    const delay_ms = retry ? 1000 * 2 ** (tries - 1) : 0
    const timer = this.env.time.timeout_set(() => {
      if (slot.cancel.signal.aborted) return

      assert(slot.state.phase === 'scheduled', 'a timer cannot overlap another dispatch')
      assert(slot.state.timer === timer, 'only the outstanding timer may begin dispatch')
      slot.state = { phase: 'active' }
      const flight = this.dispatch(slot)
        .catch((error) => {
          if (error instanceof AssertionError) this.env.on_fatal(error)
          else slot.state = { phase: 'blocked', fault: 'storage_or_transport_failure' }
        })
        .finally(() => {
          this.flights.delete(flight)
          // A retry can already own a new timer by the time the old flight drains.
          if (slot.state.phase === 'active') slot.state = { phase: 'reserved' }
        })
      this.flights.set(flight, slot)
      return flight
    }, delay_ms)
    slot.state = { phase: 'scheduled', timer }
  }

  private room(slot: Slot) {
    const { session, scope } = slot.saved

    if (slot.cancel.signal.aborted) return null

    assert(
      this.slots.get(wake_lane(slot.saved)) === slot,
      'an active dispatch owns its exclusive subscription',
    )
    assert(
      this.scope(session, slot.saved.member) === scope,
      'registry changes revoke a dispatch synchronously',
    )
    const lookup = this.env.registry.board(session)

    if (lookup.kind === 'board') return lookup.board

    slot.state = { phase: 'blocked', fault: `board_${lookup.kind}` }
    return null
  }

  private async dispatch(slot: Slot) {
    assert(this.flights.size < wake_slots, 'cancelled dispatches still consume a slot')
    const board = this.room(slot)

    if (!board) return

    if (slot.saved.attempt && this.recover_attempt(slot, board) === 'uncertain') return

    const member = slot.saved.member ?? 'initial'
    const event = board.events.eligible(member)[0]

    if (!event?.unpolled) return

    assert(event.kind === 'sketch_notify', 'retired requests cannot reach a receiver')
    assert(event.state === 'queued', 'only an unacknowledged request can start a turn')
    assert(slot.saved.attempt === null, 'an uncertain delivery is never repeated')
    const { receiver, session } = slot.saved
    const result = await receiver_send(receiver, session, event.id, slot.cancel.signal, () =>
      this.prepare(slot, event.id),
    )
    const current = this.room(slot)

    if (!current) return

    if (result.kind === 'contended') {
      assert(slot.saved.attempt === null, 'a losing consumer sent no bytes')
      slot.state = { phase: 'reserved' }
      return this.schedule(slot)
    }

    assert(
      slot.saved.attempt === (result.kind === 'not_started' ? null : event.id),
      'every possible delivery has a durable attempt fence',
    )

    // Stop can win while the receiver is writing. The reply then belongs
    // to an ended request, even if the bounded journal has since retired it.
    if (slot.saved.attempt && this.ended(slot, current)) {
      slot.state = { phase: 'reserved' }
      return this.schedule(slot)
    }

    if (result.kind === 'completed') {
      const receipt = current.event_ack(event.id, 'received', undefined, member)
      assert(typeof receipt !== 'string', 'confirmed dispatch acknowledges its own request')
      const ack = current.event_ack(event.id, 'updated', result.reply, member)
      assert(typeof ack !== 'string' && ack.answered_at_ms !== undefined, 'durable reply ACK')
      this.succeeded(slot, ack.answered_at_ms!)
    } else {
      const attempt = result.kind === 'uncertain' ? event.id : null
      const tries = Math.min(tries_max, slot.saved.tries + 1)
      const last_error = `${result.kind}:${result.reason}`

      if (tries !== slot.saved.tries || last_error !== slot.saved.last_error) {
        this.save(slot, { ...slot.saved, attempt, tries, last_error })
      }
    }

    // Yield between committed events. While send awaited, further Sends coalesced in the journal.
    slot.state = { phase: 'reserved' }
    if (result.kind !== 'uncertain') this.schedule(slot)
  }

  private prepare(slot: Slot, id: string) {
    const { session, member = 'initial' } = slot.saved
    const active = this.room(slot)

    if (!active) return null

    assert(slot.state.phase === 'active' && !slot.saved.attempt, 'only a new dispatch prepares')
    const next = active.events.eligible(member)[0]

    if (!next?.unpolled || next.id !== id) return null

    const claim = this.env.registry.members(session).find((m) => m.id === member)
    assert(claim !== undefined, 'an active registration still has a member')

    // Persist the wake intent before claiming. Until both writes succeed, send no bytes.
    this.save(slot, { ...slot.saved, attempt: id, last_error: null })
    const exposed = active.events.stream_next(unseen, claim)
    assert(exposed?.id === id, 'only the oldest event can be dispatched')
    return wake_frame(session, exposed)
  }

  private ended(slot: Slot, board: Board): boolean {
    assert(slot.saved.attempt !== null, 'only a fenced attempt can end')
    const event = board.events.chat().events.find((item) => item.id === slot.saved.attempt)

    if (!event || event.state === 'failed') {
      this.save(slot, { ...slot.saved, attempt: null, tries: 0, last_error: null })
      return true
    }

    if (event.state !== 'updated') return false

    assert(!event.stopped && !event.interrupted, 'a cancelled dispatch earns no success')

    assert(event.answered_at_ms !== undefined, 'a completed daemon ACK records its time')
    this.succeeded(slot, event.answered_at_ms!)
    return true
  }

  private recover_attempt(slot: Slot, board: Board): 'not_started' | 'settled' | 'uncertain' {
    assert(slot.saved.attempt !== null, 'only a fenced attempt is recovered')
    const event = board.events.chat().events.find((item) => item.id === slot.saved.attempt)
    const member = slot.saved.member ?? 'initial'

    if (event && (event.unpolled || (event.claim?.id ?? 'initial') !== member)) {

      // Intent alone sent nothing. Another consumer may already have claimed the request.
      this.save(slot, { ...slot.saved, attempt: null, tries: 0, last_error: null })
      return 'not_started'
    }

    if (this.ended(slot, board)) return 'settled'

    assert(event !== undefined, 'an uncertain attempt is still in the journal')

    if (slot.saved.last_error === null) {
      this.save(slot, { ...slot.saved, last_error: 'uncertain:restart' })
    }
    assert(slot.saved.last_error !== null, 'an uncertain attempt says why')
    return 'uncertain'
  }

  private succeeded(slot: Slot, last_success_ms: number) {
    assert(slot.saved.attempt !== null, 'only a fenced dispatch can be confirmed')
    assert(Number.isSafeInteger(last_success_ms), 'success is dated by the terminal journal ACK')
    this.save(slot, { ...slot.saved, last_success_ms, attempt: null, tries: 0, last_error: null })
  }
}
