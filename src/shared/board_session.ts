// What a board session is to every part of the system: an opaque id, a plain-text name, and the
// page addresses that open it. A deep link names an identity, including the original board.
// The role homes `/` and `/draw` instead open the first remaining board in registry order.

import { assert } from './assert'
import { path_draw, type Role } from './constants'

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

// A deep link names the board and the role: `/s/<id>` presents it and `/s/<id>/draw` draws.
const path_session_pattern = /^\/s\/([^/]{1,64})(\/draw)?$/

// Control characters, line/paragraph breaks, bidi controls, and tags are refused in names,
// while ordinary emoji (including ZWJ sequences) remain allowed.
const unplain_name_pattern =
  /[\0-\x1f\x7f-\x9f\u2028\u2029\p{Bidi_Control}\u{e0000}-\u{e007f}]/u

// A name is plain text: one line, no control or bidi characters, spaces collapsed, within its
// limit. Null means the value cannot be a name; the caller refuses it rather than correct it.
export function board_name_clean(value: unknown, length_max: number): string | null {
  assert(length_max > 0, 'a name limit is positive')

  if (typeof value !== 'string' || value.length > length_max * 4) return null

  if (unplain_name_pattern.test(value)) return null

  const name = value.trim().replace(/\s+/g, ' ')

  if (name.length === 0 || name.length > length_max) return null

  assert(name === name.trim(), 'a clean name has no outer spaces')
  return name
}

export function board_stage_path(id: string): string {
  assert(board_id_pattern.test(id), 'a board id is well formed')
  return `/s/${id}`
}

export function board_draw_path(id: string): string {
  assert(board_id_pattern.test(id), 'a board id is well formed')
  return `/s/${id}/draw`
}

// Which board and role a page address names, or null when it names neither.
export function board_page_parse(pathname: string): { id: string | null; role: Role } | null {
  if (pathname === '/') return { id: null, role: 'stage' }

  if (pathname === path_draw) return { id: null, role: 'draw' }

  const match = path_session_pattern.exec(pathname)

  if (match === null) return null

  const id = match[1] ?? ''

  if (!board_id_pattern.test(id)) return null

  assert(id.length > 0, 'a parsed id is not empty')
  return { id, role: match[2] === undefined ? 'stage' : 'draw' }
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
  return session.name ?? board_unnamed
}
