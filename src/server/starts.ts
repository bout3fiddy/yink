// Agents started on another board from an agent's offer (shared/starts.ts, formal/Starts.tla).
// A press is saved before anything starts, with the id its request will have; the agent that
// joins is handed the task under that id, so a board that stops at any step carries on from the
// file, and a task is never handed over twice. One nobody joins for in time has failed, and can
// be pressed again. How the work goes is read from the board it is on, until it ends.

import { assert } from '../shared/assert'
import { effort_valid, model_pattern } from '../shared/agent_models'
import { member_label_valid } from '../shared/board_member'
import { board_label } from '../shared/board_session'
import {
  start_ask_valid, starts_max, type StartAsk, type StartPhase, type StartsShown,
} from '../shared/starts'
import type { TimerHandle } from '../shared/time'
import { event_state_terminal, request_id_pattern, type BoardEvent } from '../shared/whiteboard'
import type { BoardRegistry } from './board_registry'
import {
  agent_joined, start_can, start_offered, start_wished, starting_ms_max, type StartPick,
} from './http_agents'
import type { Grant } from './grant'
import { envelope_decode, envelope_encode, StorageError } from './storage'

const file_name = 'starts.state'
const look_ms = 500

type Start = {
  readonly ask: StartAsk
  readonly pick: StartPick
  readonly request_id: string
  readonly at_ms: number

  // Who was on the board before, by name: the one started is another.
  readonly before: readonly string[]
  readonly phase: 'starting' | 'sent' | 'failed'
  readonly who: string | null

  // How its work ended, kept once it has: its request may leave the board's journal after.
  readonly end: { readonly phase: 'done' | 'stopped'; readonly said: string | null } | null
}

export type Pressed = 'starting' | 'ended' | 'busy' | 'no_board' | 'no_agent' | 'full'

const same = (a: StartAsk, b: Pick<StartAsk, 'key' | 'from'>) =>
  a.key === b.key && a.from === b.from

function start_valid(value: unknown): value is Start {
  if (typeof value !== 'object' || value === null) return false

  const { ask, pick, request_id, at_ms, before, phase, who, end } = value as Partial<Start>
  assert(!Array.isArray(value) || ask === undefined, 'a list is no start')
  return start_ask_valid(ask) && typeof request_id === 'string' &&
    request_id_pattern.test(request_id) && Number.isSafeInteger(at_ms) &&
    member_label_valid(pick?.agent) &&
    (pick?.model === undefined || model_pattern.test(pick.model)) &&
    (pick?.effort === undefined || effort_valid(pick.effort)) &&
    Array.isArray(before) && before.every((name) => typeof name === 'string') &&
    (phase === 'starting' || phase === 'sent' || phase === 'failed') &&
    (who === null || member_label_valid(who)) &&
    (end === null || end?.phase === 'done' || end?.phase === 'stopped')
}

export class Starts {
  private starts: readonly Start[] | null = null
  private readonly unstarted = new Set<string>()
  private timer: TimerHandle | null = null
  private closed = false

  // Launches of this run of the board whose host has ended, by request.
  private readonly ended = new Set<string>()

  constructor(private readonly registry: BoardRegistry) {
    this.starts = this.file_read()
    this.look_later()
    assert(!this.closed, 'opened, it looks')
    assert(this.current().length <= starts_max, 'the starts kept are few')
  }

  close(): void {
    assert(this.starts === null || this.starts.every(start_valid), 'what is left on disk is whole')
    this.closed = true
    if (this.timer !== null) this.registry.clock().timeout_clear(this.timer)
    this.timer = null
    assert(this.closed && this.timer === null, 'closed, it looks no more')
  }

