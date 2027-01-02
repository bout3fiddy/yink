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
import { shape_is_guest, unplain_pattern } from '../shared/multiplayer'
import { clipped } from '../shared/run_outcome'
import { segment_points } from '../shared/ink_points'
import { area_text, regions_of, type Box, type MapItem, type Region } from './board_map'
import {
  board_write,
  folder_check,
  folder_forced,
  file_forced,
  file_text_read,
  folder_make,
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
const style_chars_max = 8000
export const agents_chars_max = 8000
export const agents_target_chars = 1000
export const agents_rule = [
  `Keep AGENTS.md within ${agents_target_chars} characters. Keep only the board's purpose,`,
  'standing instructions and preferences, decisions still in force and open questions.',
  'Replace stale points and combine duplicates. Skip completed work, dates of past changes,',
  'commit IDs and test results.',
].join(' ')

export function name_cleaned(name: string): string {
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

function pointer_folder(home: string): string {
  return path.join(home, '.board-folders')
}

function pointer_key(session: string): string {
  return createHash('sha256').update(session).digest('hex')
}

function pointer_read(home: string, session: string): FolderPointer | null {
  let text: string | null = null
  try {
    text = folder_use([pointer_folder(home)], (held) =>
      text_read(path.join(held, pointer_key(session)), 1024),
    )
  } catch {
    return null
  }
  if (text === null) return null
  const [identity, name] = text.split('\n')
  if (identity === undefined || name === undefined) return null
  if (!/^\d+:\d+$/u.test(identity) || name === '') return null
  if (name.includes('/') || name.includes('\\')) return null
  return { identity, name }
}

function pointer_write(home: string, session: string, name: string, identity: string): void {
  try {
    fs.mkdirSync(pointer_folder(home), { recursive: true, mode: 0o700 })
    folder_use([pointer_folder(home)], (held) => {
      temps_swept(held, () => true)
      text_write(path.join(held, pointer_key(session)), `${identity}\n${name}\n`)
    })
  } catch {}
}

function pointer_remove(home: string, session: string): void {
  try {
    folder_use([pointer_folder(home)], (held) => {
      fs.rmSync(path.join(held, pointer_key(session)), { force: true })
      folder_forced(held)
    })
  } catch {}
}

export type BoardFolder = { folder: string; created: boolean }

const board_temps = new Set([
  'AGENTS.md',
  'AGENTS.before-tidy.md',
  'CLAUDE.md',
  'brief.md',
  'folders.txt',
])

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

  const prepare = () => folder_use_outer([boards, chosen], (held) => {
    const made = path.join(held, 'pages')
    if (!folder_held_same(folder, held)) return
    const named = entry_at(pages)
    const seen = entry_at(made)
    const same = entries_same(named, seen)
    pages_make(made, seen)
    if (!folder_held_same(folder, held)) return
    if (!same) return
    temps_swept(held, (base) => board_temps.has(base), folder)
    if (!folder_held_same(folder, held)) return
    folder_use([made], (at) =>
      temps_swept(at, (base) => base === '.seen.json' || base.endsWith('.md'), pages),
    )
    if (!folder_held_same(folder, held)) return
    file_ensure_own(path.join(held, 'AGENTS.md'), agents_template(name ?? session))
    if (!folder_held_same(folder, held)) return
    file_ensure_own(path.join(held, 'CLAUDE.md'), '@AGENTS.md\n')
    if (!folder_held_same(folder, held)) return
    style_cleared(held)
    if (!folder_held_same(folder, held)) return
    folders_ensure(folder, held)
  })
  try {
    prepare()
  } catch {
    if (entry_at(folder)?.isDirectory() === true) prepare()
  }
  parts_ensure(home)
  readme_ensure(home)
  return { folder, created }
}

function folder_held_same(named: string, held: string): boolean {
  const at = entry_at(named)
  if (at === undefined || !at.isDirectory()) return false
  try {
    const open = fs.statSync(held)
    return open.isDirectory() && at.dev === open.dev && at.ino === open.ino
  } catch {
    return false
  }
}

function entry_at(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false })
  } catch {
    return undefined
  }
}

function entries_same(one: fs.Stats | undefined, other: fs.Stats | undefined): boolean {
  if (one === undefined || other === undefined) return one === other
  return one.dev === other.dev && one.ino === other.ino
}

function pages_remove(made: string): void {
  try {
    fs.unlinkSync(made)
  } catch (error) {
    const now = entry_at(made)
    if (now === undefined || now.isDirectory()) return
    throw error
  }
}

function pages_make(made: string, seen: fs.Stats | undefined): void {
  if (seen?.isDirectory() === true) return
  if (seen !== undefined) pages_remove(made)
  try {
    fs.mkdirSync(made, { mode: 0o700 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    if (entry_at(made)?.isDirectory() !== true) throw error
  }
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
      folder_forced(held)
      return true
    })
  } catch {
    return false
  }

  if (!removed) return false
  pointer_remove(home, session)
  return true
}

