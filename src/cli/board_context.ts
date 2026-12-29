// What a board keeps for its agents, in a folder of its own the person can open, so that an
// agent joining it knows the board without digging through it. Each board has one folder:
//
//   ~/tldraw-sync/boards/Mechanics (acc4ecca1f00000c)/
//     AGENTS.md    its purpose, standing preferences, active decisions and open questions
//     CLAUDE.md    one line, @AGENTS.md, as Claude reads CLAUDE.md and every other agent AGENTS.md
//     brief.md     the board as it is now, written by the host from the board itself
//     pages/       one note per page, kept while the board is quiet
//     folders.txt  local paths agents have used for this board, one per line
//   ~/tldraw-sync/parts/   drawings worth drawing again, shared by every board
//
// All agents start here. Remembering a path neither changes that nor grants access to it.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import {
  data_bound_read,
  data_widget_read,
  state_defaults_read,
  view_anchor_read,
} from '../shared/data_feed'
import { shape_is_guest } from '../shared/multiplayer'
import { segment_points } from '../shared/ink_points'
import { area_text, regions_of, type Box, type MapItem, type Region } from './board_map'
import {
  board_read,
  board_write,
  folder_check,
  file_forced,
  file_text_read,
  folder_use,
  folder_use_outer,
  temps_swept,
  text_write,
} from './context_files'

export {
  board_write,
  context_home,
  file_forced,
  folder_forced,
  temporary_remove,
  text_write,
} from './context_files'

export const brief_chars_max = 8000
const page_words_max = 40
const word_chars_max = 140
const chat_lines_max = 12
const chat_line_chars_max = 300
const folder_name_chars_max = 60
const note_chars_max = 2000
// Read older and hand-written files generously. Only the automatic rewrite has a hard limit.
export const agents_chars_max = 8000
export const agents_target_chars = 1000
export const agents_rule = [
  `Keep AGENTS.md within ${agents_target_chars} characters. Keep only the board's purpose,`,
  'standing instructions and preferences, decisions still in force and open questions.',
  'Replace stale points and combine duplicates. Skip completed work, dates of past changes,',
  'commit IDs and test results.',
].join(' ')

// A name that is safe as one part of a path, and still reads as the name.
export function name_cleaned(name: string): string {
  // Cut by whole characters, and no half of a pair kept: the disk would spell it otherwise.
  const cleaned = name
    .replace(/[\p{Cs}\ufffd]/gu, '')
    .replace(/[/\\:\0]/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^\.+/u, '')
  const cut = Array.from(cleaned).slice(0, folder_name_chars_max).join('').trim()
  return cut === '' ? 'Untitled' : cut
}

export const folder_name = (name: string | null, session: string) =>
  `${name_cleaned(name ?? 'Untitled board')} (${session})`

function boards_plain(home: string): string | null {
  const boards = path.join(home, 'boards')
  const stat = fs.lstatSync(boards, { throwIfNoEntry: false })
  return stat !== undefined && stat.isDirectory() ? boards : null
}

