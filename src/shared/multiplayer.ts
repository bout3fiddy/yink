import { path_pdf } from './artifact'
import { assert } from './assert'
import { script_key } from './board_script'
import { board_id_pattern, board_name_clean, board_page_parse } from './board_session'
import { path_canvas_video } from './canvas_video'
import { path_sync } from './constants'
import { path_picture } from './board_picture'
import { whiteboard_path } from './whiteboard'
import { scene_minted_pattern } from './native_scene'

export const path_multiplayer = '/api/multiplayer'
export const guest_cookie_secure = '__Host-tldraw-sync-guest'
export const guest_cookie_plain = 'tldraw-sync-guest'
export const guest_header = 'x-board-guest'
export const guest_meta_key = 'guest'

export const person_name_length_max = 24
export const invite_ttl_ms = 10 * 60_000
export const guest_ttl_ms = 4 * 60 * 60_000
export const guest_shapes_max = 500
export const guest_shape_units_max = 100_000
export const guest_chat_messages_max = 200
export const guest_drafts_max = 24
export const guest_draft_shapes_max = 64
export const guest_message_length_max = 4000
export const guest_shape_id_pattern = /^shape:(?!(?:new|edit)-)[A-Za-z0-9_-]{1,128}$/

const reserved_names = new Set([
  'owner',
  'host',
  'you',
  'agent',
  'system',
  'admin',
  'everyone',
  'all',
])

const invisible_name_key_pattern =
  /[\s\p{M}\p{Default_Ignorable_Code_Point}\p{Cf}\u2800\u303f\ufffc\u{13441}\u{13442}\u{1d159}]/gu

const separating_name_key_pattern =
  /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800\u303f\ufffc\u{13441}\u{13442}\u{1d159}]/gu

export const folded_name_key = (value: string): string =>
  value.replace(separating_name_key_pattern, '').normalize('NFC').toLowerCase()
    .replace(invisible_name_key_pattern, '')

export const visible_flag_pattern = new RegExp(
  '(?:\\u{1f3f4}\\u{e0067}\\u{e0062}\\u{e0065}\\u{e006e}\\u{e0067}\\u{e007f}' +
    '|\\u{1f3f4}\\u{e0067}\\u{e0062}\\u{e0073}\\u{e0063}\\u{e0074}\\u{e007f}' +
    '|\\u{1f3f4}\\u{e0067}\\u{e0062}\\u{e0077}\\u{e006c}\\u{e0073}\\u{e007f})',
  'gu',
)

export const unplain_pattern =
  /[\0-\x08\x0b-\x1f\x7f-\x9f\p{Bidi_Control}\u{e0000}-\u{e007f}\p{Cs}]/u

const unplain_global = new RegExp(unplain_pattern.source, 'gu')

export const plain_json_clean = (value: unknown): unknown => {
  const links: [unknown, unknown][] = []
  const open = (item: unknown): unknown => {
    if (typeof item === 'string') return item.replace(unplain_global, '')
    if (item === null || typeof item !== 'object') return item
    const copy: unknown = Array.isArray(item) ? [] : {}
    links.push([item, copy])
    return copy
  }
  const root = open(value)
  assert(Array.isArray(root) === Array.isArray(value), 'cleaning keeps the container kind')
  for (const [from, to] of links) {
    if (Array.isArray(from)) {
      for (const item of from) (to as unknown[]).push(open(item))
      continue
    }
    for (const [key, item] of Object.entries(from as Record<string, unknown>)) {
      Object.defineProperty(to as object, key.replace(unplain_global, ''), {
        value: open(item), enumerable: true, writable: true, configurable: true,
      })
    }
  }
  assert(links.length > 0 || typeof value !== 'object' || value === null, 'links hold objects')
  return root
}

export type GuestStamp = { readonly id: string; readonly name: string }

export type GuestListed = {
  readonly id: string
  readonly name: string
  readonly admitted_ms: number
  readonly expires_ms: number
}

export type KnockListed = {
  readonly id: string
  readonly name: string
  readonly knocked_ms: number
}

export type PeopleMessage = {
  readonly id: string
  readonly author_kind: 'owner' | 'guest'
  readonly author_id: string | null
  readonly author_name: string
  readonly text: string
  readonly created_at_ms: number
}

