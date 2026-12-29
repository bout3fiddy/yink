// One shared workspace state on the host: kept in memory and persisted atomically to a single
// bounded file (`follow.state`) on change. Loaded lazily on first use so startup does no extra
// I/O when follow is off, and a damaged file starts fresh rather than blocking any board.

import { assert } from '../shared/assert'
import { member_label_valid } from '../shared/board_member'
import { board_id_pattern, board_name_saved } from '../shared/board_session'
import {
  follow_apply,
  follow_empty,
  follow_epoch_pattern,
  follow_patch_valid,
  follow_place_name_valid,
  follow_file_bytes_max,
  follow_prune,
  follow_state_bytes_max,
  follow_state_valid,
  type FollowPatch,
  type FollowState,
} from '../shared/follow_state'
import { envelope_decode, envelope_encode, StorageError, type Disk } from './storage'

const file_name = 'follow.state'
export const follow_watchers_max = 64

function follow_epoch_random(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  const epoch = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  assert(follow_epoch_pattern.test(epoch), 'a generated follow epoch is sixteen hex digits')
  return epoch
}

type FollowSaved = {
  readonly state: FollowState
  readonly epoch: string | null
  readonly payload: Uint8Array
}

function state_read(disk: Disk): FollowSaved | null {
  assert(typeof disk.read === 'function', 'follow reads through the board disk')
  // A transient read failure must never become an empty file on the next edit.
  const bytes = disk.read(file_name)
  if (bytes === null || bytes.byteLength > follow_file_bytes_max) return null
  const decoded = envelope_decode(bytes, 'follow')
  if (!decoded.ok) return null
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload)
    const parsed = saved_names(place_retired_forget(JSON.parse(text)))
    const ok = follow_state_valid(parsed)
    assert(!ok || parsed.version >= 0, 'loaded follow state carries a version')
    if (!ok) return null
    const label = decoded.envelope.label
    const epoch = follow_epoch_pattern.test(label) ? label : null
    if (epoch === null && parsed.epoch === undefined &&
      bytes.byteLength > follow_state_bytes_max) return null
    return { state: parsed, epoch, payload: decoded.envelope.payload }
  } catch {
    return null
  }
}

// A place since retired, such as Packs, is forgotten alone: reads and drafts are kept.
function place_retired_forget(value: unknown): unknown {
  const at = (value as { place?: { place?: unknown } } | null)?.place
  if (typeof at?.place !== 'string' || follow_place_name_valid(at.place)) return value
  return { ...(value as object), place: { ...at, place: null } }
}

const saved_count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const saved_name = (value: string): string | null => {
  const clean = board_name_saved(value, 64)
  assert(clean === null || clean.length <= 64, 'a cleaned saved name is bounded')
  return clean !== null && member_label_valid(clean) ? clean : null
}

const saved_lanes = (value: unknown): unknown => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
  const lanes: Record<string, unknown> = Object.create(null)
  for (const [raw, mark] of Object.entries(value as Record<string, unknown>)) {
    const key = saved_name(raw)
    if (key === null) continue
    const previous = lanes[key]
    if (previous === undefined) lanes[key] = mark
    else if (!saved_count(previous)) continue
    else lanes[key] = saved_count(mark) ? Math.max(previous, mark) : mark
  }
  return { ...lanes }
}

const saved_reads = (value: unknown): unknown => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
  const reads: Record<string, unknown> = Object.create(null)
  for (const [board, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      reads[board] = entry
      continue
    }
    const record = entry as Record<string, unknown>
    reads[board] = 'lanes' in record ? { ...record, lanes: saved_lanes(record.lanes) } : entry
  }
  return { ...reads }
}

const saved_draft_seq = (entry: unknown): number | null => {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return null
  const seq = (entry as Record<string, unknown>).seq
  return saved_count(seq) ? seq : null
}

const saved_drafts = (value: unknown): unknown => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
  const drafts: Record<string, unknown> = Object.create(null)
  for (const [raw, entry] of Object.entries(value as Record<string, unknown>)) {
    const colon = raw.indexOf(':')
    const board = colon < 0 ? '' : raw.slice(0, colon)
    if (colon < 0 || !board_id_pattern.test(board)) {
      drafts[raw] = entry
      continue
    }
    const chat = saved_name(raw.slice(colon + 1))
    if (chat === null) continue
    const key = `${board}:${chat}`
    if (!(key in drafts)) {
      drafts[key] = entry
      continue
    }
    const previous = drafts[key]
    const previous_seq = saved_draft_seq(previous)
    const next_seq = saved_draft_seq(entry)
    if (previous_seq !== null && next_seq !== null) {
      drafts[key] = next_seq > previous_seq ? entry : previous
    } else if (previous_seq !== null) drafts[key] = entry
  }
  return { ...drafts }
}

const saved_place = (value: unknown): unknown => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
  const place = value as Record<string, unknown>
  const lane = typeof place.lane === 'string' ? saved_name(place.lane) : place.lane
  return { ...place, lane }
}

