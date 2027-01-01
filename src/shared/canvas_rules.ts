import { assert } from './assert'
import {
  picture_asset_id,
  picture_asset_proper,
  picture_hash_of,
  picture_shape_problem,
  type Picture,
} from './board_picture'
import { script_key } from './board_script'
import { canvas_video_asset_id, canvas_video_asset_proper } from './canvas_video'
import { video_hash_pattern, type VideoKept } from './chat_video'
import { canvas_records_count_max } from './constants'
import { record_ink_problem } from './ink_points'
import { scene_minted_pattern, scene_placeholder_pattern } from './native_scene'
import { pages_max } from './page_name'
import {
  guest_shape_id_pattern,
  guest_shapes_max,
  shape_as_guest,
  shape_guest_stamp,
  shape_guest_stripped,
  shape_too_far,
  unplain_pattern,
  type GuestStamp,
} from './multiplayer'

export type CanvasRuleRecord = {
  readonly id?: unknown
  readonly typeName?: unknown
  readonly type?: unknown
  readonly parentId?: unknown
  readonly props?: unknown
  readonly meta?: Record<string, unknown>
  readonly fromId?: unknown
  readonly toId?: unknown
}

export type CanvasMedia = {
  readonly picture: (hash: string) => Picture | null
  readonly video: (hash: string) => VideoKept | null
}

export type RecordKept = CanvasMedia & {
  readonly pictures_named: ReadonlySet<string>
  readonly videos_shown: ReadonlySet<string>
}

export type RecordAuthContext = CanvasMedia & {
  readonly session: string
  readonly record_get: (id: string) => CanvasRuleRecord | undefined
  readonly guest_shapes_count: () => number
  readonly canvas_records_count: () => number
  readonly pages_count?: () => number
  readonly binding_graph?: () => ReadonlyMap<string, readonly CanvasRuleRecord[]>
  readonly bindings_from?: (shape_id: string) => readonly CanvasRuleRecord[]
  readonly minted_guest_present?: () => boolean
}

export type RecordWrite<T extends CanvasRuleRecord = CanvasRuleRecord> = {
  readonly guest: GuestStamp | null
} & (
  | { readonly prev: null; readonly next: T }
  | { readonly prev: T; readonly next: T }
  | { readonly prev: T; readonly next: null }
)

export type RecordDecision<T extends CanvasRuleRecord = CanvasRuleRecord> =
  | { readonly kind: 'kept'; readonly record: T }
  | { readonly kind: 'stamped'; readonly record: T }
  | { readonly kind: 'refused' }

type Json = Record<string, unknown>

const drawn_node_types = new Set([
  'doc', 'paragraph', 'text', 'heading', 'bulletList', 'orderedList', 'listItem',
  'taskList', 'taskItem', 'hardBreak',
])
const drawn_mark_types = new Set([
  'bold', 'italic', 'strike', 'code', 'underline', 'link', 'highlight',
])
const drawn_nodes_count_max = 1024 * 1024