function style_cleared(held: string): void {
  const file = path.join(held, 'style.md')
  const kept = fs.lstatSync(file, { throwIfNoEntry: false })
  if (kept === undefined) return
  const link = kept.isSymbolicLink() || (kept.isFile() && kept.nlink !== 1)
  if (!link) return

  try {
    fs.unlinkSync(file)
  } catch (error) {
    const now = fs.lstatSync(file, { throwIfNoEntry: false })
    const linked = now?.isSymbolicLink() === true ||
      (now?.isFile() === true && now.nlink !== 1)
    if (linked) throw error
  }
}

export function style_swept(folder: string): void {
  assert(path.isAbsolute(folder), 'a board folder has a definite place')
  try {
    folder_use_outer([path.dirname(folder), path.basename(folder)], style_cleared)
  } catch {}
}

export function style_notes_read(folder: string): string | null {
  return board_text_read(folder, path.join(folder, 'style.md'), style_chars_max)
}

export function folders_ensure(folder: string, held = folder): void {
  const file = path.join(held, 'folders.txt')
  const plain = () => {
    const entry = fs.lstatSync(file, { throwIfNoEntry: false })
    return entry !== undefined && entry.isFile() && entry.nlink === 1
  }
  if (plain()) return

  const link = path.join(held, 'code')
  let hint = ''
  let unread = false
  if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) {
    try {
      const target = path.resolve(folder, fs.readlinkSync(link))
      if (
        !/[\r\n\u2028\u2029]/u.test(target) &&
        !unplain_pattern.test(target) &&
        !target.includes('\ufffd')
      ) hint = `? ${target}\n`
    } catch {
      unread = true
    }
  }
  if (unread) return

  try {
    fs.writeFileSync(file, hint, { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !plain()) throw error
  }
}

export function parts_ensure(home: string): string {
  const parts = path.join(home, 'parts')
  return folder_make([home, 'parts'], (held) => {
    file_ensure_own(path.join(held, 'README.md'), parts_readme)
    return parts
  })
}

function readme_ensure(home: string): void {
  folder_use([home], (held) => file_ensure_own(path.join(held, 'README.md'), home_readme))
}

function file_ensure_own(file: string, text: string): void {
  const held = fs.lstatSync(file, { throwIfNoEntry: false })
  if (held !== undefined && held.isFile() && held.nlink === 1) return
  fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' })
  file_forced(file)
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
  assert(chars_max > 0, 'board text has a limit')
  assert(file.startsWith(folder + path.sep), "a board's file is in its folder")
  const inner = path.relative(folder, path.dirname(file)).split(path.sep).filter(Boolean)
  const folders = [path.dirname(folder), path.basename(folder), ...inner]
  let text: string | null
  try {
    text = folder_use_outer(folders, (held) =>
      file_text_clipped_read(path.join(held, path.basename(file)), chars_max),
    )
  } catch {
    return null
  }
  return text !== null && !unplain_pattern.test(text) && !text.includes('\ufffd') ? text : null
}

const text_chunk_bytes = 64 * 1024

function file_text_clipped_read(file: string, chars_max: number): string | null {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants
  let descriptor: number | null = null
  try {
    descriptor = fs.openSync(file, O_RDONLY | O_NOFOLLOW | (O_NONBLOCK ?? 0))
    const stat = fs.fstatSync(descriptor)
    if (!stat.isFile() || stat.nlink !== 1) return null
    return file_text_stream_clip(descriptor, chars_max)
  } catch {
    return null
  } finally {
    if (descriptor !== null) {
      try {
        fs.closeSync(descriptor)
      } catch {}
    }
  }
}

function file_text_stream_clip(descriptor: number, chars_max: number): string | null {
  const decoder = new TextDecoder('utf-8')
  const chunk = Buffer.allocUnsafe(text_chunk_bytes)
  const kept: string[] = []
  const pending: string[] = []
  let pending_count = 0
  let total = 0
  let started = false

  const take = (text: string): string | null => {
    for (const ch of text) {
      if (ch.trim() === '') {
        if (!started) continue
        if (pending.length < chars_max) pending.push(ch)
        if (pending_count <= chars_max) pending_count += 1
        continue
      }
      if (started) {
        total += pending_count
        for (const space of pending) {
          if (kept.length < chars_max) kept.push(space)
        }
        pending.length = 0
        pending_count = 0
        if (total > chars_max) return text_cut(kept, chars_max)
      }
      started = true
      if (kept.length < chars_max) kept.push(ch)
      total += 1
      if (total > chars_max) return text_cut(kept, chars_max)
    }
    return null
  }

  for (;;) {
    const read = fs.readSync(descriptor, chunk, 0, chunk.length, null)
    if (read === 0) break
    const cut = take(decoder.decode(chunk.subarray(0, read), { stream: true }))
    if (cut !== null) return cut
  }
  const last = take(decoder.decode())
  if (last !== null) return last
  if (!started) return null
  assert(total <= chars_max, 'the kept text fits its limit')
  return kept.join('')
}

