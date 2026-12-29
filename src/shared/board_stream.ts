// The board event stream: one typed, ordered, bounded feed of what happened on the host. Each
// entry has a number that only grows; a reader keeps the number it has handled (its cursor) and
// asks for what comes after. Pure: the host keeps it in one file (server/board_stream.ts).
//
// It is derived from the boards' journals. It notes, for each request a journal still holds,
// what it has already said of it, so a request arrives once and ends once however often its
// journal is looked at. See formal/Workflows.md.

import { assert } from './assert'
import { board_id_pattern } from './board_session'
import { board_sessions_count_max } from './constants'
import { run_outcome_of, run_outcome_valid, type RunOutcome } from './run_outcome'
import { event_state_terminal, events_count_max, type BoardEvent } from './whiteboard'

// Room for more: a take kept, a member left. Add a kind; never change what one means.
export const stream_kinds = ['request_arrived', 'request_ended'] as const
export type StreamKind = (typeof stream_kinds)[number]

export const stream_entries_max = 128
export const stream_bytes_max = 4 * 1024 * 1024

assert(stream_entries_max >= 2 * events_count_max, 'the stream holds a whole journal said twice')

export type StreamEntry = {
  readonly seq: number
  readonly at_ms: number
  readonly kind: StreamKind
  readonly board: string

  // The request's id in its journal, and the asker's replay key when it has one.
  readonly request: string
  readonly request_id: string | null

  // Only on `request_ended`.
  readonly outcome: RunOutcome | null
}

type Said = 'arrived' | 'ended'

export type StreamState = {
  // When the stream began: a request made before it is noted without being said.
  readonly started_at_ms: number

  readonly epoch?: string

  // True when the stream began again after its file was lost: it has said nothing, so work older
  // than it is noted without being said, and its end is told when it comes.
  readonly began_again: boolean
  readonly next_seq: number
  readonly entries: readonly StreamEntry[]

  // What has been said of each request a journal still holds, by board.
  readonly noted: Readonly<Record<string, Readonly<Record<string, Said>>>>
}

export const stream_empty = (
  now_ms: number,
  began_again = false,
  epoch?: string,
): StreamState => ({
  started_at_ms: now_ms,
  ...(epoch === undefined ? {} : { epoch }),
  began_again,
  next_seq: 1,
  entries: [],
  noted: {},
})

type Change = { readonly kind: StreamKind; readonly event: BoardEvent }

function changes_of(state: StreamState, board: string, events: readonly BoardEvent[]) {
  const said = state.noted[board] ?? {}
  const changes: Change[] = []
  const noted: Record<string, Said> = {}

  for (const event of events) {
    const ended = event_state_terminal(event.state)
    const before = state.noted[board] === undefined && event.created_at_ms < state.started_at_ms
    const past = before ? (state.began_again && !ended ? 'arrived' : 'ended') : undefined
    const prior = said[event.id] ?? past

    if (prior === undefined) changes.push({ kind: 'request_arrived', event })

    if (ended && prior !== 'ended') changes.push({ kind: 'request_ended', event })

    noted[event.id] = ended || prior === 'ended' ? 'ended' : 'arrived'
  }

  assert(Object.keys(noted).length <= events_count_max, 'a board notes what its journal holds')
  assert(changes.length <= 2 * events.length, 'a request arrives once and ends once')
  return { changes, noted }
}

// Notes a board's journal as it now stands. Returns the same state when nothing is new.
export function stream_observe(
  state: StreamState,
  board: string,
  events: readonly BoardEvent[],
  now_ms: number,
): StreamState {
  assert(board_id_pattern.test(board), 'the stream notes a board by its id')
  assert(events.length <= events_count_max, 'a journal is bounded')
  const { changes, noted } = changes_of(state, board, events)
  const known = state.noted[board]
  const same_noted =
    known !== undefined &&
    Object.keys(known).length === Object.keys(noted).length &&
    Object.entries(noted).every(([id, said]) => known[id] === said)

  if (changes.length === 0 && same_noted) return state

  const added = changes.map((change, index): StreamEntry => ({
    seq: state.next_seq + index,
    at_ms: now_ms,
    kind: change.kind,
    board,
    request: change.event.id,
    request_id: change.event.request_id ?? null,
    outcome: change.kind === 'request_ended' ? run_outcome_of(change.event, now_ms) : null,
  }))
  const next: StreamState = {
    ...state,
    next_seq: state.next_seq + added.length,
    entries: [...state.entries, ...added].slice(-stream_entries_max),
    noted: { ...state.noted, [board]: noted },
  }
  assert(Object.keys(next.noted).length <= board_sessions_count_max, 'boards noted are bounded')
  assert(
    next.entries.every((entry, i) => i === 0 || entry.seq > next.entries[i - 1]!.seq),
    'ordered',
  )
  assert((next.entries.at(-1)?.seq ?? 0) < next.next_seq, 'the next number is not yet used')
  return next
}

