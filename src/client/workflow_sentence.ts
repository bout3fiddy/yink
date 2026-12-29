import { assert } from '../shared/assert'
import { schedule_times_max } from '../shared/workflow_schedule'

export const week_order = [1, 2, 3, 4, 5, 6, 0] as const
const day_names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export function day_name(day: number): string {
  assert(Number.isInteger(day) && day >= 0 && day <= 6, 'a day of the week')
  return day_names[day]!
}

const same = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((day) => b.includes(day))

export function days_phrase(days: readonly number[]): string {
  const chosen = week_order.filter((day) => days.includes(day))

  if (chosen.length === 0) return 'day you choose'

  if (chosen.length === 7) return 'day'

  if (same(chosen, [1, 2, 3, 4, 5])) return 'weekday'

  if (same(chosen, [6, 0])) return 'weekend day'

  const names = chosen.map(day_name)

  if (chosen.length === 1) return names[0]!

  const first = week_order.indexOf(chosen[0]!)
  const run = chosen.every((day, i) => week_order.indexOf(day) === first + i)

  if (run && chosen.length >= 3) return `${names[0]} to ${names[names.length - 1]}`

  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

export const presets = [
  { name: 'Every day', days: [0, 1, 2, 3, 4, 5, 6] },
  { name: 'Weekdays', days: [1, 2, 3, 4, 5] },
  { name: 'Weekends', days: [0, 6] },
] as const

export function preset_chosen(days: readonly number[], preset: readonly number[]): boolean {
  return same([...new Set(days)], preset)
}

export function day_joins(
  days: readonly number[],
  day: number,
): { before: boolean; after: boolean } {
  const at = week_order.indexOf(day as (typeof week_order)[number])
  assert(at >= 0, 'a day of the week')
  const has = (i: number) => i >= 0 && i < 7 && days.includes(week_order[i]!)
  return { before: has(at) && has(at - 1), after: has(at) && has(at + 1) }
}

export const arc = {
  width: 326,
  height: 160,
  cx: 163,
  cy: 150,
  r: 132,
} as const
export const minute_step = 15
const last_minute = 24 * 60 - minute_step

export function arc_point(minute: number, radius: number = arc.r): { x: number; y: number } {
  assert(minute >= 0 && minute <= 24 * 60, 'a minute of the day')
  const angle = Math.PI - (minute / (24 * 60)) * Math.PI
  return {
    x: arc.cx + radius * Math.cos(angle),
    y: arc.cy - radius * Math.sin(angle),
  }
}

export function arc_minute(x: number, y: number): number {
  assert(Number.isFinite(x) && Number.isFinite(y), 'a point on the arc')
  const angle = Math.atan2(arc.cy - y, x - arc.cx)
  const above = angle >= 0 ? angle : x < arc.cx ? Math.PI : 0
  const minute = ((Math.PI - above) / Math.PI) * 24 * 60
  return Math.min(last_minute, Math.max(0, Math.round(minute / minute_step) * minute_step))
}

export function arc_away(x: number, y: number): number {
  assert(Number.isFinite(x) && Number.isFinite(y), 'a point by the arc')
  const on = arc_point(arc_minute(x, y))
  const across = Math.abs(Math.hypot(x - arc.cx, y - arc.cy) - arc.r)
  return y > arc.cy ? Math.hypot(x - on.x, y - on.y) : across
}

export function bead_at(minutes: readonly number[], x: number, y: number): number | null {
  const far = (minute: number) => {
    const bead = arc_point(minute)
    return Math.hypot(bead.x - x, bead.y - y)
  }
  const near = [...minutes].sort((a, b) => far(a) - far(b))[0]
  return near !== undefined && far(near) <= bead_reach ? near : null
}

const bead_reach = 11
export const arc_reach = 28
export const arc_off = 56

const in_order = (minutes: readonly number[]) => [...new Set(minutes)].sort((a, b) => a - b)

export function time_moved(minutes: readonly number[], from: number, to: number): number[] {
  assert(minutes.includes(from), 'a time moved is one of them')
  return minutes.includes(to) ? [...minutes] : in_order([...minutes.filter((m) => m !== from), to])
}

export function time_added(minutes: readonly number[], minute: number): number[] {
  assert(minute >= 0 && minute < 24 * 60, 'a time added is of the day')
  return minutes.length >= schedule_times_max ? [...minutes] : in_order([...minutes, minute])
}

export function time_dropped(minutes: readonly number[], minute: number): number[] {
  return minutes.length === 1 ? [...minutes] : minutes.filter((m) => m !== minute)
}

const hours_step = 3 * 60
const hours_from = 6 * 60

export function every_few_hours(minute: number): number[] {
  assert(minute >= 0 && minute < 24 * 60, 'a time of day')
  const first = minute < hours_from ? minute : hours_from + (minute % hours_step)
  const count = Math.ceil((24 * 60 - first) / hours_step)
  return Array.from({ length: count }, (_, i) => first + i * hours_step)
}

const day_ms = 86_400_000
const first_date_ms = Date.parse('0100-01-01T12:00:00Z')
const last_date_ms = Date.parse('9999-12-31T12:00:00Z')
const first_monday = '0100-01-04'
export const last_monday = '9999-12-27'

export function date_add(date: string, days: number): string {
  assert(/^\d{4}-\d{2}-\d{2}$/u.test(date) && Number.isInteger(days), 'a day and a count')
  let moved_ms = Date.parse(`${date}T12:00:00Z`) + days * day_ms
  if (moved_ms > last_date_ms) {
    moved_ms =
      days % 7 === 0
        ? moved_ms - Math.ceil((moved_ms - last_date_ms) / (7 * day_ms)) * 7 * day_ms
        : last_date_ms
  } else if (moved_ms < first_date_ms) {
    moved_ms =
      days % 7 === 0
        ? moved_ms + Math.ceil((first_date_ms - moved_ms) / (7 * day_ms)) * 7 * day_ms
        : first_date_ms
  }
  return new Date(moved_ms).toISOString().slice(0, 10)
}

export function weekday_of(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay()
}

export function monday_of(date: string): string {
  return date < first_monday ? first_monday : date_add(date, -((weekday_of(date) + 6) % 7))
}

export function fortnight(monday: string): string[][] {
  assert(weekday_of(monday) === 1, 'two weeks begin on a Monday')
  const start_ms = Date.parse(`${monday}T12:00:00Z`)
  const weeks: string[][] = []
  for (const week of [0, 1]) {
    const row: string[] = []
    for (let d = 0; d < 7; d++) {
      const at_ms = start_ms + (week * 7 + d) * day_ms
      if (at_ms <= last_date_ms) row.push(new Date(at_ms).toISOString().slice(0, 10))
    }
    if (row.length > 0) weeks.push(row)
  }
  return weeks
}

export function runs_on(
  date: string,
  asked: { days: readonly number[]; from: string | null; until: string | null },
  today: string,
): boolean {
  const start = asked.from !== null && asked.from > today ? asked.from : today

  if (date < start) return false

  if (asked.until !== null && date > asked.until) return false

  return asked.days.includes(weekday_of(date))
}

const month_format = new Intl.DateTimeFormat('en-GB', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

export function month_said(monday: string, this_year: number): string {
  const said = month_format.format(Date.parse(`${date_add(monday, 3)}T12:00:00Z`))
  return said.endsWith(String(this_year)) ? said.split(' ')[0]! : said
}
