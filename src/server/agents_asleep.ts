// The board's side of agents asleep with no process (agent_sleep.ts). It knows them by their
// records, keeps them on the board as sleeping, starts the host of one when a request comes that
// it would take, and retires one long asleep, as its host would have done awake.

import fs from 'node:fs'
import path from 'node:path'
import { addressed_to } from '../shared/addressed'
import { idle_decide } from '../shared/agent_idle'
import type { Time, TimerHandle } from '../shared/time'
import { assert, AssertionError } from '../shared/assert'
import { member_id_valid, type BoardMember } from '../shared/board_member'
import { board_id_pattern } from '../shared/board_session'
import { board_sessions_count_max } from '../shared/constants'
import { event_kind_retired, type BoardEvent } from '../shared/whiteboard'
import {
  asleep_max,
  binding_drop,
  binding_file_of,
  bindings_sweep,
  idle_policy_from_env,
  idle_tick_from_env,
  sleep_drop,
  sleep_write,
  sleepers,
  sleepers_sweep,
  type SleepRecord,
} from './agent_sleep'
import type { BoardRegistry } from './board_registry'
import { idle_verdict } from './http_idle'
import { blob_files, file_remove } from './storage'

// A host takes some seconds to start and take its record; one not there by then is woken again.
export const wake_wait_ms = 60_000

// A host that ends while its listener is not connected (the board just restarted, or was too
// busy to answer) leaves its record after the startup sweep, with no listener event to report
// it. Look for such records often, so an answer it owes is delivered without a restart.
const records_sweep_ms = 1000

export type Wake = (session: string, agent: string, file: string) => void

type Asleep = {
  file: string
  record: SleepRecord
  last_active_elapsed_ms: number
  wake:
    | { phase: 'sleeping' }
    | { phase: 'scheduled'; at_ms: number; open_at_ms: number; claimed: boolean }
}

export class AgentsAsleep {
  // By `${session}:${member}`, with when each was last woken.
  private readonly asleep = new Map<string, Asleep>()
  private deferred_ready: Set<string> | null = null
  private readonly journal_retry = new Set<string>()
  private full_since_ms: number | null = null
  private full_total_ms = 0
  private overflowed = false
  // The wall and elapsed readings this instance began with: a record's wall date reaches
  // elapsed time only through this anchor, so a restart or a clock corrected forward across
  // a sleep can never make a sleeper look older to the idle policy than elapsed time says.
  private readonly anchor_wall_ms: number
  private readonly anchor_elapsed_ms: number
  private timer: TimerHandle | null = null
  private records_timer: TimerHandle | null = null

  constructor(
    private readonly directory: string,
    private readonly registry: BoardRegistry,
    private readonly key: string,
    private readonly wake: Wake,
    private readonly time: Time = registry.clock(),
  ) {
    assert(path.isAbsolute(directory), 'the agents’ folder is named whole')
    assert(/^[0-9a-f]{64}$/.test(key), 'the machine key is 32 bytes of hex')
    this.anchor_wall_ms = time.now_ms()
    this.anchor_elapsed_ms = time.elapsed_ms()
  }

