// One shared workspace state across every paired device: where the person is right now (board,
// place, page, chat open, agent lane), what answers have been read on each board, and the few
// latest unsent chat drafts. Kept small and strictly bounded so storage and memory stay flat.

import { assert } from './assert'
import { member_label_valid } from './board_member'
import { project_id_pattern } from './board_project'
import { board_id_pattern } from './board_session'
import { board_sessions_count_max } from './constants'
import { page_id_pattern } from './take'

export const path_follow = '/api/follow'

// Hard bounds on the one shared state: one place, bounded read marks, a handful of recent drafts.
export const follow_state_bytes_max = 256 * 1024
export const follow_file_bytes_max = follow_state_bytes_max + 15
export const follow_body_bytes_max = 32 * 1024
// Bound each write as before. The saved history is bounded by the Follow file's byte limit.
// Ended chats still hold answers, so the active agent count cannot bound their read marks.
export const follow_read_batch = 32
export const follow_drafts_max = 8
export const follow_text_length_max = 24576
export const follow_writer_pattern = /^[a-zA-Z0-9_-]{8,48}$/u
export const follow_epoch_pattern = /^[0-9a-f]{16}$/u

export type FollowPlace = {
  readonly board: string | null
  readonly place: string | null
  readonly page: string | null
  readonly chat_open: boolean
  readonly lane: string | null
  readonly seq: number
  readonly writer: string | null
}

export type FollowReads = {
  readonly all: number
  readonly lanes: Readonly<Record<string, number>>
}

export type FollowDraft = {
  readonly text: string
  readonly seq: number
  readonly writer: string
  readonly order?: number
}

export type FollowState = {
  readonly version: number
  readonly epoch?: string
  readonly place: FollowPlace
  readonly reads: Readonly<Record<string, FollowReads>>
  readonly drafts: Readonly<Record<string, FollowDraft>>
}

export type FollowPlacePatch = {
  readonly kind: 'place'
  readonly board: string | null
  readonly place?: string | null
  readonly page?: string | null
  readonly chat_open?: boolean
  readonly lane?: string | null
  readonly writer: string
}

export type FollowReadPatch = {
  readonly kind: 'read'
  readonly board: string
  readonly all?: number
  readonly chat?: string | null
  readonly seq?: number
  readonly lanes?: Readonly<Record<string, number>>
  readonly writer: string
}

export type FollowDraftPatch = {
  readonly kind: 'draft'
  readonly board: string
  readonly chat?: string | null
  readonly text: string
  readonly writer: string
  readonly expected_text?: string
  readonly expected_seq?: number
  readonly order?: number
}

export type FollowPatch = FollowPlacePatch | FollowReadPatch | FollowDraftPatch

export function follow_empty(): FollowState {
  const empty: FollowState = {
    version: 0,
    place: {
      board: null,
      place: null,
      page: null,
      chat_open: false,
      lane: null,
      seq: 0,
      writer: null,
    },
    reads: {},
    drafts: {},
  }
  assert(empty.version === 0, 'empty follow state begins at version zero')
  assert(follow_state_valid(empty), 'empty follow state is valid')
  return empty
}

export function follow_draft_key(board: string, chat?: string | null): string {
  assert(board_id_pattern.test(board), 'a draft belongs to a board')
  assert(chat === undefined || chat === null || member_label_valid(chat), 'a chat id is valid')
  return chat ? `${board}:${chat}` : board
}

const count_valid = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function follow_place_name_valid(value: unknown): value is string {
  assert(value !== undefined, 'place name check receives a value')
  if (typeof value !== 'string') return false
  if (value === 'home' || value === 'settings') return true
  const ok = value.startsWith('project-') && project_id_pattern.test(value.slice(8))
  assert(!ok || value.length > 8, 'a project place carries its project id')
  return ok
}

function reads_entry_valid(value: unknown): value is FollowReads {
  assert(value !== undefined, 'reads entry check receives a value')
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const entry = value as Partial<FollowReads>
  if (!count_valid(entry.all)) return false
  return lanes_map_valid(entry.lanes)
}

function draft_entry_valid(value: unknown): value is FollowDraft {
  assert(value !== undefined, 'draft entry check receives a value')
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const entry = value as Partial<FollowDraft>
  const order_ok = entry.order === undefined || count_valid(entry.order)
  const ok =
    typeof entry.text === 'string' &&
    entry.text.length <= follow_text_length_max &&
    count_valid(entry.seq) &&
    typeof entry.writer === 'string' &&
    follow_writer_pattern.test(entry.writer) &&
    order_ok
  assert(!ok || entry.text.length <= follow_text_length_max, 'draft text is bounded')
  return ok
}

