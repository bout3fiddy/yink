// The voice messages boards receive, kept on this Mac for a while so that when to send by
// itself (`client/auto_send.ts`) can be tuned on the person's own voice: in the shared host
// blob store (`blobs/<sha256>` and `blobs.sqlite`, or standalone `notes.sqlite` when no
// `blob_root` is given), with each day's folder showing its sounds and notes.jsonl as before.
// Nothing leaves the computer. Days past those kept go, then the oldest days until what is
// kept fits its bytes; today is never removed. Writes are chained off the request, and one
// that fails is told to the log and passed by: a recording kept is never worth stopping a
// board for.

import fs from 'node:fs'
import path from 'node:path'
import { sqlite_write, type Sqlite } from '../runtime/sqlite'
import { assert } from '../shared/assert'
import type { VoiceRef } from '../shared/chat_voice'
import {
  blob_directory, blob_hardlink_async, blob_index_file, blob_index_open, blob_link_once_async,
  blob_publish_async, blob_sha_pattern, blob_sweep_all, blob_sweep_one,
} from './blob_store'
import { telemetry_day, telemetry_days_kept } from './telemetry_store'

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
  private queued_bytes = 0
  private readonly seen = new Set<string>()
  private index: Sqlite | null = null
  // The day whose notes were last written whole from the index; null writes them again.
  private day: string | null = null
  // Files in today's folder that no indexed row names: counted until replaced.
  private bare = new Map<string, number>()
  private chain: Promise<void> = Promise.resolve()

  constructor(deps: Deps) {
    assert(path.isAbsolute(deps.directory), 'voice is kept in a definite place')
    assert(
      deps.blob_root === undefined || path.isAbsolute(deps.blob_root),
      'shared voice blobs live in a definite place',
    )
    this.deps = deps
  }

  // Takes a recording if the queue has room; a replay of one taken already is passed by.
  keep(note: VoiceNote): boolean {
    assert(note.audio.length === note.ref.bytes, 'the recording kept is the one received')
    const key = note.ref.sha256
    const bytes = note.audio.length
    if (this.seen.has(key) || this.queued_bytes + bytes > voice_queued_bytes_max) return false

    this.seen.add(key)
    if (this.seen.size > 4096) this.seen.clear()
    this.queued_bytes += bytes
    this.chain = this.chain
      .then(() => this.write(note))
      .catch((error: Error) => {
        // A write that failed partway can leave the day's notes cut short: they are written again.
        this.day = null
        this.seen.delete(key)
        this.deps.log(`voice keep: not kept: ${error.message.slice(0, 99)}`)
      })
      .finally(() => { this.queued_bytes -= bytes })
    assert(this.queued_bytes <= voice_queued_bytes_max, 'the queue is bounded')
    return true
  }

  // Resolves once everything taken so far is written or passed by.
  readonly settled = (): Promise<void> => this.chain

  private async open_day(day: string, folder: string, notes: string): Promise<void> {
    assert(day_pattern.test(day), 'an opened day is named by its date')
    const { directory, blob_root, log } = this.deps
    const { blobs_dir } = store_paths(directory, blob_root)
    await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 })
    if (blob_root !== undefined) {
      await fs.promises.mkdir(blob_root, { recursive: true, mode: 0o700 })
    }
    this.index ??= await index_open(directory, blob_root)
    await fs.promises.mkdir(blobs_dir, { recursive: true, mode: 0o700 })
    await fs.promises.mkdir(folder, { recursive: true, mode: 0o700 })

    const by_day = this.index.prepare(
      'SELECT line, file, sha256 FROM notes WHERE day = ? ORDER BY rowid',
    )
    const rows = by_day.all(day)
    const named = new Set(['notes.jsonl', ...rows.map((row) => String(row.file))])
    // Measure complete inventory before rewriting notes.jsonl or pruning.
    const bare = await folder_files(folder, named, false)
    await voice_prune(directory, day, log, blob_root, this.index)
    for (const row of rows) {
      const blob = path.join(blobs_dir, String(row.sha256))
      if (fs.lstatSync(blob, { throwIfNoEntry: false })?.isFile()) {
        await blob_hardlink_async(blob, path.join(folder, String(row.file)))
      }
    }
    const text = rows.map((row) => `${row.line}\n`).join('')
    if (text) await fs.promises.writeFile(notes, text, { mode: 0o600 })
    else await fs.promises.rm(notes, { force: true })
    this.bare = bare
    this.day = day
    assert(this.day === day, 'opened day matches requested date')
  }

  private async write(note: VoiceNote): Promise<void> {
    const { directory, blob_root, now_ms } = this.deps
    const { blobs_dir } = store_paths(directory, blob_root)
    const day = telemetry_day(now_ms())
    const folder = path.join(directory, day)
    const notes = path.join(folder, 'notes.jsonl')
    assert(day_pattern.test(day), 'a day is named by its date')

    if (day !== this.day) await this.open_day(day, folder, notes)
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
    try {
      index.prepare('INSERT INTO notes (day, line, charged) VALUES (?, ?, ?)').run(
        day, line, charged,
      )
    } catch (error) {
      blob_sweep_one(index, blobs_dir, sha256)
      throw error
    }
    await blob_hardlink_async(blob, path.join(folder, file))
    this.bare.delete(file)
    await fs.promises.appendFile(notes, `${line}\n`, { mode: 0o600 })
  }
}

