import path from 'node:path'
import { sqlite_write, type Sqlite } from '../runtime/sqlite'
import { assert } from '../shared/assert'
import type { VoiceRef } from '../shared/chat_voice'
import { board_id_pattern } from '../shared/board_session'
import {
  blob_directory, blob_hardlink_async, blob_hold, blob_index_file, blob_index_open,
  blob_index_version, blob_link_once_async, blob_publish_async, blob_release, blob_sha_pattern,
  blob_sweep_all, blob_sweep_one, blob_target_replace_async,
} from './blob_store'
import {
  blob_files, directory_sync, file_sha256_sync, folder_canonical, folder_hold,
} from './storage'
import { telemetry_day, telemetry_days_kept } from './telemetry_store'

type HeldFolder = { readonly held: string; readonly close: () => void }

export const voice_days_kept = telemetry_days_kept
export const voice_kept_bytes_max = 512 * 1024 * 1024
export const voice_day_bytes_max = 128 * 1024 * 1024
export const voice_queued_bytes_max = 32 * 1024 * 1024

const day_pattern = /^\d{4}-\d{2}-\d{2}$/
const name_pattern = /^[A-Za-z0-9_-]{1,64}$/
const extensions = { 'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg' } as const
const columns = 't session request_id page file type seconds bytes sha256 transcript'.split(' ')
const schema = `
  CREATE TABLE notes (day TEXT NOT NULL, line TEXT NOT NULL, charged INTEGER NOT NULL,
    ${columns.map((c) => `${c} AS (json_extract(line, '$.${c}'))`).join(', ')});
  CREATE UNIQUE INDEX notes_sound ON notes (sha256); CREATE INDEX notes_day ON notes (day, charged);
  PRAGMA user_version = ${blob_index_version};
`
const has_notes = "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'notes'"

export type VoiceNote = {
  readonly session: string
  readonly request_id: string
  readonly page?: string
  readonly at_ms: number
  readonly ref: VoiceRef
  readonly audio: Uint8Array
  readonly transcript?: string
}

type Deps = {
  readonly directory: string
  readonly blob_root?: string
  readonly now_ms: () => number
  readonly log: (line: string) => void

  readonly on?: () => boolean
}

function folder_unlinked(folder: string): string {
  assert(path.isAbsolute(folder), 'a voice folder has a definite place')
  const target = path.resolve(folder)
  const root = path.parse(target).root
  let current = root
  for (const part of target.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    let stat
    try {
      stat = blob_files.lstat_sync(current)
    } catch {
      break
    }
    if (stat === null) break
    if (stat.is_dir) continue
    if (process.platform !== 'darwin' || !['/etc', '/tmp', '/var'].includes(current)) {
      return target
    }
  }
  return folder_canonical(folder)
}

function store_paths(directory: string, blob_root?: string) {
  assert(path.isAbsolute(directory), 'voice directory is an absolute path')
  assert(blob_root === undefined || path.isAbsolute(blob_root), 'blob root is an absolute path')
  const root = blob_root ?? directory
  return {
    blobs_dir: path.join(root, blob_directory),
    db_file: path.join(root, blob_root === undefined ? 'notes.sqlite' : blob_index_file),
  }
}

export class VoiceKeep {
  private readonly deps: Deps
  private readonly folder: string
  private queued_bytes = 0
  private readonly seen = new Map<string, number>()
  private index: Sqlite | null = null
  private day: string | null = null
  private bare = new Map<string, number>()
  private chain: Promise<void> = Promise.resolve()
  private tidied: string | null = null

  constructor(deps: Deps) {
    assert(path.isAbsolute(deps.directory), 'voice is kept in a definite place')
    assert(
      deps.blob_root === undefined || path.isAbsolute(deps.blob_root),
      'shared voice blobs live in a definite place',
    )
    this.deps = deps
    this.folder = folder_unlinked(deps.directory)
  }

  keep(note: VoiceNote): boolean {
    assert(
      note.audio.length > 0 && note.audio.length === note.ref.bytes,
      'the recording kept is the one received',
    )
    if (this.deps.on?.() === false) return false

    const key = note.ref.sha256
    const bytes = note.audio.length
    const owed = this.seen.get(key)
    if (owed !== undefined) {
      this.seen.set(key, owed + 1)
      return false
    }
    if (this.queued_bytes + bytes > voice_queued_bytes_max) return false

    this.seen.set(key, 0)
    this.queued_bytes += bytes
    let failed = false
    this.chain = this.chain
      .then(() => this.write(note))
      .catch((error: Error) => {
        this.day = null
        failed = true
        this.deps.log(`voice keep: not kept: ${error.message.slice(0, 99)}`)
      })
      .finally(() => {
        const again = this.seen.get(key)!
        this.seen.delete(key)
        this.queued_bytes -= bytes
        assert(this.queued_bytes >= 0, 'only what was queued is given back')
        for (let i = 0; failed && i < again; i += 1) this.keep(note)
      })
    assert(this.queued_bytes <= voice_queued_bytes_max, 'the queue is bounded')
    return true
  }

