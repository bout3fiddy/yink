// When a scheduled workflow is due: on some days of the week, at a time of day, on this
// computer's clock. The next due time is kept with the workflow, and moved past now in the
// same write that decides its run (formal/Schedule.tla): a due time runs at most once, and a
// host that was off across several runs once when it starts.

import { assert } from './assert'

export const day_ms = 24 * 60 * 60_000
export const minutes_in_day = 24 * 60

assert(day_ms === minutes_in_day * 60_000, 'a day is its minutes')

// Sunday is 0, as Date counts.
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

export type Schedule = {
  readonly kind: 'schedule'
  readonly days: readonly Weekday[]
  readonly minute: number
  readonly due_ms: number
}

// How far this computer's clock is ahead of UTC at a moment, in minutes: east is positive.
export type ZoneOffset = (at_ms: number) => number

export const zone_local: ZoneOffset = (at_ms) => -new Date(at_ms).getTimezoneOffset()

export function schedule_days_valid(days: unknown): days is readonly Weekday[] {
  if (!Array.isArray(days) || days.length === 0 || days.length > 7) return false

  const known = days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)
  return known && days.every((day, i) => i === 0 || day > days[i - 1])
}

export function schedule_minute_valid(minute: unknown): minute is number {
  return Number.isInteger(minute) && (minute as number) >= 0 && (minute as number) < minutes_in_day
}

// The first due time strictly after `after_ms`. Within eight days there is always one.
export function schedule_after(
  days: readonly Weekday[],
  minute: number,
  after_ms: number,
  zone: ZoneOffset,
): number {
  assert(schedule_days_valid(days), 'a schedule names its days')
  assert(schedule_minute_valid(minute), 'a schedule names a time of day')
  const offset_ms = zone(after_ms) * 60_000
  const local_midnight = Math.floor((after_ms + offset_ms) / day_ms) * day_ms

  for (let ahead = 0; ahead <= 7; ahead++) {
    const local_due = local_midnight + ahead * day_ms + minute * 60_000
    const weekday = new Date(local_due).getUTCDay() as Weekday
    const due_ms = local_due - zone(local_due - offset_ms) * 60_000

    if (days.includes(weekday) && due_ms > after_ms) {
      assert(due_ms - after_ms <= 8 * day_ms, 'a due time comes within the week')
      return due_ms
    }
  }

  assert(false, 'some day of the next eight is due')
}

const day_names = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays']
const day_short = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function time_said(minute: number): string {
  assert(schedule_minute_valid(minute), 'a time said is a time of day')
  const hour = Math.floor(minute / 60)
  const at = minute % 60
  const twelve = hour % 12 === 0 ? 12 : hour % 12
  assert(twelve >= 1 && twelve <= 12, 'a twelve hour clock')
  const half = hour < 12 ? 'am' : 'pm'
  return at === 0 ? `${twelve} ${half}` : `${twelve}:${String(at).padStart(2, '0')} ${half}`
}

// As the When sheet and the lists say it: "Daily 9 am", "Fridays 6 pm", "Mon, Thu 8:30 am".
export function schedule_said(days: readonly Weekday[], minute: number): string {
  assert(schedule_days_valid(days), 'a schedule said names its days')
  assert(schedule_minute_valid(minute), 'a schedule said names a time')
  const time = time_said(minute)

  if (days.length === 7) return `Daily ${time}`

  const weekdays = days.length === 5 && days.every((day) => day >= 1 && day <= 5)

  if (weekdays) return `Weekdays ${time}`

  if (days.length === 1) return `${[...day_names, 'Saturdays'][days[0]!]} ${time}`

  return `${days.map((day) => day_short[day]).join(', ')} ${time}`
}

const days_named: Record<string, readonly Weekday[]> = {
  daily: [0, 1, 2, 3, 4, 5, 6],
  weekdays: [1, 2, 3, 4, 5],
  weekends: [0, 6],
}

// Days as typed: "daily", "weekdays", "weekends", or short names such as "mon,thu".
export function schedule_days_read(text: string): Weekday[] | null {
  const said = text.trim().toLowerCase()
  const named = days_named[said]

  if (named !== undefined) {
    assert(schedule_days_valid(named), 'a named set of days is valid')
    return [...named]
  }

  const names = said.split(/\s*,\s*/u)
  const days = names.map((name) => day_short.findIndex((d) => d.toLowerCase() === name))

  if (days.some((day) => day < 0)) return null

  const sorted = [...new Set(days)].sort((a, b) => a - b) as Weekday[]
  assert(sorted.length <= 7, 'a week has seven days')
  return schedule_days_valid(sorted) ? sorted : null
}

// A time of day as typed on a 24 hour clock, "09:00" or "18:30", as minutes past midnight.
export function schedule_minute_read(text: string): number | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/u.exec(text.trim())

  if (match === null) return null

  assert(match.length === 3, 'a time read has hours and minutes')
  const minute = Number(match[1]) * 60 + Number(match[2])
  assert(schedule_minute_valid(minute), 'a time read is a time of day')
  return minute
}