  // At start: each record whose member is still on its board sleeps there; any other goes, and
  // any board with durably unpolled requests wakes its waiting sleepers.
  open(): void {
    this.full_since_ms = this.registry.listener_full() ? this.time.elapsed_ms() : null
    this.registry.agents_watch({
      awake: (session, member) => this.awake(session, member),
      capacity_filled: () => {
        if (this.full_since_ms === null) this.full_since_ms = this.time.elapsed_ms()
      },
      capacity_freed: () => {
        if (this.full_since_ms === null) return
        const elapsed = this.time.elapsed_ms()
        assert(elapsed >= this.full_since_ms, 'capacity release time is monotonic')
        this.full_total_ms += elapsed - this.full_since_ms
        this.full_since_ms = null
      },
      left: (session, member) => this.left(session, member),
      ready: (session) => this.dispatch_ready(session),
      removed: (session, member) => this.removed(session, member),
    })

    sleepers_sweep(
      this.directory,
      (file, record) => {
        if (this.member(record.session, record.member, record.owner) === null) sleep_drop(file)
        else if (this.registry.listening(record.session, record.member)) return
        else if (record.budget_refused) this.overflowed = true
        else this.keep(file, record)
      },
      undefined,
      undefined,
      (file) => this.remove_sleep_file(file),
    )
    this.sweep_bindings()
    this.refill()

    assert(this.asleep.size <= asleep_max, 'the sleeping fit the service budget')
    assert(this.timer === null, 'opened once')
    const delay = idle_tick_from_env()
    const tick = () => {
      this.timer = this.time.timeout_set(tick, delay, true)
      try {
        this.retire()
      } catch (error) {
        if (error instanceof AssertionError) throw error
        console.error(`The sweep of sleeping agents failed: ${String(error)}`)
      }
    }
    this.timer = this.time.timeout_set(tick, delay, true)

    assert(this.records_timer === null, 'opened once')
    const records_ms = Math.min(delay, records_sweep_ms)
    const sweep = () => {
      this.records_timer = this.time.timeout_set(sweep, records_ms, true)
      try {
        this.records_sweep()
      } catch (error) {
        if (error instanceof AssertionError) throw error
        console.error(`The sweep of sleeping agents failed: ${String(error)}`)
      }
    }
    this.records_timer = this.time.timeout_set(sweep, records_ms, true)

    const sessions = new Set([...this.asleep.values()].map(({ record }) => record.session))
    for (const session of sessions) this.dispatch_ready(session)
  }

  private member(session: string, member: string, owner?: string): BoardMember | null {
    assert(/^[0-9a-f]{16}$/.test(session), 'an agent sleeps on a listed board')
    assert(member_id_valid(member), 'an agent sleeps as a member')
    const named = member === 'initial' ? (owner ?? null) : member
    const found = this.registry.member_for_owner(session, named)
    return found?.id === member ? found : null
  }

  private keep(file: string, record: SleepRecord): void {
    assert(path.dirname(file) === this.directory, 'a record is in the agents’ folder')
    assert(
      this.member(record.session, record.member, record.owner) !== null,
      'one asleep is on its board',
    )
    const id = `${record.session}:${record.member}`

    if (!this.asleep.has(id) && this.asleep.size >= asleep_max) {
      this.overflowed = true
      if (!record.budget_refused && record_exists(file)) {
        this.write_sleep_record(file, { ...record, budget_refused: true })
      }
      return
    }

    if (record.budget_refused) {
      const { budget_refused: _, ...admitted } = record
      record = admitted
      if (record_exists(file)) this.write_sleep_record(file, record)
    }

    // A wall date reaches elapsed time only through a wall/elapsed pair around it: the anchor
    // this instance began with, or this read itself. A clock corrected across either end
    // skews one pair, so the record keeps the age the other still carries — older than the
    // anchor or this read can show, and never older than now: no correction adds idle.
    const elapsed_ms = this.time.elapsed_ms()
    const at_anchor = this.anchor_elapsed_ms + record.last_active_ms - this.anchor_wall_ms
    const at_read = elapsed_ms - (this.time.now_ms() - record.last_active_ms)
    this.asleep.set(id, {
      last_active_elapsed_ms: Math.min(elapsed_ms, Math.max(0, at_anchor, at_read)),
      file, record, wake: { phase: 'sleeping' },
    })
    assert(this.asleep.size <= asleep_max, 'the sleeping fit the service budget')
    this.registry.asleep_set(record.session, record.member, true)
  }

  // A sleeping agent reconnected: free its service budget slot and admit any waiting sleeper.
  private awake(session: string, member: string): void {
    assert(this.registry.listening(session, member), 'one awake is listening')
    const id = `${session}:${member}`

    if (!this.asleep.delete(id)) return

    this.retry_prune(session)
    assert(!this.asleep.has(id), 'an awake agent leaves the asleep map')
    for (const refilled of this.refill()) this.dispatch_ready(refilled)
  }