  tidy(): void {
    const { directory, blob_root, now_ms, log } = this.deps
    const day = telemetry_day(now_ms())
    assert(day_pattern.test(day), 'a day is named by its date')
    assert(path.isAbsolute(directory), 'voice is tidied in a definite place')

    if (day === this.tidied) return

    this.tidied = day
    this.chain = this.chain
      .then(() => voice_prune(this.folder, day, log, blob_root, this.index ?? undefined))
      .catch((error: Error) => {
        if (this.tidied === day) this.tidied = null
        log(`voice keep: not tidied: ${error.message.slice(0, 99)}`)
      })
    assert(this.tidied === day, 'a day is tidied once')
  }

  readonly settled = (): Promise<void> => this.chain

  private async open_day(day: string, notes: string): Promise<void> {
    assert(day_pattern.test(day), 'an opened day is named by its date')
    const { blob_root, log } = this.deps
    const directory = this.folder
    const { blobs_dir } = store_paths(directory, blob_root)
    const day_folder = path.join(directory, day)
    const guard = await folder_hold(day_folder, false)
    const was_absent = guard === null
    const active = guard ?? (await folder_hold(day_folder, true))!
    let mirror = ''
    try {
      await blob_files.rm_async(path.join(active.held, 'notes.jsonl.tmp'), true)
      mirror = await notes_read(notes, active.held)
      const before_files = await folder_files(
        active.held, blobs_dir, day_sha_bytes(mirror), new Set<string>(), day_folder,
      )
      await blob_files.mkdir_async(blobs_dir, true)
      const opened = this.index === null
      const index = this.index ?? await index_open(directory, blob_root)
      try {
        await voice_days_restore(directory, blobs_dir, index, day)
        await voice_prune(directory, day, log, blob_root, index, false)
        await reconcile_voice_days(
          index, directory, blobs_dir, day, active, mirror, was_absent,
          blob_root !== undefined,
        )
        voice_sweep(directory, blob_root, index)
        const rows = index.prepare(
          'SELECT line, file, sha256, bytes FROM notes WHERE day = ? ORDER BY rowid',
        ).all(day)
        const named = new Set(['notes.jsonl', ...rows.map((row) => String(row.file))])
        const bare = new Map([...before_files].filter(([name]) => !named.has(name)))
        await voice_rows_repair(index, directory, blobs_dir, day, active.held)
        const text = rows.map((row) => `${row.line}\n`).join('')
        const held_notes = path.join(active.held, 'notes.jsonl')
        if (!text) await blob_files.rm_async(held_notes)
        else if (text !== mirror) await blob_files.write_text_async(held_notes, text)
        this.index = index
        this.bare = bare
        this.day = day
      } catch (error) {
        if (opened) index.close()
        throw error
      }
    } finally {
      active.close()
    }
    assert(this.day === day, 'opened day matches requested date')
  }

  private async repair_kept(
    index: Sqlite,
    blobs_dir: string,
    audio: Uint8Array,
    sha256: string,
    bytes: number,
    row_day: string,
    row_file: string,
  ): Promise<void> {
    assert(blob_sha_pattern.test(sha256) && audio.length === bytes, 'a held recording is whole')
    assert(day_pattern.test(row_day) && path.basename(row_file) === row_file, 'its day is named')
    const blob = path.join(blobs_dir, sha256)
    const shown = path.join(this.folder, row_day, row_file)
    const blob_ok = voice_file_usable(blob, sha256, bytes)
    const shown_ok = voice_file_usable(shown, sha256, bytes)
    if (blob_ok && shown_ok) return
    let target = blob
    if (!blob_ok) {
      target = await blob_publish_async(index, blobs_dir, sha256, audio)
      blob_release(target)
    }
    if (shown_ok) return
    const guard = await folder_hold(path.join(this.folder, row_day), false).catch(() => null)
    if (guard === null) return
    try {
      await blob_hardlink_async(target, path.join(guard.held, row_file))
    } finally {
      guard.close()
    }
  }

  private async write(note: VoiceNote): Promise<void> {
    const { blob_root, now_ms } = this.deps
    const directory = this.folder
    const { blobs_dir } = store_paths(directory, blob_root)
    const day = telemetry_day(now_ms())
    const folder = path.join(directory, day)
    const notes = path.join(this.deps.directory, day, 'notes.jsonl')
    assert(day_pattern.test(day), 'a day is named by its date')

    if (day !== this.day ||
      !(await day_intact(this.index, folder, day))) await this.open_day(day, notes)
    const index = this.index
    assert(index !== null, 'the index is open')

    const { session, request_id, page, transcript, ref: { type, seconds, bytes, sha256 } } = note
    const held = index.prepare('SELECT day, file FROM notes WHERE sha256 = ?').get(sha256)
    if (held) {
      await this.repair_kept(index, blobs_dir, note.audio, sha256, bytes,
        String(held.day), String(held.file))
      return
    }

    const name = name_pattern.test(request_id) ? request_id : sha256.slice(0, 16)
    const file = `${name}-${sha256}.${extensions[type]}`
    assert(blob_sha_pattern.test(sha256) && !file.includes('/'), 'a sound is named by its hash')
    const line = JSON.stringify(
      { t: note.at_ms, session, request_id, page, file, type, seconds, bytes, sha256, transcript })
    assert(!line.includes('\n'), 'a note is one line')
    const charged = bytes + Buffer.byteLength(line) + 1
    const spent = index.prepare('SELECT TOTAL(charged) AS n FROM notes WHERE day = ?').get(day)
    if (Number(spent?.n) + bytes_of(this.bare, file) + charged > voice_day_bytes_max) return

    const blob = await blob_publish_async(index, blobs_dir, sha256, note.audio)
    let committed = false
    try {
      index.prepare('INSERT INTO notes (day, line, charged) VALUES (?, ?, ?)').run(
        day, line, charged,
      )
      committed = true
    } finally {
      blob_release(blob)
      if (!committed) blob_sweep_one(index, blobs_dir, sha256)
    }
    let guard: HeldFolder | null = null
    const existed = this.bare.has(file)
    try {
      guard = await folder_hold(folder, true)
      assert(guard !== null, 'the day folder is held for writing')
      await blob_hardlink_async(blob, path.join(guard.held, file))
      await blob_files.append_text_async(path.join(guard.held, 'notes.jsonl'), `${line}\n`)
      this.bare.delete(file)
    } catch (error) {
      try {
        index.prepare('DELETE FROM notes WHERE day = ? AND sha256 = ?').run(day, sha256)
        if (guard !== null) {
          const held = guard.held
          if (!existed) await blob_files.rm_async(path.join(held, file))
          const rows = index.prepare('SELECT line FROM notes WHERE day = ? ORDER BY rowid').all(day)
          const text = rows.map((row) => `${row.line}\n`).join('')
          if (text) await blob_files.write_text_async(path.join(held, 'notes.jsonl'), text)
          else await blob_files.rm_async(path.join(held, 'notes.jsonl'))
        }
      } finally {
        blob_sweep_one(index, blobs_dir, sha256)
      }
      throw error
    } finally {
      guard?.close()
    }
  }
}