const saved_names = (value: unknown): unknown => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
  const state = value as Record<string, unknown>
  return {
    ...state,
    place: saved_place(state.place),
    reads: saved_reads(state.reads),
    drafts: saved_drafts(state.drafts),
  }
}

export class FollowStore {
  private state: FollowState | null = null
  private served_epoch: string | null = null
  private epoch_label_saved = false
  private saved_payload: Uint8Array | null = null
  private readonly watchers = new Set<() => void>()

  constructor(
    private readonly disk: Disk,
    private readonly epoch_create: () => string = follow_epoch_random,
  ) {
    assert(typeof disk.read === 'function', 'follow store has a disk')
    assert(typeof disk.write_atomic === 'function', 'follow store can write atomically')
  }

  private save(state: FollowState): FollowState {
    assert(follow_state_valid(state), 'only valid follow state reaches disk')
    const stamped =
      state.epoch === undefined && this.state?.version === 0
        ? { ...state, epoch: this.epoch_create() }
        : state
    assert(follow_state_valid(stamped), 'stamped follow state is valid')
    const payload = new TextEncoder().encode(JSON.stringify(stamped))
    const kept_epoch =
      stamped.epoch === undefined ? (this.served_epoch ?? this.epoch_create()) : null
    const bytes = envelope_encode({ kind: 'follow', label: kept_epoch ?? '-', payload })
    if (bytes.byteLength > follow_file_bytes_max) throw new StorageError('Follow file full.')
    assert(this.state === null || stamped.version > this.state.version, 'a save advances the clock')
    assert(bytes.byteLength > payload.byteLength, 'the saved state includes its envelope')
    try {
      this.disk.write_atomic(file_name, bytes)
    } catch (error) {
      // A rename might already have succeeded. Consult the file before any further edit.
      this.state = null
      throw error
    }
    if (kept_epoch !== null) {
      this.served_epoch = kept_epoch
      this.epoch_label_saved = true
    }
    this.state = stamped
    return stamped
  }

  read(): FollowState {
    if (this.state === null) {
      const saved = state_read(this.disk)
      if (saved !== null) {
        this.saved_payload = saved.payload
        this.epoch_label_saved = saved.epoch !== null
        if (saved.epoch !== null) this.served_epoch ??= saved.epoch
        this.state = saved.state
      } else {
        this.state = follow_empty()
      }
    }
    assert(follow_state_valid(this.state), 'follow state in memory is valid')
    assert(this.watchers.size <= follow_watchers_max, 'watchers remain bounded')
    return this.state
  }

  served(state: FollowState = this.read()): FollowState {
    assert(follow_state_valid(state), 'only valid follow state is served')
    if (state.version === 0 || state.epoch !== undefined) return state
    const epoch = (this.served_epoch ??= this.epoch_create())
    assert(follow_epoch_pattern.test(epoch), 'a served legacy epoch is valid')
    if (!this.epoch_label_saved && this.saved_payload !== null) {
      const kept = envelope_encode({
        kind: 'follow', label: epoch, payload: this.saved_payload,
      })
      if (kept.byteLength <= follow_file_bytes_max) {
        try {
          this.disk.write_atomic(file_name, kept)
          this.epoch_label_saved = true
        } catch {
          return { ...state, epoch }
        }
      }
    }
    return { ...state, epoch }
  }

  apply(patch: FollowPatch): { readonly state: FollowState; readonly changed: boolean } {
    assert(follow_patch_valid(patch), 'follow store applies only valid patches')
    const current = this.read()
    const next = follow_apply(current, patch)
    if (!next.changed) return next
    const saved = this.save(next.state)
    this.notify()
    assert(this.state === saved, 'readers see the saved version')
    return { state: saved, changed: true }
  }

  prune(board: string): void {
    assert(board_id_pattern.test(board), 'pruning names a board id')
    const next = follow_prune(this.read(), board)
    if (!next.changed) return
    this.save(next.state)
    this.notify()
    assert(!(board in next.state.reads), 'pruned board has no lingering reads')
  }

  // Subscribe to the next state change. Returns null when the watcher cap is reached so the
  // caller answers right away instead of holding unbounded connections.
  watch(listener: () => void): (() => void) | null {
    assert(typeof listener === 'function', 'watcher is a callback')
    if (this.watchers.size >= follow_watchers_max) return null
    this.watchers.add(listener)
    assert(this.watchers.size <= follow_watchers_max, 'watcher set stays within bound')
    return () => {
      this.watchers.delete(listener)
    }
  }

  private notify(): void {
    const waiting = [...this.watchers]
    this.watchers.clear()
    assert(this.watchers.size === 0, 'watchers are released before callbacks run')
    assert(waiting.length <= follow_watchers_max, 'notified watchers were bounded')
    for (const wake of waiting) wake()
  }
}