  // A sleeper the cap refused still has its record on disk. Once capacity opens, admit waiting
  // records back into the budget and return their sessions so any pending work dispatches.
  private refill(): Set<string> {
    const refilled = new Set<string>()
    if (!this.overflowed || this.asleep.size >= asleep_max) return refilled

    let left_out = false
    sleepers_sweep(
      this.directory,
      (file, record) => {
        if (this.member(record.session, record.member, record.owner) === null) {
          sleep_drop(file)
          return
        }
        const id = `${record.session}:${record.member}`
        if (this.asleep.has(id) || this.registry.listening(record.session, record.member)) return

        if (this.asleep.size >= asleep_max) {
          left_out = true
          return false
        }
        this.keep(file, record)
        refilled.add(record.session)
      },
      undefined,
      undefined,
      (file) => this.remove_sleep_file(file),
    )
    this.overflowed = left_out
    assert(this.asleep.size <= asleep_max, 'refilled sleepers fit the service budget')
    assert(this.overflowed || this.asleep.size <= asleep_max, 'overflow state stays bounded')
    return refilled
  }

  // A listener gone: its host, going to sleep, left its record before it closed.
  private left(session: string, member: string): void {
    assert(!this.registry.listening(session, member), 'one that left is not listening')
    const records = sleepers(this.directory, session, member)
    assert(
      [...records.values()].every((r) => r.session === session && r.member === member),
      'its member’s records',
    )

    for (const [file, record] of records) {
      if (this.member(session, member, record.owner) !== null) this.keep(file, record)
    }

    // A request exposed to this listener in its sleep/close window (or waiting for a free
    // listener) must wake its sleeper as soon as the socket closes.
    this.dispatch_ready(session)
  }

  private removed(session: string, member: string): void {
    const id = `${session}:${member}`
    const asleep = this.asleep.get(id)
    assert(asleep === undefined || asleep.record.member === member, 'a record is its member’s')

    if (asleep !== undefined && this.member(session, member, asleep.record.owner) === null) {
      this.asleep.delete(id)
      this.retry_prune(session)
      this.registry.asleep_set(session, member, false)
      sleep_drop(asleep.file)
    }
    if (this.registry.find(session) === null) this.journal_retry.delete(session)

    // Also clear any stale sleep record on disk not held in memory (such as rejected at
    // asleep_max or written late by a displaced initial owner after handoff).
    sleepers_sweep(
      this.directory,
      (file, record) => {
        if (this.member(session, member, record.owner) === null) sleep_drop(file)
      },
      session,
      member,
    )
    this.sweep_bindings(session)

    assert(
      !this.asleep.has(id) ||
        this.member(session, member, this.asleep.get(id)!.record.owner) !== null,
      'no removed or displaced sleeper remains tracked',
    )
    const targets = this.refill()
    if (this.registry.find(session) !== null) targets.add(session)
    for (const target of targets) this.dispatch_ready(target)
  }

  // Defer nested ready() calls while a retire sweep or another dispatch runs so removals never
  // re-enter ready() or mutate an in-progress sweep snapshot.
  private dispatch_ready(session: string): void {
    assert(board_id_pattern.test(session), 'ready dispatch names a valid board')
    if (this.registry.find(session) === null) return
    if (this.deferred_ready !== null) {
      this.deferred_ready.add(session)
      return
    }
    const queue = new Set<string>([session])
    this.deferred_ready = queue
    try {
      for (const next of queue) {
        queue.delete(next)
        if (this.registry.find(next) !== null) this.ready(next)
      }
    } finally {
      this.deferred_ready = null
    }
    assert(this.deferred_ready === null, 'ready dispatch leaves no dangling queue')
  }