  // The person pressed Start. Pressed again, on this device or another, it is the same start.
  // One whose access ended while the models were asked, as `stands` says, starts nothing.
  async press(ask: StartAsk, grant?: Grant, stands = () => true): Promise<Pressed> {
    assert(start_ask_valid(ask), 'an offer pressed is whole')
    const pick = await start_wished(ask, grant)

    // From here to the launch nothing waits, so two presses are one after the other.
    if (!stands()) return 'ended'
    if (this.closed || pick === null) return 'no_agent'
    if (this.registry.find(ask.board) === null) return 'no_board'

    const prior = this.current()
    const known = prior.find((one) => same(one.ask, ask))

    if (known !== undefined && known.phase !== 'failed') return 'starting'

    const others = prior.filter((one) => one !== known)

    if (others.some((one) => one.phase === 'starting' && one.ask.board === ask.board)) return 'busy'

    const kept = this.room_made(others)

    if (kept === null) return 'full'
    if (!start_can(this.registry, ask.board, pick)) return 'busy'

    const start: Start = {
      ask, pick,
      request_id: this.registry.run_request_id(),
      at_ms: this.registry.now_ms(),
      before: this.registry.members(ask.board).map((member) => member.label),
      phase: 'starting', who: null, end: null,
    }
    assert(kept.length < starts_max, 'room was made for it')
    const saved = [...kept, start]
    const bytes = this.bytes(saved)
    try {
      this.save(saved)
    } catch (error) {
      if (error instanceof StorageError && this.on_disk(bytes) && !this.restore(prior)) {
        this.starts = saved
        this.registry.news.ring()
      } else {
        this.unstarted.add(start.request_id)
        throw error
      }
    }
    assert(this.current().includes(start), 'a press is saved before anything starts')
    if (!stands() && this.restore(prior)) return 'ended'

    const launched = start_offered(this.registry, ask.board, pick)

    assert(launched !== null, 'a start that can start is launched')
    void launched.ended.then(() => {
      this.ended.add(start.request_id)
      this.look_later()
    })
    this.look_later()
    return 'starting'
  }

  shown(): StartsShown {
    this.ends_keep()
    const boards = this.registry.list().map((one) => [one.id, board_label(one)] as const)
    const starts = this.current().map((start) => ({
      key: start.ask.key, from: start.ask.from, board: start.ask.board, who: start.who,
      phase: start.phase === 'sent' ? this.work_phase(start) : start.phase,
      said: start.end?.said ?? null,
    }))
    assert(starts.length <= starts_max, 'the starts shown are few')
    assert(starts.every((one) => one.said === null || one.phase === 'done' ||
      one.phase === 'stopped'), 'only an end has words')
    return { starts, boards: Object.fromEntries(boards) }
  }

  // The oldest that is over makes room. One an agent is still coming for is never let go.
  private room_made(starts: readonly Start[]): readonly Start[] | null {
    if (starts.length < starts_max) return starts

    const over = starts.find((one) => one.phase !== 'starting')
    assert(starts.length === starts_max, 'no more are kept than may be')
    assert(over === undefined || over.phase !== 'starting', 'one starting is never let go')
    return over === undefined ? null : starts.filter((one) => one !== over)
  }

  private event(start: Start): BoardEvent | null {
    assert(start.phase === 'sent', 'only a task handed over has a request')
    const lookup = this.registry.board(start.ask.board)

    if (lookup.kind !== 'board') return null

    const { events } = lookup.board.events.chat()
    const found = events.find((event) => event.request_id === start.request_id) ?? null
    assert(found === null || found.request_id === start.request_id, 'it reads its own request')
    return found
  }

  private work_phase(start: Start): StartPhase {
    assert(start.phase === 'sent', 'only a task handed over is worked on')
    if (start.end !== null) return start.end.phase

    const event = this.event(start)
    assert(event === null || !event_state_terminal(event.state), 'an end was kept already')

    if (event === null) return 'done'
    if (event.question !== undefined && event.question.chosen === undefined) return 'asking'
    return event.state === 'queued' ? 'waiting' : 'working'
  }

  private ends_keep(): void {
    let changed = false
    const next = this.current().map((start) => {
      if (start.phase !== 'sent' || start.end !== null) return start

      const event = this.event(start)

      if (event !== null && !event_state_terminal(event.state)) return start

      changed = true
      const done = event === null || event.state === 'updated'
      return {
        ...start,
        end: { phase: done ? 'done' : 'stopped', said: event?.title ?? null } as const,
      }
    })
    if (changed) this.save(next)
    assert(next.length === this.current().length, 'an end takes no start away')
    assert(next.every((one) => one.end === null || one.phase === 'sent'), 'only work ends')
  }

  private look_later(): void {
    if (this.closed || this.timer !== null) return
    if (this.starts !== null && !this.current().some((one) => one.phase === 'starting')) return

    assert(look_ms < starting_ms_max, 'it looks many times before it gives up')
    this.timer = this.registry.clock().timeout_set(() => {
      this.timer = null
      try {
        this.look()
      } catch (error) {
        if (!(error instanceof StorageError)) throw error

        console.error(`${error.message} A start waits for the next look.`)
      }
      this.look_later()
    }, look_ms)
    assert(this.timer !== null, 'it looks again while one is starting')
  }

