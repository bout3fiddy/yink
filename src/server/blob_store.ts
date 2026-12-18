// One sealed store for every board's pictures and videos and the host's kept voice notes:
// whole bytes staged to a temporary file, published once under blobs/<sha256>, linked from a
// committed SQLite row, and mirrored to the 1.13.0 paths by hard link. Unreferenced blobs go.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { file_blob } from '../runtime/runtime'
import { sqlite_open, sqlite_write, type Sqlite } from '../runtime/sqlite'
import { assert } from '../shared/assert'
import { picture_bytes_max, picture_hash_pattern } from '../shared/board_picture'
import { board_id_pattern } from '../shared/board_session'
import { video_bytes_max, video_hash_pattern } from '../shared/chat_video'
import {
  directory_sync, file_head, pictures_directory, StorageError, video_name_valid,
  video_part_pattern, videos_directory, type Disk, type VideoFile, type VideoUpload,
} from './storage'

export const blob_directory = 'blobs'
export const blob_index_file = 'blobs.sqlite'
export const blob_sha_pattern = /^[a-f0-9]{64}$/

const temp_prefix = '.part-'
const link_prefix = '.link-'
const active_temps = new Set<string>()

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
  CREATE TABLE IF NOT EXISTS media_imported (session TEXT PRIMARY KEY);
