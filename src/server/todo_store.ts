// One shared to-do store on the host: kept in memory and persisted atomically to a single
// bounded file (`todos.state`) on change, modeled on FollowStore. Loaded lazily on first use
// so startup does no extra I/O when `todos` is off, and a damaged file is kept for
// inspection instead of being replaced.

import { assert } from '../shared/assert'
import { board_id_pattern, board_name_saved } from '../shared/board_session'
import { unplain_pattern } from '../shared/multiplayer'
import {
  todo_epoch_pattern,
  todo_note_clean,
  todo_note_length_max,
  todo_title_clean,
  todo_title_length_max,
  todos_add,
  todos_board_mute,
  todos_delete,
  todos_empty,
  todos_keep,
  todos_prune_board,
  todos_prune_expired,
  todos_skip,
  todos_state_bytes_max,
  todos_state_valid,
  todos_suggest,
  todos_update,
  type TodoAddInput,
  type TodoItem,
  type TodoMutation,
  type TodoState,
  type TodoSuggestInput,
  type TodoUpdatePatch,
} from '../shared/todos'
import { envelope_decode, envelope_encode, StorageError, type Disk } from './storage'

const file_name = 'todos.state'
export const todos_watchers_max = 64

let lineage_saved = false

function todo_epoch_random(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  const epoch = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  assert(todo_epoch_pattern.test(epoch), 'a generated todo epoch is sixteen hex digits')
  return epoch
}

const title_stand_in = 'Untitled to-do'
const legacy_strip_pattern = /[\x80-\x9f\p{Bidi_Control}\u{e0000}-\u{e007f}\p{Cs}]/gu

function saved_title_repaired(plain: string): string {
  assert(typeof plain === 'string', 'a repaired todo title is a string')
  const cleaned = todo_title_clean(plain)
  assert(cleaned === null || todo_title_clean(cleaned) === cleaned, 'a repaired title is clean')
  return cleaned ?? title_stand_in
}

function saved_note_repaired(plain: string | null): string | null {
  assert(plain === null || typeof plain === 'string', 'a repaired todo note is a string or null')
  if (plain === null) return null
  const cleaned = todo_note_clean(plain)
  assert(cleaned === null || todo_note_clean(cleaned) === cleaned, 'a repaired note is clean')
  return cleaned
}

function state_repaired(value: unknown): TodoState | null {
  assert(value !== undefined, 'a parsed todo state is defined')
  if (todos_state_valid(value)) return value
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const state = value as Partial<TodoState>
  if (!Array.isArray(state.items)) return null
  const items: TodoItem[] = []
  for (const raw of state.items) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
    const item = raw as Partial<TodoItem>
    if (typeof item.title !== 'string' || item.title.length > todo_title_length_max) return null
    if (item.note !== null && typeof item.note !== 'string') return null
    if (typeof item.note === 'string' && item.note.length > todo_note_length_max) return null
    if (item.who !== null && typeof item.who !== 'string') return null
    const title_plain = item.title.replace(legacy_strip_pattern, '')
    const note_plain = item.note === null ? null : item.note.replace(legacy_strip_pattern, '')
    if (unplain_pattern.test(title_plain)) return null
    if (note_plain !== null && unplain_pattern.test(note_plain)) return null
    const who = item.who === null ? null : board_name_saved(item.who, 64)
    items.push({
      ...(item as TodoItem),
      title: saved_title_repaired(title_plain),
      note: saved_note_repaired(note_plain),
      who: who === null || who.length === 0 ? null : who,
    })
  }
  assert(items.length === state.items.length, 'repair keeps every saved item')
  const repaired = { ...(state as TodoState), items }
  return todos_state_valid(repaired) ? repaired : null
}

type StateRead = {
  readonly state: TodoState
  readonly recovered: boolean
  readonly present: boolean
}

function state_read(disk: Disk): StateRead {
  assert(typeof disk.read === 'function', 'todos reads through the board disk')
  // A transient read failure must never become an empty file on the next edit.
  const bytes = disk.read(file_name)
  if (bytes === null) return { state: todos_empty(), recovered: false, present: false }
  if (bytes.byteLength > todos_state_bytes_max) {
    return { state: todos_empty(), recovered: true, present: true }
  }
  const decoded = envelope_decode(bytes, 'todos')
  if (!decoded.ok) throw new StorageError(`Damaged ${file_name}: ${decoded.reason}.`)
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload))
  } catch {
    throw new StorageError(`${file_name} is not JSON.`)
  }
  const state = state_repaired(parsed)
  if (state === null) {
    throw new StorageError(`${file_name} holds what it may not.`)
  }
  return { state, recovered: false, present: true }
}

export class TodoStore {
  private state: TodoState | null = null
  private recovered = false
  private saved_once = false
  private readonly watchers = new Set<() => void>()

  constructor(
    private readonly disk: Disk,
    private readonly epoch_create: () => string = todo_epoch_random,
    private readonly board_present: (board: string) => boolean = () => true,
  ) {
    assert(typeof disk.read === 'function', 'todo store has a disk')
    assert(typeof disk.write_atomic === 'function', 'todo store can write atomically')
    assert(typeof board_present === 'function', 'todo store can check a board')
  }

  private removed_suggestion(state: TodoState, id: string): TodoMutation | null {
    assert(todos_state_valid(state), 'a late-action check reads valid state')
    const item = state.items.find((one) => one.id === id)
    if (
      item?.status !== 'suggested' ||
      item.board === null ||
      this.board_present(item.board)
    ) {
      return null
    }
    return { ok: false, code: 'not_found', message: 'That to-do is gone.' }
  }