export type GuestDraftView = {
  readonly id: string
  readonly guest_id: string
  readonly guest_name: string
  readonly agent: string | null
  readonly target?: string | null
  readonly text: string
  readonly shape_ids: readonly string[]
  readonly shape_count: number
  readonly extracted_texts: readonly string[]
  readonly bundle_hash: string
  readonly created_at_ms: number
  readonly state: 'pending' | 'accepted' | 'dismissed'
  readonly request_id?: string | null
}

export function person_name_clean(value: unknown): string | null {
  assert(person_name_length_max > 0, 'a person name has a positive cap')
  if (typeof value !== 'string' || unplain_pattern.test(value)) return null
  const cleaned = board_name_clean(value, person_name_length_max)
  assert(cleaned === null || cleaned.length <= person_name_length_max, 'cleaned name is bounded')
  return cleaned
}

export function guest_name_clean(
  value: unknown,
  agent_names: readonly string[] = [],
  owner_name: string | null = null,
): string | null {
  assert(Array.isArray(agent_names), 'agent names come as a list')
  const cleaned = person_name_clean(value)
  if (cleaned === null) return null

  const folded = folded_name_key(cleaned)
  if (reserved_names.has(folded)) return null
  if (owner_name !== null && folded === folded_name_key(owner_name)) return null
  if (agent_names.some((name) => folded === folded_name_key(name))) return null

  assert(cleaned.length >= 1 && cleaned.length <= person_name_length_max, 'guest name is valid')
  return cleaned
}

function guest_stamp_read(record: unknown): GuestStamp | null {
  assert(guest_meta_key.length > 0, 'the guest provenance key is named')
  if (record === null || typeof record !== 'object') return null
  const meta = (record as { meta?: unknown }).meta
  if (meta === null || typeof meta !== 'object') return null
  const stamp = (meta as Record<string, unknown>)[guest_meta_key]
  if (stamp === null || typeof stamp !== 'object') return null
  const { id, name } = stamp as { id?: unknown; name?: unknown }
  if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id)) return null
  if (typeof name !== 'string' || name.length === 0 || name.length > person_name_length_max) {
    return null
  }
  assert(id.length === 16, 'a guest id is 64 bits of hex')
  return { id, name }
}

export function shape_guest_stamp(record: unknown): GuestStamp | null {
  assert(guest_meta_key.length > 0, 'the guest provenance key is named')
  if (record === null || typeof record !== 'object') return null
  const record_id = (record as { id?: unknown }).id
  if (typeof record_id === 'string' && scene_minted_pattern.test(record_id)) return null
  return guest_stamp_read(record)
}

export function shape_guest_planted(record: unknown): boolean {
  assert(guest_meta_key.length > 0, 'the guest provenance key is named')
  if (record === null || typeof record !== 'object') return false
  const record_id = (record as { id?: unknown }).id
  if (typeof record_id !== 'string' || !scene_minted_pattern.test(record_id)) return false
  assert(record_id.length > 0, 'a minted record is named')
  return guest_stamp_read(record) !== null
}

export function shape_guest_stripped<
  T extends { readonly id?: unknown; readonly typeName?: unknown; readonly meta?: unknown },
>(record: T): T {
  assert(record !== null && typeof record === 'object', 'a record to clean is an object')
  assert(guest_meta_key.length > 0, 'the guest provenance key is named')
  if (record.typeName !== 'shape') return record
  const meta = record.meta
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return record
  if (!(guest_meta_key in meta)) return record
  const next: Record<string, unknown> = { ...(meta as Record<string, unknown>) }
  delete next[guest_meta_key]
  return { ...record, meta: next } as T
}

export function shape_is_guest(record: unknown): boolean {
  assert(guest_meta_key === 'guest', 'guest provenance uses one key')
  const stamp = shape_guest_stamp(record)
  assert(stamp === null || stamp.id.length === 16, 'a stamped guest has an id')
  return stamp !== null
}