function draft_key_valid(key: string): boolean {
  assert(typeof key === 'string', 'a draft key is a string')
  const colon = key.indexOf(':')
  if (colon < 0) return board_id_pattern.test(key)
  const board = key.slice(0, colon)
  const chat = key.slice(colon + 1)
  const ok = board_id_pattern.test(board) && member_label_valid(chat)
  assert(!ok || chat.length > 0, 'a keyed chat draft names its chat')
  return ok
}

function place_valid(value: unknown): value is FollowPlace {
  assert(value !== undefined, 'place check receives a value')
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const place = value as Partial<FollowPlace>
  const board_ok =
    place.board === null || (typeof place.board === 'string' && board_id_pattern.test(place.board))
  const at_ok = place.place === null || follow_place_name_valid(place.place)
  const page_ok =
    place.page === null || (typeof place.page === 'string' && page_id_pattern.test(place.page))
  const lane_ok = place.lane === null || member_label_valid(place.lane)
  const writer_ok =
    place.writer === null ||
    (typeof place.writer === 'string' && follow_writer_pattern.test(place.writer))
  const ok =
    board_ok &&
    at_ok &&
    page_ok &&
    typeof place.chat_open === 'boolean' &&
    lane_ok &&
    count_valid(place.seq) &&
    writer_ok
  assert(!ok || count_valid(place.seq), 'a valid place has a non-negative seq')
  return ok
}

export function follow_state_valid(value: unknown): value is FollowState {
  assert(value !== undefined, 'state check receives a value')
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const state = value as Partial<FollowState>
  const epoch_ok =
    state.epoch === undefined ||
    (typeof state.epoch === 'string' && follow_epoch_pattern.test(state.epoch))
  if (!count_valid(state.version) || !epoch_ok || !place_valid(state.place)) return false
  if (state.reads === null || typeof state.reads !== 'object' || Array.isArray(state.reads)) {
    return false
  }
  if (state.drafts === null || typeof state.drafts !== 'object' || Array.isArray(state.drafts)) {
    return false
  }
  const reads = Object.entries(state.reads)
  const drafts = Object.entries(state.drafts)
  const ok =
    reads.length <= board_sessions_count_max &&
    reads.every(([id, entry]) => board_id_pattern.test(id) && reads_entry_valid(entry)) &&
    drafts.length <= follow_drafts_max &&
    drafts.every(([key, entry]) => draft_key_valid(key) && draft_entry_valid(entry))
  assert(!ok || drafts.length <= follow_drafts_max, 'drafts stay bounded')
  return ok
}

export function follow_patch_valid(value: unknown): value is FollowPatch {
  assert(value !== undefined, 'patch check receives a value')
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const patch = value as Record<string, unknown>
  if (typeof patch.writer !== 'string' || !follow_writer_pattern.test(patch.writer)) return false
  if (patch.kind === 'place') return place_patch_valid(patch)
  if (patch.kind === 'read') return read_patch_valid(patch)
  if (patch.kind === 'draft') return draft_patch_valid(patch)
  assert(patch.kind !== 'place' && patch.kind !== 'read', 'unknown patch kind is refused')
  return false
}

function place_patch_valid(patch: Record<string, unknown>): boolean {
  assert(patch.kind === 'place', 'place patch check only handles place')
  const board_ok =
    patch.board === null || (typeof patch.board === 'string' && board_id_pattern.test(patch.board))
  const place_ok =
    patch.place === undefined || patch.place === null || follow_place_name_valid(patch.place)
  const page_ok =
    patch.page === undefined ||
    patch.page === null ||
    (typeof patch.page === 'string' && page_id_pattern.test(patch.page))
  const open_ok = patch.chat_open === undefined || typeof patch.chat_open === 'boolean'
  const lane_ok = patch.lane === undefined || patch.lane === null || member_label_valid(patch.lane)
  const ok = board_ok && place_ok && page_ok && open_ok && lane_ok
  assert(!ok || board_ok, 'valid place patch has valid board')
  return ok
}

function read_patch_valid(patch: Record<string, unknown>): boolean {
  assert(patch.kind === 'read', 'read patch check only handles read')
  const board_ok = typeof patch.board === 'string' && board_id_pattern.test(patch.board)
  const all_ok = patch.all === undefined || count_valid(patch.all)
  const seq_ok = patch.seq === undefined || count_valid(patch.seq)
  const chat_ok = patch.chat === undefined || patch.chat === null || member_label_valid(patch.chat)
  const lanes_ok =
    patch.lanes === undefined ||
    (lanes_map_valid(patch.lanes) && Object.keys(patch.lanes).length <= follow_read_batch)
  const has_mark =
    patch.all !== undefined || patch.seq !== undefined || patch.lanes !== undefined
  const ok = board_ok && all_ok && seq_ok && chat_ok && lanes_ok && has_mark
  assert(!ok || has_mark, 'valid read patch carries a mark')
  return ok
}

