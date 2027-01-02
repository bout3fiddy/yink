import path from 'node:path'
import { file_blob } from '../runtime/runtime'
import { sqlite_open, sqlite_write, type Sqlite } from '../runtime/sqlite'
import { assert } from '../shared/assert'
import { time_real } from '../shared/time'
import { private_folder_ensure } from '../runtime/feed_fs'
import { picture_bytes_max, picture_hash_pattern } from '../shared/board_picture'
import { board_default_id, board_id_pattern } from '../shared/board_session'
import { video_bytes_max, video_hash_pattern } from '../shared/chat_video'
import {
  blob_files, directory_sync, file_head, file_sha256_sync, file_stage_bytes_async,
  file_stage_bytes_sync, file_stage_copy_async, file_stage_copy_sync, file_upload_open_async,
  pictures_directory,
  picture_ages_forget, StorageError, video_name_valid, video_part_pattern, videos_directory,
  video_upload_tracker, type Disk, type StagedUpload, type VideoFile, type VideoUpload,
} from './storage'

export const blob_directory = 'blobs'
export const blob_index_file = 'blobs.sqlite'
export const blob_index_version = 1
export const blob_sha_pattern = /^[a-f0-9]{64}$/
export const blob_link_prefix = '.link-'

const blob_index_damage = Object.assign(new Error('damaged blob index'), { errno: 26 })
const verified_indexes = new Map<string, string>()

const temp_prefix = '.part-'
const obsolete_media_ms = 30 * 24 * 60 * 60 * 1000
const active_temps = new Set<string>()
const active_blobs = new Map<string, number>()
const media_columns = ['session', 'kind', 'sha256', 'bytes', 'modified_ms'] as const
const notes_columns = ['day', 'line', 'charged', 'sha256'] as const

const media_schema = `
  CREATE TABLE IF NOT EXISTS media (
    session TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('picture', 'video')),
    sha256 TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK(bytes > 0),
    modified_ms INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (session, kind, sha256)
  );
  CREATE INDEX IF NOT EXISTS media_sha256 ON media (sha256);
  PRAGMA user_version = ${blob_index_version};
`

export type BoardMedia = Pick<
  Disk,
  | 'picture_hashes'
  | 'picture_read'
  | 'picture_write'
  | 'picture_modified_ms'
  | 'picture_remove'
  | 'video_files'
  | 'video_info'
  | 'video_blob'
  | 'video_upload'
  | 'video_remove'
> & {
  set_active(active: boolean): void
}

function random_hex(bytes = 8): string {
  assert(bytes >= 8 && bytes <= 32, 'temporary names carry enough entropy')
  const out = Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('hex')
  assert(out.length === bytes * 2, 'hex length matches requested byte count')
  return out
}

function dir_check_sync(directory: string, message: string): boolean {
  assert(path.isAbsolute(directory), 'checked directories use absolute paths')
  assert(message.length > 0, 'unsafe directory errors explain the failure')
  const stat = blob_files.lstat_sync(directory)
  if (stat && !stat.is_dir) throw new StorageError(message)
  return stat !== null
}

function dir_ensure_sync(directory: string, message: string): void {
  assert(path.isAbsolute(directory), 'created directories use absolute paths')
  if (!dir_check_sync(directory, message)) blob_files.mkdir_sync(directory)
  assert(dir_check_sync(directory, message), 'ensured directory exists as a real directory')
  private_folder_ensure(directory)
}

async function dir_ensure_async(directory: string, message: string): Promise<void> {
  assert(path.isAbsolute(directory), 'created directories use absolute paths')
  if (!dir_check_sync(directory, message)) await blob_files.mkdir_async(directory)
  assert(dir_check_sync(directory, message), 'ensured directory exists as a real directory')
  private_folder_ensure(directory)
}

function table_has_columns(db: Sqlite, table: 'media' | 'notes', required: readonly string[]) {
  assert(table === 'media' || table === 'notes', 'only known blob tables are inspected')
  const rows = db.prepare(`PRAGMA table_xinfo(${table})`).all()
  const cols = new Set(rows.map((row) => String(row.name)))
  assert(cols.size === rows.length, 'table columns are distinct')
  return required.every((name) => cols.has(name))
}

function blob_index_layout(db: Sqlite): 'empty' | 'migrate' | 'current' {
  const version = db.prepare('PRAGMA user_version').get()?.user_version
  const rows = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND " +
      "substr(lower(name), 1, 7) <> 'sqlite_'",
  ).all()
  const tables = new Set(rows.map((row) => String(row.name)))
  assert(tables.size === rows.length, 'index table names are distinct')
  if (version === 0 && tables.size === 0) return 'empty'
  if (version !== 0 && version !== blob_index_version) {
    throw new StorageError('Unknown blob index version.')
  }
  const allowed = version === 0
    ? new Set(['media', 'notes', 'media_imported'])
    : new Set(['media', 'notes'])
  if ((!tables.has('media') && !tables.has('notes')) ||
      [...tables].some((name) => !allowed.has(name))) {
    throw new StorageError('Invalid blob index.')
  }
  if (tables.has('media') && !table_has_columns(db, 'media', media_columns)) {
    throw new StorageError('Invalid blob index.')
  }
  if (tables.has('notes') && !table_has_columns(db, 'notes', notes_columns)) {
    throw new StorageError('Invalid blob index.')
  }
  assert(version === 0 || version === blob_index_version, 'index version is checked')
  return version === 0 ? 'migrate' : 'current'
}

function sqlite_damage(error: unknown): boolean {
  const sqlite = error as { code?: unknown; errno?: unknown; errcode?: unknown } | null
  if (sqlite?.code === 'SQLITE_CORRUPT' || sqlite?.code === 'SQLITE_NOTADB' ||
      sqlite?.code === 'SQLITE_IOERR_SHORT_READ') return true
  if ([sqlite?.errno, sqlite?.errcode].some((value) => value === 522)) return true
  return [sqlite?.errno, sqlite?.errcode].some((value) =>
    typeof value === 'number' && ((value & 0xff) === 11 || (value & 0xff) === 26))
}

function blob_index_intact(db: Sqlite): boolean {
  return db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check === 'ok'
}