`

export type BoardMedia = Pick<
  Disk,
  | 'picture_hashes'
  | 'picture_read'
  | 'picture_write'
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

function sha256_hex(bytes: Uint8Array): string {
  assert(bytes instanceof Uint8Array, 'digests are computed over byte buffers')
  const digest = createHash('sha256').update(bytes).digest('hex')
  assert(blob_sha_pattern.test(digest), 'sha256 is sixty-four lowercase hex digits')
  return digest
}

function dir_check_sync(directory: string, message: string): boolean {
  assert(path.isAbsolute(directory), 'checked directories use absolute paths')
  assert(message.length > 0, 'unsafe directory errors explain the failure')
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false })
  if (stat && !stat.isDirectory()) throw new StorageError(message)
  return stat !== undefined
}

function dir_ensure_sync(directory: string, message: string): void {
  assert(path.isAbsolute(directory), 'created directories use absolute paths')
  if (!dir_check_sync(directory, message)) {
    try {
      fs.mkdirSync(directory, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  assert(dir_check_sync(directory, message), 'ensured directory exists as a real directory')
}

async function dir_ensure_async(directory: string, message: string): Promise<void> {
  assert(path.isAbsolute(directory), 'created directories use absolute paths')
  if (!dir_check_sync(directory, message)) {
    try {
      await fs.promises.mkdir(directory, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  assert(dir_check_sync(directory, message), 'ensured directory exists as a real directory')
}

export function blob_index_open(file: string, create = false): Sqlite {
  assert(path.isAbsolute(file), 'blob index lives at an absolute path')
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const part = fs.lstatSync(file + suffix, { throwIfNoEntry: false })
    if (part && (!part.isFile() || part.nlink !== 1)) {
      throw new StorageError('Invalid blob index.')
    }
  }
  if (create && !fs.lstatSync(file, { throwIfNoEntry: false })) {
    try {
      fs.closeSync(fs.openSync(file, 'wx', 0o600))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  const db = sqlite_open(file)
  try {
    db.exec(
      'PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000;' +
      ' PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;',
    )
    assert(fs.lstatSync(file).isFile(), 'opened blob index is a regular file')
    return db
  } catch (error) {
    db.close()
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

export function blob_referenced(db: Sqlite, sha256: string): boolean {
  assert(blob_sha_pattern.test(sha256), 'only a sha256 blob can be referenced')
  if (has_table(db, 'media')) {
    if (db.prepare('SELECT 1 FROM media WHERE sha256 = ? LIMIT 1').get(sha256)) return true
  }
  if (has_table(db, 'notes')) {
    if (db.prepare('SELECT 1 FROM notes WHERE sha256 = ? LIMIT 1').get(sha256)) return true
  }
  assert(sha256.length === 64, 'blob key is sixty-four hex digits')
  return false
}

export function blob_sweep_one(db: Sqlite, blobs_dir: string, sha256: string): void {
  assert(path.isAbsolute(blobs_dir), 'blobs live in an absolute directory')
  assert(blob_sha_pattern.test(sha256), 'a swept blob is named by sha256')
  if (blob_referenced(db, sha256)) return
  fs.rmSync(path.join(blobs_dir, sha256), { force: true })
}

export function blob_sweep_all(db: Sqlite, blobs_dir: string): void {
  assert(path.isAbsolute(blobs_dir), 'blobs live in an absolute directory')
  if (!dir_check_sync(blobs_dir, 'Unsafe blobs directory.')) return
  const media_q = has_table(db, 'media')
    ? db.prepare('SELECT 1 FROM media WHERE sha256 = ? LIMIT 1')
    : null
  const notes_q = has_table(db, 'notes')
    ? db.prepare('SELECT 1 FROM notes WHERE sha256 = ? LIMIT 1')
    : null
  for (const name of fs.readdirSync(blobs_dir)) {
    const file = path.join(blobs_dir, name)
    if (name.startsWith(temp_prefix)) {
      if (!active_temps.has(file)) fs.rmSync(file, { force: true })
      continue
    }
    if (!blob_sha_pattern.test(name)) continue
    if (media_q?.get(name) || notes_q?.get(name)) continue
    fs.rmSync(file, { force: true })
  }
  assert(fs.lstatSync(blobs_dir).isDirectory(), 'swept the blobs directory itself')
}

export function blob_link_once_sync(from: string, to: string): boolean {
  assert(path.isAbsolute(from) && path.isAbsolute(to), 'blob links use absolute paths')
  assert(from !== to, 'a blob is linked from a distinct path')
  try {
    fs.linkSync(from, to)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

export async function blob_link_once_async(from: string, to: string): Promise<boolean> {
  assert(path.isAbsolute(from) && path.isAbsolute(to), 'blob links use absolute paths')
  assert(from !== to, 'a blob is linked from a distinct path')
  try {
    await fs.promises.link(from, to)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

export function blob_publish_sync(blobs_dir: string, sha256: string, bytes: Uint8Array): string {
  assert(path.isAbsolute(blobs_dir) && blob_sha_pattern.test(sha256), 'publish targets one blob')
  assert(bytes.byteLength > 0, 'a published blob has bytes')
  dir_ensure_sync(blobs_dir, 'Unsafe blobs directory.')
  const target = path.join(blobs_dir, sha256)
  const temp = path.join(blobs_dir, `${temp_prefix}${random_hex()}`)
  active_temps.add(temp)
  try {
    const fd = fs.openSync(temp, 'wx', 0o600)
    try {
      fs.writeFileSync(fd, bytes)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    blob_link_once_sync(temp, target)
  } finally {
    fs.rmSync(temp, { force: true })
    active_temps.delete(temp)
  }
  directory_sync(blobs_dir)
  return target
}

export async function blob_publish_async(
  blobs_dir: string, sha256: string, bytes: Uint8Array,
): Promise<string> {
  assert(path.isAbsolute(blobs_dir) && blob_sha_pattern.test(sha256), 'publish targets one blob')
  assert(bytes.byteLength > 0, 'a published blob has bytes')
  await dir_ensure_async(blobs_dir, 'Unsafe blobs directory.')
  const target = path.join(blobs_dir, sha256)
  const temp = path.join(blobs_dir, `${temp_prefix}${random_hex()}`)
  active_temps.add(temp)
  try {
    const handle = await fs.promises.open(temp, 'wx', 0o600)
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await blob_link_once_async(temp, target)
  } finally {
    await fs.promises.rm(temp, { force: true })
    active_temps.delete(temp)
  }
  directory_sync(blobs_dir)
  return target
}

export async function blob_publish_file_async(
  blobs_dir: string, sha256: string, staged_file: string,
): Promise<{ target: string; created: boolean }> {
  assert(path.isAbsolute(blobs_dir) && path.isAbsolute(staged_file), 'staged path is absolute')
  assert(blob_sha_pattern.test(sha256), 'publish targets one sha256 blob')
  await dir_ensure_async(blobs_dir, 'Unsafe blobs directory.')
  const target = path.join(blobs_dir, sha256)
  const created = await blob_link_once_async(staged_file, target)
  directory_sync(blobs_dir)
  return { target, created }
}

export function blob_hardlink_sync(target: string, dest: string): void {
  assert(path.isAbsolute(target) && path.isAbsolute(dest), 'mirror links use absolute paths')
  const want = fs.lstatSync(target)
  assert(want.isFile(), 'only regular sealed blobs are mirrored')
  const have = fs.lstatSync(dest, { throwIfNoEntry: false })
  if (have?.isFile() && have.dev === want.dev && have.ino === want.ino) return
  const temp = path.join(path.dirname(dest), `${link_prefix}${random_hex()}`)
  active_temps.add(temp)
  try {
    fs.linkSync(target, temp)
    fs.renameSync(temp, dest)
  } finally {
    fs.rmSync(temp, { force: true })
    active_temps.delete(temp)
  }
}

export async function blob_hardlink_async(target: string, dest: string): Promise<void> {
  assert(path.isAbsolute(target) && path.isAbsolute(dest), 'mirror links use absolute paths')
  const want = await fs.promises.lstat(target)
  assert(want.isFile(), 'only regular sealed blobs are mirrored')
  const have = await fs.promises.lstat(dest).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (have?.isFile() && have.dev === want.dev && have.ino === want.ino) return
  const temp = path.join(path.dirname(dest), `${link_prefix}${random_hex()}`)
  active_temps.add(temp)
  try {
    await fs.promises.link(target, temp)
    await fs.promises.rename(temp, dest)
  } finally {
    await fs.promises.rm(temp, { force: true })
    active_temps.delete(temp)
  }
}

type LegacyRow = {
  kind: 'picture' | 'video'
  sha256: string
  bytes: number
  modified_ms: number
  file: string
}

function legacy_scan(board_dir: string): LegacyRow[] {
  assert(path.isAbsolute(board_dir), 'legacy media scan uses an absolute board directory')
  const entries: LegacyRow[] = []
  const pic_dir = path.join(board_dir, pictures_directory)
  if (dir_check_sync(pic_dir, 'Unsafe pictures directory.')) {
    for (const name of fs.readdirSync(pic_dir).filter((n) => picture_hash_pattern.test(n)).sort()) {
      const file = path.join(pic_dir, name)
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.size === 0 || stat.size > picture_bytes_max) {
        throw new StorageError('Invalid picture file.')
      }
      if (sha256_hex(fs.readFileSync(file)) !== name) {
        throw new StorageError(`Picture ${name} is damaged.`)
      }
      entries.push({ kind: 'picture', sha256: name, bytes: stat.size, modified_ms: 0, file })
    }
  }
  const vid_dir = path.join(board_dir, videos_directory)
  if (dir_check_sync(vid_dir, 'Unsafe videos directory.')) {
    for (const name of fs.readdirSync(vid_dir).filter((n) => video_hash_pattern.test(n)).sort()) {
      const file = path.join(vid_dir, name)
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.size === 0 || stat.size > video_bytes_max) continue
      const modified_ms = Math.round(stat.mtimeMs)
      entries.push({ kind: 'video', sha256: name, bytes: stat.size, modified_ms, file })
    }
  }
  assert(entries.every((entry) => entry.bytes > 0), 'imported legacy entries have bytes')
  return entries
}

function board_import_legacy(
  db: Sqlite, blobs_dir: string, board_dir: string, session: string,
): void {
  assert(path.isAbsolute(blobs_dir) && path.isAbsolute(board_dir), 'import paths are absolute')
  assert(board_id_pattern.test(session), 'imported media belongs to one board')
  const entries = legacy_scan(board_dir)
  if (entries.length > 0) {
    dir_ensure_sync(blobs_dir, 'Unsafe blobs directory.')
    for (const entry of entries) {
      const target = path.join(blobs_dir, entry.sha256)
      if (!blob_link_once_sync(entry.file, target)) blob_hardlink_sync(target, entry.file)
    }
    directory_sync(blobs_dir)
  }
  sqlite_write(db, () => {
    const add = db.prepare(`
      INSERT OR IGNORE INTO media (session, kind, sha256, bytes, modified_ms)
      VALUES (?, ?, ?, ?, ?)
    `)
    for (const e of entries) add.run(session, e.kind, e.sha256, e.bytes, e.modified_ms)
    db.prepare('INSERT OR IGNORE INTO media_imported (session) VALUES (?)').run(session)
  })
}

function board_sweep_legacy(db: Sqlite, board_dir: string, session: string): void {
  assert(path.isAbsolute(board_dir), 'legacy sweep uses an absolute board directory')
  assert(board_id_pattern.test(session), 'legacy sweep belongs to one board')
  const has_row = db.prepare(
    'SELECT 1 FROM media WHERE session = ? AND kind = ? AND sha256 = ?',
  )
  const folders = [
    [pictures_directory, 'picture', picture_hash_pattern],
    [videos_directory, 'video', video_hash_pattern],
  ] as const
  for (const [subdir, kind, pattern] of folders) {
    const dir = path.join(board_dir, subdir)
    if (!dir_check_sync(dir, `Unsafe ${subdir} directory.`)) continue
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name)
      if (name.startsWith(link_prefix)) {
        if (!active_temps.has(file)) fs.rmSync(file, { force: true })
        continue
      }
      if (!pattern.test(name)) continue
      const entry = fs.lstatSync(file, { throwIfNoEntry: false })
      if (!entry?.isFile()) continue
      if (!has_row.get(session, kind, name)) fs.rmSync(file, { force: true })
    }
  }
}

function board_ensure_imported(
  db: Sqlite, blobs_dir: string, board_dir: string, session: string,
): boolean {
  assert(path.isAbsolute(blobs_dir) && path.isAbsolute(board_dir), 'board paths are absolute')
  assert(board_id_pattern.test(session), 'board media belongs to a valid session')
  if (!has_table(db, 'media')) sqlite_write(db, () => db.exec(media_schema))
  const imported = Boolean(
    db.prepare('SELECT 1 FROM media_imported WHERE session = ?').get(session),
  )
  if (!imported) board_import_legacy(db, blobs_dir, board_dir, session)
  return imported
}

function video_partials(vid_dir: string): VideoFile[] {
  assert(path.isAbsolute(vid_dir), 'video partials live in an absolute directory')
  if (!dir_check_sync(vid_dir, 'Unsafe videos directory.')) return []
  const list: VideoFile[] = []
  for (const name of fs.readdirSync(vid_dir)) {
    if (!video_part_pattern.test(name)) continue
    const stat = fs.lstatSync(path.join(vid_dir, name), { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size > video_bytes_max) continue
    list.push({ name, bytes: stat.size, modified_ms: stat.mtimeMs })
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

function video_upload_create(
  ctx: UploadContext, name: string, handle: fs.promises.FileHandle,
): VideoUpload {
  assert(video_part_pattern.test(name), 'a video arrives under a partial name')
  const part = path.join(ctx.vid_dir, name)
  assert(path.dirname(part) === ctx.vid_dir, 'a partial lies in the videos directory')
  let open = true
  let size_bytes = 0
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
      for (let at = 0; at < chunk.byteLength; ) {
        at += (await handle.write(chunk, at)).bytesWritten
      }
    },
    async keep(hash, now_ms, signal) {
      assert(open && video_hash_pattern.test(hash), 'a whole video is kept under its hash')
      assert(size_bytes > 0 && size_bytes <= video_bytes_max, 'a kept video has bounded bytes')
      await handle.sync()
      await close()
      await fs.promises.utimes(part, now_ms / 1000, now_ms / 1000)
      if (signal?.aborted) return
      ctx.use(true, () => undefined)
      const { target, created } = await blob_publish_file_async(ctx.blobs_dir, hash, part)
      if (signal?.aborted) {
        ctx.use_existing((db) => blob_sweep_one(db, ctx.blobs_dir, hash))
        return
      }
      video_row_commit(ctx, hash, size_bytes, Math.round(now_ms))
      await video_mirror_link(ctx.vid_dir, target, part, hash, created, now_ms)
      assert(!open, 'a kept video is closed')
    },
    async discard() {
      await close()
      await fs.promises.rm(part, { force: true })
      assert(!open && !fs.existsSync(part), 'a discarded partial is gone')
    },
  }
}

function video_row_commit(
  ctx: UploadContext, hash: string, size_bytes: number, modified_ms: number,
): void {
  assert(video_hash_pattern.test(hash), 'video row names a sha256')
  assert(size_bytes > 0 && size_bytes <= video_bytes_max, 'video row bytes are bounded')
  try {
    ctx.use(true, (db) => sqlite_write(db, () => {
      db.prepare(`
        INSERT INTO media (session, kind, sha256, bytes, modified_ms)
        VALUES (?, 'video', ?, ?, ?)
        ON CONFLICT(session, kind, sha256) DO UPDATE SET modified_ms = excluded.modified_ms
      `).run(ctx.session, hash, size_bytes, modified_ms)
    }))
  } catch (error) {
    ctx.use_existing((db) => blob_sweep_one(db, ctx.blobs_dir, hash))
    throw error
  }
}

async function video_mirror_link(
  vid_dir: string, target: string, part: string, hash: string, created: boolean, now_ms: number,
): Promise<void> {
  assert(path.isAbsolute(vid_dir) && path.isAbsolute(target), 'mirror paths are absolute')
  assert(video_hash_pattern.test(hash), 'mirrored video uses its sha256 name')
  const dest = path.join(vid_dir, hash)
  if (created) {
    await fs.promises.rename(part, dest)
  } else {
    const stat = fs.lstatSync(target)
    if (now_ms > stat.mtimeMs) await fs.promises.utimes(target, now_ms / 1000, now_ms / 1000)
    await blob_hardlink_async(target, dest)
    await fs.promises.rm(part, { force: true })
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
        board_ensure_imported(db, blobs_dir, board_dir, session)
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
      if (!ready) {
        board_ensure_imported(held, blobs_dir, board_dir, session)
        ready = true
      }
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
    !held && !fs.lstatSync(db_file, { throwIfNoEntry: false }) ? undefined : use(false, work)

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

  if ([db_file, blobs_dir, pic_dir, vid_dir].some((p) =>
    fs.lstatSync(p, { throwIfNoEntry: false }),
  )) {
    const db = blob_index_open(db_file, true)
    try {
      if (board_ensure_imported(db, blobs_dir, board_dir, session)) {
        board_sweep_legacy(db, board_dir, session)
      }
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
): Pick<Disk, 'picture_hashes' | 'picture_read' | 'picture_write' | 'picture_remove'> {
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
      const file = path.join(ctx.blobs_dir, hash)
      const stat = fs.lstatSync(file, { throwIfNoEntry: false })
      if (!stat?.isFile() || stat.size === 0 || stat.size > picture_bytes_max ||
          stat.size !== Number(row.bytes)) {
        throw new StorageError('Invalid picture file.')
      }
      return new Uint8Array(fs.readFileSync(file))
    },
    picture_write: (hash, bytes) => picture_store(ctx, pic_dir, hash, bytes),
    picture_remove: (hash) => picture_drop(ctx, pic_dir, hash),
  }
}

function picture_store(
  ctx: UploadContext, pic_dir: string, hash: string, bytes: Uint8Array,
): void {
  assert(picture_hash_pattern.test(hash), 'a picture is named by its sha256')
  assert(bytes.byteLength > 0 && bytes.byteLength <= picture_bytes_max, 'picture is bounded')
  dir_check_sync(pic_dir, 'Unsafe pictures directory.')
  ctx.use(true, () => undefined)
  const target = blob_publish_sync(ctx.blobs_dir, hash, bytes)
  try {
    ctx.use(true, (db) => sqlite_write(db, () => {
      db.prepare(`
        INSERT INTO media (session, kind, sha256, bytes, modified_ms)
        VALUES (?, 'picture', ?, ?, 0)
        ON CONFLICT(session, kind, sha256) DO NOTHING
      `).run(ctx.session, hash, bytes.byteLength)
    }))
  } catch (error) {
    ctx.use_existing((db) => blob_sweep_one(db, ctx.blobs_dir, hash))
    throw error
  }
  dir_ensure_sync(pic_dir, 'Unsafe pictures directory.')
  blob_hardlink_sync(target, path.join(pic_dir, hash))
  directory_sync(pic_dir)
}

function picture_drop(ctx: UploadContext, pic_dir: string, hash: string): void {
  assert(picture_hash_pattern.test(hash), 'a picture is named by its sha256')
  const has_dir = dir_check_sync(pic_dir, 'Unsafe pictures directory.')
  ctx.use_existing((db) => {
    sqlite_write(db, () => {
      db.prepare(
        "DELETE FROM media WHERE session = ? AND kind = 'picture' AND sha256 = ?",
      ).run(ctx.session, hash)
    })
    blob_sweep_one(db, ctx.blobs_dir, hash)
  })
  if (has_dir) {
    const file = path.join(pic_dir, hash)
    fs.rmSync(file, { force: true })
    fs.rmSync(`${file}.tmp`, { force: true })
    directory_sync(pic_dir)
  }
  assert(!has_dir || !fs.existsSync(path.join(pic_dir, hash)), 'the picture is gone')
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
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    return stat?.isFile() && stat.size === bytes && stat.size <= video_bytes_max ? file : null
  }
  return {
    video_files() {
      const rows = ctx.use_existing((db) => db.prepare(
        "SELECT sha256, bytes, modified_ms FROM media WHERE session = ? AND kind = 'video'" +
        ' ORDER BY sha256',
      ).all(ctx.session)) ?? []
      const kept: VideoFile[] = rows.map((row) => ({
        name: String(row.sha256), bytes: Number(row.bytes), modified_ms: Number(row.modified_ms),
      }))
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
      const handle = await fs.promises.open(path.join(ctx.vid_dir, name), 'wx', 0o600)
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
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (stat?.isFile() && stat.size <= video_bytes_max) fs.rmSync(file, { force: true })
    return
  }
  ctx.use_existing((db) => {
    sqlite_write(db, () => {
      db.prepare(
        "DELETE FROM media WHERE session = ? AND kind = 'video' AND sha256 = ?",
      ).run(ctx.session, name)
    })
    if (has_dir) {
      const file = path.join(ctx.vid_dir, name)
      const stat = fs.lstatSync(file, { throwIfNoEntry: false })
      if (stat?.isFile()) fs.rmSync(file, { force: true })
    }
    blob_sweep_one(db, ctx.blobs_dir, name)
  })
  assert(video_hash_pattern.test(name), 'removed video was addressed by sha256')
}

export function blob_board_remove(blob_root: string, session: string): void {
  assert(path.isAbsolute(blob_root), 'blob store has an absolute root')
  assert(board_id_pattern.test(session), 'board cleanup names one session')
  const db_file = path.join(blob_root, blob_index_file)
  if (!fs.lstatSync(db_file, { throwIfNoEntry: false })) return
  const db = blob_index_open(db_file, false)
  try {
    if (has_table(db, 'media')) {
      sqlite_write(db, () => {
        db.prepare('DELETE FROM media WHERE session = ?').run(session)
        db.prepare('DELETE FROM media_imported WHERE session = ?').run(session)
      })
    }
    blob_sweep_all(db, path.join(blob_root, blob_directory))
  } finally {
    db.close()
  }
}
