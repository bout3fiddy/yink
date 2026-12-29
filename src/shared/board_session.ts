// What a board session is to every part of the system: an opaque id, a plain-text name, and the
// page addresses that open it. A deep link names an identity, including the original board.
// Home is at `/`. Old bookmarks with a trailing /draw still name the same place.

import { assert } from './assert'
import { path_draw } from './constants'

export const board_default_id = 'default'

// Ids are made by the board, never chosen by a caller. Old and new links use sixteen hex digits.
export const board_id_pattern = /^(default|[0-9a-f]{16})$/

// Who gave a board its name. A person's name always wins over an agent's title.
export const board_namers = ['person', 'agent'] as const
export type BoardNamer = (typeof board_namers)[number]

export type BoardSession = {
  readonly id: string
  readonly name: string | null
  readonly named_by: BoardNamer | null
  readonly created_at_ms: number
}

// A deep link names one board, on any screen.
const path_session_pattern = /^\/s\/([^/]{1,64})(\/draw)?$/

// Control characters, line/paragraph breaks, bidi controls, and tags are refused in names,
// while ordinary emoji (including ZWJ sequences) remain allowed.
const unplain_name_pattern =
  /[\0-\x1f\x7f-\x9f\u2028\u2029\p{Bidi_Control}\u{e0000}-\u{e007f}]/u
const invisible_name_pattern =
  /[\s\p{M}\p{Default_Ignorable_Code_Point}\p{Cf}\u2800\ufffc\u{13441}\u{13442}\u{1d159}]/gu

// Lone surrogates are half a sign: no file writes them as they are, so a name given now must
// hold none, while a name already stored keeps what it held.
const half_sign_name_pattern = /\p{Cs}/u
const refused_name_pattern = /[\p{Bidi_Control}\u{e0000}-\u{e007f}]/u
const unplain_name_strip = new RegExp(refused_name_pattern.source, 'gu')

export const text_shows_words = (text: string): boolean =>
  text.replace(invisible_name_pattern, '').length > 0

function name_plain(value: unknown, length_max: number): string | null {
  assert(length_max > 0, 'a name limit is positive')

  if (typeof value !== 'string' || value.length > length_max * 4) return null

  if (unplain_name_pattern.test(value)) return null

  const name = value.trim().replace(/\s+/g, ' ')

  assert(name === name.trim(), 'a clean name has no outer spaces')
  return name.length === 0 || name.length > length_max ? null : name
}

// A name is plain text: one line, no control or bidi characters, something visible, spaces
// collapsed, within its limit. Null means the value cannot be a name; the caller refuses it
// rather than correct it.
export function board_name_clean(value: unknown, length_max: number): string | null {
  const name = name_plain(value, length_max)

  if (name === null || !text_shows_words(name)) return null

  assert(name.length > 0 && name.length <= length_max, 'a clean name is bounded')
  return name
}

export function board_name_saved(value: unknown, length_max: number): string | null {
  assert(length_max > 0, 'a name limit is positive')
  if (typeof value !== 'string') return null
  const canonical =
    value.length <= length_max &&
    value === value.trim() &&
    value === value.replace(/\s+/g, ' ')
  if (!canonical) return null
  let saved = value
  let stripped = saved.replace(unplain_name_strip, '')
  while (stripped !== saved) {
    saved = stripped
    stripped = saved.replace(unplain_name_strip, '')
  }
  assert(!refused_name_pattern.test(saved), 'no refused sign survives cleaning')
  const clean = board_name_clean(saved, length_max)
  if (saved === value && clean !== value) return board_name_blank(value, length_max) ? '' : null
  return clean ?? (!unplain_name_pattern.test(saved) && !text_shows_words(saved) ? '' : null)
}

export function board_name_blank(value: unknown, length_max: number): boolean {
  assert(length_max > 0, 'a name limit is positive')
  return (
    typeof value === 'string' &&
    name_plain(value, length_max) === value &&
    board_name_clean(value, length_max) === null
  )
}

// A name somebody gives now, for a board, a project or an agent: a clean name holding no half a
// sign, or null when it cannot be a name.
export const board_name_given = (value: unknown, length_max: number): string | null => {
  if (typeof value === 'string' && half_sign_name_pattern.test(value)) return null
  return board_name_clean(value, length_max)
}

export function board_draw_path(id: string): string {
  assert(board_id_pattern.test(id), 'a board id is well formed')
  return `/s/${id}`
}

export function board_page_parse(pathname: string): { id: string | null; role: 'draw' } | null {
  if (pathname === path_draw || pathname === '/draw') return { id: null, role: 'draw' }

  const match = path_session_pattern.exec(pathname)

  if (match === null) return null

  const id = match[1] ?? ''

  if (!board_id_pattern.test(id)) return null

  assert(id.length > 0, 'a parsed id is not empty')
  return { id, role: 'draw' }
}

// The query that names a board on every API route.
export function board_query(id: string): string {
  assert(board_id_pattern.test(id), 'a board id is well formed')
  return `session=${id}`
}

// What a board nobody has named yet is called: the name its field offers.
export const board_unnamed = 'Scratch pad'

// How a board is labelled when nobody has named it yet.
export function board_label(session: BoardSession): string {
  assert(board_id_pattern.test(session.id), 'a board id is well formed')
  const name = session.name === null ? '' : session.name.replace(/\p{Cs}/gu, '')
  return name.length > 0 ? name : board_unnamed
}