async function day_intact(
  index: Sqlite | null, folder: string, day: string,
): Promise<boolean> {
  assert(day_pattern.test(day), 'checked day is named by its date')
  assert(path.isAbsolute(folder), 'checked day folder is definite')
  if (index === null) return false
  const folder_stat = await blob_files.lstat_async(folder)
  if (folder_stat?.is_dir !== true) return false
  const names = await blob_files.readdir_async(folder).catch(() => null)
  if (names === null) return false
  const rows = index.prepare('SELECT file, line FROM notes WHERE day = ?').all(day)
  const expected = new Set<string>()
  let bytes = 0
  for (const row of rows) {
    expected.add(String(row.file))
    bytes += Buffer.byteLength(String(row.line)) + 1
  }
  const notes = await blob_files.lstat_async(path.join(folder, 'notes.jsonl'))
  if (bytes === 0) {
    if (notes !== null && (notes.is_file !== true || notes.nlink !== 1 || notes.size !== 0)) {
      return false
    }
  } else {
    expected.add('notes.jsonl')
    if (notes?.is_file !== true || notes.nlink !== 1 || notes.size !== bytes) return false
  }
  return [...expected].every((name) => names.includes(name))
}

let current: VoiceKeep | null = null

export function voice_keep_install(keep: VoiceKeep | null): void {
  assert(keep === null || keep instanceof VoiceKeep, 'a keeper, or none')
  current = keep
}

export const voice_keep_current = (): VoiceKeep | null => current

async function voice_rows_repair(
  index: Sqlite, directory: string, blobs_dir: string, today: string, today_held: string,
): Promise<void> {
  assert(path.isAbsolute(directory) && path.isAbsolute(blobs_dir), 'repairs use absolute paths')
  assert(path.isAbsolute(today_held) && day_pattern.test(today), 'the open day is held')
  const cutoff = days_before(today, voice_days_kept - 1)
  const rows = index.prepare(
    'SELECT day, line, file, sha256, bytes FROM notes ' +
      'WHERE day >= ? AND day <= ? ORDER BY day, rowid',
  ).all(cutoff, today)
  const guards: HeldFolder[] = []
  const held = new Map<string, string | null>([[today, today_held]])
  const lines = new Map<string, string[]>()
  try {
    for (const row of rows) {
      const day = String(row.day)
      if (!held.has(day)) {
        const guard = await folder_hold(path.join(directory, day), false).catch(() => null)
        if (guard !== null) guards.push(guard)
        held.set(day, guard?.held ?? null)
      }
      const folder = held.get(day) ?? null
      if (folder === null) continue
      const texts = lines.get(day) ?? []
      texts.push(`${String(row.line)}\n`)
      lines.set(day, texts)
      const sha256 = String(row.sha256)
      const bytes = Number(row.bytes)
      if (!blob_sha_pattern.test(sha256) || !Number.isSafeInteger(bytes) || bytes <= 0) continue
      const blob = path.join(blobs_dir, sha256)
      const shown = path.join(folder, String(row.file))
      if (voice_file_usable(blob, sha256, bytes)) {
        await blob_hardlink_async(blob, shown)
        continue
      }
      const standing = blob_files.lstat_sync(blob)
      if ((standing !== null && !standing.is_file) ||
          blob_files.lstat_sync(blobs_dir)?.is_dir !== true) continue
      if (voice_file_usable(shown, sha256, bytes)) {
        await blob_hardlink_async(shown, blob)
        directory_sync(blobs_dir)
      }
    }
    for (const [day, texts] of lines) {
      const folder = held.get(day)
      if (day === today || folder === null || folder === undefined) continue
      const notes = path.join(directory, day, 'notes.jsonl')
      const text = texts.join('')
      const mirror = await notes_read(notes, folder).catch(() => null)
      if (mirror !== null && mirror !== text) {
        await blob_files.write_text_async(path.join(folder, 'notes.jsonl'), text)
      }
    }
  } finally {
    for (const guard of guards) guard.close()
  }
}