function lanes_map_valid(value: unknown): value is FollowReads['lanes'] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.entries(value).every(([key, mark]) => member_label_valid(key) && count_valid(mark))
}

function draft_patch_valid(patch: Record<string, unknown>): boolean {
  assert(patch.kind === 'draft', 'draft patch check only handles draft')
  const board_ok = typeof patch.board === 'string' && board_id_pattern.test(patch.board)
  const chat_ok = patch.chat === undefined || patch.chat === null || member_label_valid(patch.chat)
  const text_ok = typeof patch.text === 'string' && patch.text.length <= follow_text_length_max
  const expected_ok =
    patch.expected_text === undefined ||
    (typeof patch.expected_text === 'string' &&
      patch.expected_text.length <= follow_text_length_max)
  const seq_ok = patch.expected_seq === undefined || count_valid(patch.expected_seq)
  const order_ok = patch.order === undefined || count_valid(patch.order)
  const ok = board_ok && chat_ok && text_ok && expected_ok && seq_ok && order_ok
  assert(!ok || text_ok, 'valid draft patch has bounded text')
  return ok
}

// A read stays read across devices. The board floor alone can replace a chat mark.
export function read_lanes_merge(
  floor: number,
  previous: FollowReads['lanes'],
  incoming: FollowReads['lanes'],
): Record<string, number> {
  assert(count_valid(floor), 'the board read mark is a count')
  const lanes: Record<string, number> = Object.create(null)
  for (const [key, mark] of Object.entries(previous)) {
    if (mark > floor) lanes[key] = mark
  }
  for (const [key, mark] of Object.entries(incoming)) {
    if (mark > Math.max(floor, lanes[key] ?? 0)) lanes[key] = mark
  }
  for (const source of [previous, incoming]) {
    assert(
      Object.entries(source).every(([key, mark]) => Math.max(floor, lanes[key] ?? 0) >= mark),
      'each chat read survives the merge or is covered by the board',
    )
  }
  return lanes
}

export function follow_reads_merge(current: FollowReads | undefined, patch: FollowReadPatch): {
  readonly reads: FollowReads
  readonly changed: boolean
} {
  assert(read_patch_valid(patch), 'merging a valid read patch')
  const prev_all = current?.all ?? 0
  const prev_lanes = current?.lanes ?? {}
  const next_all = Math.max(
    prev_all,
    patch.all ?? 0,
    patch.chat === undefined || patch.chat === null ? (patch.seq ?? 0) : 0,
  )
  const lanes = read_lanes_merge(next_all, prev_lanes, patch.lanes ?? {})
  if (patch.chat && patch.seq !== undefined) {
    if (patch.seq > Math.max(next_all, lanes[patch.chat] ?? 0)) lanes[patch.chat] = patch.seq
  }
  const changed =
    current === undefined ||
    next_all !== prev_all ||
    Object.keys(lanes).length !== Object.keys(prev_lanes).length ||
    Object.entries(lanes).some(([key, mark]) => prev_lanes[key] !== mark)
  const reads: FollowReads = { all: next_all, lanes }
  assert(reads.all >= prev_all, 'read marks never go backward')
  return { reads, changed }
}

function drafts_bounded(
  drafts: Readonly<Record<string, FollowDraft>>,
): Record<string, FollowDraft> {
  const entries = Object.entries(drafts)
  if (entries.length <= follow_drafts_max) {
    assert(entries.length <= follow_drafts_max, 'draft count fits bound')
    assert(entries.every(([, one]) => draft_entry_valid(one)), 'draft entries remain valid')
    return { ...drafts }
  }
  // Keep non-empty drafts ahead of cleared tombstones, newest first within each.
  const kept = [...entries]
    .sort((a, b) => Number(b[1].text !== '') - Number(a[1].text !== '') || b[1].seq - a[1].seq)
    .slice(0, follow_drafts_max)
  assert(kept.length === follow_drafts_max, 'eviction keeps exact draft bound')
  assert(kept.every(([, one]) => draft_entry_valid(one)), 'kept drafts are valid')
  return Object.fromEntries(kept)
}