export function rich_text_problem(record: object): string | null {
  assert(record !== null && typeof record === 'object', 'a record to judge is an object')
  const props = (record as { readonly props?: unknown }).props
  if (props === null || typeof props !== 'object') return null

  const rich = (props as Json).richText
  if (rich === undefined) return null

  return rich_text_drawable(rich) ? null : 'Rich text holds a node or mark tldraw cannot draw.'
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

export function shape_has_script(record: Pick<CanvasRuleRecord, 'meta'>): boolean {
  const { meta } = record
  return typeof meta === 'object' && meta !== null && (script_key in meta || 'live' in meta)
}

const data_meta_keys = ['widget', 'bind', 'view_anchor', 'state_defaults', 'view'] as const

function shape_has_data(record: Pick<CanvasRuleRecord, 'meta'>): boolean {
  const { meta } = record
  return typeof meta === 'object' && meta !== null &&
    data_meta_keys.some((key) => key in meta)
}

export function guest_owns_shape(record: unknown, guest: GuestStamp): boolean {
  return shape_guest_stamp(record)?.id === guest.id
}

export function asset_own(record: CanvasRuleRecord, session: string, media: CanvasMedia): boolean {
  const hash = picture_hash_of(record.id)
  if (hash === null || record.typeName !== 'asset') return false

  if (record.type === 'video') {
    const video = media.video(hash)
    assert(video === null || video.sha256 === hash, 'the video lookup answers for this asset')
    return video !== null && canvas_video_asset_proper(record, session, video)
  }
  if (record.type !== 'image') return false
  const picture = media.picture(hash)
  assert(picture === null || picture.hash === hash, 'the picture lookup answers for this asset')
  return picture !== null && picture_asset_proper(record, session, picture)
}

export function picture_kept(hash: string, context: RecordAuthContext): boolean {
  const picture = context.picture(hash)
  if (picture === null) return false
  assert(picture.hash === hash, 'a picture answers to its own name')
  return picture_asset_proper(context.record_get(picture_asset_id(hash)), context.session, picture)
}

export function video_shown(hash: string, context: RecordAuthContext): VideoKept | null {
  const video = video_hash_pattern.test(hash) ? context.video(hash) : null
  if (video === null) return null
  assert(video.sha256 === hash, 'a video answers to its own name')
  const record = context.record_get(canvas_video_asset_id(hash))
  return canvas_video_asset_proper(record, context.session, video) ? video : null
}

export function record_stays(record: CanvasRuleRecord, session: string, kept: RecordKept): boolean {
  assert(session.length > 0, 'a canvas belongs to a board')
  assert(typeof record === 'object' && record !== null, 'a canvas holds records')
  if (record.typeName !== 'asset') return true

  const hash = picture_hash_of(record.id)
  const named = record.type === 'video' ? kept.videos_shown : kept.pictures_named
  return hash !== null && named.has(hash) && asset_own(record, session, kept)
}

const refused = { kind: 'refused' } as const

function holds_proto_key(value: unknown): boolean {
  assert(value !== undefined, 'a record was offered for inspection')
  const pending: unknown[] = [value]
  while (pending.length > 0) {
    const item = pending.pop()
    if (item === null || typeof item !== 'object') continue
    for (const key of Object.keys(item)) {
      if (key === '__proto__') return true
      pending.push((item as Record<string, unknown>)[key])
    }
  }
  assert(pending.length === 0, 'the key scan leaves no value unread')
  return false
}

function holds_unplain_mark(value: unknown): boolean {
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
      pending.push((item as Record<string, unknown>)[key])
    }
  }
  assert(pending.length === 0, 'the mark scan leaves no value unread')
  return false
}

function guest_binding_stays(
  record: CanvasRuleRecord,
  prev: CanvasRuleRecord | null,
  next: CanvasRuleRecord | null,
  guest: GuestStamp | null,
  context: RecordAuthContext,
): boolean {
  if (guest === null) return true
  if (prev !== null) {
    if (typeof prev.fromId !== 'string') return false
    if (!guest_owns_shape(context.record_get(prev.fromId), guest)) return false
  }
  if (typeof record.fromId !== 'string') return false
  if (!guest_owns_shape(context.record_get(record.fromId), guest)) return false
  if (next === null) return true
  if (prev === null && (canvas_records_full(context) || reserved(record.id))) return false
  if (typeof record.toId !== 'string') return false
  if (record.toId === record.fromId) return false
  return !binding_cycle(record, context)
}

function binding_cycle(record: CanvasRuleRecord, context: RecordAuthContext): boolean {
  assert(record.typeName === 'binding', 'only a binding joins shapes')
  const from = record.fromId
  const to = record.toId
  if (typeof from !== 'string' || typeof to !== 'string' || from === to) return true
  const graph = context.binding_graph?.()
  const bindings_from = context.bindings_from
  if (graph === undefined && bindings_from === undefined) return false
  const seen = new Set<string>()
  const pending = [to]
  let steps = 0

  while (pending.length > 0) {
    const id = pending.pop()!
    if (id === from) return true
    if (seen.has(id)) continue
    seen.add(id)
    steps += 1
    if (steps > canvas_records_count_max) return true
    const edges = graph === undefined ? bindings_from?.(id) : graph.get(id)
    for (const edge of edges ?? []) {
      if (edge.id === record.id) continue
      if (typeof edge.toId === 'string') pending.push(edge.toId)
    }
  }
  return false
}

function reserved(id: unknown): boolean {
  assert(typeof id === 'string' || id === undefined || id === null, 'a record id is a string')
  assert(scene_placeholder_pattern instanceof RegExp, 'placeholder ids have a pattern')
  return (
    typeof id === 'string' &&
    (scene_placeholder_pattern.test(id) || scene_minted_pattern.test(id))
  )
}

function canvas_records_full(context: RecordAuthContext): boolean {
  const count = context.canvas_records_count()
  assert(Number.isSafeInteger(count) && count >= 0, 'canvas records have a whole count')
  return count >= canvas_records_count_max
}

function pages_count(context: RecordAuthContext): number {
  const count = context.pages_count?.() ?? Math.max(0, context.canvas_records_count() - 1)
  assert(Number.isSafeInteger(count) && count >= 0, 'canvas pages have a whole count')
  return count
}