async function voice_days_restore(
  directory: string, blobs_dir: string, index: Sqlite, today: string,
): Promise<void> {
  assert(path.isAbsolute(directory) && path.isAbsolute(blobs_dir), 'restores keep absolute paths')
  assert(day_pattern.test(today), 'a lost day is restored while today opens')
  if (!index.prepare(has_notes).get()) return
  const cutoff = days_before(today, voice_days_kept - 1)
  const rows = index.prepare(
    'SELECT day, file, sha256, bytes FROM notes WHERE day >= ? AND day < ? ORDER BY day, rowid',
  ).all(cutoff, today)
  const missing = new Map<string, Record<string, unknown>[]>()
  for (const row of rows) {
    const day = String(row.day)
    if (blob_files.lstat_sync(path.join(directory, day))?.is_dir === true) continue
    const rows_of_day = missing.get(day) ?? []
    rows_of_day.push(row)
    missing.set(day, rows_of_day)
  }
  assert(missing.size <= voice_days_kept, 'only kept days wait for their folder')
  for (const [day, day_rows] of missing) {
    const whole = day_rows.filter((row) => {
      const sha256 = String(row.sha256)
      const bytes = Number(row.bytes)
      return blob_sha_pattern.test(sha256) && Number.isSafeInteger(bytes) && bytes > 0 &&
        voice_file_usable(path.join(blobs_dir, sha256), sha256, bytes)
    })
    if (whole.length === 0) continue
    const guard = await folder_hold(path.join(directory, day), true).catch(() => null)
    if (guard === null) continue
    try {
      for (const row of whole) {
        const file = String(row.file)
        if (path.basename(file) !== file) continue
        const saved = path.join(blobs_dir, String(row.sha256))
        await blob_hardlink_async(saved, path.join(guard.held, file)).catch(() => undefined)
      }
    } finally {
      guard.close()
    }
  }
}