function text_cut(kept: readonly string[], chars_max: number): string {
  return `${kept.slice(0, chars_max - 1).join('')}…`
}

function text_trimmed(text: string | null, chars_max: number): string | null {
  const words = text?.trim()
  return words === undefined || words === '' ? null : clipped(words, chars_max)
}

export const note_read = (folder: string, page_key: string) =>
  board_text_read(folder, note_file(folder, page_key), note_chars_max)

export const agents_md_read = (folder: string) =>
  board_text_read(folder, path.join(folder, 'AGENTS.md'), agents_chars_max)

export function note_write(folder: string, page_key: string, text: string): void {
  const note = clipped(text.trim(), note_chars_max)
  assert(note !== '', 'a note has words')
  board_write(folder, note_file(folder, page_key), `${note}\n`)
}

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

type Turn = { x: number; y: number; angle: number }

function turn_of(shape: SceneRecord): Turn {
  return { x: shape.x ?? 0, y: shape.y ?? 0, angle: shape.rotation ?? 0 }
}

function turn_compose(outer: Turn, inner: Turn): Turn {
  const cos = Math.cos(outer.angle)
  const sin = Math.sin(outer.angle)
  return {
    x: outer.x + inner.x * cos - inner.y * sin,
    y: outer.y + inner.x * sin + inner.y * cos,
    angle: outer.angle + inner.angle,
  }
}

function turn_place(turn: Turn, x: number, y: number): Place {
  const cos = Math.cos(turn.angle)
  const sin = Math.sin(turn.angle)
  return { x: turn.x + x * cos - y * sin, y: turn.y + x * sin + y * cos }
}

function placement(
  shape: SceneRecord,
  by_id: Map<string, SceneRecord>,
  strict: boolean,
): Turn | null {
  let turn = turn_of(shape)
  let parent = shape.parentId

  for (let depth = 0; depth < 64; depth++) {
    if (strict && (parent === undefined || parent.startsWith('page:'))) return turn

    const record = by_id.get(parent ?? '')
    if (record === undefined) return strict ? null : turn
    if (!strict && record.typeName !== 'shape') return turn

    turn = turn_compose(turn_of(record), turn)
    parent = record.parentId
  }

  return strict ? null : turn
}

export function place_of(shape: SceneRecord, by_id: Map<string, SceneRecord>): Place {
  const turn = placement(shape, by_id, false)
  assert(turn !== null, 'a loose placement keeps its own turn')
  return { x: turn.x, y: turn.y }
}

export function place_in_page(
  shape: SceneRecord,
  by_id: Map<string, SceneRecord>,
): Place | null {
  const turn = placement(shape, by_id, true)
  return turn === null ? null : { x: turn.x, y: turn.y }
}

const font_units: Record<string, number> = { s: 18, m: 24, l: 36, xl: 44 }
const note_units = 200

export function box_of(shape: SceneRecord, by_id: Map<string, SceneRecord>): Box | null {
  const size = size_of(shape)

  if (size === null) return null

  const frame = placement(shape, by_id, false)
  assert(frame !== null, 'a loose box keeps its own turn')
  const corners = [
    [size.x, size.y], [size.x + size.w, size.y],
    [size.x, size.y + size.h], [size.x + size.w, size.y + size.h],
  ].map(([x, y]) => turn_place(frame, x!, y!))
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
    return points_box(Object.values(points), 1, 1)
  }

  if (shape.type === 'draw' || shape.type === 'highlight') {
    const segments = Array.isArray(props.segments) ? props.segments : []
    const points = segments.flatMap((segment: object | null) => segment_points(segment))
    return points_box(points, number(props.scaleX, 1), number(props.scaleY, 1))
  }

  const w = number(props.w)
  const h = number(props.h) + number(props.growY)
  return { x: 0, y: 0, w, h }
}