export function stream_board_forget(state: StreamState, board: string): StreamState {
  assert(board_id_pattern.test(board), 'a board forgotten is named by its id')

  if (state.noted[board] === undefined) return state

  const { [board]: _, ...noted } = state.noted
  assert(noted[board] === undefined, 'the board is forgotten')
  assert(
    Object.keys(noted).length === Object.keys(state.noted).length - 1,
    'the other boards stay noted',
  )
  return { ...state, noted }
}

export type StreamRead = {
  readonly entries: readonly StreamEntry[]

  // The reader's cursor is behind the oldest entry kept: it missed some.
  readonly gap: boolean
  readonly next_seq: number
}

// What comes after a cursor, at most `count`, optionally scoped to one board.
export function stream_after(
  state: StreamState,
  cursor: number,
  count: number,
  board?: string,
): StreamRead {
  assert(Number.isSafeInteger(cursor) && cursor >= 0, 'a cursor is a number')
  assert(Number.isSafeInteger(count) && count > 0, 'a read asks for some')
  assert(board === undefined || board_id_pattern.test(board), 'a board filter names a board')
  const oldest = state.entries[0]?.seq ?? state.next_seq
  assert(oldest <= state.next_seq, 'the oldest entry kept is not past the newest')
  const entries = state.entries
    .filter((entry) => entry.seq > cursor && (board === undefined || entry.board === board))
    .slice(0, count)
  assert(entries.length <= count, 'a read is bounded')
  assert(cursor < state.next_seq || entries.length === 0, 'nothing comes after the newest')
  return { entries, gap: cursor + 1 < oldest, next_seq: state.next_seq }
}

function entry_valid(value: unknown): value is StreamEntry {
  const e = value as Partial<StreamEntry> | null

  if (e === null || typeof e !== 'object' || Array.isArray(e)) return false

  const ended = e.kind === 'request_ended'
  return (
    Object.keys(e).length === 7 &&
    Number.isSafeInteger(e.seq) &&
    (e.seq as number) > 0 &&
    Number.isSafeInteger(e.at_ms) &&
    stream_kinds.includes(e.kind as StreamKind) &&
    typeof e.board === 'string' &&
    board_id_pattern.test(e.board) &&
    typeof e.request === 'string' &&
    e.request.length > 0 &&
    e.request.length <= 64 &&
    (e.request_id === null || typeof e.request_id === 'string') &&
    (ended ? run_outcome_valid(e.outcome) : e.outcome === null)
  )
}

function noted_valid(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false

  const boards = Object.entries(value as Record<string, unknown>)
  return (
    boards.length <= board_sessions_count_max &&
    boards.every(([board, said]) => {
      if (!board_id_pattern.test(board) || said === null || typeof said !== 'object') return false

      const ids = Object.values(said as Record<string, unknown>)
      return ids.length <= events_count_max && ids.every((s) => s === 'arrived' || s === 'ended')
    })
  )
}

export function stream_state_valid(value: unknown): value is StreamState {
  const s = value as Partial<StreamState> | null

  if (s === null || typeof s !== 'object' || Array.isArray(s)) return false

  const entries = s.entries
  return (
    Number.isSafeInteger(s.started_at_ms) &&
    (s.epoch === undefined || (typeof s.epoch === 'string' && /^[0-9a-f]{32}$/u.test(s.epoch))) &&
    (s.began_again === undefined || typeof s.began_again === 'boolean') &&
    Number.isSafeInteger(s.next_seq) &&
    (s.next_seq as number) >= 1 &&
    Array.isArray(entries) &&
    entries.length <= stream_entries_max &&
    entries.every(entry_valid) &&
    entries.every((entry, i) => i === 0 || entry.seq > entries[i - 1]!.seq) &&
    (entries.length === 0 || entries.at(-1)!.seq < (s.next_seq as number)) &&
    noted_valid(s.noted)
  )
}