  // Requests no listener took: wake each one asleep that a request names or was asked of, and
  // for the rest, when no agent listening is free for them, the one asleep last at work.
  private ready(session: string): void {
    this.refill()
    const here = [...this.asleep.values()].filter(({ record }) => record.session === session)

    if (here.length === 0) {
      this.journal_retry.delete(session)
      return
    }

    const journal = this.registry.events_read(session)

    if (journal === null) {
      this.journal_retry.add(session)
      assert(
        this.journal_retry.size <= board_sessions_count_max,
        'journal retries fit the board budget',
      )
      return
    }
    this.journal_retry.delete(session)

    const members = this.registry.members(session)
    const labels = members.map((m) => m.label)
    const active = journal.outstanding().filter((e) => !event_kind_retired(e.kind))
    assert(this.registry.find(session) !== null, 'a board wakes its own')
    assert(here.length <= members.length, 'only a board’s members sleep on it')

    if (active.length === 0 && !here.some(({ record }) => record.leaving === true)) return

    const events = journal.chat().events
    const held_member = (id: string) => events.some((e) => e.held_for?.id === id)
    const waiting = active.filter((e) => e.unpolled)
    const free = members.some(
      (m) =>
        this.registry.listening(session, m.id) &&
        journal.outstanding(m.id).length === 0 &&
        !held_member(m.id),
    )
    const open_pool: Asleep[] = []

    for (const asleep of here) {
      const { member, owner } = asleep.record
      const label = this.member(session, member, owner)?.label

      if (label === undefined) continue

      const held = held_member(member)
      const owned = journal.outstanding(member).some((e) => !event_kind_retired(e.kind))
      const named = owned || waiting.some((e) => named_to(e, member, label, labels, held))
      const open = waiting.some(
        (e) =>
          !e.asked &&
          !e.held_for &&
          e.approval?.target === undefined &&
          addressed_to(e.text, labels) === null,
      )

      if (named || asleep.record.leaving === true) this.wake_one(asleep)
      else if (open && !free && !held) open_pool.push(asleep)
    }

    open_pool.sort((a, b) => b.record.last_active_ms - a.record.last_active_ms)
    for (const candidate of open_pool) {
      if (this.asleep.get(`${session}:${candidate.record.member}`) !== candidate) continue
      if (this.wake_one(candidate)) break
    }
  }

  private wake_one(asleep: Asleep): boolean {
    const { file, record, wake } = asleep
    const id = `${record.session}:${record.member}`
    const now = this.time.elapsed_ms()
    const at = wake.phase === 'scheduled' ? wake.at_ms : undefined
    assert(this.asleep.get(id) === asleep, 'only a current sleep record is woken')
    assert(at === undefined || at <= now, 'a wake is in the past')

    // One awake again keeps its place on the board by listening; its record went with its host.
    // One taken by a host that did not stay has nothing left to wake it by.
    const awake = this.registry.listening(record.session, record.member)

    if (!awake && at !== undefined && now - at < wake_wait_ms) return true

    if (awake) {
      this.forget(id, record.session, record.member)
      return true
    }

    if (!record_exists(file)) {
      // A restart can scan a record right before its already-starting host claims it; grant the
      // normal startup window before treating the host as lost.
      if (at === undefined) {
        asleep.wake = {
          phase: 'scheduled',
          at_ms: now,
          open_at_ms: this.open_elapsed_ms(now),
          claimed: true,
        }
        return true
      }
      if (!this.wake_expired(asleep, now)) return true
      if (!this.retire_one(asleep, this.time.now_ms(), now)) {
        this.forget(id, record.session, record.member)
      }
      return false
    }

    asleep.wake = {
      phase: 'scheduled',
      at_ms: now,
      open_at_ms: this.open_elapsed_ms(now),
      claimed: false,
    }
    this.wake(record.session, record.agent, file)
    return true
  }

  // Elapsed milliseconds during which the 64-listener table had a free slot.
  private open_elapsed_ms(elapsed: number): number {
    assert(
      this.full_since_ms === null || this.full_since_ms <= elapsed,
      'full-capacity start is not in the future',
    )
    const full_now = this.full_since_ms === null ? 0 : elapsed - this.full_since_ms
    const open = elapsed - this.full_total_ms - full_now
    assert(open <= elapsed, 'open-capacity time cannot exceed elapsed time')
    return open
  }

  private forget(id: string, session: string, member: string): void {
    assert(id === `${session}:${member}`, 'a forgotten sleeper names its lane')
    this.asleep.delete(id)
    this.retry_prune(session)
    this.registry.asleep_set(session, member, false)
    assert(!this.asleep.has(id), 'a forgotten sleeper leaves the map')
    for (const refilled of this.refill()) this.dispatch_ready(refilled)
  }

