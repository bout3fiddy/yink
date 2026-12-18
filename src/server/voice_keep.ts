// The voice messages boards receive, kept on this Mac for a while so that when to send by
// itself (`client/auto_send.ts`) can be tuned on the person's own voice: in the data directory's
// telemetry/voice/, each sound sealed as blobs/<sha256>, its row in notes.sqlite, and each day's
// folder showing its sounds and notes.jsonl as before. Nothing leaves the computer. Days past
// those kept go, then the oldest days until what is kept fits its bytes; today is never removed.
// Writes are chained off the request, and one that fails is told to the log and passed by: a
// recording kept is never worth stopping a board for.

import fs from 'node:fs'
import path from 'node:path'
import { sqlite_open, type Sqlite } from '../runtime/sqlite'
import { assert } from '../shared/assert'
import type { VoiceRef } from '../shared/chat_voice'
import { telemetry_day, telemetry_days_kept } from './telemetry_store'

export const voice_days_kept = telemetry_days_kept
export const voice_kept_bytes_max = 512 * 1024 * 1024
export const voice_day_bytes_max = 128 * 1024 * 1024
export const voice_queued_bytes_max = 32 * 1024 * 1024

const day_pattern = /^\d{4}-\d{2}-\d{2}$/
const name_pattern = /^[A-Za-z0-9_-]{1,64}$/
const sha_pattern = /^[a-f0-9]{64}$/
const extensions = { 'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg' } as const
// A row keeps its line as notes.jsonl shows it, and its other columns are read from that line.
const columns = 't session request_id page type seconds bytes sha256 transcript'.split(' ')
const schema = `
  CREATE TABLE notes (day TEXT NOT NULL, line TEXT NOT NULL, charged INTEGER NOT NULL,
    ${columns.map((c) => `${c} AS (json_extract(line, '$.${c}'))`).join(', ')});
  CREATE UNIQUE INDEX notes_sound ON notes (sha256); CREATE INDEX notes_day ON notes (day, charged);
`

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
  readonly now_ms: () => number
  readonly log: (line: string) => void
}

export class VoiceKeep {
  private readonly deps: Deps
  private queued_bytes = 0
  private readonly seen = new Set<string>()
  private index: Sqlite | null = null
  // The day whose notes were last written whole from the index; null writes them again.
  private day: string | null = null
  private chain: Promise<void> = Promise.resolve()

  constructor(deps: Deps) {
    assert(path.isAbsolute(deps.directory), 'voice is kept in a definite place')
    this.deps = deps
  }

  // Takes a recording if the queue has room; a replay of one taken already is passed by.
  keep(note: VoiceNote): boolean {
    assert(note.audio.length === note.ref.bytes, 'the recording kept is the one received')
    const key = note.ref.sha256

    if (this.seen.has(key)) return false

    const bytes = note.audio.length

    if (this.queued_bytes + bytes > voice_queued_bytes_max) return false

    this.seen.add(key)
    if (this.seen.size > 4096) this.seen.clear()
    this.queued_bytes += bytes
    this.chain = this.chain
      .then(() => this.write(note))
      .catch((error: Error) => {
        // A write that failed partway can leave the day's notes cut short: they are written again.
        this.day = null
        this.deps.log(`voice keep: not kept: ${error.message.slice(0, 99)}`)
      })
      .finally(() => {
        this.queued_bytes -= bytes
      })
    assert(this.queued_bytes <= voice_queued_bytes_max, 'the queue is bounded')
    return true
  }

  // Resolves once everything taken so far is written or passed by.
  readonly settled = (): Promise<void> => this.chain

  private async write(note: VoiceNote): Promise<void> {
    const { directory, log, now_ms } = this.deps
    const day = telemetry_day(now_ms())
    const notes = path.join(directory, day, 'notes.jsonl')
    assert(day_pattern.test(day), 'a day is named by its date')

    // A day opens with its notes written again from the index: a line cut short or lost is mended.
    if (day !== this.day) {
      await fs.promises.mkdir(path.join(directory, 'blobs'), { recursive: true, mode: 0o700 })
      await fs.promises.mkdir(path.join(directory, day), { recursive: true, mode: 0o700 })
      this.index ??= await index_open(directory)
      await voice_prune(directory, day, log)
      const rows = this.index.prepare('SELECT line FROM notes WHERE day = ? ORDER BY rowid')
      const text = rows.all(day).map((row) => `${row.line}\n`).join('')
      await fs.promises.writeFile(notes, text, { mode: 0o600 })
      this.day = day
    }
    const index = this.index
    assert(index !== null, 'the index is open')

    // A replay, also after a restart or on another day, finds the one row of its sound.
    const { session, request_id, page, transcript, ref: { type, seconds, bytes, sha256 } } = note
    if (index.prepare('SELECT 1 FROM notes WHERE sha256 = ?').all(sha256).length > 0) return

    const name = name_pattern.test(request_id) ? request_id : sha256.slice(0, 16)
    const file = `${name}-${sha256}.${extensions[type]}`
    assert(sha_pattern.test(sha256) && !file.includes('/'), 'a sound is named by its hash')
    // A field not given is left out of the line, as it always was.
    const line = JSON.stringify(
      { t: note.at_ms, session, request_id, page, file, type, seconds, bytes, sha256, transcript })
    assert(!line.includes('\n'), 'a note is one line')
    const charged = bytes + Buffer.byteLength(line) + 1
    const [spent] = index.prepare('SELECT TOTAL(charged) AS n FROM notes WHERE day = ?').all(day)
    if (Number(spent?.n) + charged > voice_day_bytes_max) return

    // Sealed whole before anything names it. Sound whose row never commits is swept.
    const blob = path.join(directory, 'blobs', sha256)
    const shown = path.join(directory, day, file)
    await fs.promises.writeFile(`${blob}.part`, note.audio, { mode: 0o600 })
    await fs.promises.rename(`${blob}.part`, blob)
    await fs.promises.rm(shown, { force: true })
    await fs.promises.link(blob, shown)
    index.prepare('INSERT INTO notes (day, line, charged) VALUES (?, ?, ?)').run(day, line, charged)
    await fs.promises.appendFile(notes, `${line}\n`)
  }
}

