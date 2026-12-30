import { record_ink_problem, segment_points_count } from '../shared/ink_points'
import { createTLSchema, type TLRecord } from '@tldraw/tlschema'
import { assert } from '../shared/assert'
import { error_reason } from '../shared/error_reason'
import { cleaned_page_id, type CanvasRecord } from '../shared/canvas_types'
import { canvas_records_count_max, ink_points_count_max } from '../shared/constants'
import type { Problem } from '../shared/json_reader'
import { unplain_pattern } from '../shared/multiplayer'
import '../shared/card_geo'

type Json = Record<string, unknown>

const schema = createTLSchema()
const index_digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

export const canvas_shape_types = [
  'text',
  'geo',
  'line',
  'draw',
  'highlight',
  'arrow',
  'group',
] as const

const plain_text_node_types = ['doc', 'paragraph', 'text']
const rich_text_nodes_count_max = 8192

const drawn_node_types = new Set([
  'doc', 'paragraph', 'text', 'heading', 'bulletList', 'orderedList', 'listItem',
  'taskList', 'taskItem', 'hardBreak',
])
const drawn_mark_types = new Set([
  'bold', 'italic', 'strike', 'code', 'underline', 'link', 'highlight',
])
const drawn_nodes_count_max = 1024 * 1024

export function index_key(index: number): string {
  const base = index_digits.length
  assert(Number.isInteger(index) && index >= 0, 'an index is a whole number')
  assert(index < base * base, 'an index fits two digits')

  if (index < base) return `a${index_digits[index]}`

  return `b${index_digits[Math.floor(index / base)]}${index_digits[index % base]}`
}

export function index_key_within(index: string, place: number): string {
  const base = index_digits.length
  assert(index.length >= 2, 'an index key has a head and a digit')
  assert(Number.isInteger(place) && place >= 0 && place < base * base, 'a place fits two digits')
  const key = `${index}${index_digits[Math.floor(place / base)]}${index_digits[place % base]}V`
  assert(key.length === index.length + 3, 'a key within adds two digits and a closing letter')
  return key
}

export function record_valid(record: TLRecord, quiet = false): boolean {
  assert(record !== null && typeof record === 'object', 'a record to judge is an object')

  try {
    if (record.typeName === 'shape') schema.types.shape.validate(record)
    else if (record.typeName === 'binding') schema.types.binding.validate(record)
    else return false

    return meta_object_problem(record) === null &&
      record_ink_problem(record) === null &&
      record_rich_text_problem(record) === null &&
      proto_key_problem(record) === null
  } catch (error) {
    if (!quiet) console.error(error)

    return false
  }
}

export function record_schema_problem(record: TLRecord, before?: TLRecord): string | null {
  assert(record !== null && typeof record === 'object', 'a record to judge is an object')
  assert(!before || before.id === record.id, 'a previous version has the same id')

  try {
    if (!Object.hasOwn(schema.types, record.typeName)) {
      return `Missing definition for record type ${record.typeName}`
    }
    const meta_problem = meta_object_problem(record)
    if (meta_problem !== null) return meta_problem

    const type: { validate(record: unknown, before?: TLRecord): unknown } =
      schema.types[record.typeName]
    type.validate(record, before)

    const ink = record_ink_problem(record)
    if (ink !== null) return ink

    const proto = proto_key_problem(record)
    if (proto !== null) return proto

    return record_rich_text_problem(record)
  } catch (error) {
    return error_reason(error)
  }
}

export function meta_object_problem(record: unknown): string | null {
  assert(record !== null && typeof record === 'object', 'a record to judge is an object')
  const meta = (record as { meta?: unknown }).meta
  if (meta === undefined) return null

  const object = typeof meta === 'object' && meta !== null && !Array.isArray(meta)
  const prototype = object ? (Object.getPrototypeOf(meta) as unknown) : undefined
  const plain = prototype === Object.prototype || prototype === null
  return object && plain ? null : 'Record metadata must be an object.'
}

export function meta_record_migrate(record: unknown): unknown {
  assert(record !== null && typeof record === 'object', 'a record to inspect is an object')
  if (meta_object_problem(record) === null) return record
  return { ...(record as Record<string, unknown>), meta: {} }
}

