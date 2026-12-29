// The taps the person's pages tell this Mac (shared/telemetry.ts), kept a day to a file in the
// data directory: telemetry/taps-YYYY-MM-DD.jsonl, one record a line, by this Mac's own day.
// Everything here is bounded so it can never cost the board: records a minute, bytes waiting
// to be written, bytes a day, and days and bytes kept, the oldest day going first. Writes are
// appended one after another off the request, and one that fails is told to the log and passed
// by: telemetry is never worth stopping a board for.

import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import type { TelemetryRecord } from '../shared/telemetry'
import { folder_held } from '../cli/context_files'

export const telemetry_records_per_minute_max = 600
export const telemetry_queued_bytes_max = 1024 * 1024
export const telemetry_day_bytes_max = 4 * 1024 * 1024
export const telemetry_kept_bytes_max = 32 * 1024 * 1024
export const telemetry_days_kept = 14

const day_file_pattern = /^taps-(\d{4}-\d{2}-\d{2})\.jsonl$/

export type TelemetryAccepted =
  | { readonly kind: 'kept'; readonly kept: number; readonly refused: number }
  | { readonly kind: 'busy' }

type Deps = {
  readonly directory: string
  readonly now_ms: () => number
  readonly log: (line: string) => void
}

// This Mac's day for a moment, as its file is named.
export function telemetry_day(ms: number): string {
  assert(Number.isFinite(ms), 'a day is of a real moment')
  const date = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
  assert(/^\d{4}-\d{2}-\d{2}$/.test(day), 'a day is named by its date')
  return day
}

export const telemetry_file = (day: string) => `taps-${day}.jsonl`

export class TelemetryStore {
  private readonly deps: Deps
  private minute = -1
  private minute_records = 0
  private queued_bytes = 0
  private day: string | null = null
  private day_bytes = 0
  private chain: Promise<void> = Promise.resolve()

  constructor(deps: Deps) {
    assert(path.isAbsolute(deps.directory), 'telemetry is kept in a definite place')
    this.deps = { ...deps, directory: path.resolve(deps.directory) }
  }

  private room(now: number): number {
    assert(Number.isFinite(now), 'a minute has a wall time')
    assert(this.minute_records <= telemetry_records_per_minute_max, 'previous writes fit')
    const minute = Math.floor(now / 60_000)

    if (minute !== this.minute) {
      this.minute = minute
      this.minute_records = 0
    }

    return telemetry_records_per_minute_max - this.minute_records
  }

  reserve_history(count: number): boolean {
    assert(Number.isSafeInteger(count) && count > 0, 'a report takes at least one slot')
    if (count > this.room(this.deps.now_ms())) return false
    this.minute_records += count
    assert(this.minute_records <= telemetry_records_per_minute_max, 'reports share the limit')
    return true
  }

  // Takes what the minute and the queue have room for, at once; the rest is refused, counted.
  accept(records: readonly TelemetryRecord[], dropped: number): TelemetryAccepted {
    assert(Number.isInteger(dropped) && dropped >= 0, 'a count of dropped records')
    const now = this.deps.now_ms()
    const room = this.room(now)
    if (room === 0 && records.length + dropped > 0) return { kind: 'busy' }
    const taken = records.slice(0, Math.max(0, room))
    const refused = records.length - taken.length
    const told = dropped + refused
    // A dropped note takes a minute slot and is written only when a slot remains beside taken.
    const noted = told > 0 && room > taken.length
    const counted = taken.length + (noted ? 1 : 0)

    if (counted > room) return { kind: 'busy' }

    const lines = taken.map((record) => `${JSON.stringify(record)}\n`)
    const note = noted ? [`${JSON.stringify({ t: now, ev: 'dropped', n: told })}\n`] : []
    assert(lines.length + note.length === counted, 'every written line takes a minute slot')
    const text = [...lines, ...note].join('')
    const bytes = Buffer.byteLength(text)

    if (this.queued_bytes + bytes > telemetry_queued_bytes_max) return { kind: 'busy' }

    this.minute_records += counted
    assert(this.minute_records <= telemetry_records_per_minute_max, 'a minute is bounded')
    if (bytes > 0) this.queue(telemetry_day(now), text, bytes)
    return { kind: 'kept', kept: taken.length, refused }
  }

  // Resolves once everything accepted so far is written or passed by.
  readonly settled = (): Promise<void> => this.chain