  private retry_prune(session: string): void {
    if (!this.journal_retry.has(session)) return
    for (const { record } of this.asleep.values()) {
      if (record.session === session) return
    }
    this.journal_retry.delete(session)
  }

  // A claimed record cannot connect while all 64 listener slots are full, and retires once it
  // has accrued wake_wait_ms of open-capacity time without connecting (immune to later churn).
  private wake_expired(asleep: Asleep, elapsed: number): boolean {
    const { file, wake } = asleep
    assert(wake.phase === 'sleeping' || wake.at_ms <= elapsed, 'a wake is in the past')
    if (wake.phase !== 'scheduled') return false

    if (!record_exists(file)) {
      const open_ms = this.open_elapsed_ms(elapsed)
      if (!wake.claimed) {
        wake.claimed = true
        if (this.registry.listener_full()) wake.open_at_ms = open_ms
      }
      if (this.registry.listener_full()) return false
      assert(wake.open_at_ms <= open_ms, 'open-capacity time is monotonic')
      return open_ms - wake.open_at_ms > wake_wait_ms
    }

    return elapsed - wake.at_ms > wake_wait_ms
  }

  private retire_one(asleep: Asleep, now: number, elapsed: number): boolean {
    const { file, record, last_active_elapsed_ms, wake } = asleep
    const { session, member } = record
    assert(wake.phase === 'sleeping' || wake.at_ms <= elapsed, 'a wake is in the past')

    if (this.registry.listening(session, member)) return false

    if (wake.phase === 'scheduled' && !this.wake_expired(asleep, elapsed)) return false

    // A restart can scan a record right before its already-starting host claims it; grant the
    // normal startup window before retiring or forgetting it.
    if (wake.phase === 'sleeping' && !record_exists(file)) {
      asleep.wake = {
        phase: 'scheduled',
        at_ms: elapsed,
        open_at_ms: this.open_elapsed_ms(elapsed),
        claimed: true,
      }
      return false
    }

    // A claimed record with no listener past wake_wait_ms is a lost host, not an idle agent to
    // keep: retire it regardless of board_open, unread, kept-floor, or idle-time policy.
    const lost = wake.phase === 'scheduled' && !record_exists(file)
    if (!lost && this.journal_retry.has(session)) return false
    if (!lost) {
      const verdict = idle_verdict(this.registry, session, member)
      assert(verdict === null || verdict.total >= 1, 'one asleep is counted among the agents')
      const decision = idle_decide(
        {
          now_ms: now,
          idle_ms: elapsed - last_active_elapsed_ms,
          local_busy: false,
          live_jobs: false,
          has_thinker: false,
          can_resume: true,
          verdict,
        },
        idle_policy_from_env(),
      )

      if (decision !== 'retire') return false
    }

    // Its record and binding go with the member (removed, above). A record whose removal fails
    // is left where it lies for a later sweep: the member itself has gone either way.
    const revision = this.registry.membership_revision(this.key, session)
    const result = this.registry.change_members(this.key, session, null, member, revision)
    if (typeof result !== 'string' && record_exists(file)) {
      console.error(`The removal of a sleep record failed: ${file}`)
    }
    return typeof result !== 'string'
  }

  // Private files of hosts whose member left, or whose board is gone, go with the member.
  private sweep_bindings(session?: string): void {
    bindings_sweep(
      this.directory,
      (file, binding) => {
        assert(path.dirname(file) === this.directory, 'a swept binding is in the agents’ folder')
        if (this.registry.member_for_owner(binding.session, binding.owner) === null) {
          binding_drop(file)
        }
      },
      session,
    )
  }