// What the server keeps recordings with, once it has started; none in tests that do not ask.
let current: VoiceKeep | null = null

export function voice_keep_install(keep: VoiceKeep | null): void {
  assert(keep === null || keep instanceof VoiceKeep, 'a keeper, or none')
  current = keep
}

export const voice_keep_current = (): VoiceKeep | null => current

// The index, made at its first opening from a prior voice index (when joining the shared host
// store) or from what the old JSONL form kept. A line cut short, or sound without its line,
// is not taken; an unreadable notes.jsonl fails the import so nothing is lost or written.
async function index_open(directory: string, blob_root?: string): Promise<Sqlite> {
  assert(path.isAbsolute(directory), 'voice is indexed in a definite place')
  const { blobs_dir, db_file } = store_paths(directory, blob_root)
  const index = blob_index_open(db_file, true)
  try {
    if (index.prepare(has_notes).get()) return index
    if (blob_root !== undefined && await migrate_standalone(index, directory, blobs_dir)) {
      return index
    }
    await import_legacy_jsonl(index, directory, blobs_dir)
    assert(Boolean(index.prepare(has_notes).get()), 'notes table exists after opening')
    return index
  } catch (error) {
    index.close()
    throw error
  }
}

async function migrate_standalone(
  index: Sqlite, directory: string, blobs_dir: string,
): Promise<boolean> {
  assert(path.isAbsolute(directory) && path.isAbsolute(blobs_dir), 'migration paths are absolute')
  const old_file = path.join(directory, 'notes.sqlite')
  if (!fs.lstatSync(old_file, { throwIfNoEntry: false })?.isFile()) return false
  const old = blob_index_open(old_file, false)
  let rows: Record<string, unknown>[]
  try {
    if (!old.prepare(has_notes).get()) return false
    rows = old.prepare('SELECT day, line, charged, file, sha256 FROM notes ORDER BY rowid').all()
  } finally {
    old.close()
  }
  await fs.promises.mkdir(blobs_dir, { recursive: true, mode: 0o700 })
  const imported: [string, string, number][] = []
  for (const row of rows) {
    const day = String(row.day)
    const file = String(row.file)
    const sha256 = String(row.sha256)
    if (!blob_sha_pattern.test(sha256)) continue
    const target = path.join(blobs_dir, sha256)
    const shown = path.join(directory, day, file)
    const old_blob = path.join(directory, blob_directory, sha256)
    const source = fs.lstatSync(old_blob, { throwIfNoEntry: false })?.isFile() ? old_blob : shown
    if (!fs.lstatSync(source, { throwIfNoEntry: false })?.isFile()) continue
    await blob_link_once_async(source, target)
    if (fs.lstatSync(shown, { throwIfNoEntry: false })?.isFile()) {
      await blob_hardlink_async(target, shown)
    }
    imported.push([day, String(row.line), Number(row.charged)])
  }
  sqlite_write(index, () => {
    index.exec(schema)
    const add = index.prepare('INSERT OR IGNORE INTO notes (day, line, charged) VALUES (?, ?, ?)')
    for (const [day, line, charged] of imported) add.run(day, line, charged)
  })
  if (path.resolve(directory, blob_directory) !== path.resolve(blobs_dir)) {
    await fs.promises.rm(path.join(directory, blob_directory), { recursive: true, force: true })
  }
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    await fs.promises.rm(old_file + suffix, { force: true })
  }
  assert(Boolean(index.prepare(has_notes).get()), 'migrated notes table is committed')
  return true
}