export function shape_shows_media(record: unknown): boolean {
  if (shape_is_guest(record)) return false
  const meta = record !== null && typeof record === 'object'
    ? (record as { readonly meta?: unknown }).meta
    : undefined
  if (typeof meta !== 'object' || meta === null) return true
  const stamp = (meta as Record<string, unknown>)[guest_meta_key]
  if (stamp === null || typeof stamp !== 'object' || Array.isArray(stamp)) return true
  const { id, name } = stamp as { id?: unknown; name?: unknown }
  const valid = typeof id === 'string' && /^[0-9a-f]{16}$/.test(id) &&
    typeof name === 'string' && name.length > 0 && name.length <= person_name_length_max
  return !valid
}

export function guest_shape_meta({ id, name }: GuestStamp) {
  return { [guest_meta_key]: { id, name } }
}

export function shape_as_guest<T extends { readonly meta?: Record<string, unknown> }>(
  record: T,
  guest: GuestStamp,
): T {
  assert(/^[0-9a-f]{16}$/.test(guest.id), 'guest stamp carries a valid id')
  assert(guest.name.length > 0 && guest.name.length <= person_name_length_max, 'guest has a name')
  const prior = record.meta && typeof record.meta === 'object' ? record.meta : {}
  const meta: Record<string, unknown> = { ...prior, ...guest_shape_meta(guest) }
  delete meta[script_key]
  delete meta.sketch
  return { ...record, meta }
}

export function shape_too_far(props: unknown): boolean {
  assert(guest_shape_units_max > 0, 'a shape of a guest has a size')
  const left: unknown[] = [props]
  while (left.length > 0) {
    const value = left.pop()
    if (typeof value === 'number' && !(Math.abs(value) <= guest_shape_units_max)) return true
    if (value !== null && typeof value === 'object') {
      for (const part of Object.values(value)) left.push(part)
    }
  }
  return false
}

const style_props = new Set([
  'color', 'labelColor', 'fill', 'dash', 'size', 'font', 'geo', 'align', 'verticalAlign',
  'textAlign', 'spline', 'arrowheadStart', 'arrowheadEnd', 'kind',
])

const index_key_pattern = new RegExp(
  '^(?:[B-Z0-9][0-9A-Za-z]|a[0-9A-Za-z]|b[0-9A-Za-z]{2}|c[0-9A-Za-z]{3})' +
    '(?:[0-9A-Za-z]{0,2}|[0-9A-Za-z]{2}V)$',
)

export function shape_texts_extract(record: unknown): string[] | null {
  assert(guest_draft_shapes_max > 0, 'attached shapes are bounded')
  if (record === null || typeof record !== 'object') return []

  const found: string[] = []
  const id = (record as { id?: unknown }).id
  if (typeof id === 'string' && id.trim() !== '') found.push(id.trim())
  const parent = (record as { parentId?: unknown }).parentId
  if (typeof parent === 'string' && parent.trim() !== '' && parent !== 'page:page') {
    found.push(parent.trim())
  }
  const index = (record as { index?: unknown }).index
  if (typeof index === 'string' && index.trim() !== '' && !index_key_pattern.test(index)) {
    found.push(index.trim())
  }

  const props = (record as { props?: Record<string, unknown> }).props
  if (props !== null && typeof props === 'object') {
    for (const [key, value] of Object.entries(props)) {
      if (style_props.has(key)) continue
      if (typeof value === 'string') {
        if (value.trim() !== '') found.push(value.trim())
        continue
      }
      if (key === 'richText') continue
      const nested = value_texts_collect(value)
      if (nested === null) return null
      for (const line of nested) found.push(line)
    }

    const aside: string[] = []
    const rich = rich_text_collect(props.richText, aside)
    if (rich === null) return null
    if (rich !== '') found.push(rich)
    for (const line of aside) found.push(line)
  }

  const meta = meta_texts_collect((record as { meta?: unknown }).meta)
  if (meta === null) return null
  for (const line of meta) found.push(line)

  assert(found.every((line) => line.length > 0), 'extracted text lines are non-empty')
  return found
}

const rich_text_nodes_max = 1 << 24

const rich_names = new Set([
  'type', 'attrs', 'marks', 'dir', 'auto', 'ltr', 'rtl', 'doc', 'paragraph', 'text', 'hardBreak',
  'bulletList', 'orderedList', 'listItem', 'heading', 'blockquote', 'codeBlock', 'bold', 'italic',
  'code', 'strike', 'underline', 'highlight', 'link',
])

