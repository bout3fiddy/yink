// The voice messages boards receive, kept on this Mac for a while so that when to send by
// itself (`client/auto_send.ts`) can be tuned on the person's own voice: in the shared host
// blob store (`blobs/<sha256>` and `blobs.sqlite`, or standalone `notes.sqlite` when no
// `blob_root` is given), with each day's folder showing its sounds and notes.jsonl as before.
// Nothing leaves the computer. Days past those kept go, then the oldest days until what is
// kept fits its bytes; today is never removed. Writes are chained off the request, and one
// that fails is told to the log and passed by: a recording kept is never worth stopping a
// board for.

import path from 'node:path'
import { sqlite_write, type Sqlite } from '../runtime/sqlite'
import { assert } from '../shared/assert'
import type { VoiceRef } from '../shared/chat_voice'
import {
  blob_directory, blob_hardlink_async, blob_hold, blob_index_file, blob_index_open,
  blob_index_version, blob_link_once_async, blob_publish_async, blob_release, blob_sha_pattern,
  blob_sweep_all, blob_sweep_one,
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
// A row keeps its line as notes.jsonl shows it, and its other columns are read from that line.
const columns = 't session request_id page file type seconds bytes sha256 transcript'.split(' ')
const schema = `
  CREATE TABLE notes (day TEXT NOT NULL, line TEXT NOT NULL, charged INTEGER NOT NULL,
    ${columns.map((c) => `${c} AS (json_extract(line, '$.${c}'))`).join(', ')});
  CREATE UNIQUE INDEX notes_sound ON notes (sha256); CREATE INDEX notes_day ON notes (day, charged);
  PRAGMA user_version = ${blob_index_version};
`
const has_notes = "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'notes'"

// One recording as a board received it.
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

  // Whether new recordings are kept, as Settings has it. Those kept before still go in time.
  readonly on?: () => boolean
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
  // Keys of recordings in flight, to the sends still owed should they fail.
  private readonly seen = new Map<string, number>()
  private index: Sqlite | null = null
  // The day whose notes match the index. On failure check them again before appending.
  private day: string | null = null
  // Files in today's folder that no indexed row names: counted until replaced.
  private bare = new Map<string, number>()
  private chain: Promise<void> = Promise.resolve()
  // The day old recordings were last looked over by tidy().
  private tidied: string | null = null

  constructor(deps: Deps) {
    assert(path.isAbsolute(deps.directory), 'voice is kept in a definite place')
    assert(
      deps.blob_root === undefined || path.isAbsolute(deps.blob_root),
      'shared voice blobs live in a definite place',
    )
    this.deps = deps
    this.folder = folder_canonical(deps.directory)
  }

  // Takes a recording if the person has them kept and the queue has room; a replay of one taken
  // already is passed by.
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
      // Sent again while in flight: taken once more should each failure need it.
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
        // Recheck the day before the next write. The index knows what committed.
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

  // Once a day, asked often: old recordings go though no new one opens a day, as when the
  // person has them kept no longer. A day that could not be tidied is tried again.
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

  // Resolves once everything taken so far is written or passed by.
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
      mirror = await notes_read(notes, active)
      const before_files = await folder_files(active.held, undefined, true)
      if (blob_root !== undefined) await blob_files.mkdir_async(blob_root, true)
      const opened = this.index === null
      const index = this.index ?? await index_open(directory, blob_root)
      try {
        await voice_prune(directory, day, log, blob_root, index)
        await reconcile_voice_days(
          index, directory, blobs_dir, day, active, mirror, was_absent,
          blob_root !== undefined,
        )
        const rows = index.prepare(
          'SELECT line, file, sha256 FROM notes WHERE day = ? ORDER BY rowid',
        ).all(day)
        const named = new Set(['notes.jsonl', ...rows.map((row) => String(row.file))])
        const bare = new Map([...before_files].filter(([name]) => !named.has(name)))
        for (const row of rows) {
          const blob = path.join(blobs_dir, String(row.sha256))
          if (blob_files.lstat_sync(blob)?.is_file) {
            await blob_hardlink_async(blob, path.join(active.held, String(row.file)))
          }
        }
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

  private async write(note: VoiceNote): Promise<void> {
    const { blob_root, now_ms } = this.deps
    const directory = this.folder
    const { blobs_dir } = store_paths(directory, blob_root)
    const day = telemetry_day(now_ms())
    const folder = path.join(directory, day)
    const notes = path.join(this.deps.directory, day, 'notes.jsonl')
    assert(day_pattern.test(day), 'a day is named by its date')

    if (day !== this.day) await this.open_day(day, notes)
    const index = this.index
    assert(index !== null, 'the index is open')

    // A replay, also after a restart or on another day, finds the one row of its sound.
    const { session, request_id, page, transcript, ref: { type, seconds, bytes, sha256 } } = note
    if (index.prepare('SELECT 1 FROM notes WHERE sha256 = ?').get(sha256)) return

    const name = name_pattern.test(request_id) ? request_id : sha256.slice(0, 16)
    const file = `${name}-${sha256}.${extensions[type]}`
    assert(blob_sha_pattern.test(sha256) && !file.includes('/'), 'a sound is named by its hash')
    // A field not given is left out of the line, as it always was.
    const line = JSON.stringify(
      { t: note.at_ms, session, request_id, page, file, type, seconds, bytes, sha256, transcript })
    assert(!line.includes('\n'), 'a note is one line')
    const charged = bytes + Buffer.byteLength(line) + 1
    const spent = index.prepare('SELECT TOTAL(charged) AS n FROM notes WHERE day = ?').get(day)
    if (Number(spent?.n) + bytes_of(this.bare, file) + charged > voice_day_bytes_max) return

    // Sealed whole before anything names it. Sound whose row never commits is swept.
    const blob = await blob_publish_async(blobs_dir, sha256, note.audio)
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
    const guard = (await folder_hold(folder, true))!
    try {
      await blob_hardlink_async(blob, path.join(guard.held, file))
      this.bare.delete(file)
      await blob_files.append_text_async(path.join(guard.held, 'notes.jsonl'), `${line}\n`)
    } finally {
      guard.close()
    }
  }
}

// What the server keeps recordings with, once it has started; none in tests that do not ask.
let current: VoiceKeep | null = null

export function voice_keep_install(keep: VoiceKeep | null): void {
  assert(keep === null || keep instanceof VoiceKeep, 'a keeper, or none')
  current = keep
}

export const voice_keep_current = (): VoiceKeep | null => current

// Notes not there yet are none; notes that could not be read are not taken for none, or whole.
async function notes_read(notes: string, guard: HeldFolder): Promise<string> {
  const held = path.join(guard.held, 'notes.jsonl')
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

// Opens the index and migrates a prior standalone notes.sqlite when joining the host store.
// Whole additions from 1.13.0 and pruned days are reconciled on every day opening.
async function index_open(directory: string, blob_root?: string): Promise<Sqlite> {
  assert(path.isAbsolute(directory), 'voice is indexed in a definite place')
  const { blobs_dir, db_file } = store_paths(directory, blob_root)
  const index = blob_index_open(db_file, true)
  try {
    if (!index.prepare(has_notes).get() && blob_root !== undefined) {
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

type VoiceMigration = {
  day: string
  line: string
  charged: number
  target: string
  shown: string
}

async function migrate_import(
  rows: Record<string, unknown>[],
  directory: string,
  blobs_dir: string,
  held: string[],
): Promise<{ imported: VoiceMigration[]; damaged: boolean }> {
  const imported: VoiceMigration[] = []
  let damaged = false
  for (const row of rows) {
    const day = String(row.day)
    const file = String(row.file)
    const sha256 = String(row.sha256)
    const bytes = Number(row.bytes)
    if (!blob_sha_pattern.test(sha256) || !file || path.basename(file) !== file ||
        !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > voice_day_bytes_max) {
      damaged = true
      continue
    }
    const target = path.join(blobs_dir, sha256)
    const shown = path.join(directory, day, file)
    const old_blob = path.join(directory, blob_directory, sha256)
    const source = [old_blob, shown].find((candidate) =>
      voice_file_complete(candidate, sha256, bytes))
    if (source === undefined) {
      damaged = true
      continue
    }
    blob_hold(target)
    held.push(target)
    await blob_link_once_async(source, target)
    if (!voice_file_complete(target, sha256, bytes)) {
      damaged = true
      continue
    }
    imported.push({
      day, line: String(row.line), charged: Number(row.charged), target, shown,
    })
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
  const held: string[] = []
  let imported: VoiceMigration[]
  let damaged: boolean
  try {
    ({ imported, damaged } = await migrate_import(rows, directory, blobs_dir, held))
    if (imported.length > 0) directory_sync(blobs_dir)
    sqlite_write(index, () => {
      index.exec(schema)
      const add = index.prepare('INSERT OR IGNORE INTO notes (day, line, charged) VALUES (?, ?, ?)')
      for (const item of imported) add.run(item.day, item.line, item.charged)
    })
  } finally {
    for (const target of held) blob_release(target)
  }
  for (const item of imported) {
    if (blob_files.lstat_sync(item.shown)?.is_file) {
      await blob_hardlink_async(item.target, item.shown)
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
}

function voice_addition_whole(
  shown: string, target: string, sha256: string, bytes: number, verified: boolean,
): boolean {
  const stat = blob_files.lstat_sync(shown)
  if (!stat?.is_file || stat.size !== bytes) return false
  if (!verified) return true
  if (!voice_file_complete(shown, sha256, bytes)) return false
  const existing = blob_files.lstat_sync(target)
  return existing === null || voice_file_complete(target, sha256, bytes)
}

// Reconcile kept day folders against the index: drop rows whose entire day folder was pruned,
// keep committed rows whose notes.jsonl alone disappeared, and import whole 1.13.0 additions.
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
    const cutoff = days_before(today, voice_days_kept - 1)
    const kept_days = disk_days.filter((d) => d >= cutoff)
    const has_table = Boolean(index.prepare(has_notes).get())
    const seen = new Set<string>()
    const pruned = new Set<string>()
    for (const row of has_table ? index.prepare('SELECT day, sha256 FROM notes').all() : []) {
      const d = String(row.day)
      if (!disk_set.has(d)) pruned.add(d)
      else if (d >= cutoff) seen.add(String(row.sha256))
    }
    const additions: VoiceAddition[] = []
    for (const [i, d] of kept_days.entries()) {
      const guard = d === today
        ? today_guard : await folder_hold(path.join(directory, d), false).catch(() => null)
      if (d !== today && guard !== null) guards[i] = guard
      if (guard === null) continue
      const text = d === today
        ? mirror : await notes_read(path.join(directory, d, 'notes.jsonl'), guard)
      for (const line of text.split('\n')) {
        if (!line) continue
        let entry: Record<string, unknown>
        try { entry = JSON.parse(line) ?? {} } catch { continue }
        const { file, sha256, bytes } = entry
        if (typeof file !== 'string' || !file || path.basename(file) !== file) continue
        if (typeof sha256 !== 'string' || !blob_sha_pattern.test(sha256) ||
            seen.has(sha256)) continue
        if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0) continue
        const shown = path.join(guard.held, file)
        const target = path.join(blobs_dir, sha256)
        if (!voice_addition_whole(shown, target, sha256, bytes, verified)) continue
        seen.add(sha256)
        const charged = bytes + Buffer.byteLength(line) + 1
        additions.push({ day: d, line, charged, sha256, shown, created: false })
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
        item.created = await blob_link_once_async(item.shown, target)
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
        const add = index.prepare('INSERT OR IGNORE INTO notes (day, line, charged) VALUES (?,?,?)')
        for (const item of additions) {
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
  folder: string, skip?: Set<string>, missing_ok = true,
): Promise<Map<string, number>> {
  assert(path.isAbsolute(folder), 'a folder is measured in a definite place')
  let names: string[]
  try {
    names = await blob_files.readdir_async(folder)
  } catch (error) {
    if (missing_ok && (error as NodeJS.ErrnoException).code === 'ENOENT') return new Map()
    throw error
  }
  const kept = names.filter((name) => !skip?.has(name))
  const measured = await Promise.all(kept.map(async (name): Promise<[string, number]> => [
    name, await blob_files.stat_size_async(path.join(folder, name)),
  ]))
  assert(measured.length === kept.length, 'every file in the folder was measured')
  return new Map(measured)
}

const bytes_of = (files: Map<string, number>, ignore = '') =>
  [...files].reduce((sum, [name, size]) => sum + (name === ignore ? 0 : size), 0)

// Days past those kept go, and then the oldest days until what is kept is within its bytes.
// Their rows go with them, and then sound no row names, as when a row never committed.
export async function voice_prune(
  directory: string,
  today: string,
  log: (line: string) => void,
  blob_root?: string,
  open_index?: Sqlite,
): Promise<void> {
  assert(path.isAbsolute(directory), 'voice is pruned in a definite place')
  assert(day_pattern.test(today), 'today is named by its date')
  const names = await blob_files.readdir_async(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [] as string[]
    throw error
  })
  const days = names.filter((name) => day_pattern.test(name) && name < today).sort()
  const sizes = await Promise.all(
    [...days, today].map(async (day) => bytes_of(await folder_files(path.join(directory, day)))),
  )
  const cutoff = days_before(today, voice_days_kept - 1)
  // Today is counted as full, as it may yet be: what it holds already is part of that.
  const today_bytes = sizes.pop()!
  assert(sizes.length === days.length, 'each day before today was measured')
  let kept_bytes = sizes.reduce((a, b) => a + b, Math.max(today_bytes, voice_day_bytes_max))
  const kept = new Set(days)
  let gone = 0
  for (; gone < days.length; gone += 1) {
    const day = days[gone]!
    if (day >= cutoff && kept_bytes <= voice_kept_bytes_max) break
    try {
      await blob_files.rm_async(path.join(directory, day), true)
      kept.delete(day)
      kept_bytes -= sizes[gone]!
    } catch (error) {
      log(`voice keep: ${day} was left: ${String(error).slice(0, 120)}`)
    }
  }
  const first = days[gone] ?? today
  assert(days.every((day) => day < today), 'today is never pruned')
  assert(first <= today, "today's rows stay")
  assert(kept_bytes >= voice_day_bytes_max, 'today stays counted as full')
  voice_indexes_prune(directory, blob_root, today, kept, open_index)
}

function voice_indexes_prune(
  directory: string,
  blob_root: string | undefined,
  today: string,
  kept: ReadonlySet<string>,
  open_index?: Sqlite,
): void {
  const { blobs_dir, db_file } = store_paths(directory, blob_root)
  const legacy_db = blob_root === undefined ? null : path.join(directory, 'notes.sqlite')
  assert(!kept.has(today), 'only days before today are kept or dropped')
  const legacy_blobs = path.join(directory, blob_directory)
  const same_blobs = path.resolve(blobs_dir) === path.resolve(legacy_blobs)
  let index: Sqlite | null = null
  let legacy: Sqlite | null = null
  try {
    if (open_index) index = open_index
    else if (blob_files.lstat_sync(db_file)) index = blob_index_open(db_file, false)
    if (legacy_db !== null && blob_files.lstat_sync(legacy_db)?.is_file) {
      legacy = blob_index_open(legacy_db, false)
    }
    const prune_rows = (db: Sqlite) => {
      if (!db.prepare(has_notes).get()) return
      sqlite_write(db, () => {
        const drop = db.prepare('DELETE FROM notes WHERE day = ?')
        const older = db.prepare('SELECT DISTINCT day FROM notes WHERE day < ?').all(today)
        for (const row of older) {
          const d = String(row.day)
          if (!kept.has(d)) drop.run(d)
        }
      })
    }
    if (index) prune_rows(index)
    if (legacy) prune_rows(legacy)
    if (index && legacy && same_blobs) {
      blob_sweep_all(index, blobs_dir, legacy)
    } else {
      if (index) blob_sweep_all(index, blobs_dir)
      if (legacy) blob_sweep_all(legacy, legacy_blobs)
    }
  } finally {
    if (!open_index) index?.close()
    legacy?.close()
  }
}

// The day so many days before another, by the calendar.
function days_before(day: string, count: number): string {
  assert(day_pattern.test(day) && count >= 0, 'a day and a count of days')
  const [year, month, date] = day.split('-').map(Number) as [number, number, number]
  const before = telemetry_day(new Date(year, month - 1, date - count, 12).getTime())
  assert(count === 0 ? before === day : before < day, 'a day before comes before')
  return before
}
