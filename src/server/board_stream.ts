// The board event stream on the host (shared/board_stream.ts), kept in `stream.state`: in
// memory, replaced atomically when something new is noted, never for a status line. It is off
// until opened, and does nothing at all before: no file, no work on a journal's commit.
//
// What could later be views of it, each with a counter of its own today: request_listener's
// catch-up, the registry's subscribe and requests_ready, Home's latest and news, and the
// `since=` long-polls of the to-dos, following and takes.

import { assert } from '../shared/assert'
import { title_saved } from '../shared/agent_marks'
import { board_id_pattern } from '../shared/board_session'
import { board_sessions_count_max } from '../shared/constants'
import {
  stream_after,
  stream_board_forget,
  stream_bytes_max,
  stream_empty,
  stream_observe,
  stream_state_valid,
  type StreamRead,
  type StreamState,
} from '../shared/board_stream'
import { request_text_clean, type BoardEvent } from '../shared/whiteboard'
import { state_file_read, state_file_write, type StateFile } from './state_file'
import { StorageError, type Disk } from './storage'

function stream_stored_clean(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value

  const state = value as { entries?: unknown }
  if (!Array.isArray(state.entries)) return value

  const entries = state.entries.map((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry
    const outcome = (entry as { outcome?: unknown }).outcome
    if (outcome === null || typeof outcome !== 'object' || Array.isArray(outcome)) return entry
    const steps = (outcome as { steps?: unknown }).steps
    const whole =
      Array.isArray(steps) &&
      steps.every(
        (step) =>
          step !== null && typeof step === 'object' &&
          typeof (step as { text?: unknown }).text === 'string',
      )
    if (!whole) return entry

    const kept = (steps as readonly { text: string }[]).map((step) => {
      const text = request_text_clean(step.text)
      return text === step.text ? step : { ...step, text }
    })
    const blank = kept.some((step) => step.text.trim() === '')
    const words: Record<string, unknown> = {
      ...(outcome as Record<string, unknown>),
      steps: blank ? [] : kept,
    }
    const output = words.output
    if (typeof output === 'string') words.output = request_text_clean(output)
    const title = words.title
    if (typeof title === 'string') words.title = title_saved(title)
    return { ...entry, outcome: words }
  })
  return { ...state, entries }
}

const file: StateFile<StreamState> = {
  name: 'stream.state',
  kind: 'stream',
  bytes_max: stream_bytes_max,
  valid: stream_state_valid,
  clean: stream_stored_clean,
}

export const stream_listeners_max = 8

export class BoardStream {
  private state: StreamState | null = null
  private readonly listeners = new Set<() => void>()
  private readonly takers = new Map<string, ReadonlyMap<string, string>>()

  constructor(private readonly disk: Disk) {
    assert(typeof disk.read === 'function', 'the stream reads through a disk')
    assert(typeof disk.write_atomic === 'function', 'the stream writes atomically')
  }

  opened(): boolean {
    assert(this.listeners.size <= stream_listeners_max, 'listeners are bounded')
    assert(this.state !== null || this.takers.size === 0, 'a closed stream notes no board')
    return this.state !== null
  }

  // Reads the stream, or begins it. A damaged file begins again: the stream is derived, and
  // what it loses is what its readers had not yet read (Workflows.md).
  open(now_ms: number): void {
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'the stream begins at a time')
    if (this.state !== null) return

    let read: StreamState | null = null

    try {
      read = state_file_read(this.disk, file)
    } catch (error) {
      if (!(error instanceof StorageError)) throw error

      console.error(`${error.message} The board event stream begins again.`)
    }

    const new_epoch = () => {
      const bytes = crypto.getRandomValues(new Uint8Array(16))
      return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
    }
    const state =
      read === null
        ? stream_empty(now_ms, true, new_epoch())
        : read.epoch === undefined
          ? { ...read, epoch: new_epoch() }
          : read

    if (state !== read) state_file_write(this.disk, file, state)

    this.state = state
    assert(stream_state_valid(this.state), 'the stream opened is valid')
  }

  // Notes a board's journal as it stands. Returns how many entries were added.
  observe(board: string, events: readonly BoardEvent[], now_ms: number): number {
    assert(board_id_pattern.test(board), 'the stream notes a board by its id')
    if (this.state === null) return 0

    const next = stream_observe(this.state, board, events, now_ms)
    const held = new Map<string, string>()

    for (const event of events) {
      if (event.request_id !== undefined && event.held_for !== undefined) {
        held.set(event.request_id, event.held_for.label)
      }
    }

    if (held.size === 0) this.takers.delete(board)
    else this.takers.set(board, held)
    assert(held.size <= events.length, 'a request has one holder')
    assert(this.takers.size <= board_sessions_count_max, 'boards noted are bounded')

    if (next === this.state) return 0

    assert(next.started_at_ms === this.state.started_at_ms, 'a stream keeps its beginning')
    state_file_write(this.disk, file, next)
    const added = next.next_seq - this.state.next_seq
    this.state = next
    assert(added >= 0, 'the stream only grows')

    if (added > 0) for (const listener of [...this.listeners]) listener()

    return added
  }

  epoch(): string | undefined {
    assert(this.state !== null, 'the stream is asked its epoch once open')
    return this.state.epoch
  }

  taker(board: string, request_id: string): string | null {
    assert(board_id_pattern.test(board), 'a board is noted by its id')
    assert(request_id.length > 0, 'a request is named')
    return this.takers.get(board)?.get(request_id) ?? null
  }

  forget(board: string): void {
    assert(board_id_pattern.test(board), 'a board forgotten is named by its id')
    this.takers.delete(board)
    if (this.state === null) return

    const next = stream_board_forget(this.state, board)

    if (next === this.state) return

    assert(next.next_seq === this.state.next_seq, 'forgetting a board says nothing new')
    state_file_write(this.disk, file, next)
    this.state = next
    assert(this.state.noted[board] === undefined, 'a removed board is forgotten')
  }

  after(cursor: number, count: number, board?: string): StreamRead {
    assert(Number.isSafeInteger(cursor) && cursor >= 0, 'a cursor is a number')
    assert(this.state !== null, 'the stream is read once open')
    return stream_after(this.state, cursor, count, board)
  }

  // Told each time entries are added. Null when as many listen as the stream holds.
  listen(listener: () => void): (() => void) | null {
    assert(typeof listener === 'function', 'a listener is told by a call')

    if (this.listeners.size >= stream_listeners_max) return null

    this.listeners.add(listener)
    assert(this.listeners.size <= stream_listeners_max, 'listeners are bounded')
    return () => void this.listeners.delete(listener)
  }
}