function proto_key_problem(value: unknown): string | null {
  assert(value !== undefined, 'a record was offered for inspection')
  const pending: unknown[] = [value]
  while (pending.length > 0) {
    const item = pending.pop()
    if (item === null || typeof item !== 'object') continue
    for (const key of Object.keys(item)) {
      if (key === '__proto__') return 'A record may not hold a __proto__ key.'
      pending.push((item as Record<string, unknown>)[key])
    }
  }
  return null
}

function record_rich_text_problem(record: TLRecord): string | null {
  if (record.typeName !== 'document' && record_unplain(record)) {
    return 'A record holds hidden marks.'
  }

  const props = (record as { props?: unknown }).props
  if (props === null || typeof props !== 'object') return null

  const rich = (props as Json).richText
  if (rich === undefined) return null

  return rich_text_drawable(rich) ? null : 'Rich text holds a node or mark tldraw cannot draw.'
}

function record_unplain(value: unknown): boolean {
  assert(value !== undefined, 'a record was offered for inspection')
  const pending: unknown[] = [value]

  while (pending.length > 0) {
    const item = pending.pop()

    if (typeof item === 'string') {
      if (unplain_pattern.test(item)) return true
      continue
    }

    if (item === null || typeof item !== 'object') continue
    for (const key of Object.keys(item)) {
      if (unplain_pattern.test(key)) return true
      pending.push((item as Json)[key])
    }
  }

  assert(pending.length === 0, 'the hidden-mark scan leaves no value unread')
  return false
}

function rich_text_drawable(value: unknown): boolean {
  const pending: Array<{ value: unknown; serialized: boolean }> = [
    { value, serialized: false },
  ]
  let visited_count = 0

  while (pending.length > 0) {
    const entry = pending.pop()!
    const node = entry.value as Json | null
    visited_count += 1

    if (visited_count > drawn_nodes_count_max) return false
    if (node === null || typeof node !== 'object' || Array.isArray(node)) return false

    const type = node.type
    if (typeof type !== 'string' || !drawn_node_types.has(type)) return false
    if (entry.serialized && type === 'doc') return false

    const marks = node.marks
    if (marks) {
      if (!Array.isArray(marks)) return false
      for (const mark of marks as unknown[]) {
        if (mark === null || typeof mark !== 'object' || Array.isArray(mark)) return false
        const mark_type = (mark as Json).type
        if (typeof mark_type !== 'string' || !drawn_mark_types.has(mark_type)) return false
        if (mark_type === 'link') {
          const attrs = (mark as Json).attrs
          const href = attrs !== null && typeof attrs === 'object'
            ? (attrs as Json).href
            : undefined
          if (href && typeof href !== 'string') return false
        }
      }
    }

    if (type === 'text') {
      if (typeof node.text !== 'string' || node.text === '') return false
      continue
    }

    const content = node.content
    if (!content) continue
    if (!Array.isArray(content)) return false
    const serialized = visited_count === 1 ||
      (entry.serialized && type !== 'hardBreak' && type !== 'doc')
    for (const child of content) pending.push({ value: child, serialized })
  }

  assert(visited_count <= drawn_nodes_count_max, 'the walk is bounded')
  assert(visited_count > 0, 'the walk began at the root')
  return true
}

export function canvas_records_problem(records: readonly CanvasRecord[]): Problem | null {
  if (records.length > canvas_records_count_max) {
    const message = `A canvas holds at most ${canvas_records_count_max} records.`
    return { path: 'records', message }
  }

  const shapes = new Map<string, Json>()
  const ids = new Set<string>()

  for (const [index, record] of records.entries()) {
    const problem = record_problem(record as unknown as Json, ids)

    if (problem !== null) return { path: `records[${index}]`, message: problem }

    ids.add(record.id)

    if (record.typeName === 'shape') shapes.set(record.id, record as unknown as Json)
  }

  assert(ids.size === records.length, 'every record has an id of its own')
  const structure = structure_problem(records as unknown as readonly Json[], shapes)
  assert(shapes.size <= records.length, 'shapes are some of the records')
  assert(structure === null || structure.message.endsWith('.'), 'a problem is a sentence')
  return structure
}