function boards_ensure(home: string): string {
  const boards = path.join(home, 'boards')
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  try {
    fs.mkdirSync(boards, { mode: 0o700 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  return boards
}

// The board's folder, found by its id whatever it was called, and named as the board is now. Never
// a link: an agent can put one in its folder's place, and the host would write where it leads.
export function folder_find(home: string, session: string): string | null {
  const boards = boards_plain(home)
  return boards === null ? null : folder_find_in(home, boards, session)
}

function folder_find_in(home: string, boards: string, session: string): string | null {
  const suffix = ` (${session})`

  const entries = fs
    .readdirSync(boards, { withFileTypes: true })
    .filter((entry) => entry.name.endsWith(suffix))
  const directories = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)

  if (directories.length === 0) return null

  const pointer = pointer_read(home, session)
  if (pointer !== null) {
    const matched = directories.find(
      (name) => folder_identity(path.join(boards, name)) === pointer.identity,
    )
    if (matched !== undefined) return path.join(boards, matched)
    if (directories.includes(pointer.name)) return path.join(boards, pointer.name)
  }

  if (directories.length === 1) return path.join(boards, directories[0]!)

  const choices = directories.map((name) => ({ name, ...folder_score(path.join(boards, name)) }))
  choices.sort((a, b) =>
    (a.words === null ? 1 : 0) - (b.words === null ? 1 : 0) ||
    (b.words ?? 0) - (a.words ?? 0) ||
    b.markers - a.markers ||
    (a.birth < b.birth ? -1 : a.birth > b.birth ? 1 : 0) ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  )
  return path.join(boards, choices[0]!.name)
}

const board_markers = ['AGENTS.md', 'CLAUDE.md', 'folders.txt', 'brief.md', 'pages']

type FolderScore = { words: number | null; markers: number; birth: number }

function folder_score(folder: string): FolderScore {
  let words: number | null = null
  let markers = 0
  for (const name of board_markers) {
    try {
      const stat = fs.lstatSync(path.join(folder, name))
      const plain = name === 'pages'
        ? stat.isDirectory()
        : stat.isFile() && stat.nlink === 1
      if (!plain) continue
      markers += 1
      if (name === 'AGENTS.md' && Number.isFinite(stat.mtimeMs)) words = stat.mtimeMs
    } catch {}
  }
  let birth = Number.MAX_SAFE_INTEGER
  try {
    const stat = fs.lstatSync(folder)
    if (stat.isDirectory() && Number.isFinite(stat.birthtimeMs)) birth = stat.birthtimeMs
  } catch {}
  return { words, markers, birth }
}

function folder_identity(folder: string): string | null {
  try {
    const stat = fs.lstatSync(folder)
    if (!stat.isDirectory()) return null
    return `${stat.dev}:${stat.ino}`
  } catch {
    return null
  }
}

type FolderPointer = { identity: string; name: string }

function pointer_file(home: string, session: string): string {
  const key = createHash('sha256').update(session).digest('hex')
  return path.join(home, '.board-folders', key)
}

function pointer_read(home: string, session: string): FolderPointer | null {
  const text = text_read(pointer_file(home, session), 1024)
  if (text === null) return null
  const [identity, name] = text.split('\n')
  if (identity === undefined || name === undefined) return null
  if (!/^\d+:\d+$/u.test(identity) || name === '') return null
  if (name.includes('/') || name.includes('\\')) return null
  return { identity, name }
}

function pointer_write(home: string, session: string, name: string, identity: string): void {
  const file = pointer_file(home, session)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  text_write(file, `${identity}\n${name}\n`)
}

export type BoardFolder = { folder: string; created: boolean }

const board_temps = new Set([
  'AGENTS.md',
  'AGENTS.before-tidy.md',
  'CLAUDE.md',
  'brief.md',
  'folders.txt',
])

// Makes the board's folder if it has none, renames it after the board, and fills in what is
// missing. Neither the project nor the agent supplies a working directory.
export function folder_ensure(
  home: string,
  session: string,
  name: string | null,
): BoardFolder {
  const boards = boards_ensure(home)
  const wanted_name = folder_name(name, session)
  const { chosen, created } = folder_use_outer([boards], (held) => {
    const found = folder_find_in(home, held, session)
    const created = found === null || !fs.existsSync(path.join(found, 'CLAUDE.md'))
    const chosen = folder_place(home, session, held, wanted_name, found)
    return { chosen, created }
  })
  const folder = path.join(boards, chosen)

  const pages = path.join(folder, 'pages')
  folder_use_outer([boards, chosen], (held) => {
    const made = path.join(held, 'pages')
    const named = fs.lstatSync(pages, { throwIfNoEntry: false })?.isSymbolicLink()
    const seen = fs.lstatSync(made, { throwIfNoEntry: false })?.isSymbolicLink()
    if (named || seen) fs.unlinkSync(made)
    fs.mkdirSync(made, { recursive: true, mode: 0o700 })
    temps_swept(held, (base) => board_temps.has(base))
    folder_use([made], (at) =>
      temps_swept(at, (base) => base === '.seen.json' || base.endsWith('.md')),
    )
    file_ensure(path.join(held, 'AGENTS.md'), agents_template(name ?? session))
    file_ensure(path.join(held, 'CLAUDE.md'), '@AGENTS.md\n')
    folders_ensure(folder, held)
  })
  parts_ensure(home)
  readme_ensure(home)
  return { folder, created }
}

function folder_place(
  home: string,
  session: string,
  boards: string,
  wanted_name: string,
  found: string | null,
): string {
  const wanted = path.join(boards, wanted_name)
  if (found === null) {
    try {
      fs.mkdirSync(wanted, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    folder_check(wanted)
    const identity = folder_identity(wanted)
    if (identity !== null) pointer_write(home, session, wanted_name, identity)
    return wanted_name
  }
  if (found !== wanted && !fs.existsSync(wanted)) {
    folder_check(found)
    const identity = folder_identity(found)
    if (identity !== null) pointer_write(home, session, wanted_name, identity)
    fs.renameSync(found, wanted)
    return wanted_name
  }
  folder_check(found)
  const identity = folder_identity(found)
  if (identity !== null) pointer_write(home, session, path.basename(found), identity)
  return path.basename(found)
}

// The board's folder, made bare when the board has none yet: its first agent makes the rest of
// it, as for a new board (folder_ensure). The folder is found again once
// made, as the disk may not spell a name as it was given. Null when it could not be made.
export function folder_bare(home: string, session: string, name: string | null): string | null {
  assert(board_id_pattern.test(session), 'a board is named by its id')

  if (folder_find(home, session) === null) {
    let boards = boards_plain(home)
    if (boards === null) {
      try {
        boards = boards_ensure(home)
      } catch {
        return null
      }
    }
    try {
      folder_use_outer([boards], (held) => {
        try {
          fs.mkdirSync(path.join(held, folder_name(name, session)), { mode: 0o700 })
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
      })
    } catch {
      return null
    }
  }

  const folder = folder_find(home, session)
  if (folder !== null) {
    const identity = folder_identity(folder)
    if (identity !== null) pointer_write(home, session, path.basename(folder), identity)
  }
  return folder
}

// A deleted board's folder goes with it: its notes, its brief and its code link, never the code
// the link leads to. The parts it saved stay on the shelf, for every board. False when it had none.
export function folder_remove(home: string, session: string): boolean {
  assert(board_id_pattern.test(session), 'a board is named by its id')
  const folder = folder_find(home, session)

  if (folder === null) return false

  const boards = path.join(home, 'boards')
  assert(path.dirname(folder) === boards, 'only a board folder is removed')
  const name = path.basename(folder)
  let removed = false

  try {
    removed = folder_use_outer([boards], (held) => {
      const target = path.join(held, name)
      if (!fs.lstatSync(target).isDirectory()) return false
      fs.rmSync(target, { recursive: true, force: true })
      return true
    })
  } catch {
    return false
  }

  if (!removed) return false
  fs.rmSync(pointer_file(home, session), { force: true })
  return true
}

// Old links could come from an unrelated board or a machine default. Preserve them as
// unverified leads, once, without following them or changing any existing notes or links.
// Exclusive creation also protects simultaneous starts and an existing empty list.
export function folders_ensure(folder: string, held = folder): void {
  const file = path.join(held, 'folders.txt')
  if (fs.lstatSync(file, { throwIfNoEntry: false })) return

  const link = path.join(held, 'code')
  let hint = ''
  if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) {
    const target = path.resolve(folder, fs.readlinkSync(link))
    if (!/[\r\n]/u.test(target)) hint = `? ${target}\n`
  }

  try {
    fs.writeFileSync(file, hint, { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

export function parts_ensure(home: string): string {
  const parts = path.join(home, 'parts')
  fs.mkdirSync(parts, { recursive: true, mode: 0o700 })
  file_ensure(path.join(parts, 'README.md'), parts_readme)
  return parts
}

function readme_ensure(home: string): void {
  file_ensure(path.join(home, 'README.md'), home_readme)
}

function file_ensure(file: string, text: string): void {
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' })
    file_forced(file)
  }
}

const agents_template = (board: string) => `# ${board}\n\nAbout: \n`

const parts_readme = [
  '# Parts',
  '',
  'Drawings worth drawing again, shared by every board. A part is a folder: a program that',
  'prints the adds of a whiteboard-edit (staff lines and notes, a chart, a clef), and README.md',
  'saying what it draws, what it takes, and how to run it. Look here before drawing something',
  'hard, and save a part here when you have made something worth drawing again.',
  '',
].join('\n')

const home_readme = [
  '# Yink',
  '',
  'Each board keeps a folder in boards/, named after it, for its agents: AGENTS.md says what',
  'the board is for, brief.md what is on it now, pages/ a note for each page. Agents start',
  'in the board folder. folders.txt remembers useful paths. A ? marks an old hint. parts/ holds',
  'drawings any board can draw again.',
  '',
].join('\n')

// The words of a page's note, by the page's id or key, as a file of the board's folder.
export function note_file(folder: string, page_key: string): string {
  const name = page_key.startsWith('page:') ? page_note_name(page_key) : name_cleaned(page_key)
  const file = path.join(folder, 'pages', `${name}.md`)
  assert(path.dirname(file) === path.join(folder, 'pages'), 'a note stays in its folder')
  return file
}

function page_note_name(page_id: string): string {
  const id = page_id.slice('page:'.length)
  if (/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/u.test(id)) return id
  return `~${createHash('sha256').update(id).digest('hex')}`
}

export function text_read(file: string, chars_max: number): string | null {
  return text_trimmed(file_text_read(file, chars_max * 4), chars_max)
}

export function board_text_read(folder: string, file: string, chars_max: number): string | null {
  return text_trimmed(board_read(folder, file, chars_max * 4), chars_max)
}

function text_trimmed(text: string | null, chars_max: number): string | null {
  const words = text?.trim()
  return words === undefined || words === '' ? null : words.slice(0, chars_max)
}

export const note_read = (folder: string, page_key: string) =>
  board_text_read(folder, note_file(folder, page_key), note_chars_max)

export const agents_md_read = (folder: string) =>
  board_text_read(folder, path.join(folder, 'AGENTS.md'), agents_chars_max)

export function note_write(folder: string, page_key: string, text: string): void {
  const note = text.trim().slice(0, note_chars_max)
  assert(note !== '', 'a note has words')
  board_write(folder, note_file(folder, page_key), `${note}\n`)
}

// ---- The brief: the board as it is now, from its records and its chat. ----

export type SceneRecord = {
  id: string
  typeName?: string
  type?: string
  name?: string
  parentId?: string
  x?: number
  y?: number
  rotation?: number
  props?: Record<string, unknown>
}

export type ChatLine = { who: string; text: string; at_ms: number }

export type BriefInput = {
  board: string
  records: readonly SceneRecord[]
  agents: readonly string[]
  chat: readonly ChatLine[]
}

export type PageSeen = {
  id: string
  name: string
  words: string[]
  counts: string
  regions: Region[]
}

// Each page, with its words in reading order, top to bottom and left to right, how many
// shapes of each kind it holds, and the regions its shapes fall into.
export function pages_seen(records: readonly SceneRecord[]): PageSeen[] {
  const by_id = new Map(records.map((record) => [record.id, record]))
  const pages = records.filter((record) => record.typeName === 'page')
  const shapes = records.filter((record) => record.typeName === 'shape' && !shape_is_guest(record))

  return pages.map((page) => {
    const mine = shapes.filter((shape) => page_of(shape, by_id) === page.id)
    const placed = mine
      .map((shape) => ({ words: shape_words(shape), at: place_of(shape, by_id) }))
      .filter((item): item is { words: string; at: Place } => item.words !== null)
      .sort((a, b) => Math.round(a.at.y / 40) - Math.round(b.at.y / 40) || a.at.x - b.at.x)
    return {
      id: page.id,
      name: page.name ?? page.id,
      words: placed.map((item) => item.words),
      counts: counts_of(mine),
      regions: regions_of(page_items(records, page.id, by_id)),
    }
  })
}

export function page_of(shape: SceneRecord, by_id: Map<string, SceneRecord>): string | null {
  let parent = shape.parentId

  for (let depth = 0; depth < 64 && parent !== undefined; depth++) {
    if (parent.startsWith('page:')) return parent

    parent = by_id.get(parent)?.parentId
  }

  return null
}

export type Place = { x: number; y: number }

// Where a shape is on its page: its own place within each group or frame it sits in, added up.
export function place_of(shape: SceneRecord, by_id: Map<string, SceneRecord>): Place {
  let x = shape.x ?? 0
  let y = shape.y ?? 0
  let parent = by_id.get(shape.parentId ?? '')

  for (let depth = 0; depth < 64 && parent !== undefined; depth++) {
    if (parent.typeName !== 'shape') break

    x += parent.x ?? 0
    y += parent.y ?? 0
    parent = by_id.get(parent.parentId ?? '')
  }

  return { x, y }
}

// ---- Where a shape is drawn: its box on the page, from its record alone. ----

const font_units: Record<string, number> = { s: 18, m: 24, l: 36, xl: 44 }
const note_units = 200

// The box a shape takes on its page, upright around it when it is turned. Sizes come from the
// record, with no canvas to measure words: a text's box is reckoned from its letters, near
// enough to say where it is. A group has none: its children are placed themselves.
export function box_of(shape: SceneRecord, by_id: Map<string, SceneRecord>): Box | null {
  const size = size_of(shape)

  if (size === null) return null

  const at = place_of(shape, by_id)
  const turn = shape.rotation ?? 0
  const corners = [
    [size.x, size.y], [size.x + size.w, size.y],
    [size.x, size.y + size.h], [size.x + size.w, size.y + size.h],
  ].map(([x, y]) => ({
    x: at.x + x! * Math.cos(turn) - y! * Math.sin(turn),
    y: at.y + x! * Math.sin(turn) + y! * Math.cos(turn),
  }))
  const left = Math.min(...corners.map((corner) => corner.x))
  const top = Math.min(...corners.map((corner) => corner.y))
  const box = {
    x: left,
    y: top,
    w: Math.max(...corners.map((corner) => corner.x)) - left,
    h: Math.max(...corners.map((corner) => corner.y)) - top,
  }
  return Object.values(box).every(Number.isFinite) ? box : null
}

// A shape's own box, from its own corner and before any turn.
function size_of(shape: SceneRecord): Box | null {
  const props = shape.props ?? {}
  const number = (value: unknown, otherwise = 0) =>
    typeof value === 'number' && Number.isFinite(value) ? value : otherwise
  const scale = number(props.scale, 1)

  if (shape.type === 'group') return null

  if (shape.type === 'text') return text_size(props, scale)

  if (shape.type === 'note') {
    const side = note_units * scale
    return { x: 0, y: 0, w: side, h: side + number(props.growY) * scale }
  }

  if (shape.type === 'arrow') {
    return points_box([props.start, props.end], 1, 1)
  }

  if (shape.type === 'line') {
    const points = typeof props.points === 'object' && props.points !== null ? props.points : {}
    return points_box(Object.values(points), scale, scale)
  }

  if (shape.type === 'draw' || shape.type === 'highlight') {
    const segments = Array.isArray(props.segments) ? props.segments : []
    const points = segments.flatMap((segment: object | null) => segment_points(segment))
    // A stroke's scale is the weight of its line: its points are stretched by scaleX and scaleY.
    return points_box(points, number(props.scaleX, 1), number(props.scaleY, 1))
  }

  const w = number(props.w) * (shape.type === 'geo' ? scale : 1)
  const h = (number(props.h) + number(props.growY)) * (shape.type === 'geo' ? scale : 1)
  return { x: 0, y: 0, w, h }
}

function text_size(props: Record<string, unknown>, scale: number): Box {
  const font = (font_units[String(props.size)] ?? font_units.m!) * scale
  const letter = font * 0.55
  const lines = (rich_plain(props.richText) || String(props.text ?? '')).split(' / ')
  const longest = Math.max(1, ...lines.map((line) => line.length))
  const fixed = props.autoSize === false && typeof props.w === 'number' && props.w > 0
  const w = fixed ? (props.w as number) * scale : longest * letter
  const wrapped = (line: string) => Math.max(1, Math.ceil((line.length * letter) / w))
  const rows = lines.reduce((sum, line) => sum + wrapped(line), 0)
  return { x: 0, y: 0, w, h: rows * font * 1.35 }
}

function points_box(points: readonly unknown[], scale_x: number, scale_y: number): Box | null {
  const seen = points.filter(
    (point): point is { x: number; y: number } =>
      typeof point === 'object' && point !== null &&
      Number.isFinite((point as { x?: unknown }).x) &&
      Number.isFinite((point as { y?: unknown }).y),
  )

  if (seen.length === 0) return null

  const xs = seen.map((point) => point.x * scale_x)
  const ys = seen.map((point) => point.y * scale_y)
  const left = Math.min(...xs)
  const top = Math.min(...ys)
  return { x: left, y: top, w: Math.max(...xs) - left, h: Math.max(...ys) - top }
}

type ArrowEnds = { start?: string; end?: string }

// An arrow bound to shapes runs between them, wherever its own record last put its ends.
function arrow_box(
  arrow: SceneRecord,
  ends: ArrowEnds,
  by_id: Map<string, SceneRecord>,
): Box | null {
  const at = place_of(arrow, by_id)
  const point = (bound: string | undefined, own: unknown) => {
    const target = by_id.get(bound ?? '')
    const box = target === undefined ? null : box_of(target, by_id)

    if (box !== null) return { x: box.x + box.w / 2, y: box.y + box.h / 2 }

    const { x, y } = (own ?? {}) as { x?: unknown; y?: unknown }
    return typeof x === 'number' && typeof y === 'number' ? { x: at.x + x, y: at.y + y } : null
  }
  const from = point(ends.start, arrow.props?.start)
  return points_box([from, point(ends.end, arrow.props?.end)], 1, 1)
}

// The map of one page: its shapes as the map takes them, and the regions they fall into.
export function page_items(
  records: readonly SceneRecord[],
  page: string,
  by_id = new Map(records.map((record) => [record.id, record])),
): MapItem[] {
  const items: MapItem[] = []
  const ends = new Map<string, ArrowEnds>()

  for (const record of records) {
    const binding = record as SceneRecord & { fromId?: string; toId?: string }

    if (binding.typeName !== 'binding' || binding.fromId === undefined) continue

    const end = binding.props?.terminal === 'start' ? 'start' : 'end'
    ends.set(binding.fromId, { ...ends.get(binding.fromId), [end]: binding.toId })
  }

  for (const shape of records) {
    if (shape.typeName !== 'shape' || shape_is_guest(shape) || page_of(shape, by_id) !== page) {
      continue
    }

    const connector = shape.type === 'arrow' || shape.type === 'line'
    const bound = ends.get(shape.id)
    const box = (bound && arrow_box(shape, bound, by_id)) || box_of(shape, by_id)

    if (box === null) continue

    items.push({ id: shape.id, box, words: shape_words(shape), connector })
  }

  return items
}

// A shape's words as one line: its text, its label, a frame's name, or its live data metadata.
export function shape_words(shape: SceneRecord): string | null {
  const props = shape.props ?? {}
  const rich = rich_plain(props.richText)
  const plain = typeof props.text === 'string' ? props.text : ''
  const named = shape.type === 'frame' && typeof props.name === 'string' ? props.name : ''
  const data_label = data_shape_words((shape as { meta?: unknown }).meta)
  const words = (rich || plain || named || data_label).replace(/\s+/gu, ' ').trim()

  if (words === '') return null

  return words.length > word_chars_max ? `${words.slice(0, word_chars_max)}…` : words
}

function data_shape_words(meta: unknown): string {
  const anchor = view_anchor_read(meta)
  const widget = data_widget_read(meta)
  const bound = data_bound_read(meta)
  const defaults = state_defaults_read(meta)
  if (!anchor && !widget && !bound) return ''

  const parts: string[] = []
  if (anchor) parts.push(`[${anchor.label}#${anchor.id}]`)
  if (widget) {
    const title = widget.title ? ` "${widget.title}"` : ''
    parts.push(`${widget.kind}${title} (${widget.feed})`)
  } else if (bound) {
    const val = bound.select_value ? ` ${bound.select_value}` : ''
    parts.push(`bind${val} (${bound.feed})`)
  }
  if (defaults) {
    const keys = Object.keys(defaults).join(',')
    if (keys) parts.push(`state:${keys}`)
  }
  return parts.join(' ')
}

// The words of tldraw's rich text, each paragraph after the last.
export function rich_plain(value: unknown): string {
  const out: string[] = []
  const pending: unknown[] = [value]

  for (let seen = 0; pending.length > 0 && seen < 10_000; seen++) {
    const node = pending.shift() as { type?: unknown; text?: unknown; content?: unknown } | null

    if (node === null || typeof node !== 'object') continue

    if (node.type === 'text' && typeof node.text === 'string') out.push(node.text)

    if (node.type === 'paragraph' && out.length > 0) out.push(' / ')

    if (Array.isArray(node.content)) pending.unshift(...node.content)
  }

  return out.join('').replace(/( \/ )+/gu, ' / ').replace(/^ \/ | \/ $/gu, '')
}

const kind_names: Record<string, string> = {
  text: 'texts',
  geo: 'boxes',
  note: 'notes',
  arrow: 'arrows',
  line: 'lines',
  draw: 'hand drawings',
  highlight: 'highlights',
  image: 'pictures',
  video: 'videos',
  frame: 'frames',
  group: 'groups',
}

function counts_of(shapes: readonly SceneRecord[]): string {
  const counts = new Map<string, number>()

  for (const shape of shapes) {
    const kind = kind_names[shape.type ?? ''] ?? 'other shapes'
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }

  const parts = [...counts].sort((a, b) => b[1] - a[1]).map(([kind, n]) => `${n} ${kind}`)
  return shapes.length === 0 ? 'empty' : `${shapes.length} shapes: ${parts.join(', ')}`
}

// The brief: short enough to read at the start of every request that needs it, and cut where
// it would not be, so a board of any size costs an agent the same. Every page is named; its
// regions say where things are, and their words share what room is left.
export function brief_text(input: BriefInput, now: Date): string {
  const pages = pages_seen(input.records)
  const agents = input.agents.length > 0 ? input.agents.join(', ') : 'none'
  const head = [
    `# ${input.board}: the board now`,
    '',
    `Written by the board at ${now.toISOString().slice(0, 16)}Z; read it again for the latest.`,
    `${pages.length} page${pages.length === 1 ? '' : 's'}. Agents on it: ${agents}.`,
    '',
  ].join('\n')
  const chat = chat_section(input.chat)
  const headings = pages.map((page) => `## Page "${page.name}" (${page.id}): ${page.counts}`)
  const room = brief_chars_max - head.length - chat.length - headings.join('\n\n').length - 64
  const share = Math.floor(Math.max(0, room) / Math.max(1, pages.length))
  const body = pages.map((page, index) => `${headings[index]}\n${regions_section(page, share)}`)
  return cut([head, ...body, chat].join('\n').trim(), brief_chars_max)
}

// A page's regions, each with the area it takes and as many of its words as fit its share.
// The area is what whiteboard-render and whiteboard-scene take, to look closer at that region.
export const regions_heading =
  'Its regions, each "x,y,w,h (shapes)" and then its words. Look closer with --area=x,y,w,h:'

function regions_section(page: PageSeen, share: number): string {
  if (page.regions.length === 0) return ''

  const room = Math.max(0, share - regions_heading.length - 24)
  const each = Math.floor(room / page.regions.length)
  const lines = page.regions.map((region) => {
    const head = `- ${area_text(region.box)} (${region.ids.length})`
    return `${head}${region_words(region.words.slice(0, page_words_max), each - head.length - 16)}`
  })
  return `${regions_heading}\n${lines.join('\n')}\n`
}

// Whole words only, and how many were left out.
function region_words(words: readonly string[], room: number): string {
  const kept: string[] = []
  let used = 0

  for (const word of words) {
    if (used + word.length + 3 > room) break

    kept.push(word)
    used += word.length + 3
  }

  const more = words.length - kept.length
  const tail = more > 0 ? `${kept.length > 0 ? ' · ' : ''}… ${more} more` : ''
  return kept.length + more === 0 ? '' : `: ${kept.join(' · ')}${tail}`
}

function chat_section(chat: readonly ChatLine[]): string {
  const recent = [...chat].sort((a, b) => a.at_ms - b.at_ms).slice(-chat_lines_max)

  if (recent.length === 0) return ''

  const lines = recent.map(({ who, text }) => `- ${who}: ${cut_line(text, chat_line_chars_max)}`)
  return ['## Latest in the chat, oldest first', ...lines, ''].join('\n')
}

function cut_line(text: string, chars_max: number): string {
  const line = text.replace(/\s+/gu, ' ').trim()
  return line.length > chars_max ? `${line.slice(0, chars_max)}…` : line
}

function cut(text: string, chars_max: number): string {
  if (text.length <= chars_max) return text

  const kept = text.slice(0, chars_max)
  return `${kept.slice(0, Math.max(0, kept.lastIndexOf('\n')))}\n- … cut short\n`
}

type ChatItemSeen = {
  claim?: { label: string }
  text?: string | null
  heard?: string
  takes_heard?: string
  reply?: string | null
  created_at_ms?: number
  answered_at_ms?: number | null
}
type ChatMessageSeen = { author?: { label: string }; text?: string; created_at_ms?: number }

// The chat as plain lines with who said each: the person's messages, the answers under them,
// and what agents said unasked.
export function chat_lines(
  items: readonly ChatItemSeen[],
  messages: readonly ChatMessageSeen[],
): ChatLine[] {
  const lines: ChatLine[] = []

  for (const item of items) {
    const at_ms = item.created_at_ms ?? 0
    const said = (item.heard ?? item.takes_heard ?? item.text ?? '').trim()
    lines.push({ who: 'Person', text: said === '' ? '(a drawing)' : said, at_ms })

    if (typeof item.reply === 'string' && item.claim !== undefined) {
      lines.push({ who: item.claim.label, text: item.reply, at_ms: item.answered_at_ms ?? at_ms })
    }
  }

  for (const message of messages) {
    if (message.author === undefined || typeof message.text !== 'string') continue

    lines.push({ who: message.author.label, text: message.text, at_ms: message.created_at_ms ?? 0 })
  }

  return lines
}