function guest_parent_problem(
  next: CanvasRuleRecord,
  guest: GuestStamp,
  context: RecordAuthContext,
): boolean {
  const visited = new Set<string>()
  if (typeof next.id === 'string') visited.add(next.id)
  let parent = typeof next.parentId === 'string' ? next.parentId : undefined

  while (parent !== undefined) {
    if (visited.has(parent)) return true
    visited.add(parent)
    const held = context.record_get(parent)
    if (held === undefined) return !parent.startsWith('page:')
    if (held.typeName === 'page') return false
    if (held.typeName !== 'shape' || !guest_owns_shape(held, guest)) return true
    parent = typeof held.parentId === 'string' ? held.parentId : undefined
  }
  return false
}

function shape_content_problem(next: CanvasRuleRecord, context: RecordAuthContext): boolean {
  assert(next.typeName === 'shape', 'only a shape shows pictures or ink')
  const kept = (hash: string) => picture_kept(hash, context)
  const shown = (hash: string) => video_shown(hash, context) !== null
  const picture = picture_shape_problem(next, kept, false, shown)
  const ink = record_ink_problem(next)
  const rich = rich_text_problem(next)
  assert(picture === null || picture.length > 0, 'a picture problem says why')
  assert(ink === null || ink.length > 0, 'an ink problem says why')
  assert(rich === null || rich.length > 0, 'a rich text problem says why')
  return picture !== null || ink !== null || rich !== null
}

export function record_authorize<T extends CanvasRuleRecord>(
  write: RecordWrite<T>,
  context: RecordAuthContext,
): RecordDecision<T> {
  const { guest, prev, next } = write
  const record = next ?? prev
  assert(record !== null, 'a write puts or removes a record')
  if (next !== null && (holds_proto_key(next) || (prev !== null && holds_proto_key(prev)))) {
    return refused
  }

  switch (record.typeName) {
    case 'document':
      return guest === null ? { kind: 'kept', record } : refused
    case 'page': {
      if (guest !== null) return refused
      const count = pages_count(context)
      if ((prev === null && count >= pages_max) || (next === null && count <= 1)) return refused
      return { kind: 'kept', record }
    }
    case 'asset':
      if (guest !== null || (next !== null && !asset_own(next, context.session, context))) {
        return refused
      }
      return { kind: 'kept', record }
    case 'binding':
      if (!guest_binding_stays(record, prev, next, guest, context)) return refused
      return { kind: 'kept', record }
    case 'shape':
      break
    default:
      return refused
  }

  if (guest !== null && prev !== null && !guest_owns_shape(prev, guest)) return refused
  if (next === null) return { kind: 'kept', record }

  if (guest !== null) {
    if (shape_has_script(next) || shape_has_data(next) || shape_too_far(next.props)) return refused
    if (prev === null) {
      if (typeof next.id !== 'string' || !guest_shape_id_pattern.test(next.id)) return refused
      if (canvas_records_full(context)) return refused
      const count = context.guest_shapes_count()
      assert(Number.isSafeInteger(count) && count >= 0, 'guest marks have a whole count')
      if (count >= guest_shapes_max) return refused
    } else {
      const stamp = shape_guest_stamp(next)
      if (stamp?.id !== guest.id || stamp.name !== guest.name) return refused
    }
    if (holds_unplain_mark(next) || guest_parent_problem(next, guest, context)) return refused
  }

  const offered = shape_guest_stamp(next)
  const held = prev === null ? null : shape_guest_stamp(prev)
  const kept_stamp = offered !== null && held !== null && prev !== null && prev.id === next.id &&
    held.id === offered.id && held.name === offered.name
  const strip = guest === null && offered !== null && !kept_stamp &&
    (prev !== null || context.minted_guest_present?.() === true)
  const cleaned = strip ? shape_guest_stripped(next) : next
  if (shape_content_problem(cleaned, context)) return refused
  if (guest === null || prev !== null) return { kind: 'kept', record: cleaned }

  const stamped = shape_as_guest(next, guest)
  const stamp = shape_guest_stamp(stamped)
  assert(stamped.meta !== next.meta, 'stamping leaves the offered metadata untouched')
  assert(stamp?.id === guest.id, 'guest shape carries the server stamp')
  assert(stamp.name === guest.name, 'the room supplies the guest name')
  assert(!('sketch' in (stamped.meta ?? {})), 'guest ink carries no sketch')
  return { kind: 'stamped', record: stamped }
}