function record_problem(record: Json | null, ids: ReadonlySet<string>): string | null {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    return 'Expected a record.'
  }

  if (typeof record.id !== 'string' || ids.has(record.id)) return 'Record ids must be unique.'

  assert(!ids.has(record.id), 'a checked record has an id of its own')

  if (!record_valid(record as unknown as TLRecord, true)) return 'Not a valid tldraw record.'

  if (record.typeName === 'binding') return record.type === 'arrow' ? null : 'Not an arrow binding.'

  if (!canvas_shape_types.some((type) => type === record.type)) {
    return 'A canvas holds only text, shapes, lines, strokes, arrows and groups.'
  }

  const props = record.props as Json

  if (props.url !== undefined && props.url !== '') return 'A canvas holds no links.'

  if (props.richText !== undefined && !rich_text_plain(props.richText)) {
    return 'A canvas holds plain text only.'
  }

  assert(record.typeName === 'shape', 'a checked record is a shape or a binding')
  return null
}

function rich_text_plain(value: unknown): boolean {
  const pending: unknown[] = [value]
  let visited_count = 0

  while (pending.length > 0) {
    const node = pending.pop() as Json | null
    visited_count += 1

    if (visited_count > rich_text_nodes_count_max) return false

    if (node === null || typeof node !== 'object' || Array.isArray(node)) return false

    if (!plain_text_node_types.includes(node.type as string)) return false

    const marks = (node.marks ?? []) as unknown

    if (!Array.isArray(marks) || !marks.every((mark) => (mark as Json | null)?.type === 'bold')) {
      return false
    }

    if (node.attrs !== undefined && !attrs_plain(node.attrs)) return false

    if (node.content === undefined) continue

    if (!Array.isArray(node.content)) return false

    for (const child of node.content as unknown[]) pending.push(child)
  }

  assert(visited_count <= rich_text_nodes_count_max, 'the walk is bounded')
  assert(visited_count > 0, 'the walk began at the root')
  return true
}

function attrs_plain(attrs: unknown): boolean {
  if (attrs === null || typeof attrs !== 'object' || Array.isArray(attrs)) return false

  const entries = Object.entries(attrs as Json)
  const plain = entries.every(
    ([key, value]) => key === 'dir' && (value === null || typeof value === 'string'),
  )
  assert(!plain || entries.length <= 1, 'plain attributes are a direction at most')
  return plain
}

function structure_problem(
  records: readonly Json[],
  shapes: ReadonlyMap<string, Json>,
): Problem | null {
  assert(shapes.size <= records.length, 'shapes are some of the records')
  let points_count = 0

  for (const [index, record] of records.entries()) {
    const path = `records[${index}]`

    if (record.typeName === 'binding') {
      const from = shapes.get(record.fromId as string)
      const to = shapes.get(record.toId as string)

      if (from?.type !== 'arrow' || to === undefined || to === from) {
        return { path, message: 'A binding joins an arrow to another shape of this canvas.' }
      }

      continue
    }

    const on_page = record.parentId === cleaned_page_id
    const parent = on_page ? null : shapes.get(record.parentId as string)

    if (parent !== null && parent?.type !== 'group') {
      return { path, message: 'A shape is on the page or in a group of this canvas.' }
    }

    points_count += shape_points_count(record)

    if (points_count > ink_points_count_max) {
      return { path, message: `A canvas keeps at most ${ink_points_count_max} pen samples.` }
    }
  }

  assert(points_count <= ink_points_count_max, 'pen samples are bounded')
  return null
}

export function shape_points_count(record: Json): number {
  assert(record !== null && typeof record === 'object', 'a record is an object')
  const segments = (record.props as Json | undefined)?.segments
  let count = 0

  if (!Array.isArray(segments)) return 0

  for (const segment of segments as Array<Json | null>) {
    count += segment_points_count(segment)
  }

  assert(Number.isSafeInteger(count) && count >= 0, 'a count is a whole number')
  return count
}