  private load(): TodoState {
    assert(this.state === null, 'a load fills an unloaded store')
    const loaded = state_read(this.disk)
    this.recovered = loaded.recovered
    if (loaded.present) lineage_saved = true
    return loaded.state
  }

  private save(state: TodoState): TodoState {
    assert(todos_state_valid(state), 'only valid todo state reaches disk')
    const should_stamp =
      !this.saved_once && (this.recovered || lineage_saved) && state.epoch === undefined
    let stamped = should_stamp ? { ...state, epoch: this.epoch_create() } : state
    assert(todos_state_valid(stamped), 'stamped todo state is valid')
    assert(
      stamped.epoch === undefined || todo_epoch_pattern.test(stamped.epoch),
      'a saved epoch is sixteen hex digits',
    )
    let payload = new TextEncoder().encode(JSON.stringify(stamped))
    let bytes = envelope_encode({ kind: 'todos', label: '-', payload })
    if (bytes.byteLength > todos_state_bytes_max && should_stamp) {
      stamped = state
      payload = new TextEncoder().encode(JSON.stringify(stamped))
      bytes = envelope_encode({ kind: 'todos', label: '-', payload })
    }
    if (bytes.byteLength > todos_state_bytes_max) throw new StorageError('The todo file is full.')
    assert(this.state === null || stamped.version > this.state.version, 'a save advances the clock')
    assert(bytes.byteLength > payload.byteLength, 'the saved state includes its envelope')
    try {
      this.disk.write_atomic(file_name, bytes)
    } catch (error) {
      // A rename might already have succeeded. Consult the file before any further edit.
      this.state = null
      this.saved_once = false
      throw error
    }
    this.state = stamped
    this.recovered = false
    this.saved_once = true
    lineage_saved = true
    return stamped
  }

  read(now_ms: number): TodoState {
    if (this.state === null) this.state = this.load()
    const pruned = todos_prune_expired(this.state, now_ms)
    if (pruned.changed) {
      this.save(pruned.state)
    }
    assert(todos_state_valid(this.state), 'todo state in memory is valid')
    assert(this.watchers.size <= todos_watchers_max, 'watchers remain bounded')
    return this.state
  }

  private commit(result: TodoMutation): TodoMutation {
    assert(typeof result.ok === 'boolean', 'mutation reports ok flag')
    if (!result.ok || !result.changed) return result
    assert(todos_state_valid(result.state), 'committed todo state is valid')
    const saved = this.save(result.state)
    this.notify()
    return { ...result, state: saved }
  }

  add(input: TodoAddInput, now_ms: number): TodoMutation {
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'add timestamp is valid')
    assert(input.title.length > 0, 'add title is non-empty')
    return this.commit(todos_add(this.read(now_ms), input, now_ms))
  }

  suggest(input: TodoSuggestInput, now_ms: number): TodoMutation {
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'suggest timestamp is valid')
    assert(board_id_pattern.test(input.board), 'suggest names a board id')
    return this.commit(todos_suggest(this.read(now_ms), input, now_ms))
  }

  keep(id: string, now_ms: number): TodoMutation {
    assert(id.length > 0, 'keep names an item id')
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'keep timestamp is valid')
    const current = this.read(now_ms)
    const refused = this.removed_suggestion(current, id)
    if (refused !== null) return refused
    return this.commit(todos_keep(current, id, now_ms))
  }

  skip(id: string, now_ms: number): TodoMutation {
    assert(id.length > 0, 'skip names an item id')
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'skip timestamp is valid')
    const current = this.read(now_ms)
    const refused = this.removed_suggestion(current, id)
    if (refused !== null) return refused
    return this.commit(todos_skip(current, id, now_ms))
  }

  update(patch: TodoUpdatePatch, now_ms: number): TodoMutation {
    assert(patch.id.length > 0, 'update names an item id')
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'update timestamp is valid')
    const current = this.read(now_ms)
    const refused = this.removed_suggestion(current, patch.id)
    if (refused !== null) return refused
    return this.commit(todos_update(current, patch, now_ms))
  }

  delete(id: string, now_ms: number): TodoMutation {
    assert(id.length > 0, 'delete names an item id')
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'delete timestamp is valid')
    const current = this.read(now_ms)
    const refused = this.removed_suggestion(current, id)
    if (refused !== null) return refused
    return this.commit(todos_delete(current, id, now_ms))
  }

  mute_board(
    board: string,
    muted: boolean,
    now_ms: number,
  ): { readonly state: TodoState; readonly changed: boolean } {
    assert(board_id_pattern.test(board), 'mute names a board id')
    assert(typeof muted === 'boolean', 'mute is a boolean')
    const next = todos_board_mute(this.read(now_ms), board, muted, now_ms)
    if (!next.changed) return next
    const saved = this.save(next.state)
    this.notify()
    return { state: saved, changed: true }
  }

  prune_board(board: string): void {
    assert(board_id_pattern.test(board), 'pruning names a board id')
    const next = todos_prune_board(this.state ?? this.load(), board)
    if (!next.changed) return
    this.save(next.state)
    this.notify()
  }

  watch(listener: () => void): (() => void) | null {
    assert(typeof listener === 'function', 'watcher is a callback')
    if (this.watchers.size >= todos_watchers_max) return null
    this.watchers.add(listener)
    assert(this.watchers.size <= todos_watchers_max, 'watcher set stays within bound')
    return () => {
      this.watchers.delete(listener)
    }
  }

  private notify(): void {
    const waiting = [...this.watchers]
    this.watchers.clear()
    assert(this.watchers.size === 0, 'watchers are released before callbacks run')
    for (const wake of waiting) wake()
  }
}
