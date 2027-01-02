import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import type { TelemetryRecord } from '../shared/telemetry'
import {
  file_text_read_checked,
  folder_file_remove,
  folder_list,
  folder_make,
  folder_use,
} from '../cli/context_files'
import { file_replace } from './storage'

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

  accept(records: readonly TelemetryRecord[], dropped: number): TelemetryAccepted {
    assert(Number.isInteger(dropped) && dropped >= 0, 'a count of dropped records')
    const now = this.deps.now_ms()
    const room = this.room(now)
    if (room === 0 && records.length + dropped > 0) return { kind: 'busy' }
    const taken = records.slice(0, Math.max(0, room))
    const refused = records.length - taken.length
    const told = dropped + refused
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
    const folders = [path.dirname(directory), path.basename(directory)]
    assert(Buffer.byteLength(text) === bytes, 'what is written is counted as it is')

    if (day !== this.day) {
      folder_make(folders, () => undefined)
      this.day = day
      this.day_bytes = 0
      await telemetry_prune(directory, day, this.deps.log)
    }

    if (this.day_bytes < telemetry_day_bytes_max) this.record(day, text, bytes)
  }

  private record(day: string, text: string, bytes: number): void {
    const directory = this.deps.directory
    folder_use([path.dirname(directory), path.basename(directory)], (held) => {
      const file = path.join(held, telemetry_file(day))
      const found = this.day_bytes === 0
        ? file_text_read_checked(file, telemetry_day_bytes_max + 1024)
        : null
      if (found !== null && !found.read) throw new Error('the day file could not be read')
      const previous = found?.text ?? null
      if (previous !== null && previous.length > 0 && !previous.endsWith('\n')) {
        const kept = previous.slice(0, previous.lastIndexOf('\n') + 1)
        const kept_bytes = Buffer.byteLength(kept)
        const full = kept_bytes + bytes > telemetry_day_bytes_max
        const written = kept_bytes < telemetry_day_bytes_max
          ? (full ? `${JSON.stringify({ t: this.deps.now_ms(), ev: 'full' })}\n` : text)
          : ''
        file_replace(held, telemetry_file(day), Buffer.from(`${kept}${written}`))
        this.day_bytes = full ? telemetry_day_bytes_max
          : kept_bytes + (written === text ? bytes : 0)
        return
      }
      const handle = day_open(file, day_append_flags)
      try {
        const standing = fs.fstatSync(handle)
        if (!standing.isFile() || standing.nlink !== 1) {
          throw new Error('the day file is not an ordinary file')
        }
        this.day_bytes = Math.min(standing.size, telemetry_day_bytes_max)
        if (this.day_bytes < telemetry_day_bytes_max) {
          const full = this.day_bytes + bytes > telemetry_day_bytes_max
          fs.writeFileSync(handle, full
            ? `${JSON.stringify({ t: this.deps.now_ms(), ev: 'full' })}\n`
            : text)
          this.day_bytes = full ? telemetry_day_bytes_max : this.day_bytes + bytes
        }
      } finally {
        fs.closeSync(handle)
      }
    })
    assert(this.day_bytes <= telemetry_day_bytes_max, 'a day is bounded')
  }
}

const day_open = (file: string, flags: number) => fs.openSync(file, flags, 0o600)

const day_append_flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT |
  fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0)

const file_size = (file: string): number => {
  try {
    const stat = fs.lstatSync(file)
    return stat.isFile() && stat.nlink === 1 ? stat.size : 0
  } catch {
    return 0
  }
}

export async function telemetry_prune(
  directory: string,
  today: string,
  log: (line: string) => void,
): Promise<void> {
  assert(path.isAbsolute(directory), 'telemetry is pruned in a definite place')
  const folder_name = path.resolve(directory)
  folder_use([path.dirname(folder_name), path.basename(folder_name)], (held) => {
    const days = folder_list(held)
      .map((name) => day_file_pattern.exec(name)?.[1] ?? null)
      .filter((day): day is string => day !== null && day !== today)
      .sort()
    const sizes = days.map((day) => file_size(path.join(held, telemetry_file(day))))
    const cutoff = days_before(today, telemetry_days_kept - 1)
    let kept_bytes = sizes.reduce((sum, size) => sum + size, 0)

    for (const [index, day] of days.entries()) {
      const over = kept_bytes + telemetry_day_bytes_max > telemetry_kept_bytes_max

      if (day >= cutoff && !over) break

      try {
        folder_file_remove(held, telemetry_file(day))
        kept_bytes -= sizes[index]!
      } catch (error) {
        log(`telemetry: ${telemetry_file(day)} was left: ${String(error).slice(0, 120)}`)
      }
    }

    assert(days.every((day) => day !== today), 'today is never pruned')
  })
}

function days_before(day: string, count: number): string {
  assert(/^\d{4}-\d{2}-\d{2}$/.test(day) && count >= 0, 'a day and a count of days')
  const [year, month, date] = day.split('-').map(Number) as [number, number, number]
  const before = telemetry_day(new Date(year, month - 1, date - count, 12).getTime())
  assert(count === 0 ? before === day : before < day, 'a day before comes before')
  return before
}