async function import_legacy_jsonl(
  index: Sqlite, directory: string, blobs_dir: string,
): Promise<void> {
  assert(path.isAbsolute(directory) && path.isAbsolute(blobs_dir), 'import paths are absolute')
  const days = (await fs.promises.readdir(directory)).filter((n) => day_pattern.test(n)).sort()
  const texts = await Promise.all(days.map((day) =>
    fs.promises.readFile(path.join(directory, day, 'notes.jsonl'), 'utf8')
      .catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return ''; throw e }),
  ))
  await fs.promises.mkdir(blobs_dir, { recursive: true, mode: 0o700 })
  const imported: [string, string, number][] = []
  for (const [i, day] of days.entries()) {
    for (const line of texts[i]!.split('\n')) {
      let entry: Record<string, unknown>
      try { entry = JSON.parse(line) ?? {} } catch { continue }
      const { file, sha256, bytes } = entry
      if (typeof file !== 'string' || path.basename(file) !== file) continue
      if (!blob_sha_pattern.test(String(sha256)) || !Number.isSafeInteger(bytes)) continue
      const shown = path.join(directory, day, file)
      if (!fs.lstatSync(shown, { throwIfNoEntry: false })?.isFile()) continue
      const blob = path.join(blobs_dir, String(sha256))
      if (!await blob_link_once_async(shown, blob)) await blob_hardlink_async(blob, shown)
      imported.push([day, line, Number(bytes) + Buffer.byteLength(line) + 1])
    }
  }
  sqlite_write(index, () => {
    index.exec(schema)
    const add = index.prepare('INSERT OR IGNORE INTO notes (day, line, charged) VALUES (?, ?, ?)')
    for (const [day, line, charged] of imported) add.run(day, line, charged)
  })
  assert(Boolean(index.prepare(has_notes).get()), 'imported notes table is committed')
}

async function folder_files(
  folder: string, skip?: Set<string>, missing_ok = true,
): Promise<Map<string, number>> {
  assert(path.isAbsolute(folder), 'a folder is measured in a definite place')
  let names: string[]
  try {
    names = await fs.promises.readdir(folder)
  } catch (error) {
    if (missing_ok && (error as NodeJS.ErrnoException).code === 'ENOENT') return new Map()
    throw error
  }
  const kept = names.filter((name) => !skip?.has(name))
  const measured = await Promise.all(kept.map(async (name): Promise<[string, number]> => [
    name, (await fs.promises.stat(path.join(folder, name))).size,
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
  const names = await fs.promises.readdir(directory).catch((error: NodeJS.ErrnoException) => {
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
  let kept_bytes = sizes.reduce((a, b) => a + b, Math.max(today_bytes, voice_day_bytes_max))
  let gone = 0
  for (; gone < days.length; gone += 1) {
    const day = days[gone]!
    if (day >= cutoff && kept_bytes <= voice_kept_bytes_max) break
    try {
      await fs.promises.rm(path.join(directory, day), { recursive: true, force: true })
      kept_bytes -= sizes[gone]!
    } catch (error) {
      log(`voice keep: ${day} was left: ${String(error).slice(0, 120)}`)
    }
  }
  const first = days[gone] ?? today
  assert(days.every((day) => day < today), 'today is never pruned')
  assert(first <= today, "today's rows stay")
  const { blobs_dir, db_file } = store_paths(directory, blob_root)
  if (!open_index && !fs.lstatSync(db_file, { throwIfNoEntry: false })) return
  const index = open_index ?? blob_index_open(db_file, false)
  try {
    if (index.prepare(has_notes).get()) {
      sqlite_write(index, () => {
        index.prepare('DELETE FROM notes WHERE day < ?').run(first)
      })
    }
    blob_sweep_all(index, blobs_dir)
  } finally {
    if (!open_index) index.close()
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