// What the server keeps recordings with, once it has started; none in tests that do not ask.
let current: VoiceKeep | null = null

export function voice_keep_install(keep: VoiceKeep | null): void {
  assert(keep === null || keep instanceof VoiceKeep, 'a keeper, or none')
  current = keep
}

export const voice_keep_current = (): VoiceKeep | null => current

// The index, made at its first opening from what the old form kept: each whole notes.jsonl line
// whose sound is there, the sound published as its blob. A line cut short, or sound without its
// line, is not taken and goes with its day. Closing gives up an import cut short, and the next
// opening begins it again. A commit waits for no flush to disk; a crash still leaves it whole.
async function index_open(directory: string): Promise<Sqlite> {
  assert(path.isAbsolute(directory), 'voice is indexed in a definite place')
  const index = sqlite_open(path.join(directory, 'notes.sqlite'))
  try {
    index.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL')
    if (index.prepare("SELECT 1 FROM sqlite_master WHERE name = 'notes'").all().length) return index

    index.exec(`BEGIN; ${schema}`)
    const add = index.prepare('INSERT OR IGNORE INTO notes (day, line, charged) VALUES (?, ?, ?)')
    for (const day of (await fs.promises.readdir(directory)).filter((n) => day_pattern.test(n))) {
      const notes = path.join(directory, day, 'notes.jsonl')
      for (const line of (await fs.promises.readFile(notes, 'utf8').catch(() => '')).split('\n')) {
        let entry: Record<string, unknown>
        try {
          entry = JSON.parse(line) ?? {}
        } catch {
          continue
        }
        const { file, sha256, bytes } = entry
        if (typeof file !== 'string' || path.basename(file) !== file) continue
        if (!sha_pattern.test(String(sha256)) || !Number.isSafeInteger(bytes)) continue

        // A blob there already is this sound, from an earlier line or an import cut short.
        const blob = path.join(directory, 'blobs', String(sha256))
        const linked = await fs.promises.link(path.join(directory, day, file), blob)
          .then(() => true, (error: NodeJS.ErrnoException) => error.code === 'EEXIST')
        if (linked) add.run(day, line, Number(bytes) + Buffer.byteLength(line) + 1)
      }
    }
    index.exec('COMMIT')
    return index
  } catch (error) {
    index.close()
    throw error
  }
}

async function folder_size(folder: string): Promise<number> {
  assert(path.isAbsolute(folder), 'a folder is measured in a definite place')
  const names = await fs.promises.readdir(folder).catch(() => [] as string[])
  const sizes = await Promise.all(
    names.map((name) =>
      fs.promises.stat(path.join(folder, name)).then((stat) => stat.size, () => 0),
    ),
  )
  return sizes.reduce((sum, size) => sum + size, 0)
}

// Days past those kept go, and then the oldest days until what is kept is within its bytes.
// Their rows go with them, and then sound no row names, as when a row never committed.
export async function voice_prune(
  directory: string,
  today: string,
  log: (line: string) => void,
): Promise<void> {
  assert(path.isAbsolute(directory), 'voice is pruned in a definite place')
  assert(day_pattern.test(today), 'today is named by its date')
  const names = await fs.promises.readdir(directory).catch(() => [] as string[])
  const days = names.filter((name) => day_pattern.test(name) && name < today).sort()
  const sizes = await Promise.all(days.map((day) => folder_size(path.join(directory, day))))
  const cutoff = days_before(today, voice_days_kept - 1)
  // Today is counted as full, as it may yet be: what it holds already is part of that.
  const today_bytes = await folder_size(path.join(directory, today))
  let kept_bytes = sizes.reduce((sum, size) => sum + size, 0)
  kept_bytes += Math.max(today_bytes, voice_day_bytes_max)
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
  if (!names.includes('notes.sqlite')) return

  const index = sqlite_open(path.join(directory, 'notes.sqlite'))
  try {
    index.prepare('DELETE FROM notes WHERE day < ?').run(first)
    const named = index.prepare('SELECT 1 FROM notes WHERE sha256 = ?')
    const blobs = path.join(directory, 'blobs')
    for (const name of await fs.promises.readdir(blobs).catch(() => [] as string[])) {
      if (named.all(name).length > 0) continue
      await fs.promises.rm(path.join(blobs, name), { force: true })
    }
  } finally {
    index.close()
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