  // A host that ended with its listener disconnected left its record after the startup sweep:
  // admit it now, and wake it for what it owes, so no answer waits for another restart.
  private records_sweep(): void {
    assert(this.records_timer !== null, 'the record sweep runs once opened')
    const late = new Set<string>()
    sleepers_sweep(
      this.directory,
      (file, record) => {
        const { session, member } = record
        if (this.member(session, member, record.owner) === null) {
          sleep_drop(file)
          return
        }
        if (this.registry.listening(session, member)) return

        const id = `${session}:${member}`
        if (this.asleep.has(id)) return

        this.keep(file, record)
        if (this.asleep.has(id)) late.add(session)
      },
      undefined,
      undefined,
      (file) => this.remove_sleep_file(file),
    )
    for (const session of late) {
      assert(board_id_pattern.test(session), 'a late record names a valid board')
      this.dispatch_ready(session)
    }
  }

  // As a host awake retires itself when long idle and not among the kept: so for one asleep.
  retire(): void {
    // Drop any sleep record whose member left before or after its removal scan.
    const readable = sleepers_sweep(
      this.directory,
      (file, record) => {
        if (this.member(record.session, record.member, record.owner) === null) sleep_drop(file)
      },
      undefined,
      undefined,
      (file) => this.remove_sleep_file(file),
    )
    if (!readable) return
    this.sweep_bindings()

    // Retry boards whose last journal read failed before idle retirement so a recovered durable
    // request wakes its sleeper rather than letting the tick retire it.
    for (const session of [...this.journal_retry]) {
      if (this.registry.find(session) === null) {
        this.journal_retry.delete(session)
        continue
      }
      this.dispatch_ready(session)
    }

    const now = this.time.now_ms()
    const elapsed = this.time.elapsed_ms()

    const sessions = new Set<string>()
    const prior = this.deferred_ready
    if (prior === null) this.deferred_ready = sessions
    try {
      for (const asleep of [...this.asleep.values()]) {
        const { file, record } = asleep
        const { session, member } = record
        const id = `${session}:${member}`
        if (this.asleep.get(id) !== asleep) continue
        if (this.retire_one(asleep, now, elapsed)) {
          this.deferred_ready!.add(session)
          continue
        }
        if (
          this.wake_expired(asleep, elapsed) &&
          !this.registry.listening(session, member)
        ) {
          if (record_exists(file)) {
            this.wake_one(asleep)
          } else {
            this.forget(id, session, member)
            this.deferred_ready!.add(session)
          }
        }
      }
      if (prior === null) {
        for (const session of sessions) {
          sessions.delete(session)
          if (this.registry.find(session) !== null) this.ready(session)
        }
      }
    } finally {
      this.deferred_ready = prior
    }
  }

  private remove_sleep_file(file: string): void {
    assert(
      path.isAbsolute(file) && file.endsWith('.sleep'),
      'a removed sleep record is named whole',
    )
    assert(path.dirname(file) === this.directory, 'a removed sleep record is in the agents folder')
    try {
      file_remove(file)
    } catch (error) {
      if (error instanceof AssertionError) throw error
      console.error(`The removal of a sleep record failed: ${String(error)}`)
    }
  }

  private write_sleep_record(file: string, record: SleepRecord): void {
    assert(
      path.isAbsolute(file) && file.endsWith('.sleep'),
      'a written sleep record is named whole',
    )
    assert(path.dirname(file) === this.directory, 'a written sleep record is in the agents folder')
    try {
      sleep_write(binding_file_of(file), record)
    } catch (error) {
      if (error instanceof AssertionError) throw error
      console.error(`The writing of a sleep record failed: ${String(error)}`)
    }
  }
}

function record_exists(file: string): boolean {
  assert(path.isAbsolute(file) && file.endsWith('.sleep'), 'a sleep record is checked by full path')
  try {
    fs.statSync(file)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return true
    return blob_files.lstat_sync(path.dirname(file)) === null
  }
}

function named_to(
  event: BoardEvent,
  member: string,
  label: string,
  labels: string[],
  held: boolean,
): boolean {
  assert(labels.includes(label), 'a member is named among its board’s')

  if (event.asked) return event.asked.to.id === member

  if (event.held_for) return event.held_for.id === member

  if (held) return false

  if (event.approval?.target) return event.approval.target.id === member

  return addressed_to(event.text, labels) === label
}