function rich_text_collect(value: unknown, aside: string[]): string | null {
  assert(guest_message_length_max > 0, 'message size is bounded')
  const parts: string[] = []
  const stack: unknown[] = [value]

  for (let steps = 0; stack.length > 0; steps += 1) {
    if (steps === rich_text_nodes_max) return null
    const item = stack.pop()
    if (typeof item === 'string' && item.trim() !== '') aside.push(item.trim())
    const node = item as { type?: unknown; text?: unknown; content?: unknown } | null
    if (node === null || typeof node !== 'object') continue
    const words = node.type === 'text' && typeof node.text === 'string'
    if (words) parts.push(node.text as string)
    if (parts.length > 0 && node.type !== 'text') parts.push(' ')
    const { content, text, ...rest } = node as Record<string, unknown>
    const more = meta_texts_collect([rest, Array.isArray(content) ? null : content, words || text])
    if (more === null) return null
    for (const line of more) if (!rich_names.has(line)) aside.push(line)
    if (!Array.isArray(node.content)) continue
    for (let at = node.content.length - 1; at >= 0; at -= 1) stack.push(node.content[at])
  }

  const joined = parts.join('').replace(/\s+/gu, ' ').trim()
  assert(typeof joined === 'string', 'rich text flattens to plain text')
  return joined
}

function value_texts_collect(
  value: unknown,
  skip_root_key: string | null = null,
): string[] | null {
  assert(rich_text_nodes_max > 0, 'nested values are read in bounded steps')
  const found: string[] = []
  const stack: unknown[] = [value]

  for (let steps = 0; stack.length > 0; steps += 1) {
    if (steps === rich_text_nodes_max) return null
    const node = stack.pop()
    if (typeof node === 'string' && node.trim() !== '') found.push(node.trim())
    if (node === null || typeof node !== 'object') continue
    const entries = Object.entries(node).filter(
      ([key]) => node !== value || key !== skip_root_key,
    )
    for (const [key, child] of entries.reverse()) {
      stack.push(child)
      if (!Array.isArray(node)) stack.push(key)
    }
  }

  assert(found.every((line) => line.length > 0), 'nested value lines are non-empty')
  return found
}

function meta_texts_collect(value: unknown): string[] | null {
  return value_texts_collect(value, guest_meta_key)
}

const guest_take_actions = new Set(['take/piece', 'take/stop', 'take/view', 'take/now'])
const guest_mp_actions = new Set(['/me', '/chat', '/draft', '/draft/cancel'])

export function guest_route_allowed(method: string, url: URL, board_id: string): boolean {
  assert(board_id_pattern.test(board_id), 'a guest is bound to one valid board id')
  assert(url.pathname.startsWith('/'), 'a request path is absolute')

  const { pathname, searchParams } = url
  const session = searchParams.get('session')

  if (pathname === '/api/features' && method === 'GET') return true
  if (pathname === '/api/direct' || pathname === '/api/direct/more') return method === 'POST'

  if (pathname === `${path_multiplayer}/me` && method === 'GET') return true

  if (pathname.startsWith(`${path_multiplayer}/`)) {
    const sub = pathname.slice(path_multiplayer.length)
    if (sub === '/knock/poll') return method === 'POST'
    return guest_mp_actions.has(sub) && session === board_id
  }

  if (pathname === path_sync && method === 'GET') {
    return session === board_id && searchParams.get('role') === 'draw'
  }

  if (
    method === 'GET' &&
    (pathname === path_picture || pathname === path_canvas_video || pathname === path_pdf)
  ) {
    return session === board_id
  }

  if (pathname.startsWith(whiteboard_path)) {
    const action = pathname.slice(whiteboard_path.length)
    return guest_take_actions.has(action) && session === board_id
  }

  if (pathname.startsWith('/api/') || pathname.startsWith('/.')) return false

  if (method !== 'GET' && method !== 'HEAD') return false

  const parsed = board_page_parse(pathname)
  if (parsed !== null) return parsed.role === 'draw' && parsed.id === board_id

  return pathname !== '/index.html'
}
