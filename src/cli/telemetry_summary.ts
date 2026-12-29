// `yink telemetry-summary`: what the person's taps say of the last days, read from the files the
// board keeps (server/telemetry_store.ts) without asking the board, so it reads while the board
// is down too. For an agent looking for where the app is in the person's way: where they are and
// for how long, what they press most, what they press again and again, where they go back and
// forth, and how long Home takes to show its data.

import path from 'node:path'
import { assert } from '../shared/assert'
import type { TelemetryRecord } from '../shared/telemetry'
import {
  telemetry_day,
  telemetry_day_bytes_max,
  telemetry_days_kept,
  telemetry_file,
} from '../server/telemetry_store'
import { data_directory } from './board_process'
import { file_text_read, folder_use } from './context_files'
import type { Options } from './commands'
import { failure, success, type Outcome } from './output'

// Taps on one control this close together are tapped again: the first did not seem to work.
const again_ms_max = 4000
const again_count_min = 3

// Gone somewhere and straight back this soon: back and forth.
const back_ms_max = 15_000

// A Home slower than this to show its data is slow.
const slow_load_ms = 2000
const listed_max = 15

export type Summary = {
  readonly days: readonly string[]
  readonly records: number
  readonly sittings: number
  readonly devices: Record<string, number>
  readonly screens: readonly { screen: string; visits: number; minutes: number }[]
  readonly controls: readonly { control: string; taps: number }[]
  readonly hours: readonly number[]
  readonly again: readonly { control: string; times: number }[]
  readonly back_and_forth: readonly { between: string; times: number }[]
  readonly home_loads: {
    readonly first: Spread
    readonly again: Spread
    readonly slow: number
  }
  readonly dropped: number
  readonly full_days: number
}

type Spread = {
  count: number
  median_ms: number | null
  p90_ms: number | null
  max_ms: number | null
}

const count = (map: Map<string, number>, key: string, by = 1) =>
  map.set(key, (map.get(key) ?? 0) + by)

const ranked = (map: Map<string, number>) =>
  [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, listed_max)

function spread(values: number[]): Spread {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (share: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]
  return sorted.length === 0
    ? { count: 0, median_ms: null, p90_ms: null, max_ms: null }
    : { count: sorted.length, median_ms: at(0.5)!, p90_ms: at(0.9)!, max_ms: sorted.at(-1)! }
}

const control_of = (record: TelemetryRecord) =>
  `${record.sheet ? `${record.scr}+${record.sheet}` : record.scr} · ` +
  `${record.name || record.comp || '?'} (${record.kind ?? '?'})`

// Taps of one control, one after another in one sitting, close together.
function tapped_again(taps: readonly TelemetryRecord[]): Map<string, number> {
  const again = new Map<string, number>()
  let run: TelemetryRecord[] = []
  const close = () => {
    if (run.length >= again_count_min) count(again, control_of(run[0]!))
    run = []
  }

  for (const tap of taps) {
    const last = run.at(-1)
    const same = last !== undefined && last.page === tap.page &&
      control_of(last) === control_of(tap) && tap.t - last.t <= again_ms_max

    if (!same) close()

    run.push(tap)
  }

  close()
  return again
}

// A screen left for another and come back to soon after, in one sitting: neither the app's
// opening nor its being put away counts.
function went_back(screens: readonly TelemetryRecord[]): Map<string, number> {
  const back = new Map<string, number>()
  const passed = new Set(['opened', 'away'])

  for (const [index, there] of screens.entries()) {
    const returned = screens[index + 1]
    const left = there.from

    if (returned === undefined || returned.page !== there.page || left === undefined) continue

    if (passed.has(left) || passed.has(screen_of(there))) continue

    const round = returned.from === screen_of(there) && screen_of(returned) === left

    if (round && returned.t - there.t <= back_ms_max) count(back, `${left} ⇄ ${screen_of(there)}`)
  }

  return back
}

const screen_of = (record: TelemetryRecord) =>
  record.sheet ? `${record.scr}+${record.sheet}` : record.scr

export function telemetry_summarize(days: readonly string[], records: TelemetryRecord[]): Summary {
  const sorted = [...records].sort((a, b) => a.page.localeCompare(b.page) || a.t - b.t)
  const devices = new Map<string, number>()
  const visits = new Map<string, number>()
  const dwell = new Map<string, number>()
  const controls = new Map<string, number>()
  const hours = Array.from({ length: 24 }, () => 0)
  const loads = { first: [] as number[], again: [] as number[] }
  let dropped = 0
  let full_days = 0

  for (const record of sorted) {
    if (record.ev === 'dropped') dropped += record.n ?? 0
    if ((record.ev as string) === 'full') full_days += 1
    if (record.ev === 'tap') {
      count(controls, control_of(record))
      hours[new Date(record.t).getHours()]! += 1
    }
    if (record.ev === 'screen') {
      count(visits, screen_of(record))
      if (record.from !== undefined && record.from !== 'opened') {
        count(dwell, record.from, record.ms ?? 0)
      }
    }
    if (record.ev === 'load') {
      loads[record.name === 'first' ? 'first' : 'again'].push(record.ms ?? 0)
    }
  }

  const paged = sorted.filter((record) => record.page !== '')

  for (const page of new Set(paged.map((record) => `${record.page} ${record.dev}`))) {
    count(devices, page.split(' ')[1]!)
  }

  const screens = [...new Set([...visits.keys(), ...dwell.keys()])]
    .map((screen) => ({
      screen,
      visits: visits.get(screen) ?? 0,
      minutes: Math.round((dwell.get(screen) ?? 0) / 600) / 100,
    }))
    .sort((a, b) => b.minutes - a.minutes || b.visits - a.visits)
    .slice(0, listed_max)
  const taps = sorted.filter((record) => record.ev === 'tap')
  const all_loads = [...loads.first, ...loads.again]
  assert(hours.length === 24, 'a day has its hours')
  return {
    days,
    records: records.length,
    sittings: new Set(paged.map((record) => record.page)).size,
    devices: Object.fromEntries(devices),
    screens,
    controls: ranked(controls).map(([control, taps]) => ({ control, taps })),
    hours,
    again: ranked(tapped_again(taps)).map(([control, times]) => ({ control, times })),
    back_and_forth: ranked(went_back(sorted.filter((record) => record.ev === 'screen')))
      .map(([between, times]) => ({ between, times })),
    home_loads: {
      first: spread(loads.first),
      again: spread(loads.again),
      slow: all_loads.filter((ms) => ms > slow_load_ms).length,
    },
    dropped,
    full_days,
  }
}