  private look(): void {
    assert(!this.closed, 'closed, it looks no more')
    for (const start of this.current()) {
      if (start.phase !== 'starting') continue

      const { board } = start.ask
      const who = this.registry.find(board) === null
        ? null : agent_joined(this.registry, board, start.before)

      if (who !== null) {
        const handed = this.hand(start, who)
        this.change(start.request_id, handed ? { phase: 'sent', who } : { phase: 'failed' })
        continue
      }

      const late = this.registry.now_ms() - start.at_ms > starting_ms_max

      if (late || this.ended.has(start.request_id)) {
        this.change(start.request_id, { phase: 'failed' })
      }
    }
  }

  // The task, in the person's name as they pressed it, to the agent that came for it. Handed
  // again under the same id, the board answers with the request it has.
  private hand(start: Start, who: string): boolean {
    const { ask, request_id } = start
    assert(start.phase === 'starting', 'a task is handed over once')
    assert(!start.before.includes(who), 'the agent came for it')
    const lookup = this.registry.board(ask.board)

    if (lookup.kind !== 'board') return false

    // The other board is not named: its words are not for the agents of this one.
    const found = ask.from === ask.board ? '' : '\n\n(Offered by an agent on another board.)'
    const text = `@${who} ${ask.title}\n\n${ask.task}${found}`
    const result = lookup.board.queue_event(null, { request_id, text, include_sketch: false })

    if (typeof result === 'string') {
      console.error(`starts: the task for ${who} was refused (${result})`)
      return false
    }

    assert(result.request_id === request_id, 'the task is queued by its own id')
    if (result.unpolled) this.registry.requests_ready(ask.board)
    return true
  }

  private change(request_id: string, now: Partial<Pick<Start, 'phase' | 'who'>>): void {
    assert(this.current().some((one) => one.request_id === request_id), 'a start kept is changed')
    assert(now.phase !== 'sent' || typeof now.who === 'string', 'a task sent has a taker')
    const next = this.current().map((one) =>
      one.request_id === request_id ? { ...one, ...now } : one)
    this.save(next)
  }

  private bytes(next: readonly Start[]): Uint8Array {
    assert(next.length <= starts_max && next.every(start_valid), 'only whole starts are kept')
    const payload = new TextEncoder().encode(JSON.stringify({ starts: next }))
    return envelope_encode({ kind: 'starts', label: '-', payload })
  }

  private on_disk(bytes: Uint8Array): boolean {
    try {
      const stored = this.registry.environment_disk().read(file_name)
      return stored !== null && stored.byteLength === bytes.byteLength &&
        stored.every((byte, index) => byte === bytes[index])
    } catch {
      return false
    }
  }

  private restore(prior: readonly Start[]): boolean {
    const bytes = this.bytes(prior)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        this.registry.environment_disk().write_atomic(file_name, bytes)
      } catch (error) {
        if (!(error instanceof StorageError)) throw error
        if (!this.on_disk(bytes)) continue
      }
      this.starts = prior
      assert(bytes.length > 0, 'a file is written whole')
      this.registry.news.ring()
      return true
    }
    return false
  }

  private save(next: readonly Start[]): void {
    const bytes = this.bytes(next)
    try {
      this.registry.environment_disk().write_atomic(file_name, bytes)
    } catch (error) {
      this.starts = null
      this.look_later()
      throw error
    }
    this.starts = next
    assert(bytes.length > 0, 'a file is written whole')
    this.registry.news.ring()
  }

  private current(): readonly Start[] {
    if (this.starts === null) this.starts = this.file_read()
    assert(this.starts !== null, 'the starts are read')
    for (const id of this.unstarted) {
      if (!this.starts.some((one) => one.request_id === id)) this.unstarted.delete(id)
    }
    assert(this.unstarted.size <= starts_max, 'the unstarted starts are few')
    return this.starts.filter((one) => !this.unstarted.has(one.request_id))
  }

  private file_read(): readonly Start[] {
    const bytes = this.registry.environment_disk().read(file_name)

    if (bytes === null) return []

    const decoded = envelope_decode(bytes, 'starts')

    if (!decoded.ok) throw new StorageError(`The file ${file_name} is damaged: ${decoded.reason}.`)

    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload)
      const { starts } = JSON.parse(text) as { starts?: unknown }

      if (Array.isArray(starts) && starts.length <= starts_max && starts.every(start_valid)) {
        return starts
      }
    } catch {
      // Told below, as any other file that does not read.
    }
    throw new StorageError(`The file ${file_name} does not read.`)
  }
}