  private queue(day: string, text: string, bytes: number): void {
    assert(bytes > 0, 'only something is written')
    this.queued_bytes += bytes
    this.chain = this.chain
      .then(() => this.write(day, text, bytes))
      .catch((error: Error) => {
        this.day = null
        this.day_bytes = 0
        this.deps.log(`telemetry: not kept: ${error.message.slice(0, 120)}`)
      })
      .finally(() => {
        this.queued_bytes -= bytes
      })
    assert(this.queued_bytes <= telemetry_queued_bytes_max, 'the queue is bounded')
  }

  private async write(day: string, text: string, bytes: number): Promise<void> {
    const directory = this.deps.directory
    assert(Buffer.byteLength(text) === bytes, 'what is written is counted as it is')

    if (day !== this.day) {
      await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 })
      this.day = day
      this.day_bytes = 0
      await telemetry_prune(directory, day, this.deps.log)
    }

    if (this.day_bytes < telemetry_day_bytes_max) await this.record(day, text, bytes)
  }

  private async record(day: string, text: string, bytes: number): Promise<void> {
    const directory = this.deps.directory
    const folder = await day_open(directory, day_folder_flags)
    try {
      const held = folder_held(folder.fd, directory)
      const handle = await day_open(path.join(held, telemetry_file(day)), day_append_flags)
      try {
        const standing = await handle.stat()
        if (!standing.isFile() || standing.nlink !== 1) {
          throw new Error('the day file is not an ordinary file')
        }
        this.day_bytes = Math.min(standing.size, telemetry_day_bytes_max)
        if (this.day_bytes < telemetry_day_bytes_max) {
          const full = this.day_bytes + bytes > telemetry_day_bytes_max
          await handle.writeFile(full
            ? `${JSON.stringify({ t: this.deps.now_ms(), ev: 'full' })}\n`
            : text)
          this.day_bytes = full ? telemetry_day_bytes_max : this.day_bytes + bytes
        }
      } finally {
        await handle.close()
      }
    } finally {
      await folder.close()
    }
    assert(this.day_bytes <= telemetry_day_bytes_max, 'a day is bounded')
  }
}

const day_open = (file: string, flags: number) => fs.promises.open(file, flags, 0o600)

// A link in the folder's own place is refused by this open itself, not by a look before it.
const day_folder_flags =
  fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW |
  (fs.constants.O_NONBLOCK ?? 0)

const day_append_flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT |
  fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0)

// The day file as it stands; anything else counts as absent.
const file_size = (file: string): Promise<number> =>
  fs.promises.lstat(file).then(
    (stat) => stat.isFile() && stat.nlink === 1 ? stat.size : 0,
    () => 0,
  )

// Days past those kept go, and then the oldest days until what is kept is within its bytes.
// Today's file is never removed here: its own cap bounds it.
export async function telemetry_prune(
  directory: string,
  today: string,
  log: (line: string) => void,
): Promise<void> {
  assert(path.isAbsolute(directory), 'telemetry is pruned in a definite place')
  const folder_name = path.resolve(directory)
  const folder = await day_open(folder_name, day_folder_flags)
  try {
    const held = folder_held(folder.fd, folder_name)
    const days = (await fs.promises.readdir(held))
      .map((name) => day_file_pattern.exec(name)?.[1] ?? null)
      .filter((day): day is string => day !== null && day < today)
      .sort()
    const sizes = await Promise.all(
      days.map((day) => file_size(path.join(held, telemetry_file(day)))),
    )
    const cutoff = days_before(today, telemetry_days_kept - 1)
    let kept_bytes = sizes.reduce((sum, size) => sum + size, 0)

    for (const [index, day] of days.entries()) {
      const over = kept_bytes + telemetry_day_bytes_max > telemetry_kept_bytes_max

      if (day >= cutoff && !over) break

      try {
        await fs.promises.rm(path.join(held, telemetry_file(day)), { force: true })
        kept_bytes -= sizes[index]!
      } catch (error) {
        log(`telemetry: ${telemetry_file(day)} was left: ${String(error).slice(0, 120)}`)
      }
    }

    assert(days.every((day) => day < today), 'today is never pruned')
  } finally {
    await folder.close()
  }
}

// The day so many days before another, by the calendar.
function days_before(day: string, count: number): string {
  assert(/^\d{4}-\d{2}-\d{2}$/.test(day) && count >= 0, 'a day and a count of days')
  const [year, month, date] = day.split('-').map(Number) as [number, number, number]
  const before = telemetry_day(new Date(year, month - 1, date - count, 12).getTime())
  assert(count === 0 ? before === day : before < day, 'a day before comes before')
  return before
}
