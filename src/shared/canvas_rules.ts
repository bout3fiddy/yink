// The room supplies the records and files it holds at the time of a write. Only a new
// shape can be stamped. On an update or a delete the room can only keep or refuse it.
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
import { scene_placeholder_pattern } from './native_scene'
import { pages_max } from './page_name'
import {
  guest_shape_id_pattern,
  guest_shapes_max,
  shape_as_guest,
  shape_guest_stamp,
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

export function shape_has_script(record: Pick<CanvasRuleRecord, 'meta'>): boolean {
  const { meta } = record
  return typeof meta === 'object' && meta !== null && (script_key in meta || 'live' in meta)
}

export function guest_owns_shape(record: unknown, guest: GuestStamp): boolean {
  return shape_guest_stamp(record)?.id === guest.id
}

// An asset can be put back from its file alone. A shape needs both that file and the
// corresponding asset already on this board, of the right kind.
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

// An asset stays while a shape shows it or a retained revision can put that shape back.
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

function reserved(id: unknown): boolean {
  assert(typeof id === 'string' || id === undefined || id === null, 'a record id is a string')
  assert(scene_placeholder_pattern instanceof RegExp, 'placeholder ids have a pattern')
  return typeof id === 'string' && scene_placeholder_pattern.test(id)
}

function canvas_records_full(context: RecordAuthContext): boolean {
  const count = context.canvas_records_count()
  assert(Number.isSafeInteger(count) && count >= 0, 'canvas records have a whole count')
  return count >= canvas_records_count_max
}

function pages_full(context: RecordAuthContext): boolean {
  const count = context.pages_count?.() ?? Math.max(0, context.canvas_records_count() - 1)
  assert(Number.isSafeInteger(count) && count >= 0, 'canvas pages have a whole count')
  return count >= pages_max
}

function guest_parent_problem(
  next: CanvasRuleRecord,
  guest: GuestStamp,
  context: RecordAuthContext,
): boolean {
  const parent = typeof next.parentId === 'string' ? next.parentId : undefined
  const held = parent === undefined ? undefined : context.record_get(parent)
  if (held === undefined || held.typeName === 'page') return false
  return held.typeName !== 'shape' || !guest_owns_shape(held, guest)
}

function shape_content_problem(next: CanvasRuleRecord, context: RecordAuthContext): boolean {
  assert(next.typeName === 'shape', 'only a shape shows pictures or ink')
  const kept = (hash: string) => picture_kept(hash, context)
  const shown = (hash: string) => video_shown(hash, context) !== null
  const picture = picture_shape_problem(next, kept, false, shown)
  const ink = record_ink_problem(next)
  assert(picture === null || picture.length > 0, 'a picture problem says why')
  assert(ink === null || ink.length > 0, 'an ink problem says why')
  return picture !== null || ink !== null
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
    case 'page':
      if (guest !== null || (prev === null && pages_full(context))) return refused
      return { kind: 'kept', record }
    case 'asset':
      if (guest !== null || (next !== null && !asset_own(next, context.session, context))) {
        return refused
      }
      return { kind: 'kept', record }
    case 'binding':
      if (guest !== null) {
        if (prev !== null) {
          if (typeof prev.fromId !== 'string') return refused
          if (!guest_owns_shape(context.record_get(prev.fromId), guest)) return refused
        }
        if (typeof record.fromId !== 'string') return refused
        if (!guest_owns_shape(context.record_get(record.fromId), guest)) return refused
        if (prev === null && (canvas_records_full(context) || reserved(record.id))) return refused
      }
      return { kind: 'kept', record }
    case 'shape':
      break
    default:
      // A drawing holds no user records or other unknown kinds.
      return refused
  }

  // Only the stamp already on the board can confer ownership of a mark.
  if (guest !== null && prev !== null && !guest_owns_shape(prev, guest)) return refused
  if (next === null) return { kind: 'kept', record }

  if (guest !== null) {
    if (shape_has_script(next)) return refused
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
    if (guest_parent_problem(next, guest, context)) return refused
  }

  if (shape_content_problem(next, context)) return refused
  if (guest === null || prev !== null) return { kind: 'kept', record: next }

  const stamped = shape_as_guest(next, guest)
  const stamp = shape_guest_stamp(stamped)
  assert(stamped.meta !== next.meta, 'stamping leaves the offered metadata untouched')
  assert(stamp?.id === guest.id, 'guest shape carries the server stamp')
  assert(stamp.name === guest.name, 'the room supplies the guest name')
  assert(!('sketch' in (stamped.meta ?? {})), 'guest ink carries no sketch')
  return { kind: 'stamped', record: stamped }
}