// The records of the days asked for, the newest day last. A line that is not a record is passed by.
export function telemetry_read(directory: string, days: readonly string[]): TelemetryRecord[] {
  assert(path.isAbsolute(directory), 'telemetry is read from a definite place')
  const records: TelemetryRecord[] = []

  try {
    folder_use([path.dirname(directory), path.basename(directory)], (held) => {
      for (const day of days) {
        const text = file_text_read(
          path.join(held, telemetry_file(day)),
          telemetry_day_bytes_max + 128,
        )

        if (text === null) continue

        for (const line of text.split('\n')) {
          try {
            const value = JSON.parse(line) as TelemetryRecord
            if (typeof value?.t === 'number' && typeof value.ev === 'string') {
              records.push({ ...value, page: value.page ?? '', scr: value.scr ?? '' })
            }
          } catch {
            // A line cut short by a full disk, or the empty one after the last.
          }
        }
      }
    })
  } catch {
    return records
  }

  return records
}

export function days_back(now_ms: number, count_days: number): string[] {
  assert(count_days >= 1 && count_days <= telemetry_days_kept, 'days asked are those kept')
  const today = new Date(now_ms)
  return Array.from({ length: count_days }, (_, back) =>
    telemetry_day(new Date(today.getFullYear(), today.getMonth(), today.getDate() - back, 12)
      .getTime()),
  ).reverse()
}

const hours_said = (hours: readonly number[]) =>
  hours.map((n, hour) => `${hour}h ${n}`).filter((said) => !said.endsWith(' 0')).join(', ')

// A count of one wears its noun in the singular: `1 record`, not `1 records`.
const counted = (given: number, word: string) => `${given} ${word}${given === 1 ? '' : 's'}`

function said(summary: Summary, directory: string): string {
  const { first, again, slow } = summary.home_loads
  const ms = (value: number | null) => (value === null ? '-' : `${value} ms`)
  const lines = [
    `${counted(summary.records, 'record')} in ${counted(summary.sittings, 'sitting')}, ` +
      `${summary.days[0]} to ${summary.days.at(-1)}, from ${directory}`,
    `Devices: ${Object.entries(summary.devices).map(([d, n]) => `${d} ${n}`).join(', ') || '-'}`,
    `Home showed its data: first ${ms(first.median_ms)} median, ${ms(first.p90_ms)} p90, ` +
      `${ms(first.max_ms)} slowest (${first.count}); again ${ms(again.median_ms)} median ` +
      `(${again.count}); ${slow} over ${slow_load_ms} ms`,
    'Screens (minutes, visits):',
    ...summary.screens.map((s) => `  ${s.screen.padEnd(28)} ${s.minutes} min, ${s.visits}`),
    'Most pressed:',
    ...summary.controls.map((c) => `  ${String(c.taps).padStart(5)}  ${c.control}`),
    `Pressed ${again_count_min}+ times within ${again_ms_max / 1000} s:`,
    ...summary.again.map((c) => `  ${String(c.times).padStart(5)}  ${c.control}`),
    `Back and forth within ${back_ms_max / 1000} s:`,
    ...summary.back_and_forth.map((b) => `  ${String(b.times).padStart(5)}  ${b.between}`),
    `Taps by hour: ${hours_said(summary.hours)}`,
  ]

  if (summary.dropped > 0 || summary.full_days > 0) {
    lines.push(
      `Not kept: ${counted(summary.dropped, 'record')} dropped, ` +
        `${counted(summary.full_days, 'day')} full`,
    )
  }

  return lines.join('\n')
}

export function telemetry_summary(options: Options, now_ms = Date.now()): Outcome {
  const asked = options.days === undefined ? 7 : Number(options.days)

  if (!Number.isInteger(asked) || asked < 1 || asked > telemetry_days_kept) {
    const message = `--days takes a whole number from 1 to ${telemetry_days_kept}.`
    return failure('usage_error', message, {
      action: 'fix_usage',
      command: 'yink telemetry-summary --help',
    })
  }

  const directory = path.join(data_directory(), 'telemetry')
  const days = days_back(now_ms, asked)
  const summary = telemetry_summarize(days, telemetry_read(directory, days))
  return success('telemetry_summary', said(summary, directory), String(summary.records), {
    directory,
    ...summary,
  })
}