async function notes_read(notes: string, folder: string): Promise<string> {
  const held = path.join(folder, 'notes.jsonl')
  const before = await blob_files.lstat_async(held)
  if (before !== null && (!before.is_file || before.nlink !== 1)) return ''
  try {
    const text = await blob_files.read_text_async(held, notes)
    const after = await blob_files.lstat_async(held)
    return after !== null && after.is_file && after.nlink === 1 ? text : ''
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

async function index_open(directory: string, blob_root?: string): Promise<Sqlite> {
  assert(path.isAbsolute(directory), 'voice is indexed in a definite place')
  const { blobs_dir, db_file } = store_paths(directory, blob_root)
  const index = blob_index_open(db_file, true)
  try {
    if (blob_root !== undefined) {
      await migrate_standalone(index, directory, blobs_dir)
    }
    assert(index !== null, 'opened voice index is live')
    return index
  } catch (error) {
    index.close()
    throw error
  }
}

function voice_file_complete(file: string, sha256: string, bytes: number): boolean {
  const stat = blob_files.lstat_sync(file)
  if (!stat?.is_file || stat.size !== bytes) return false
  const checked = file_sha256_sync(file, bytes)
  return checked.bytes === bytes && checked.sha256 === sha256
}

function voice_file_usable(file: string, sha256: string, bytes: number): boolean {
  try {
    return voice_file_complete(file, sha256, bytes)
  } catch {
    return false
  }
}

type VoiceMigration = {
  day: string
  line: string
  charged: number
  target: string
  file: string
}

const whole_line = (line: string): Record<string, unknown> | null => {
  if (line.length === 0 || line.includes('\n')) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return parsed as Record<string, unknown>
}

type DayNote = { file: string; sha256: string; bytes: number }

const day_line_whole = (entry: Record<string, unknown>): entry is DayNote => {
  const { t, session, request_id, file, type, seconds, bytes, sha256 } = entry
  const extension = typeof type === 'string' && Object.hasOwn(extensions, type)
    ? extensions[type as keyof typeof extensions]
    : undefined
  const dated = typeof t === 'number' && Number.isFinite(t)
  const board = typeof session === 'string' && board_id_pattern.test(session)
  const named = typeof request_id === 'string' && request_id.length > 0
  const sound = extension !== undefined && typeof seconds === 'number' &&
    Number.isFinite(seconds) && seconds > 0
  const counted = typeof bytes === 'number' && Number.isSafeInteger(bytes) &&
    bytes > 0 && bytes <= voice_day_bytes_max
  const kept = extension !== undefined && typeof sha256 === 'string' &&
    blob_sha_pattern.test(sha256) && typeof file === 'string' && file.length > 0 &&
    path.basename(file) === file && !file.includes('\n') &&
    file.endsWith(`-${sha256}.${extension}`)
  return dated && board && named && sound && counted && kept
}

const note_line = (line: string): Record<string, unknown> | null => {
  const entry = whole_line(line)
  return entry !== null && day_line_whole(entry) ? entry : null
}

type MigrationLine = {
  day: string
  line: string
  charged: number
  file: string
  sha256: string
  bytes: number
}

const migration_input = (row: Record<string, unknown>): MigrationLine | null => {
  const { day, line, charged, file, sha256, bytes } = row
  if (typeof day !== 'string' || !day_pattern.test(day) ||
      typeof line !== 'string' || typeof charged !== 'number' ||
      !Number.isSafeInteger(charged) || charged <= 0 || typeof file !== 'string' ||
      typeof sha256 !== 'string' || !blob_sha_pattern.test(sha256) ||
      typeof bytes !== 'number' || !Number.isSafeInteger(bytes) ||
      bytes <= 0 || bytes > voice_day_bytes_max) return null
  const entry = whole_line(line)
  if (entry === null || !day_line_whole(entry)) return null
  if (entry.file !== file || entry.sha256 !== sha256 || entry.bytes !== bytes) return null
  assert(!line.includes('\n'), 'a migrated note is one line')
  assert(day_pattern.test(day), 'a migrated note belongs to a real day')
  return { day, line, charged, file, sha256, bytes }
}

async function migrate_import(
  rows: Record<string, unknown>[],
  directory: string,
  blobs_dir: string,
  held: string[],
): Promise<{ imported: VoiceMigration[]; damaged: boolean }> {
  const imported: VoiceMigration[] = []
  let damaged = false
  let held_day: string | null = null
  let day_guard: HeldFolder | null = null
  try {
    for (const row of rows) {
      const checked = migration_input(row)
      if (checked === null) {
        damaged = true
        continue
      }

      const { day, line, charged, file, sha256, bytes } = checked
      if (held_day !== day) {
        day_guard?.close()
        held_day = day
        day_guard = await folder_hold(path.join(directory, day), false).catch(() => null)
      }
      const target = path.join(blobs_dir, sha256)
      const legacy_dir = path.join(directory, blob_directory)
      const legacy = blob_files.lstat_sync(legacy_dir)?.is_dir === true
        ? path.join(legacy_dir, sha256) : null
      const shown = day_guard === null ? null : path.join(day_guard.held, file)
      const sources = [legacy, shown].filter((candidate): candidate is string =>
        candidate !== null)
      const source = sources.find((candidate) =>
        voice_file_usable(candidate, sha256, bytes))
      if (source === undefined) {
        damaged = true
        continue
      }
      blob_hold(target)
      held.push(target)
      await blob_link_once_async(source, target)
      const standing = blob_files.lstat_sync(target)
      if (!voice_file_usable(target, sha256, bytes) &&
          (standing === null || standing.is_file)) {
        await blob_hardlink_async(source, target)
      }
      if (!voice_file_usable(target, sha256, bytes)) {
        damaged = true
        continue
      }
      imported.push({ day, line, charged, target, file })
    }
  } finally {
    day_guard?.close()
  }
  return { imported, damaged }
}

async function migrate_standalone(
  index: Sqlite, directory: string, blobs_dir: string,
): Promise<boolean> {
  assert(path.isAbsolute(directory) && path.isAbsolute(blobs_dir), 'migration paths are absolute')
  const old_file = path.join(directory, 'notes.sqlite')
  if (!blob_files.lstat_sync(old_file)?.is_file) return false
  const old = blob_index_open(old_file, false)
  let rows: Record<string, unknown>[]
  try {
    if (!old.prepare(has_notes).get()) return false
    rows = old.prepare(
      'SELECT day, line, charged, file, sha256, bytes FROM notes ORDER BY rowid',
    ).all()
  } finally {
    old.close()
  }
  await blob_files.mkdir_async(blobs_dir, true)
  if (blob_files.lstat_sync(blobs_dir)?.is_dir !== true) {
    throw new Error('Unsafe blobs directory.')
  }
  const held: string[] = []
  let imported: VoiceMigration[]
  let damaged: boolean
  try {
    ({ imported, damaged } = await migrate_import(rows, directory, blobs_dir, held))
    if (imported.length > 0) directory_sync(blobs_dir)
    sqlite_write(index, () => {
      if (!index.prepare(has_notes).get()) index.exec(schema)
      const add = index.prepare('INSERT OR IGNORE INTO notes (day, line, charged) VALUES (?, ?, ?)')
      for (const item of imported) add.run(item.day, item.line, item.charged)
    })
  } finally {
    for (const target of held) blob_release(target)
  }
  for (const item of imported) {
    const guard = await folder_hold(path.join(directory, item.day), false).catch(() => null)
    if (guard === null) continue
    try {
      const shown = path.join(guard.held, item.file)
      if (blob_files.lstat_sync(shown)?.is_file) {
        await blob_hardlink_async(item.target, shown)
      }
    } finally {
      guard.close()
    }
  }
  if (!damaged) {
    if (path.resolve(directory, blob_directory) !== path.resolve(blobs_dir)) {
      await blob_files.rm_async(path.join(directory, blob_directory), true)
    }
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      await blob_files.rm_async(old_file + suffix)
    }
  }
  assert(Boolean(index.prepare(has_notes).get()), 'migrated notes table is committed')
  return true
}

type VoiceAddition = {
  day: string
  line: string
  charged: number
  sha256: string
  shown: string
  created: boolean
  repair: boolean
}

type VoiceAdditionFit = 'skip' | 'keep' | 'repair'

function voice_addition_fit(
  shown: string, target: string, sha256: string, bytes: number, verified: boolean,
): VoiceAdditionFit {
  if (!verified) {
    const stat = blob_files.lstat_sync(shown)
    const existing = blob_files.lstat_sync(target)
    if (!stat?.is_file || stat.size !== bytes) {
      if (stat?.is_dir === true) return 'skip'
      return existing?.is_file === true && voice_file_usable(target, sha256, bytes)
        ? 'keep' : 'skip'
    }
    const linked = existing?.is_file === true &&
      existing.dev === stat.dev && existing.ino === stat.ino
    if (existing === null || linked) return 'keep'
    if (existing.is_file && voice_file_usable(target, sha256, bytes)) return 'keep'
    return existing.is_file && voice_file_usable(shown, sha256, bytes)
      ? 'repair' : 'keep'
  }
  const existing = blob_files.lstat_sync(target)
  if (existing?.is_file === true && voice_file_usable(target, sha256, bytes)) {
    return blob_files.lstat_sync(shown)?.is_dir === true ? 'skip' : 'keep'
  }
  if (existing !== null && !existing.is_file) return 'skip'
  const stat = blob_files.lstat_sync(shown)
  if (!stat?.is_file || stat.size !== bytes) return 'skip'
  if (!voice_file_usable(shown, sha256, bytes)) return 'skip'
  return existing === null ? 'keep' : 'repair'
}

async function reconcile_voice_days(
  index: Sqlite, directory: string, blobs_dir: string, today: string,
  today_guard: HeldFolder, mirror: string, today_absent: boolean, verified: boolean,
): Promise<void> {
  assert(path.isAbsolute(directory) && path.isAbsolute(blobs_dir), 'reconcile paths are absolute')
  assert(day_pattern.test(today), 'reconciled day is named by its date')
  const root = (await folder_hold(directory, false))!
  const guards: (HeldFolder | null)[] = []
  try {
    const disk_days = (await blob_files.readdir_async(root.held))
      .filter((name) => day_pattern.test(name) && !(today_absent && name === today) &&
        blob_files.lstat_sync(path.join(root.held, name))?.is_dir)
      .sort()
    const disk_set = new Set(disk_days)
    if (today_absent) disk_set.add(today)
    const cutoff = days_before(today, voice_days_kept - 1)
    const kept_days = disk_days.filter((d) => d >= cutoff)
    const has_table = Boolean(index.prepare(has_notes).get())
    const seen = new Set<string>()
    const pruned = new Set<string>()
    for (const row of has_table ? index.prepare('SELECT day, line, sha256 FROM notes').all() : []) {
      const d = String(row.day)
      if (d < cutoff && !disk_set.has(d)) pruned.add(d)
      else if (d >= cutoff && note_line(String(row.line)) !== null) {
        seen.add(String(row.sha256))
      }
    }
    const additions: VoiceAddition[] = []
    for (const [i, d] of kept_days.entries()) {
      const guard = d === today
        ? today_guard : await folder_hold(path.join(directory, d), false).catch(() => null)
      if (d !== today && guard !== null) guards[i] = guard
      if (guard === null) continue
      let text: string
      if (d === today) {
        text = mirror
      } else {
        try {
          text = await notes_read(path.join(directory, d, 'notes.jsonl'), guard.held)
        } catch {
          continue
        }
      }
      for (const line of text.split('\n')) {
        if (!line) continue
        let entry: Record<string, unknown>
        try { entry = JSON.parse(line) ?? {} } catch { continue }
        if (!day_line_whole(entry)) continue
        const { file, sha256, bytes } = entry
        if (seen.has(sha256)) continue
        const shown = path.join(guard.held, file)
        const target = path.join(blobs_dir, sha256)
        const fit = voice_addition_fit(shown, target, sha256, bytes, verified)
        if (fit === 'skip') continue
        seen.add(sha256)
        const charged = bytes + Buffer.byteLength(line) + 1
        additions.push({
          day: d, line, charged, sha256, shown, created: false, repair: fit === 'repair',
        })
      }
    }
    assert(additions.length <= seen.size, 'a sound is added once')
    await voice_additions_commit(index, blobs_dir, has_table, cutoff, pruned, additions)
    if (pruned.size > 0) blob_sweep_all(index, blobs_dir)
    assert(Boolean(index.prepare(has_notes).get()), 'reconciled notes table exists')
  } finally {
    root.close()
    for (const guard of guards) guard?.close()
  }
}

async function voice_additions_commit(
  index: Sqlite,
  blobs_dir: string,
  has_table: boolean,
  cutoff: string,
  pruned: Set<string>,
  additions: VoiceAddition[],
): Promise<void> {
  assert(path.isAbsolute(blobs_dir), 'committed additions target an absolute blobs dir')
  assert(additions.every((item) => blob_sha_pattern.test(item.sha256)), 'additions name sha256s')
  assert(has_table || pruned.size === 0, 'only rows that were there can have lost their day')
  const held: string[] = []
  let committed = false
  try {
    if (additions.length > 0) {
      await blob_files.mkdir_async(blobs_dir, true)
      for (const item of additions) {
        const target = path.join(blobs_dir, item.sha256)
        blob_hold(target)
        held.push(target)
        const shown = blob_files.lstat_sync(item.shown)?.is_file === true
        item.created = shown && await blob_link_once_async(item.shown, target)
        if (!item.created && item.repair) {
          await blob_target_replace_async(blobs_dir, target, item.shown)
        } else if (!item.created && shown && blob_files.lstat_sync(target) === null) {
          await blob_target_replace_async(blobs_dir, target, item.shown)
          item.created = true
        }
      }
      directory_sync(blobs_dir)
    }
    assert(held.length === additions.length, 'each sound is held until its row is in')
    if (!has_table || pruned.size > 0 || additions.length > 0) {
      sqlite_write(index, () => {
        if (!has_table) index.exec(schema)
        const drop = index.prepare('DELETE FROM notes WHERE day = ?')
        for (const d of pruned) drop.run(d)
        const drop_expired = index.prepare('DELETE FROM notes WHERE sha256 = ? AND day < ?')
        const saved = index.prepare('SELECT line FROM notes WHERE sha256 = ?')
        const drop_broken = index.prepare('DELETE FROM notes WHERE sha256 = ?')
        const add = index.prepare('INSERT OR IGNORE INTO notes (day, line, charged) VALUES (?,?,?)')
        for (const item of additions) {
          const row = saved.get(item.sha256)
          const kept = row == null ? null : whole_line(String(row.line))
          if (row != null && (kept === null || !day_line_whole(kept))) {
            drop_broken.run(item.sha256)
          }
          drop_expired.run(item.sha256, cutoff)
          add.run(item.day, item.line, item.charged)
        }
      })
    }
    committed = true
  } finally {
    for (const target of held) blob_release(target)
    if (!committed) {
      for (const item of additions) blob_sweep_one(index, blobs_dir, item.sha256)
    }
  }
  for (const item of additions) {
    if (!item.created) await blob_hardlink_async(path.join(blobs_dir, item.sha256), item.shown)
  }
}

async function folder_files(
  folder: string, blobs_dir: string, recorded: ReadonlyMap<string, number>,
  charged: Set<string>, shown?: string,
): Promise<Map<string, number>> {
  assert(path.isAbsolute(folder), 'a folder is measured in a definite place')
  const measured = new Map<string, number>()
  const names = await blob_files.readdir_async(folder)
  if (shown !== undefined) {
    const visible = await blob_files.readdir_async(shown)
    if (visible.length !== names.length) throw new Error('day inventory changed')
  }
  for (const name of names) {
    const stat = await blob_files.lstat_async(path.join(folder, name))
    let size = stat?.is_file ? stat.size : 0
    if (stat?.is_file && stat.nlink === 1 && shown !== undefined) {
      size = await blob_files.stat_size_async(path.join(shown, name))
      const after = await blob_files.lstat_async(path.join(folder, name))
      if (after?.dev !== stat.dev || after.ino !== stat.ino || after.size !== size ||
          after.nlink !== 1) throw new Error('day file changed')
    }
    if (stat?.is_file && stat.nlink !== 1) {
      const sha = /(?:^|-)([a-f0-9]{64})(?:\.[A-Za-z0-9]+)?$/.exec(name)?.[1] ?? null
      const blob = sha === null ? null : blob_files.lstat_sync(path.join(blobs_dir, sha))
      const linked = blob?.dev === stat.dev && blob.ino === stat.ino
      const bytes = sha === null ? undefined : recorded.get(sha)
      if (!linked) size = 0
      else if (bytes !== undefined) size = Math.min(size, bytes)
      const inode = `${stat.dev}:${stat.ino}`
      if (charged.has(inode)) size = 0
      else if (size > 0) charged.add(inode)
    }
    measured.set(name, size)
  }
  return measured
}

function day_sha_bytes(notes: string): Map<string, number> {
  const recorded = new Map<string, number>()
  for (const line of notes.split('\n')) {
    if (!line) continue
    try {
      const { sha256: sha, bytes } = JSON.parse(line) as { sha256?: unknown; bytes?: unknown }
      if (typeof sha === 'string' && blob_sha_pattern.test(sha) &&
          Number.isSafeInteger(bytes) && Number(bytes) > 0 &&
          Number(bytes) <= voice_day_bytes_max) recorded.set(sha, Number(bytes))
    } catch { continue }
  }
  return recorded
}

const bytes_of = (files: Map<string, number>, ignore = '') =>
  [...files].reduce((sum, [name, size]) => sum + (name === ignore ? 0 : size), 0)

type PrunedDay = { readonly bytes: number; readonly dev: number; readonly ino: number }

async function prune_measure(
  directory: string, today: string, blobs_dir: string,
): Promise<Map<string, PrunedDay | null>> {
  const measured = new Map<string, PrunedDay | null>()
  const root = await folder_hold(directory, false)
  if (root === null) return measured
  const charged = new Set<string>()
  try {
    const names = (await blob_files.readdir_async(root.held))
      .filter((name) => day_pattern.test(name) && name <= today).sort()
    for (const day of [...names].reverse()) {
      const standing = await blob_files.lstat_async(path.join(root.held, day))
      const guard = standing?.is_dir === true
        ? await folder_hold(path.join(directory, day), false).catch(() => null)
        : null
      if (guard === null) {
        measured.set(day, null)
        continue
      }
      try {
        await blob_files.rm_async(path.join(guard.held, 'notes.jsonl.tmp'), true)
        const notes = await notes_read(path.join(directory, day, 'notes.jsonl'), guard.held)
          .catch(() => '')
        const files = await folder_files(guard.held, blobs_dir, day_sha_bytes(notes), charged)
        measured.set(day, { bytes: bytes_of(files), dev: standing!.dev, ino: standing!.ino })
      } finally {
        guard.close()
      }
    }
    return measured
  } finally {
    root.close()
  }
}

export async function voice_prune(
  directory: string,
  today: string,
  log: (line: string) => void,
  blob_root?: string,
  open_index?: Sqlite,
  sweep = true,
): Promise<void> {
  assert(path.isAbsolute(directory), 'voice is pruned in a definite place')
  assert(day_pattern.test(today), 'today is named by its date')
  const { blobs_dir } = store_paths(directory, blob_root)
  const measured = await prune_measure(directory, today, blobs_dir)
  const days = [...measured.keys()].filter((day) => day < today).sort()
  const cutoff = days_before(today, voice_days_kept - 1)
  const today_bytes = measured.get(today)?.bytes ?? 0
  let kept_bytes = days.reduce(
    (sum, day) => sum + (measured.get(day)?.bytes ?? 0),
    Math.max(today_bytes, voice_day_bytes_max),
  )
  const kept = new Set(days)
  let gone = 0
  for (; gone < days.length; gone += 1) {
    const day = days[gone]!
    if (day >= cutoff && kept_bytes <= voice_kept_bytes_max) break
    const before = measured.get(day)
    const standing = blob_files.lstat_sync(path.join(directory, day))
    if (!before || standing === null || !standing.is_dir || standing.dev !== before.dev ||
        standing.ino !== before.ino) continue
    try {
      await blob_files.rm_async(path.join(directory, day), true)
      kept.delete(day)
      kept_bytes -= before.bytes
    } catch (error) {
      log(`voice keep: ${day} was left: ${String(error).slice(0, 120)}`)
    }
  }
  const first = days[gone] ?? today
  assert(days.every((day) => day < today), 'today is never pruned')
  assert(first <= today, "today's rows stay")
  assert(kept_bytes >= voice_day_bytes_max, 'today stays counted as full')
  const dropped = new Set(days.filter((day) => !kept.has(day)))
  voice_indexes_prune(directory, blob_root, today, kept, dropped, open_index, sweep)
}

function sweep_indexes(
  index: Sqlite | null,
  legacy: Sqlite | null,
  blobs_dir: string,
  legacy_blobs: string,
): void {
  const same_blobs = path.resolve(blobs_dir) === path.resolve(legacy_blobs)
  if (index && legacy && same_blobs) {
    blob_sweep_all(index, blobs_dir, legacy)
  } else {
    if (index) blob_sweep_all(index, blobs_dir)
    if (legacy) blob_sweep_all(legacy, legacy_blobs)
  }
}

function voice_sweep(
  directory: string,
  blob_root: string | undefined,
  open_index?: Sqlite,
): void {
  const { blobs_dir, db_file } = store_paths(directory, blob_root)
  const legacy_db = blob_root === undefined ? null : path.join(directory, 'notes.sqlite')
  const legacy_blobs = path.join(directory, blob_directory)
  let index: Sqlite | null = null
  let legacy: Sqlite | null = null
  try {
    if (open_index) index = open_index
    else if (blob_files.lstat_sync(db_file)) index = blob_index_open(db_file, false)
    if (legacy_db !== null && blob_files.lstat_sync(legacy_db)?.is_file) {
      legacy = blob_index_open(legacy_db, false)
    }
    sweep_indexes(index, legacy, blobs_dir, legacy_blobs)
  } finally {
    if (!open_index) index?.close()
    legacy?.close()
  }
}

function voice_indexes_prune(
  directory: string,
  blob_root: string | undefined,
  today: string,
  kept: ReadonlySet<string>,
  dropped: ReadonlySet<string>,
  open_index?: Sqlite,
  sweep = true,
): void {
  const { blobs_dir, db_file } = store_paths(directory, blob_root)
  const legacy_db = blob_root === undefined ? null : path.join(directory, 'notes.sqlite')
  assert(!kept.has(today), 'only days before today are kept or dropped')
  const legacy_blobs = path.join(directory, blob_directory)
  let index: Sqlite | null = null
  let legacy: Sqlite | null = null
  try {
    if (open_index) index = open_index
    else if (blob_files.lstat_sync(db_file)) index = blob_index_open(db_file, false)
    if (legacy_db !== null && blob_files.lstat_sync(legacy_db)?.is_file) {
      legacy = blob_index_open(legacy_db, false)
    }
    const cutoff = days_before(today, voice_days_kept - 1)
    const prune_rows = (db: Sqlite) => {
      if (!db.prepare(has_notes).get()) return
      sqlite_write(db, () => {
        const drop = db.prepare('DELETE FROM notes WHERE day = ?')
        const older = db.prepare('SELECT DISTINCT day FROM notes WHERE day < ?').all(today)
        for (const row of older) {
          const d = String(row.day)
          const kept_folder = kept.has(d)
          const waited = d >= cutoff && !dropped.has(d)
          if (!kept_folder && !waited) drop.run(d)
        }
      })
    }
    if (index) prune_rows(index)
    if (legacy) prune_rows(legacy)
    if (sweep) sweep_indexes(index, legacy, blobs_dir, legacy_blobs)
  } finally {
    if (!open_index) index?.close()
    legacy?.close()
  }
}

function days_before(day: string, count: number): string {
  assert(day_pattern.test(day) && count >= 0, 'a day and a count of days')
  const [year, month, date] = day.split('-').map(Number) as [number, number, number]
  const before = telemetry_day(new Date(year, month - 1, date - count, 12).getTime())
  assert(count === 0 ? before === day : before < day, 'a day before comes before')
  return before
}
