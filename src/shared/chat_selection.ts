import { assert } from './assert'
import { board_id_pattern } from './board_session'
import { document_hash_pattern } from './constants'
import { document_hash, type DocumentRecord } from './document_hash'
import { shape_is_guest } from './multiplayer'
import type { BoardEvent } from './whiteboard'

export const selection_count_max = 16
export const selection_bytes_max = 12 * 1024
const encoder = new TextEncoder()
export const selection_too_large = 'Selection exceeds 12 KiB. Attach fewer or smaller shapes.'
export type Selection = { session: string; ids: string[]; hash: string }
const id_valid = (id: unknown) => typeof id === 'string' && /^shape:[\w.-]{1,128}$/.test(id)

export function selection_valid(value: unknown): value is Selection {
  const s = value as Partial<Selection> | null
  return (
    !!s &&
    Object.keys(s).length === 3 &&
    typeof s.session === 'string' &&
    board_id_pattern.test(s.session) &&
    typeof s.hash === 'string' &&
    document_hash_pattern.test(s.hash) &&
    Array.isArray(s.ids) &&
    s.ids.length > 0 &&
    s.ids.length <= selection_count_max &&
    s.ids.every(id_valid) &&
    new Set(s.ids).size === s.ids.length
  )
}

export function selection_equal(a?: Selection, b?: Selection): boolean {
  if (!a || !b) return a === b

  return (
    a.session === b.session &&
    a.hash === b.hash &&
    a.ids.length === b.ids.length &&
    a.ids.every((id, i) => id === b.ids[i])
  )
}

export function selection_read(
  ids: readonly string[],
  read: (id: string) => DocumentRecord | void,
) {
  assert(ids.length > 0 && ids.length <= selection_count_max, 'only a bounded selection is read')
  const records: DocumentRecord[] = []
  let bytes = 2

  for (const id of ids) {
    const record = read(id)

    if (record?.typeName !== 'shape' || record.id !== id) return 'stale_selection'

    let json

    try {
      json = JSON.stringify(record)
    } catch (error) {
      if (error instanceof RangeError) return 'selection_too_large'

      throw error
    }

    if (json.length > selection_bytes_max) return 'selection_too_large'

    bytes += encoder.encode(json).length + Number(records.length > 0)

    if (bytes > selection_bytes_max) return 'selection_too_large'

    records.push(record)
  }

  assert(records.length === ids.length, 'selection reads are all or nothing')
  assert(bytes <= selection_bytes_max, 'the selected records fit their transport budget')
  return records
}

export function selection_delivery_valid(
  selection: Selection | undefined,
  shapes: unknown,
  include_sketch?: boolean,
  session?: string,
): boolean {
  if (selection === undefined) return shapes === undefined

  if (!selection_valid(selection) || include_sketch !== false) return false

  if (session !== undefined && selection.session !== session) return false

  if (!Array.isArray(shapes) || shapes.length !== selection.ids.length) return false

  let index = 0

  try {
    const records = selection_read(selection.ids, () => shapes[index++])
    assert(typeof records === 'string' || index === shapes.length, 'a selection is read whole')
    return typeof records !== 'string' && document_hash(records) === selection.hash
  } catch (error) {

    if (error instanceof RangeError) return false

    throw error
  }
}

export function event_kept(event: BoardEvent): BoardEvent {
  if (event.selection === undefined || event.approval !== undefined) return event
  const shapes = event.selected_shapes
  if (shapes === undefined) return event
  const kept = shapes.filter((shape) => !shape_is_guest(shape))
  if (kept.length === shapes.length) return event
  const { selection: _selection, selected_shapes: _selected_shapes, ...rest } = event
  if (kept.length === 0) return { ...rest, sketch_hash: document_hash([]) }
  const selection: Selection = {
    session: event.selection.session,
    ids: kept.map((shape) => shape.id),
    hash: document_hash(kept),
  }
  return { ...rest, sketch_hash: selection.hash, selection, selected_shapes: kept }
}
