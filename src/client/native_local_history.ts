import {
  isEqual,
  squashRecordDiffs,
  type Editor,
  type RecordsDiff,
  type TLHistoryEntry,
  type TLRecord,
} from 'tldraw'
import { assert } from '../shared/assert'

export type Direction = 'undo' | 'redo'
type Diff = RecordsDiff<TLRecord>
type Stack = { head: TLHistoryEntry<TLRecord> | null; length: number; tail: Stack }

type Manager = {
  state: string
  stacks: { get(): { undos: Stack; redos: Stack } }
  pendingDiff: { isEmpty(): boolean; debug(): { diff: Diff } }
  undo(): unknown
  redo(): unknown
  getNumUndos(): number
  getNumRedos(): number
}

export const history_entries_max = 256

export type Replacements = WeakMap<Diff, ReadonlySet<string>>

export function history_manager(editor: Editor): Manager {
  const { history } = editor as unknown as { history: Manager }
  assert(typeof history.stacks.get === 'function', 'the pinned manager exposes its stacks')
  assert(typeof history.pendingDiff.debug === 'function', 'pending edits are inspectable')
  assert(typeof history.state === 'string', 'the pinned manager exposes its recording state')
  return history
}

export function open_ink(manager: Manager) {
  if (manager.pendingDiff.isEmpty()) return null

  const diff = manager.pendingDiff.debug().diff
  const records = Object.values(diff.added)
  const record = records[0]

  if (records.length !== 1 || record?.typeName !== 'shape' || record.type !== 'draw') return null

  if (!('isComplete' in record.props) || record.props.isComplete !== false) return null

  if (scene_changed({ ...diff, added: {} })) return null

  return { record, diff, at: manager.stacks.get().undos.length }
}

function scene_id(id: string): boolean {
  return /^(shape|binding|asset|page|document):/.test(id)
}

export function scene_changed(diff: Diff): boolean {
  for (const group of [diff.added, diff.updated, diff.removed]) {
    for (const id in group) {
      if (scene_id(id)) return true
    }
  }

  return false
}

export function scene_depth(manager: Manager, direction: Direction, floor: number): number | null {
  const { undos, redos } = manager.stacks.get()
  let stack = direction === 'undo' ? undos : redos

  if (direction === 'undo' && !manager.pendingDiff.isEmpty()) {
    if (scene_changed(manager.pendingDiff.debug().diff)) return undos.length + 1
  }

  for (let i = 0; i < history_entries_max && stack.head; i++, stack = stack.tail) {
    if (stack.length <= floor) return 0

    if (stack.head.type === 'diff' && scene_changed(stack.head.diff)) return stack.length
  }

  return stack.head ? null : 0
}

export function local_batch(
  manager: Manager,
  direction: Direction,
  floor: number,
  replacements: Replacements,
): Diff | null {
  const { undos, redos } = manager.stacks.get()
  let stack = direction === 'undo' ? undos : redos
  const diffs: Diff[] = []

  if (direction === 'undo' && !manager.pendingDiff.isEmpty()) {
    diffs.push(manager.pendingDiff.debug().diff)
  }

  for (let i = 0; i < history_entries_max; i++, stack = stack.tail) {
    if (!stack.head || (stack.head.type === 'stop' && diffs.length > 0)) {
      if (diffs.length === 1) return diffs[0]!

      const batch = squashRecordDiffs(direction === 'undo' ? diffs.reverse() : diffs)
      const stale = new Set(diffs.flatMap((diff) => [...(replacements.get(diff) ?? [])]))
      if (stale.size > 0) replacements.set(batch, stale)
      return batch
    }

    if (stack.head.type === 'diff') {
      if (stack.length <= floor && scene_changed(stack.head.diff)) return null

      diffs.push(stack.head.diff)
    }
  }

  return null
}

export function history_replaced(
  manager: Manager,
  ids: ReadonlySet<string>,
  replacements: Replacements,
): void {
  if (ids.size === 0) return
  const mark = (diff: Diff) => {
    const changed = [
      ...Object.values(diff.added),
      ...Object.values(diff.removed),
      ...Object.values(diff.updated).flat(),
    ].some((record) => ids.has(record.id))
    if (!changed) return
    const stale = new Set(replacements.get(diff))
    for (const id of ids) stale.add(id)
    replacements.set(diff, stale)
  }
  if (!manager.pendingDiff.isEmpty()) mark(manager.pendingDiff.debug().diff)
  const { undos, redos } = manager.stacks.get()
  for (const first of [undos, redos]) {
    let stack = first
    for (let i = 0; stack.head && i < history_entries_max; i++, stack = stack.tail) {
      if (stack.head.type === 'diff') mark(stack.head.diff)
    }
  }
}

export function batch_current(
  editor: Editor,
  diff: Diff,
  direction: Direction,
  replacements: Replacements,
): boolean {
  const undo = direction === 'undo'
  const present = undo ? diff.added : diff.removed
  const absent = undo ? diff.removed : diff.added
  const matches = (record: TLRecord) => {
    if (replacements.get(diff)?.has(record.id)) return false
    const current = editor.store.get(record.id)
    return current === record || isEqual(current, record)
  }

  for (const record of Object.values(present)) {
    if (scene_id(record.id) && !matches(record)) return false
  }

  for (const record of Object.values(absent)) {
    if (scene_id(record.id) && editor.store.has(record.id)) return false
  }

  for (const pair of Object.values(diff.updated)) {
    const expected = pair[undo ? 1 : 0]

    if (scene_id(expected.id) && !matches(expected)) return false
  }

  return true
}