function blob_index_open_checked(file: string, create: boolean): Sqlite {
  assert(path.isAbsolute(file), 'blob index lives at an absolute path')
  assert(create || blob_files.lstat_sync(file) !== null, 'only an existing index is checked')
  if (create && !blob_files.lstat_sync(file)) blob_files.create_sync(file)
  const db = sqlite_open(file)
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000;')
    const stat = blob_files.lstat_sync(file)
    assert(stat?.is_file === true, 'an opened blob index has a file')
    assert(stat.size >= 0, 'an opened index has a size')
    const identity = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtime_ms}`
    let layout: ReturnType<typeof blob_index_layout>
    try {
      layout = blob_index_layout(db)
    } catch (error) {
      if (!(error instanceof StorageError) || blob_index_intact(db)) throw error
      throw blob_index_damage
    }
    assert(layout === 'empty' || layout === 'migrate' || layout === 'current', 'a known layout')
    if (verified_indexes.get(file) !== identity && !blob_index_intact(db)) {
      throw blob_index_damage
    }
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;')
    if (layout === 'migrate') {
      sqlite_write(db, () => {
        db.exec(
          `DROP TABLE IF EXISTS media_imported; PRAGMA user_version = ${blob_index_version};`,
        )
      })
    }
    verified_indexes.set(file, identity)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function blob_index_set_aside(file: string): void {
  assert(path.isAbsolute(file), 'a damaged blob index is kept by its full path')
  const kept = `${file}.damaged-${random_hex()}`
  for (const suffix of ['-journal', '-wal', '-shm', '']) {
    const part = file + suffix
    if (blob_files.lstat_sync(part)) blob_files.rename_sync(part, kept + suffix)
  }
  directory_sync(path.dirname(file))
}

function blob_index_locations(root: string): { directory: string; session: string }[] {
  assert(path.isAbsolute(root), 'board media is found under an absolute root')
  const locations = [{ directory: root, session: board_default_id }]
  const parent = path.join(root, 'sessions')
  if (!blob_files.lstat_sync(parent)?.is_dir) return locations
  for (const name of blob_files.readdir_sync(parent).sort()) {
    const directory = path.join(parent, name)
    if (name !== board_default_id && board_id_pattern.test(name) &&
        blob_files.lstat_sync(directory)?.is_dir) {
      locations.push({ directory, session: name })
    }
  }
  assert(
    locations.every((location) => board_id_pattern.test(location.session)),
    'every board has a well-formed session',
  )
  return locations
}

function blob_index_rebuild(db: Sqlite, root: string): void {
  assert(path.isAbsolute(root), 'rebuilt board media lives under an absolute root')
  const blobs_dir = path.join(root, blob_directory)
  db.exec(media_schema)
  assert(has_table(db, 'media'), 'the rebuilt index holds media')
  for (const { directory, session } of blob_index_locations(root)) {
    board_reconcile(db, blobs_dir, directory, session, true)
  }
}

export function blob_index_open(file: string, create = false): Sqlite {
  assert(path.isAbsolute(file), 'blob index lives at an absolute path')
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const part = blob_files.lstat_sync(file + suffix)
    if (part && (!part.is_file || part.nlink !== 1)) {
      throw new StorageError('Invalid blob index.')
    }
  }
  const stat = blob_files.lstat_sync(file)
  const existed = stat !== null
  const damaged = stat !== null && stat.size > 0 &&
    Buffer.from(file_head(file, 16)).toString('latin1') !== 'SQLite format 3\0'
  try {
    if (damaged) throw blob_index_damage
    return blob_index_open_checked(file, create)
  } catch (error) {
    if (!existed || !sqlite_damage(error)) throw error
  }

  assert(existed, 'only an existing blob index is kept aside')
  blob_index_set_aside(file)
  blob_files.create_sync(file)
  assert(blob_files.lstat_sync(file) !== null, 'a fresh blob index replaces the damaged one')
  let db: Sqlite | undefined
  try {
    db = blob_index_open_checked(file, false)
    if (path.basename(file) === blob_index_file) blob_index_rebuild(db, path.dirname(file))
    return db
  } catch (error) {
    db?.close()
    for (const suffix of ['', '-journal', '-wal', '-shm']) blob_files.rm_sync(file + suffix)
    assert(blob_files.lstat_sync(file) === null, 'the failed rebuilt index is removed')
    verified_indexes.delete(file)
    directory_sync(path.dirname(file))
    throw error
  }
}

function has_table(db: Sqlite, name: 'media' | 'notes'): boolean {
  assert(name === 'media' || name === 'notes', 'only known blob tables are queried')
  const row = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name)
  assert(row === undefined || row === null || typeof row === 'object', 'master lookup yields row')
  return Boolean(row)
}

export function blob_hold(target: string): void {
  assert(path.isAbsolute(target), 'a held blob is an absolute file')
  const holds = active_blobs.get(target) ?? 0
  assert(holds >= 0, 'blob hold counts never go negative')
  active_blobs.set(target, holds + 1)
}

export function blob_release(target: string): void {
  assert(path.isAbsolute(target), 'a released blob is an absolute file')
  const holds = active_blobs.get(target)
  assert(holds !== undefined && holds > 0, 'a released blob was held')
  if (holds === 1) active_blobs.delete(target)
  else active_blobs.set(target, holds - 1)
}

const voice_day_pattern = /^\d{4}-\d{2}-\d{2}$/

function voice_named_shas(blobs_dir: string): Set<string> | null {
  assert(path.isAbsolute(blobs_dir), 'voice notes sit beside the blobs directory')
  const root = path.dirname(blobs_dir)
  const named = new Set<string>()
  for (const folder of new Set([path.join(root, 'telemetry', 'voice'), root])) {
    let days: string[]
    try {
      if (blob_files.lstat_sync(folder)?.is_dir !== true) continue
      days = blob_files.readdir_sync(folder)
    } catch {
      return null
    }
    for (const day of days) {
      if (!voice_day_pattern.test(day)) continue
      const notes = path.join(folder, day, 'notes.jsonl')
      let text: string
      try {
        if (blob_files.lstat_sync(notes)?.is_file !== true) continue
        text = blob_files.read_text_sync(notes)
      } catch {
        return null
      }
      for (const line of text.split('\n')) {
        if (!line) continue
        let entry: unknown
        try {
          entry = JSON.parse(line)
        } catch {
          continue
        }
        const sha = (entry as { sha256?: unknown } | null)?.sha256
        if (typeof sha === 'string' && blob_sha_pattern.test(sha)) named.add(sha)
      }
    }
  }
  assert([...named].every((sha) => blob_sha_pattern.test(sha)), 'a named sound has its hash')
  return named
}

export function blob_sweep_one(db: Sqlite, blobs_dir: string, sha256: string): void {
  assert(path.isAbsolute(blobs_dir), 'blobs live in an absolute directory')
  assert(blob_sha_pattern.test(sha256), 'a swept blob is named by sha256')
  if (has_table(db, 'media') &&
      db.prepare('SELECT 1 FROM media WHERE sha256 = ? LIMIT 1').get(sha256)) {
    return
  }
  if (has_table(db, 'notes') &&
      db.prepare('SELECT 1 FROM notes WHERE sha256 = ? LIMIT 1').get(sha256)) {
    return
  }
  const voice = voice_named_shas(blobs_dir)
  if (voice === null || voice.has(sha256)) return
  const file = path.join(blobs_dir, sha256)
  if (active_blobs.has(file)) return
  const stat = blob_files.lstat_sync(file)
  if (stat?.is_file && stat.nlink > 1) return
  blob_files.rm_sync(file)
}

export function blob_sweep_all(
  db: Sqlite, blobs_dir: string, also: Sqlite | null = null,
): void {
  assert(path.isAbsolute(blobs_dir), 'blobs live in an absolute directory')
  if (!dir_check_sync(blobs_dir, 'Unsafe blobs directory.')) return
  const media_q = has_table(db, 'media')
    ? db.prepare('SELECT 1 FROM media WHERE sha256 = ? LIMIT 1')
    : null
  const notes_q = has_table(db, 'notes')
    ? db.prepare('SELECT 1 FROM notes WHERE sha256 = ? LIMIT 1')
    : null
  const also_media_q = also !== null && has_table(also, 'media')
    ? also.prepare('SELECT 1 FROM media WHERE sha256 = ? LIMIT 1')
    : null
  const also_notes_q = also !== null && has_table(also, 'notes')
    ? also.prepare('SELECT 1 FROM notes WHERE sha256 = ? LIMIT 1')
    : null
  const voice = voice_named_shas(blobs_dir)
  if (voice === null) return
  for (const name of blob_files.readdir_sync(blobs_dir)) {
    const file = path.join(blobs_dir, name)
    if (name.startsWith(temp_prefix) || name.startsWith(blob_link_prefix)) {
      if (!active_temps.has(file)) blob_files.rm_sync(file)
      continue
    }
    if (!blob_sha_pattern.test(name)) continue
    if (media_q?.get(name) || notes_q?.get(name) ||
        also_media_q?.get(name) || also_notes_q?.get(name) || voice.has(name)) continue
    if (active_blobs.has(file)) continue
    const stat = blob_files.lstat_sync(file)
    if (stat?.is_file && stat.nlink > 1) continue
    blob_files.rm_sync(file)
  }
  assert(blob_files.lstat_sync(blobs_dir)?.is_dir === true, 'swept the blobs directory itself')
}

const link_unsupported_codes = ['EPERM', 'ENOSYS', 'EOPNOTSUPP', 'ENOTSUP', 'EXDEV', 'EMLINK']

function link_unavailable(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return code !== undefined && link_unsupported_codes.includes(code)
}

function blob_link_once_sync(from: string, to: string): boolean {
  assert(path.isAbsolute(from) && path.isAbsolute(to), 'blob links use absolute paths')
  assert(from !== to, 'a blob is linked from a distinct path')
  try {
    blob_files.link_sync(from, to)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    if (link_unavailable(error)) return false
    throw error
  }
}

export async function blob_link_once_async(from: string, to: string): Promise<boolean> {
  assert(path.isAbsolute(from) && path.isAbsolute(to), 'blob links use absolute paths')
  assert(from !== to, 'a blob is linked from a distinct path')
  try {
    await blob_files.link_async(from, to)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    if (link_unavailable(error)) return false
    throw error
  }
}

function blob_publish_sync(
  db: Sqlite, blobs_dir: string, sha256: string, bytes: Uint8Array,
): string {
  assert(path.isAbsolute(blobs_dir) && blob_sha_pattern.test(sha256), 'publish targets one blob')
  assert(bytes.byteLength > 0, 'a published blob has bytes')
  dir_ensure_sync(blobs_dir, 'Unsafe blobs directory.')
  const target = path.join(blobs_dir, sha256)
  const temp = path.join(blobs_dir, `${temp_prefix}${random_hex()}`)
  active_temps.add(temp)
  try {
    file_stage_bytes_sync(temp, bytes)
    const created = blob_link_once_sync(temp, target)
    if (!created && !blob_sealed_sync(target, sha256, bytes.byteLength)) {
      blob_target_replace_sync(blobs_dir, target, temp)
      blob_mirrors_repair(db, blobs_dir, target, sha256)
    }
  } finally {
    blob_files.rm_sync(temp)
    active_temps.delete(temp)
  }
  directory_sync(blobs_dir)
  return target
}

function blob_file_checked(
  file: string, max_bytes: number,
): { sha256: string; bytes: number } | null {
  assert(path.isAbsolute(file), 'hashed blob uses an absolute path')
  assert(max_bytes > 0, 'hashed blob size is bounded')
  try {
    return file_sha256_sync(file, max_bytes)
  } catch {
    return null
  }
}

function blob_sealed_sync(target: string, sha256: string, expected_bytes: number): boolean {
  assert(path.isAbsolute(target) && blob_sha_pattern.test(sha256), 'a sealed blob is named')
  const stat = blob_files.lstat_sync(target)
  return stat?.is_file === true && stat.size === expected_bytes &&
    blob_file_checked(target, expected_bytes)?.sha256 === sha256
}

function video_saved_ms(db: Sqlite, session: string, sha256: string): number | null {
  assert(board_id_pattern.test(session), 'saved video date belongs to one board')
  if (!has_table(db, 'media')) return null
  const row = db.prepare(
    "SELECT modified_ms FROM media WHERE session = ? AND kind = 'video' AND sha256 = ?",
  ).get(session, sha256)
  return row ? Number(row.modified_ms) : null
}

function blob_mirrors_repair(
  db: Sqlite, blobs_dir: string, target: string, sha256: string,
): void {
  assert(path.isAbsolute(blobs_dir), 'repaired mirrors live under an absolute root')
  const root = path.dirname(blobs_dir)
  const blob = blob_files.lstat_sync(target)
  assert(blob?.is_file === true, 'a repaired blob is a regular file')
  const blob_ms = Math.round(blob.mtime_ms)
  for (const { directory, session } of blob_index_locations(root)) {
    const picture = path.join(directory, pictures_directory, sha256)
    if (blob_files.lstat_sync(picture)?.is_file === true) blob_hardlink_sync(target, picture)
    const video = path.join(directory, videos_directory, sha256)
    const mirror = blob_files.lstat_sync(video)
    if (mirror?.is_file !== true) continue
    const checked = media_file_checked(video, sha256, video_bytes_max)
    if (checked !== null) {
      if (checked.modified_ms === blob_ms) blob_hardlink_sync(target, video)
      continue
    }
    const saved_ms = video_saved_ms(db, session, sha256) ?? blob_ms
    blob_mirror_copy_sync(target, video, blob.size, saved_ms)
  }
}

export async function blob_publish_async(
  index: Sqlite, blobs_dir: string, sha256: string, bytes: Uint8Array,
): Promise<string> {
  assert(path.isAbsolute(blobs_dir) && blob_sha_pattern.test(sha256), 'publish targets one blob')
  assert(bytes.byteLength > 0, 'a published blob has bytes')
  await dir_ensure_async(blobs_dir, 'Unsafe blobs directory.')
  const target = path.join(blobs_dir, sha256)
  const temp = path.join(blobs_dir, `${temp_prefix}${random_hex()}`)
  blob_hold(target)
  active_temps.add(temp)
  let published = false
  try {
    try {
      await file_stage_bytes_async(temp, bytes)
      const created = await blob_link_once_async(temp, target)
      if (!created) {
        const stat = blob_files.lstat_sync(target)
        const whole = stat?.is_file === true && stat.size === bytes.byteLength &&
          blob_file_checked(target, bytes.byteLength)?.sha256 === sha256
        if (!whole) await blob_files.rename_async(temp, target)
      }
    } finally {
      try {
        await blob_files.rm_async(temp)
      } finally {
        active_temps.delete(temp)
      }
    }
    directory_sync(blobs_dir)
    published = true
    return target
  } finally {
    if (!published) {
      blob_release(target)
      blob_sweep_one(index, blobs_dir, sha256)
    }
  }
}

async function blob_publish_file_async(
  blobs_dir: string, sha256: string, staged_file: string,
): Promise<{ target: string; created: boolean }> {
  assert(path.isAbsolute(blobs_dir) && path.isAbsolute(staged_file), 'staged path is absolute')
  assert(blob_sha_pattern.test(sha256), 'publish targets one sha256 blob')
  await dir_ensure_async(blobs_dir, 'Unsafe blobs directory.')
  const target = path.join(blobs_dir, sha256)
  blob_hold(target)
  let published = false
  try {
    const staged = blob_files.lstat_sync(staged_file)
    if (!staged || !staged.is_file) throw new StorageError('The video partial is gone.')
    const size_bytes = staged.size
    assert(size_bytes > 0 && size_bytes <= video_bytes_max, 'staged video is bounded')
    let created = await blob_link_once_async(staged_file, target)
    if (!created) {
      const stat = blob_files.lstat_sync(target)
      const whole = stat?.is_file === true && stat.size === size_bytes &&
        blob_file_checked(target, size_bytes)?.sha256 === sha256
      if (!whole) {
        await blob_target_replace_async(blobs_dir, target, staged_file)
        created = true
      }
    }
    directory_sync(blobs_dir)
    published = true
    return { target, created }
  } finally {
    if (!published) blob_release(target)
  }
}

function blob_hardlink_sync(target: string, dest: string): void {
  assert(path.isAbsolute(target) && path.isAbsolute(dest), 'mirror links use absolute paths')
  const want = blob_files.lstat_sync(target)
  assert(want?.is_file === true, 'only regular sealed blobs are mirrored')
  const have = blob_files.lstat_sync(dest)
  if (have?.is_file && have.dev === want.dev && have.ino === want.ino) return
  const temp = path.join(path.dirname(dest), `${blob_link_prefix}${random_hex()}`)
  active_temps.add(temp)
  try {
    try {
      blob_files.link_sync(target, temp)
    } catch (error) {
      if (!link_unavailable(error)) throw error
      file_stage_copy_sync(target, temp, want.size, Math.round(want.mtime_ms))
    }
    blob_files.rename_sync(temp, dest)
  } finally {
    blob_files.rm_sync(temp)
    active_temps.delete(temp)
  }
}

export async function blob_hardlink_async(target: string, dest: string): Promise<void> {
  assert(path.isAbsolute(target) && path.isAbsolute(dest), 'mirror links use absolute paths')
  const want = await blob_files.lstat_async(target)
  if (want?.is_file !== true) throw new StorageError('The shared media blob is gone.')
  const have = await blob_files.lstat_async(dest)
  if (have?.is_file && have.dev === want.dev && have.ino === want.ino) return
  const temp = path.join(path.dirname(dest), `${blob_link_prefix}${random_hex()}`)
  active_temps.add(temp)
  try {
    try {
      await blob_files.link_async(target, temp)
    } catch (error) {
      if (!link_unavailable(error)) throw error
      await file_stage_copy_async(target, temp, want.size, Math.round(want.mtime_ms))
    }
    await blob_files.rename_async(temp, dest)
  } finally {
    await blob_files.rm_async(temp)
    active_temps.delete(temp)
  }
}

type MediaKind = 'picture' | 'video'

type ExistingRow = {
  kind: MediaKind
  sha256: string
  bytes: number
  modified_ms: number
}

type AdoptedEntry = {
  kind: MediaKind
  sha256: string
  bytes: number
  modified_ms: number
  file: string
  source?: string
  from_blob: boolean
}

type ReconcilePlan = {
  upsert: AdoptedEntry[]
  remove: ExistingRow[]
  unlink: string[]
}

function media_rows_of(db: Sqlite, session: string): Map<string, ExistingRow> {
  assert(board_id_pattern.test(session), 'queried media rows belong to one board')
  const existing = new Map<string, ExistingRow>()
  if (!has_table(db, 'media')) return existing
  const rows = db.prepare(
    'SELECT kind, sha256, bytes, modified_ms FROM media WHERE session = ?',
  ).all(session)
  for (const row of rows) {
    const kind: MediaKind = row.kind === 'picture' ? 'picture' : 'video'
    const sha256 = String(row.sha256)
    existing.set(`${kind}:${sha256}`, {
      kind, sha256, bytes: Number(row.bytes), modified_ms: Number(row.modified_ms),
    })
  }
  assert(existing.size === rows.length, 'each media row has a unique key per board')
  return existing
}

function media_file_checked(
  file: string, name: string, max_bytes: number,
): { bytes: number; modified_ms: number } | null {
  assert(path.isAbsolute(file), 'checked media uses an absolute path')
  const stat = blob_files.lstat_sync(file)
  if (!stat?.is_file || stat.size === 0 || stat.size > max_bytes) return null
  const checked = blob_file_checked(file, max_bytes)
  return checked !== null && checked.bytes === stat.size && checked.sha256 === name
    ? { bytes: checked.bytes, modified_ms: Math.round(stat.mtime_ms) }
    : null
}

function mirror_whole_elsewhere(
  blobs_dir: string, board_dir: string, subdir: string, name: string, max_bytes: number,
): { file: string; bytes: number; modified_ms: number } | null {
  assert(path.isAbsolute(blobs_dir), 'the blobs directory is absolute')
  const root = path.dirname(blobs_dir)
  for (const { directory } of blob_index_locations(root)) {
    if (directory === board_dir) continue
    const file = path.join(directory, subdir, name)
    const checked = media_file_checked(file, name, max_bytes)
    if (checked !== null) {
      assert(path.isAbsolute(file), 'a found mirror is absolute')
      return { file, ...checked }
    }
  }
  return null
}

function board_media_source(
  file: string, blobs_dir: string, board_dir: string, subdir: string, name: string,
  blob: ReturnType<typeof blob_files.lstat_sync>, max_bytes: number,
): { bytes: number; modified_ms: number; file: string | null; mirror: boolean } | null {
  assert(path.isAbsolute(file), 'a mirrored media file is absolute')
  const mirror = media_file_checked(file, name, max_bytes)
  if (mirror !== null) return { ...mirror, file: null, mirror: true }
  const from_blob = blob?.is_file
    ? media_file_checked(path.join(blobs_dir, name), name, max_bytes) : null
  if (from_blob !== null) return { ...from_blob, file: null, mirror: false }
  const other = mirror_whole_elsewhere(blobs_dir, board_dir, subdir, name, max_bytes)
  if (other === null) return null
  assert(path.isAbsolute(other.file), 'a repaired mirror is absolute')
  return { ...other, file: other.file, mirror: false }
}

function board_reconcile_plan(
  existing: Map<string, ExistingRow>, blobs_dir: string, board_dir: string, adopt = false,
  fresh_wm: number | null = null,
): ReconcilePlan {
  assert(path.isAbsolute(blobs_dir) && path.isAbsolute(board_dir), 'reconcile paths are absolute')
  const upsert: AdoptedEntry[] = []
  const unlink: string[] = []
  const present = new Set<string>()
  const folders = [
    [pictures_directory, 'picture', picture_hash_pattern, picture_bytes_max],
    [videos_directory, 'video', video_hash_pattern, video_bytes_max],
  ] as const
  for (const [subdir, kind, pattern, max_bytes] of folders) {
    const dir = path.join(board_dir, subdir)
    if (!dir_check_sync(dir, `Unsafe ${subdir} directory.`)) continue
    for (const name of blob_files.readdir_sync(dir).sort()) {
      const file = path.join(dir, name)
      if (name.startsWith(blob_link_prefix)) {
        if (!active_temps.has(file)) unlink.push(file)
        continue
      }
      if (!pattern.test(name)) continue
      const key = `${kind}:${name}`
      const row = existing.get(key)
      const stat = blob_files.lstat_sync(file)
      if (!stat) continue
      const blob = blob_files.lstat_sync(path.join(blobs_dir, name))
      const linked = Boolean(
        stat.is_file && blob?.is_file && stat.dev === blob.dev && stat.ino === blob.ino,
      )
      if (linked && !adopt) {
        if (row) {
          const whole = media_file_checked(path.join(blobs_dir, name), name, max_bytes)
          if (whole !== null) {
            present.add(key)
            continue
          }
        } else if (time_real.now_ms() - stat.mtime_ms >= obsolete_media_ms ||
            (fresh_wm !== null && stat.mtime_ms > fresh_wm)) {
          unlink.push(file)
          continue
        }
      }
      const found = board_media_source(
        file, blobs_dir, board_dir, subdir, name, blob, max_bytes,
      )
      if (found === null) {
        if (kind === 'video') continue
        const invalid = !stat.is_file || stat.size === 0 || stat.size > max_bytes
        throw new StorageError(invalid ? 'Invalid picture file.' : `Picture ${name} is damaged.`)
      }
      present.add(key)
      const modified_ms = found.mirror || !row ? found.modified_ms : row.modified_ms
      upsert.push({
        kind,
        sha256: name,
        bytes: found.bytes,
        modified_ms,
        file,
        ...(found.file === null ? {} : { source: found.file }),
        from_blob: !found.mirror,
      })
    }
  }
  const remove = [...existing.entries()]
    .filter(([key]) => !present.has(key))
    .map(([, row]) => row)
  assert(upsert.every((entry) => entry.bytes > 0), 'adopted entries have positive bytes')
  return { upsert, remove, unlink }
}

function blob_seal_file_sync(
  db: Sqlite, blobs_dir: string, entry: AdoptedEntry,
): boolean {
  assert(path.isAbsolute(blobs_dir) && path.isAbsolute(entry.file), 'seal paths are absolute')
  assert(blob_sha_pattern.test(entry.sha256) && entry.bytes > 0, 'sealed blob has hash and size')
  const target = path.join(blobs_dir, entry.sha256)
  const origin = entry.source ?? entry.file
  assert(path.isAbsolute(origin), 'a sealed blob source is absolute')
  const existing = blob_files.lstat_sync(target)
  if (existing) {
    if (!existing.is_file) {
      throw new StorageError('Invalid blob file.')
    }
    if (existing.size === entry.bytes) {
      const max_bytes = entry.kind === 'picture' ? picture_bytes_max : video_bytes_max
      const checked = blob_file_checked(target, max_bytes)
      if (checked?.sha256 === entry.sha256 && checked.bytes === entry.bytes) return false
    }
    const repair = path.join(blobs_dir, `${temp_prefix}${random_hex()}`)
    active_temps.add(repair)
    try {
      file_stage_copy_sync(origin, repair, entry.bytes, entry.modified_ms)
      blob_files.rename_sync(repair, target)
    } finally {
      blob_files.rm_sync(repair)
      active_temps.delete(repair)
    }
    directory_sync(blobs_dir)
    blob_mirrors_repair(db, blobs_dir, target, entry.sha256)
    return true
  }
  dir_ensure_sync(blobs_dir, 'Unsafe blobs directory.')
  const temp = path.join(blobs_dir, `${temp_prefix}${random_hex()}`)
  active_temps.add(temp)
  try {
    file_stage_copy_sync(origin, temp, entry.bytes, entry.modified_ms)
    if (blob_link_once_sync(temp, target)) return true
    if (blob_files.lstat_sync(target) !== null) return false
    blob_target_replace_sync(blobs_dir, target, temp)
    return true
  } finally {
    blob_files.rm_sync(temp)
    active_temps.delete(temp)
  }
}

function blob_target_replace_sync(
  blobs_dir: string, target: string, source: string,
): void {
  assert(path.isAbsolute(blobs_dir) && path.isAbsolute(target), 'replaced blob paths are absolute')
  assert(path.isAbsolute(source) && path.dirname(target) === blobs_dir, 'source and blob named')
  const temp = path.join(blobs_dir, `${temp_prefix}${random_hex()}`)
  active_temps.add(temp)
  try {
    try {
      blob_files.link_sync(source, temp)
    } catch (error) {
      if (!link_unavailable(error)) throw error
      const stat = blob_files.lstat_sync(source)
      assert(stat?.is_file === true, 'a replaced blob source is a regular file')
      file_stage_copy_sync(source, temp, stat.size, Math.round(stat.mtime_ms))
    }
    blob_files.rename_sync(temp, target)
  } finally {
    blob_files.rm_sync(temp)
    active_temps.delete(temp)
  }
  directory_sync(blobs_dir)
}

export async function blob_target_replace_async(
  blobs_dir: string, target: string, source: string,
): Promise<void> {
  assert(path.isAbsolute(blobs_dir) && path.isAbsolute(target), 'replaced blob paths are absolute')
  assert(path.isAbsolute(source) && path.dirname(target) === blobs_dir, 'source and blob named')
  const temp = path.join(blobs_dir, `${temp_prefix}${random_hex()}`)
  active_temps.add(temp)
  try {
    try {
      await blob_files.link_async(source, temp)
    } catch (error) {
      if (!link_unavailable(error)) throw error
      const stat = await blob_files.lstat_async(source)
      assert(stat?.is_file === true, 'a replaced blob source is a regular file')
      await file_stage_copy_async(source, temp, stat.size, Math.round(stat.mtime_ms))
    }
    await blob_files.rename_async(temp, target)
  } finally {
    await blob_files.rm_async(temp)
    active_temps.delete(temp)
  }
  directory_sync(blobs_dir)
}

function blob_mirror_copy_sync(
  target: string, dest: string, bytes: number, modified_ms: number,
): void {
  assert(path.isAbsolute(target) && path.isAbsolute(dest), 'copied mirror paths are absolute')
  assert(bytes > 0, 'a copied mirror has bytes')
  const temp = path.join(path.dirname(dest), `${blob_link_prefix}${random_hex()}`)
  active_temps.add(temp)
  try {
    file_stage_copy_sync(target, temp, bytes, modified_ms)
    blob_files.rename_sync(temp, dest)
  } finally {
    blob_files.rm_sync(temp)
    active_temps.delete(temp)
  }
}

function board_reconcile_finish(blobs_dir: string, plan: ReconcilePlan): void {
  assert(path.isAbsolute(blobs_dir), 'finished reconcile targets an absolute blobs dir')
  const touched = new Set<string>()
  for (const entry of plan.upsert) {
    const target = path.join(blobs_dir, entry.sha256)
    if (entry.kind === 'video') {
      const stat = blob_files.lstat_sync(target)
      assert(stat?.is_file === true, 'a sealed video blob exists before mirroring')
      if (!entry.from_blob && entry.modified_ms > Math.round(stat.mtime_ms)) {
        blob_target_replace_sync(blobs_dir, target, entry.file)
      }
      const dated = blob_files.lstat_sync(target)
      if (dated && Math.round(dated.mtime_ms) === entry.modified_ms) {
        blob_hardlink_sync(target, entry.file)
      } else if (entry.from_blob) {
        blob_mirror_copy_sync(target, entry.file, entry.bytes, entry.modified_ms)
      }
    } else {
      blob_hardlink_sync(target, entry.file)
    }
    touched.add(path.dirname(entry.file))
  }
  for (const file of plan.unlink) {
    blob_files.rm_sync(file)
    touched.add(path.dirname(file))
  }
  for (const dir of touched) directory_sync(dir)
  assert(plan.unlink.every((file) => !blob_files.lstat_sync(file)), 'unowned mirror links are gone')
}

function board_reconcile(
  db: Sqlite, blobs_dir: string, board_dir: string, session: string, adopt = false,
): void {
  assert(path.isAbsolute(blobs_dir) && path.isAbsolute(board_dir), 'reconcile paths are absolute')
  assert(board_id_pattern.test(session), 'reconciled media belongs to one board')
  const has_media = has_table(db, 'media')
  const index_file = path.join(path.dirname(blobs_dir), blob_index_file)
  const fresh_wm = blob_files.lstat_sync(`${index_file}-wal`)?.mtime_ms ??
    blob_files.lstat_sync(index_file)?.mtime_ms ?? null
  const plan = board_reconcile_plan(
    media_rows_of(db, session), blobs_dir, board_dir, adopt || !has_media, fresh_wm,
  )
  const sealed: string[] = []
  try {
    for (const entry of plan.upsert) {
      if (blob_seal_file_sync(db, blobs_dir, entry)) sealed.push(entry.sha256)
    }
    if (sealed.length > 0) directory_sync(blobs_dir)
    if (!has_media || plan.upsert.length > 0 || plan.remove.length > 0) {
      sqlite_write(db, () => {
        if (!has_media) db.exec(media_schema)
        if (plan.upsert.length > 0) {
          const put = db.prepare(`
            INSERT INTO media (session, kind, sha256, bytes, modified_ms)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(session, kind, sha256) DO UPDATE
              SET bytes = excluded.bytes, modified_ms = excluded.modified_ms
          `)
          for (const e of plan.upsert) put.run(session, e.kind, e.sha256, e.bytes, e.modified_ms)
        }
        if (plan.remove.length > 0) {
          const drop = db.prepare(
            'DELETE FROM media WHERE session = ? AND kind = ? AND sha256 = ?',
          )
          for (const r of plan.remove) drop.run(session, r.kind, r.sha256)
        }
      })
    }
  } catch (error) {
    for (const sha256 of sealed) blob_sweep_one(db, blobs_dir, sha256)
    throw error
  }
  if (!adopt) board_reconcile_finish(blobs_dir, plan)
}

function video_partials(vid_dir: string): VideoFile[] {
  assert(path.isAbsolute(vid_dir), 'video partials live in an absolute directory')
  if (!dir_check_sync(vid_dir, 'Unsafe videos directory.')) return []
  const list: VideoFile[] = []
  for (const name of blob_files.readdir_sync(vid_dir)) {
    if (!video_part_pattern.test(name)) continue
    const stat = blob_files.lstat_sync(path.join(vid_dir, name))
    if (!stat?.is_file || stat.size > video_bytes_max) continue
    list.push({ name, bytes: stat.size, modified_ms: stat.mtime_ms })
  }
  assert(list.every((f) => video_part_pattern.test(f.name)), 'listed partials match part format')
  return list
}

type UploadContext = {
  blobs_dir: string
  vid_dir: string
  session: string
  use: <T>(create: boolean, work: (db: Sqlite) => T) => T
  use_existing: <T>(work: (db: Sqlite) => T) => T | undefined
}

type VideoPrior = {
  bytes: number
  modified_ms: number
  mirror_ms: number | null
  target_id: string | null
}

type VideoKeep = { key: string; prior: VideoPrior | null; active: number; completed: number }
type VideoKeepOutcome = 'none' | 'rollback' | 'restore'
const video_keep_waves = new Map<string, VideoKeep>()

function video_keep_begin(ctx: UploadContext, hash: string): VideoKeep {
  assert(path.isAbsolute(ctx.blobs_dir) && video_hash_pattern.test(hash), 'a keep has a key')
  const key = `${ctx.blobs_dir}\0${ctx.session}\0${hash}`
  const existing = video_keep_waves.get(key)
  if (existing !== undefined) {
    existing.active += 1
    return existing
  }
  const row = ctx.use_existing((db) => has_table(db, 'media') && db.prepare(
    "SELECT bytes, modified_ms FROM media WHERE session = ? AND kind = 'video' AND sha256 = ?",
  ).get(ctx.session, hash))
  const mirror = blob_files.lstat_sync(path.join(ctx.vid_dir, hash))
  const target = blob_files.lstat_sync(path.join(ctx.blobs_dir, hash))
  const prior: VideoPrior | null = row ? {
    bytes: Number(row.bytes),
    modified_ms: Number(row.modified_ms),
    mirror_ms: mirror?.is_file ? Math.round(mirror.mtime_ms) : null,
    target_id: target?.is_file ? `${target.dev}:${target.ino}` : null,
  } : null
  const keep = { key, prior, active: 1, completed: 0 }
  video_keep_waves.set(key, keep)
  return keep
}

function video_keep_finish(keep: VideoKeep, kept: boolean): VideoKeepOutcome {
  keep.active -= 1
  assert(keep.active >= 0, 'a finished video keep leaves its wave once')
  if (kept) keep.completed += 1
  if (keep.active > 0) return 'none'
  video_keep_waves.delete(keep.key)
  if (keep.completed > 0) return 'none'
  return keep.prior === null ? 'rollback' : 'restore'
}

function video_keep_settle(
  ctx: UploadContext, hash: string, keep: VideoKeep, kept: boolean,
): void {
  const outcome = video_keep_finish(keep, kept)
  if (outcome === 'rollback') video_rollback(ctx, hash)
  else if (outcome === 'restore') video_restore_prior(ctx, hash, keep)
}

async function video_publish_kept(
  ctx: UploadContext, part: string, hash: string, size_bytes: number,
  stamp: () => number, signal: AbortSignal | undefined,
): Promise<void> {
  assert(video_hash_pattern.test(hash), 'a published video is named by its hash')
  assert(size_bytes > 0 && size_bytes <= video_bytes_max, 'a published video is bounded')
  const { target, created } = await blob_publish_file_async(ctx.blobs_dir, hash, part)
  assert(video_part_pattern.test(path.basename(part)), 'a published video keeps its partial')
  const keep = video_keep_begin(ctx, hash)
  let committed = false
  try {
    if (signal?.aborted) return
    await video_mirror_link(ctx.vid_dir, target, part, hash, created, stamp())
    if (signal?.aborted) return
    if (blob_files.lstat_sync(path.join(ctx.vid_dir, hash))?.is_file !== true) {
      throw new StorageError('The saved video lost its board link. Send it again.')
    }
    video_row_commit(ctx, hash, size_bytes, Math.round(stamp()))
    assert(!signal?.aborted, 'a video given up is never named by the index')
    committed = true
  } finally {
    blob_release(target)
    video_keep_settle(ctx, hash, keep, committed)
    if (!committed) ctx.use_existing((db) => blob_sweep_one(db, ctx.blobs_dir, hash))
  }
}

function video_upload_create(
  ctx: UploadContext, name: string, handle: StagedUpload,
): VideoUpload {
  assert(video_part_pattern.test(name), 'a video arrives under a partial name')
  const part = path.join(ctx.vid_dir, name)
  assert(path.dirname(part) === ctx.vid_dir, 'a partial lies in the videos directory')
  let open = true
  let size_bytes = 0
  let published_hash: string | undefined
  const active = video_upload_tracker(path.dirname(ctx.vid_dir))
  const close = async () => {
    if (!open) return
    open = false
    await handle.close()
  }
  return {
    async write(chunk) {
      assert(open, 'a video is written only while it arrives')
      size_bytes += chunk.byteLength
      assert(size_bytes <= video_bytes_max, 'the caller stops a video past its bound')
      await handle.write(chunk)
      active.wrote(chunk.byteLength)
    },
    async keep(hash, now_ms, signal, clock) {
      assert(open && video_hash_pattern.test(hash), 'a whole video is kept under its hash')
      assert(size_bytes > 0 && size_bytes <= video_bytes_max, 'a kept video has bounded bytes')
      const stamp = () => clock?.() ?? now_ms
      await handle.sync()
      await close()
      await blob_files.utimes_async(part, stamp())
      if (signal?.aborted) return
      ctx.use(true, () => undefined)
      published_hash = hash
      try {
        await video_publish_kept(ctx, part, hash, size_bytes, stamp, signal)
      } finally {
        active.close()
      }
      assert(!open, 'a kept video is closed')
    },
    async discard() {
      try {
        await close()
        await blob_files.rm_async(part)
      } finally {
        active.close()
      }
      if (published_hash !== undefined) {
        const hash = published_hash
        ctx.use_existing((db) => blob_sweep_one(db, ctx.blobs_dir, hash))
      }
      assert(!open && !blob_files.lstat_sync(part), 'a discarded partial is gone')
    },
  }
}

function video_restore_prior(ctx: UploadContext, hash: string, keep: VideoKeep): void {
  assert(video_hash_pattern.test(hash), 'a restored video names a sha256')
  const prior = keep.prior
  assert(prior !== null, 'a restored video has a prior row')
  ctx.use_existing((db) => {
    if (!has_table(db, 'media')) return
    const kept = db.prepare(
      "SELECT 1 FROM media WHERE session = ? AND kind = 'video' AND sha256 = ?",
    ).get(ctx.session, hash)
    if (!kept) return
    sqlite_write(db, () => {
      db.prepare(`
        INSERT INTO media (session, kind, sha256, bytes, modified_ms)
        VALUES (?, 'video', ?, ?, ?)
        ON CONFLICT(session, kind, sha256) DO UPDATE
          SET bytes = excluded.bytes, modified_ms = excluded.modified_ms
      `).run(ctx.session, hash, prior.bytes, prior.modified_ms)
    })
    const file = path.join(ctx.vid_dir, hash)
    const stat = blob_files.lstat_sync(file)
    if (stat?.is_file !== true) return
    const desired = prior.mirror_ms ?? prior.modified_ms
    if (desired > 0 && Math.round(stat.mtime_ms) === desired) return
    const target = blob_files.lstat_sync(path.join(ctx.blobs_dir, hash))
    const shared = prior.target_id !== null && prior.target_id === `${stat.dev}:${stat.ino}` &&
      target?.is_file === true && target.dev === stat.dev && target.ino === stat.ino
    if (shared) blob_mirror_copy_sync(file, file, prior.bytes, desired)
    else if (desired > 0) blob_files.utimes_sync(file, desired)
    try {
      directory_sync(ctx.vid_dir)
    } catch {}
  })
}

function video_rollback(ctx: UploadContext, hash: string): void {
  assert(video_hash_pattern.test(hash), 'a rolled back video names a sha256')
  const has_dir = dir_check_sync(ctx.vid_dir, 'Unsafe videos directory.')
  ctx.use_existing((db) => {
    const has_media = has_table(db, 'media')
    const row = has_media
      ? db.prepare(
        "SELECT bytes, modified_ms FROM media WHERE session = ? AND kind = 'video' AND sha256 = ?",
      ).get(ctx.session, hash)
      : undefined
    const saved = row
      ? { bytes: Number(row.bytes), modified_ms: Number(row.modified_ms) }
      : null
    if (has_media) {
      sqlite_write(db, () => {
        db.prepare(
          "DELETE FROM media WHERE session = ? AND kind = 'video' AND sha256 = ?",
        ).run(ctx.session, hash)
      })
    }
    if (has_dir) {
      const file = path.join(ctx.vid_dir, hash)
      const stat = blob_files.lstat_sync(file)
      if (stat?.is_file) {
        try {
          blob_files.rm_sync(file)
        } catch (error) {
          const parked = path.join(ctx.vid_dir, `${blob_link_prefix}${random_hex()}`)
          try {
            blob_files.rename_sync(file, parked)
          } catch {
            if (saved !== null && blob_files.lstat_sync(file)) {
              sqlite_write(db, () => {
                db.prepare(`
                  INSERT OR REPLACE INTO media (session, kind, sha256, bytes, modified_ms)
                  VALUES (?, 'video', ?, ?, ?)
                `).run(ctx.session, hash, saved.bytes, saved.modified_ms)
              })
            }
            throw error
          }
          try { blob_files.rm_sync(parked) } catch {}
        }
        try {
          directory_sync(ctx.vid_dir)
        } catch {}
      }
    }
    blob_sweep_one(db, ctx.blobs_dir, hash)
  })
}

function video_row_commit(
  ctx: UploadContext, hash: string, size_bytes: number, modified_ms: number,
): void {
  assert(video_hash_pattern.test(hash), 'video row names a sha256')
  assert(size_bytes > 0 && size_bytes <= video_bytes_max, 'video row bytes are bounded')
  ctx.use(true, (db) => sqlite_write(db, () => {
    db.prepare(`
      INSERT INTO media (session, kind, sha256, bytes, modified_ms)
      VALUES (?, 'video', ?, ?, ?)
      ON CONFLICT(session, kind, sha256) DO UPDATE SET modified_ms = excluded.modified_ms
    `).run(ctx.session, hash, size_bytes, modified_ms)
  }))
}

async function video_mirror_link(
  vid_dir: string, target: string, part: string, hash: string, created: boolean, now_ms: number,
): Promise<void> {
  assert(path.isAbsolute(vid_dir) && path.isAbsolute(target), 'mirror paths are absolute')
  assert(video_hash_pattern.test(hash), 'mirrored video uses its sha256 name')
  const dest = path.join(vid_dir, hash)
  if (created) {
    await blob_files.rename_async(part, dest)
  } else {
    const stat = blob_files.lstat_sync(target)
    assert(stat?.is_file === true, 'an existing video blob is a regular file')
    const progress = Math.round(now_ms) - Math.round(stat.mtime_ms)
    const usable = progress <= 0 && stat.size > 0 && stat.size <= video_bytes_max &&
      blob_file_checked(target, stat.size)?.sha256 === hash
    if (!usable) {
      await blob_files.rename_async(part, dest)
      await blob_target_replace_async(path.dirname(target), target, dest)
    } else {
      await blob_hardlink_async(target, dest)
      await blob_files.rm_async(part)
    }
  }
  directory_sync(vid_dir)
}

function board_db_handle(
  db_file: string, blobs_dir: string, board_dir: string, session: string,
) {
  assert(path.isAbsolute(db_file) && path.isAbsolute(blobs_dir), 'index paths are absolute')
  assert(board_id_pattern.test(session), 'database handle belongs to one board')
  let active = false
  let held: Sqlite | undefined
  let ready = false

  const open_db = (create: boolean) => {
    const db = blob_index_open(db_file, create)
    if (!ready) {
      try {
        board_reconcile(db, blobs_dir, board_dir, session)
        ready = true
      } catch (error) {
        db.close()
        throw error
      }
    }
    return db
  }
  const use = <T>(create: boolean, work: (db: Sqlite) => T): T => {
    if (held) {
      assert(ready, 'held blob index is already imported')
      return work(held)
    }
    const db = open_db(create)
    if (active) {
      held = db
      return work(held)
    }
    try {
      return work(db)
    } finally {
      db.close()
    }
  }
  const use_existing = <T>(work: (db: Sqlite) => T): T | undefined =>
    !held && !blob_files.lstat_sync(db_file) ? undefined : use(false, work)

  return {
    use,
    use_existing,
    mark_ready: () => { ready = true },
    set_active(next: boolean) {
      assert(next !== active, 'board media transitions cleanly between active and idle')
      active = next
      if (!active && held) {
        held.close()
        held = undefined
      }
    },
  }
}

export function blob_board_open(
  blob_root: string, board_dir: string, session: string,
): BoardMedia {
  assert(path.isAbsolute(blob_root) && path.isAbsolute(board_dir), 'board paths are absolute')
  assert(board_id_pattern.test(session), 'board media belongs to one board session')
  const blobs_dir = path.join(blob_root, blob_directory)
  const db_file = path.join(blob_root, blob_index_file)
  const pic_dir = path.join(board_dir, pictures_directory)
  const vid_dir = path.join(board_dir, videos_directory)
  const handle = board_db_handle(db_file, blobs_dir, board_dir, session)

  if ([db_file, blobs_dir, pic_dir, vid_dir].some((p) => blob_files.lstat_sync(p))) {
    const db = blob_index_open(db_file, true)
    try {
      board_reconcile(db, blobs_dir, board_dir, session)
      blob_sweep_all(db, blobs_dir)
      handle.mark_ready()
    } finally {
      db.close()
    }
  }

  const ctx: UploadContext = {
    blobs_dir, vid_dir, session, use: handle.use, use_existing: handle.use_existing,
  }
  return {
    set_active: handle.set_active,
    ...pictures_methods(ctx, pic_dir),
    ...videos_methods(ctx),
  }
}

function pictures_methods(
  ctx: UploadContext, pic_dir: string,
): Pick<
  Disk, 'picture_hashes' | 'picture_read' | 'picture_write' | 'picture_modified_ms' |
  'picture_remove'
> {
  assert(path.isAbsolute(pic_dir), 'pictures live in an absolute directory')
  assert(path.basename(pic_dir) === pictures_directory, 'pictures have their own directory')
  return {
    picture_hashes() {
      dir_check_sync(pic_dir, 'Unsafe pictures directory.')
      const rows = ctx.use_existing((db) => db.prepare(
        "SELECT sha256 FROM media WHERE session = ? AND kind = 'picture' ORDER BY sha256",
      ).all(ctx.session))
      return rows ? rows.map((row) => String(row.sha256)) : []
    },
    picture_read(hash) {
      assert(picture_hash_pattern.test(hash), 'a picture is named by its sha256')
      dir_check_sync(pic_dir, 'Unsafe pictures directory.')
      const row = ctx.use_existing((db) => db.prepare(
        "SELECT bytes FROM media WHERE session = ? AND kind = 'picture' AND sha256 = ?",
      ).get(ctx.session, hash))
      if (!row) return null
      const expected = Number(row.bytes)
      const file = path.join(ctx.blobs_dir, hash)
      const stat = blob_files.lstat_sync(file)
      if (!stat?.is_file || expected <= 0 || expected > picture_bytes_max ||
          stat.size !== expected) {
        throw new StorageError('Invalid picture file.')
      }
      return blob_files.read_bytes_sync(file)
    },
    picture_write: (hash, bytes, modified_ms = 0) => {
      picture_store(ctx, pic_dir, hash, bytes, modified_ms)
    },
    picture_modified_ms(hash) {
      assert(picture_hash_pattern.test(hash), 'a picture is named by its sha256')
      dir_check_sync(pic_dir, 'Unsafe pictures directory.')
      const row = ctx.use_existing((db) => db.prepare(
        "SELECT modified_ms FROM media WHERE session = ? AND kind = 'picture' AND sha256 = ?",
      ).get(ctx.session, hash))
      return row ? Number(row.modified_ms) : 0
    },
    picture_remove: (hash) => picture_drop(ctx, pic_dir, hash),
  }
}

function picture_store(
  ctx: UploadContext, pic_dir: string, hash: string, bytes: Uint8Array, modified_ms: number,
): void {
  assert(picture_hash_pattern.test(hash), 'a picture is named by its sha256')
  assert(Number.isFinite(modified_ms), 'a picture is dated by a real time')
  assert(bytes.byteLength > 0 && bytes.byteLength <= picture_bytes_max, 'picture is bounded')
  dir_check_sync(pic_dir, 'Unsafe pictures directory.')
  const target = ctx.use(true, (db) => blob_publish_sync(db, ctx.blobs_dir, hash, bytes))
  dir_ensure_sync(pic_dir, 'Unsafe pictures directory.')
  const existing = ctx.use(true, (db) => db.prepare(
    "SELECT 1 FROM media WHERE session = ? AND kind = 'picture' AND sha256 = ?",
  ).get(ctx.session, hash))
  try {
    blob_hardlink_sync(target, path.join(pic_dir, hash))
    directory_sync(pic_dir)
    if (!existing) {
      ctx.use(true, (db) => sqlite_write(db, () => {
        db.prepare(`
          INSERT INTO media (session, kind, sha256, bytes, modified_ms)
          VALUES (?, 'picture', ?, ?, ?)
        `).run(ctx.session, hash, bytes.byteLength, modified_ms)
      }))
    } else {
      ctx.use(true, (db) => sqlite_write(db, () => {
        db.prepare(
          'UPDATE media SET modified_ms = ? WHERE session = ? AND kind = ? AND sha256 = ?',
        ).run(modified_ms, ctx.session, 'picture', hash)
      }))
    }
  } catch (error) {
    if (!existing) {
      try { picture_drop(ctx, pic_dir, hash) } catch {}
    }
    throw error
  }
}

function picture_drop(ctx: UploadContext, pic_dir: string, hash: string): void {
  assert(picture_hash_pattern.test(hash), 'a picture is named by its sha256')
  const has_dir = dir_check_sync(pic_dir, 'Unsafe pictures directory.')
  const unlink_mirror = () => {
    if (!has_dir) return
    blob_files.rm_sync(path.join(pic_dir, hash))
    directory_sync(pic_dir)
  }
  const dropped = ctx.use_existing((db) => {
    const row = db.prepare(
      "SELECT bytes, modified_ms FROM media WHERE session = ? AND kind = 'picture' AND sha256 = ?",
    ).get(ctx.session, hash)
    const saved = row
      ? { bytes: Number(row.bytes), modified_ms: Number(row.modified_ms) }
      : null
    sqlite_write(db, () => {
      db.prepare(
        "DELETE FROM media WHERE session = ? AND kind = 'picture' AND sha256 = ?",
      ).run(ctx.session, hash)
    })
    try {
      unlink_mirror()
    } catch (error) {
      if (saved !== null && has_dir && blob_files.lstat_sync(path.join(pic_dir, hash))) {
        sqlite_write(db, () => {
          db.prepare(`
            INSERT OR REPLACE INTO media (session, kind, sha256, bytes, modified_ms)
            VALUES (?, 'picture', ?, ?, ?)
          `).run(ctx.session, hash, saved.bytes, saved.modified_ms)
        })
      }
      throw error
    }
    blob_sweep_one(db, ctx.blobs_dir, hash)
    return true
  })
  if (!dropped) unlink_mirror()
  assert(!has_dir || !blob_files.lstat_sync(path.join(pic_dir, hash)), 'the picture is gone')
}

function videos_methods(
  ctx: UploadContext,
): Pick<Disk, 'video_files' | 'video_info' | 'video_blob' | 'video_upload' | 'video_remove'> {
  assert(path.isAbsolute(ctx.vid_dir), 'videos live in an absolute directory')
  assert(path.basename(ctx.vid_dir) === videos_directory, 'videos have their own directory')
  const row_of = (hash: string) => ctx.use_existing((db) => db.prepare(
    "SELECT bytes, modified_ms FROM media WHERE session = ? AND kind = 'video' AND sha256 = ?",
  ).get(ctx.session, hash))
  const file_of = (hash: string, bytes: number) => {
    const file = path.join(ctx.blobs_dir, hash)
    const stat = blob_files.lstat_sync(file)
    return stat?.is_file && bytes > 0 && bytes <= video_bytes_max && stat.size === bytes
      ? file
      : null
  }
  return {
    video_files() {
      const rows = ctx.use_existing((db) => db.prepare(
        "SELECT sha256, bytes, modified_ms FROM media WHERE session = ? AND kind = 'video'" +
        ' ORDER BY sha256',
      ).all(ctx.session)) ?? []
      const kept: VideoFile[] = rows.map((row) => {
        const name = String(row.sha256)
        const bytes = Number(row.bytes)
        const row_ms = Number(row.modified_ms)
        const mirror = blob_files.lstat_sync(path.join(ctx.vid_dir, name))
        const whole = mirror !== null && mirror.is_file && bytes > 0 &&
          bytes <= video_bytes_max && mirror.size === bytes
        const file_ms = whole ? Math.round(mirror.mtime_ms) : row_ms
        return { name, bytes, modified_ms: row_ms > 0 ? row_ms : file_ms }
      })
      return [...kept, ...video_partials(ctx.vid_dir)]
    },
    video_info(hash) {
      assert(video_hash_pattern.test(hash), 'only a kept video is read')
      dir_check_sync(ctx.vid_dir, 'Unsafe videos directory.')
      const row = row_of(hash)
      if (!row) return null
      const bytes = Number(row.bytes)
      const file = file_of(hash, bytes)
      if (file === null) return null
      const head = file_head(file)
      assert(head.length <= bytes, 'the first bytes are of this file')
      return { name: hash, bytes, modified_ms: Number(row.modified_ms), head }
    },
    async video_blob(hash) {
      assert(video_hash_pattern.test(hash), 'only a kept video is served')
      dir_check_sync(ctx.vid_dir, 'Unsafe videos directory.')
      const row = row_of(hash)
      if (!row) return null
      const bytes = Number(row.bytes)
      const file = file_of(hash, bytes)
      const blob = file === null ? null : await file_blob(file)
      assert(blob === null || blob.size === bytes, 'a video is served from its own file')
      return blob
    },
    async video_upload() {
      dir_ensure_sync(ctx.vid_dir, 'Unsafe videos directory.')
      const name = `${random_hex(16)}.part`
      assert(video_part_pattern.test(name), 'a video arrives under a partial name')
      const handle = await file_upload_open_async(path.join(ctx.vid_dir, name))
      return video_upload_create(ctx, name, handle)
    },
    video_remove: (name) => video_drop(ctx, name),
  }
}

function video_drop(ctx: UploadContext, name: string): void {
  assert(video_name_valid(name), 'a video is named by its sha256, or as a partial')
  const has_dir = dir_check_sync(ctx.vid_dir, 'Unsafe videos directory.')
  if (video_part_pattern.test(name)) {
    if (!has_dir) return
    const file = path.join(ctx.vid_dir, name)
    const stat = blob_files.lstat_sync(file)
    if (stat?.is_file && stat.size <= video_bytes_max) blob_files.rm_sync(file)
    return
  }
  ctx.use_existing((db) => {
    const row = db.prepare(
      "SELECT bytes, modified_ms FROM media WHERE session = ? AND kind = 'video' AND sha256 = ?",
    ).get(ctx.session, name)
    const saved = row
      ? { bytes: Number(row.bytes), modified_ms: Number(row.modified_ms) }
      : null
    sqlite_write(db, () => {
      db.prepare(
        "DELETE FROM media WHERE session = ? AND kind = 'video' AND sha256 = ?",
      ).run(ctx.session, name)
    })
    if (has_dir) {
      const file = path.join(ctx.vid_dir, name)
      const stat = blob_files.lstat_sync(file)
      if (stat?.is_file) {
        try {
          blob_files.rm_sync(file)
          directory_sync(ctx.vid_dir)
        } catch (error) {
          if (saved !== null && blob_files.lstat_sync(file)) {
            sqlite_write(db, () => {
              db.prepare(`
                INSERT OR REPLACE INTO media (session, kind, sha256, bytes, modified_ms)
                VALUES (?, 'video', ?, ?, ?)
              `).run(ctx.session, name, saved.bytes, saved.modified_ms)
            })
          }
          throw error
        }
      }
    }
    blob_sweep_one(db, ctx.blobs_dir, name)
  })
  assert(video_hash_pattern.test(name), 'removed video was addressed by sha256')
}

export function blob_board_remove(blob_root: string, session: string): void {
  assert(path.isAbsolute(blob_root), 'blob store has an absolute root')
  assert(board_id_pattern.test(session), 'board cleanup names one session')
  const directory = session === board_default_id
    ? blob_root
    : path.join(blob_root, 'sessions', session)
  picture_ages_forget(directory)
  const db_file = path.join(blob_root, blob_index_file)
  if (!blob_files.lstat_sync(db_file)) return
  const db = blob_index_open(db_file, false)
  try {
    if (has_table(db, 'media')) {
      sqlite_write(db, () => {
        db.prepare('DELETE FROM media WHERE session = ?').run(session)
      })
    }
    blob_sweep_all(db, path.join(blob_root, blob_directory))
  } finally {
    db.close()
  }
}