function apply_place(state: FollowState, patch: FollowPlacePatch): {
  readonly state: FollowState
  readonly changed: boolean
} {
  assert(follow_state_valid(state), 'applying place to valid state')
  const same_board = patch.board === state.place.board
  const fallback_place = same_board ? state.place.place : null
  const next_place = patch.place !== undefined ? patch.place : fallback_place
  const next_page = patch.page !== undefined ? patch.page : same_board ? state.place.page : null
  const next_open = patch.chat_open !== undefined ? patch.chat_open : state.place.chat_open
  const next_lane = patch.lane !== undefined ? patch.lane : same_board ? state.place.lane : null
  const same =
    state.place.board === patch.board &&
    state.place.place === next_place &&
    state.place.page === next_page &&
    state.place.chat_open === next_open &&
    state.place.lane === next_lane
  if (same) return { state, changed: false }
  const version = state.version + 1
  const place: FollowPlace = {
    board: patch.board,
    place: next_place,
    page: next_page,
    chat_open: next_open,
    lane: next_lane,
    seq: state.place.seq + 1,
    writer: patch.writer,
  }
  const next: FollowState = { ...state, version, place }
  assert(next.version > state.version, 'place change advances version')
  return { state: next, changed: true }
}

function apply_draft(state: FollowState, patch: FollowDraftPatch): {
  readonly state: FollowState
  readonly changed: boolean
} {
  assert(follow_state_valid(state), 'applying draft to valid state')
  const key = follow_draft_key(patch.board, patch.chat)
  const prev = state.drafts[key]
  const same_writer = prev !== undefined && prev.writer === patch.writer
  const comparable = same_writer && prev.order !== undefined && patch.order !== undefined
  if (comparable && patch.order! <= prev.order!) return { state, changed: false }
  const raising =
    prev !== undefined &&
    same_writer &&
    patch.order !== undefined &&
    prev.text === patch.text &&
    (prev.order === undefined || patch.order > prev.order)
  if (prev !== undefined && prev.text === patch.text && !raising) {
    return { state, changed: false }
  }
  if (
    prev !== undefined &&
    !comparable &&
    !raising &&
    ((patch.expected_text !== undefined && prev.text !== patch.expected_text) ||
      (patch.expected_seq !== undefined && prev.seq > patch.expected_seq))
  ) return { state, changed: false }
  if (prev === undefined && patch.text === '') return { state, changed: false }
  const version = state.version + 1
  const order =
    patch.order ?? (prev !== undefined && prev.writer === patch.writer ? prev.order : undefined)
  const next_draft: FollowDraft = {
    text: patch.text,
    // A device may remember this key after eviction. Order all keys on the same clock.
    seq: version,
    writer: patch.writer,
    ...(order !== undefined ? { order } : {}),
  }
  const drafts = drafts_bounded({ ...state.drafts, [key]: next_draft })
  const next: FollowState = { ...state, version, drafts }
  assert(next.version > state.version, 'draft change advances version')
  return { state: next, changed: true }
}

export function follow_apply(state: FollowState, patch: FollowPatch): {
  readonly state: FollowState
  readonly changed: boolean
} {
  assert(follow_state_valid(state), 'current follow state is valid')
  assert(follow_patch_valid(patch), 'incoming follow patch is valid')
  if (patch.kind === 'place') return apply_place(state, patch)
  if (patch.kind === 'draft') return apply_draft(state, patch)
  const merged = follow_reads_merge(state.reads[patch.board], patch)
  if (!merged.changed) return { state, changed: false }
  const reads = { ...state.reads, [patch.board]: merged.reads }
  if (Object.keys(reads).length > board_sessions_count_max) {
    return { state, changed: false }
  }
  const next: FollowState = { ...state, version: state.version + 1, reads }
  assert(follow_state_valid(next), 'updated follow state remains valid')
  return { state: next, changed: true }
}

export function follow_prune(state: FollowState, board: string): {
  readonly state: FollowState
  readonly changed: boolean
} {
  assert(follow_state_valid(state), 'pruning a valid follow state')
  assert(board_id_pattern.test(board), 'pruning a valid board id')
  let changed = false
  let place = state.place
  if (place.board === board) {
    place = { ...place, board: null, page: null, lane: null, seq: place.seq + 1, writer: null }
    changed = true
  }
  const reads = { ...state.reads }
  if (board in reads) {
    delete reads[board]
    changed = true
  }
  const drafts: Record<string, FollowDraft> = {}
  const prefix = `${board}:`
  for (const [key, entry] of Object.entries(state.drafts)) {
    if (key === board || key.startsWith(prefix)) changed = true
    else drafts[key] = entry
  }
  if (!changed) return { state, changed: false }
  const next: FollowState = {
    version: state.version + 1,
    ...(state.epoch !== undefined ? { epoch: state.epoch } : {}),
    place,
    reads,
    drafts,
  }
  assert(follow_state_valid(next), 'pruned follow state remains valid')
  return { state: next, changed: true }
}