function text_size(props: Record<string, unknown>, scale: number): Box {
  const font = (font_units[String(props.size)] ?? font_units.m!) * scale
  const letter = font * 0.55
  const rich = rich_text_lines(props.richText)
  const lines = rich.length > 0 ? rich : [String(props.text ?? '')]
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

function arrow_box(
  arrow: SceneRecord,
  ends: ArrowEnds,
  by_id: Map<string, SceneRecord>,
): Box | null {
  const frame = placement(arrow, by_id, false)
  assert(frame !== null, 'a loose arrow keeps its own turn')
  const point = (bound: string | undefined, own: unknown) => {
    const target = by_id.get(bound ?? '')
    const box = target === undefined ? null : box_of(target, by_id)

    if (box !== null) return { x: box.x + box.w / 2, y: box.y + box.h / 2 }

    const { x, y } = (own ?? {}) as { x?: unknown; y?: unknown }
    return typeof x === 'number' && typeof y === 'number'
      ? turn_place(frame, x, y)
      : null
  }
  const from = point(ends.start, arrow.props?.start)
  return points_box([from, point(ends.end, arrow.props?.end)], 1, 1)
}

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
    let box = (bound && arrow_box(shape, bound, by_id)) || box_of(shape, by_id)

    if (box === null) {
      if (shape.type === 'group') continue
      const at = place_of(shape, by_id)
      box = { x: at.x, y: at.y, w: 0, h: 0 }
    }

    items.push({ id: shape.id, box, words: shape_words(shape), connector })
  }

  return items
}

export function shape_words(
  shape: SceneRecord,
  chars_max: number | null = word_chars_max,
): string | null {
  const props = shape.props ?? {}
  const rich = rich_plain(props.richText)
  const plain = typeof props.text === 'string' ? props.text : ''
  const named = shape.type === 'frame' && typeof props.name === 'string' ? props.name : ''
  const data_label = data_shape_words((shape as { meta?: unknown }).meta)
  const words = (rich || plain || named || data_label).replace(/\s+/gu, ' ').trim()

  if (words === '' || chars_max === null) return words === '' ? null : words

  const points = Array.from(words)
  return points.length > chars_max ? `${points.slice(0, chars_max).join('')}…` : words
}

function data_shape_words(meta: unknown): string {
  const anchor = view_anchor_read(meta)
  const widget = data_widget_read(meta)
  const bound = data_bound_read(meta)
  const defaults = state_defaults_read(meta)
  if (!anchor && !widget && !bound && !defaults) return ''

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

type RichEvent = { text: string } | { paragraph: true }

function rich_events(value: unknown): RichEvent[] {
  const out: RichEvent[] = []
  const pending: unknown[] = [value]
  let paragraphs = 0

  for (let seen = 0; pending.length > 0 && seen < 10_000; seen++) {
    const node = pending.shift() as { type?: unknown; text?: unknown; content?: unknown } | null

    if (node === null || typeof node !== 'object') continue

    if (node.type === 'text' && typeof node.text === 'string') out.push({ text: node.text })

    if (node.type === 'hardBreak') out.push({ paragraph: true })

    if (node.type === 'paragraph') {
      paragraphs += 1
      if (paragraphs > 1) out.push({ paragraph: true })
    }

    if (Array.isArray(node.content)) pending.unshift(...node.content)
  }

  return out
}

function rich_text_lines(value: unknown): string[] {
  const lines: string[] = []
  let line = ''
  let started = false

  for (const event of rich_events(value)) {
    if ('text' in event) {
      line += event.text
      started = true
      continue
    }

    lines.push(line)
    line = ''
    started = true
  }

  if (started) lines.push(line)
  return lines
}

export function rich_plain(value: unknown): string {
  const out = rich_events(value).map((event) => ('text' in event ? event.text : ' / '))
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
  const mapped = pages.filter((page) => page.regions.length > 0).length
  const share = Math.floor(Math.max(0, room) / Math.max(1, mapped))
  const body = pages.map((page, index) => `${headings[index]}\n${regions_section(page, share)}`)
  return cut([head, ...body, chat].join('\n').trim(), brief_chars_max)
}

export const regions_heading =
  'Its regions, each "x,y,w,h (shapes)" and then its words. Look closer with --area=x,y,w,h:'

function regions_section(page: PageSeen, share: number): string {
  if (page.regions.length === 0) return ''

  const room = Math.max(0, share - regions_heading.length - 24)
  const each = Math.floor(room / page.regions.length)
  const lines = page.regions.map((region) => {
    const head = `- ${area_text(region.box)} (${region.ids.length})`
    return `${head}${region_words(region.words, each - head.length - 16)}`
  })
  return `${regions_heading}\n${lines.join('\n')}\n`
}

function region_words(words: readonly string[], room: number): string {
  const kept: string[] = []
  let used = 0

  for (const word of words) {
    if (kept.length >= page_words_max || used + word.length + 3 > room) break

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
  const points = Array.from(line)
  return points.length > chars_max ? `${points.slice(0, chars_max).join('')}…` : line
}

function cut(text: string, chars_max: number): string {
  const points = Array.from(text)
  if (points.length <= chars_max) return text

  const kept = points.slice(0, chars_max).join('')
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
