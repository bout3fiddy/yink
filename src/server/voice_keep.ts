// The voice messages boards receive, kept on this Mac for a while so that when to send by
// itself (`client/auto_send.ts`) can be tuned on the person's own voice. Kept as telemetry is
// (telemetry_store.ts): in the data directory, telemetry/voice/YYYY-MM-DD/, each recording a
// file named by its request and its hash, and one line for it in that day's notes.jsonl.
// Nothing leaves the computer. Days past those kept go, then the oldest days until what is kept
// fits its bytes; today is never removed. Writes are chained off the request, and one that fails
// is told to the log and passed by: a recording kept is never worth stopping a board for.

import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import type { VoiceRef } from '../shared/chat_voice'
import { telemetry_day, telemetry_days_kept } from './telemetry_store'

export const voice_days_kept = telemetry_days_kept
export const voice_kept_bytes_max = 512 * 1024 * 1024
export const voice_day_bytes_max = 128 * 1024 * 1024
export const voice_queued_bytes_max = 32 * 1024 * 1024

const day_pattern = /^\d{4}-\d{2}-\d{2}$/
const name_pattern = /^[A-Za-z0-9_-]{1,64}$/
const extensions = { 'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg' } as const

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
  private day: string | null = null
  private day_bytes = 0
  private readonly seen = new Set<string>()
  // The files the kept days' notes name, read once a day: each recording then costs the same.
  private kept: Set<string> | null = null
  // The notes known to end whole, from this process's own appends: only others are mended.
  private whole: string | null = null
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
        // A recording whose write failed is not kept: its replay is taken again, not passed by.
        this.seen.delete(key)
        // A write that failed partway leaves bytes the day has not counted: it is measured again.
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
    const day = telemetry_day(this.deps.now_ms())
    const folder = path.join(this.deps.directory, day)
    assert(day_pattern.test(day), 'a day is named by its date')

    if (day !== this.day) {
      await fs.promises.mkdir(folder, { recursive: true, mode: 0o700 })
      this.day = day
      this.day_bytes = await folder_size(folder)
      await voice_prune(this.deps.directory, day, this.deps.log)
      this.kept = null
    }

    const name = name_pattern.test(note.request_id) ? note.request_id : note.ref.sha256.slice(0, 16)
    const file = `${name}-${note.ref.sha256}.${extensions[note.ref.type]}`
    assert(!file.includes('/') && !file.startsWith('.'), 'a recording stays in its day')

    // A replay after a restart is no longer in `seen`, but its line, naming its file, is kept.
    this.kept ??= await kept_files(this.deps.directory)
    if (this.kept.has(file)) return

    // A file written before its line was lost is counted in the day already: it is replaced.
    const audio = path.join(folder, file)
    const replaced = await fs.promises.stat(audio).then(({ size }) => size, () => 0)
    const notes = path.join(folder, 'notes.jsonl')
    // Mended once: notes that end whole stay so, also when this recording does not fit.
    if (this.whole !== notes) {
      this.day_bytes += await notes_end_mend(notes)
      this.whole = notes
    }
    const line = {
      t: note.at_ms,
      session: note.session,
      request_id: note.request_id,
      ...(note.page !== undefined && { page: note.page }),
      file,
      type: note.ref.type,
      seconds: note.ref.seconds,
      bytes: note.ref.bytes,
      sha256: note.ref.sha256,
      ...(note.transcript !== undefined && { transcript: note.transcript }),
    }
    const text = `${JSON.stringify(line)}\n`
    const added = note.audio.length + Buffer.byteLength(text)
    if (this.day_bytes - replaced + added > voice_day_bytes_max) return

    await fs.promises.writeFile(audio, note.audio, { mode: 0o600 })
    this.whole = null
    await fs.promises.appendFile(notes, text, { mode: 0o600 })
    this.whole = notes
    this.kept.add(file)
    this.day_bytes += added - replaced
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
const notes_read = (notes: string): Promise<string> =>
  fs.promises.readFile(notes, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })

// The files the kept days' notes name: a file written without its line is not kept yet.
async function kept_files(directory: string): Promise<Set<string>> {
  assert(path.isAbsolute(directory), 'voice is looked for in a definite place')
  // Read once today's folder is made: a failed read is not taken for no days.
  const names = await fs.promises.readdir(directory)
  const days = names.filter((name) => day_pattern.test(name))
  const notes = await Promise.all(
    days.map((day) => notes_read(path.join(directory, day, 'notes.jsonl'))),
  )
  const files = notes.flatMap((text) => text.split('\n').map((line) => line_whole(line)?.file))
  return new Set(files.filter((file): file is string => typeof file === 'string'))
}

// One line as written whole, or null for part of one, which an append cut short leaves.
function line_whole(line: string): { file?: unknown } | null {
  assert(!line.includes('\n'), 'one line is read at a time')
  try {
    return JSON.parse(line) as { file?: unknown }
  } catch {
    return null
  }
}

// An append cut short leaves part of a line at the end. The part goes, and the replay of its
// recording writes the line again; a whole line that lacks only its end is ended. Says by how
// many bytes the notes changed, which the day counted as they were.
async function notes_end_mend(notes: string): Promise<number> {
  assert(path.isAbsolute(notes), 'notes are mended in a definite place')
  const text = await notes_read(notes)

  if (text === '' || text.endsWith('\n')) return 0

  const end = text.lastIndexOf('\n') + 1
  if (line_whole(text.slice(end)) !== null) {
    await fs.promises.appendFile(notes, '\n')
    return 1
  }
  const [kept, whole] = [Buffer.byteLength(text.slice(0, end)), Buffer.byteLength(text)]
  assert(kept < whole, 'the part of a line goes, and nothing before it')
  await fs.promises.truncate(notes, kept)
  assert(end === 0 || text[end - 1] === '\n', 'only part of a line goes')
  return kept - whole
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

  for (const [index, day] of days.entries()) {
    const over = kept_bytes > voice_kept_bytes_max

    if (day >= cutoff && !over) break

    try {
      await fs.promises.rm(path.join(directory, day), { recursive: true, force: true })
      kept_bytes -= sizes[index]!
    } catch (error) {
      log(`voice keep: ${day} was left: ${String(error).slice(0, 120)}`)
    }
  }

  assert(days.every((day) => day < today), 'today is never pruned')
}

// The day so many days before another, by the calendar.
function days_before(day: string, count: number): string {
  assert(day_pattern.test(day) && count >= 0, 'a day and a count of days')
  const [year, month, date] = day.split('-').map(Number) as [number, number, number]
  const before = telemetry_day(new Date(year, month - 1, date - count, 12).getTime())
  assert(count === 0 ? before === day : before < day, 'a day before comes before')
  return before
}
