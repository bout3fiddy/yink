// When a scheduled workflow is due: on some days of the week, at one or more times of day, on
// this computer's clock, within an optional window of a first and a last day. Switched off, it
// keeps all of that for when it is switched on again. The next due time is kept with the
// workflow, and moved past now in the same write that decides its run (formal/Schedule.tla):
// a due time runs at most once, and a host that was off across several runs once when it
// starts.

import { assert } from './assert'

export const day_ms = 24 * 60 * 60_000
export const minutes_in_day = 24 * 60
export const schedule_times_max = 12

assert(day_ms === minutes_in_day * 60_000, 'a day is its minutes')

// Sunday is 0, as Date counts.
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

// A day as the person names it, on this computer's calendar: "2027-01-31".
export type ScheduleDate = string

// A schedule that runs until its agent says the work is done: when it said so and why, both
// null while it has not (formal/Schedule.tla, Say).
export type ScheduleDone = { readonly at_ms: number | null; readonly why: string | null }

export const schedule_done_open: ScheduleDone = { at_ms: null, why: null }

// The times of a day it runs at: the first, and any others after it, in order.
export type ScheduleTimes = { readonly minute: number; readonly also?: readonly number[] }

export type Schedule = ScheduleTimes & {
  readonly days: readonly Weekday[]
  readonly due_ms: number
  readonly on: boolean

  // The window: nothing runs before the first day nor after the last. Either may be left open.
  readonly from: ScheduleDate | null
  readonly until: ScheduleDate | null

  // Ends when its agent says it is done, in place of a last day. Left out, it does not.
  readonly done?: ScheduleDone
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

// Its times of day, in order, each once.
export function schedule_minutes_valid(minutes: unknown): minutes is readonly number[] {
  if (!Array.isArray(minutes) || minutes.length === 0) return false

  if (minutes.length > schedule_times_max || !minutes.every(schedule_minute_valid)) return false

  return minutes.every((minute, i) => i === 0 || minute > minutes[i - 1]!)
}

export function schedule_minutes({ minute, also }: ScheduleTimes): readonly number[] {
  const minutes = [minute, ...(also ?? [])]
  assert(schedule_minutes_valid(minutes), 'a schedule orders its times of day')
  assert(also === undefined || also.length > 0, 'other times are kept only where there are some')
  return minutes
}

export function schedule_times(minutes: readonly number[]): ScheduleTimes {
  assert(schedule_minutes_valid(minutes), 'times of day are given in order')
  assert(minutes.length <= schedule_times_max, 'a day has a few times')
  const [minute, ...also] = minutes
  assert(minute !== undefined, 'there is a first time')
  return { minute, ...(also.length > 0 && { also }) }
}

// The first due time strictly after `after_ms`. Within eight days there is always one.
export function schedule_after(
  days: readonly Weekday[],
  minutes: readonly number[],
  after_ms: number,
  zone: ZoneOffset,
): number {
  assert(schedule_days_valid(days), 'a schedule names its days')
  assert(schedule_minutes_valid(minutes), 'a schedule names its times of day')
  const local_now = after_ms + zone(after_ms) * 60_000
  const local_midnight = Math.floor(local_now / day_ms) * day_ms

  for (let ahead = 0; ahead <= 9; ahead++) {
    const local_day = local_midnight + ahead * day_ms
    const weekday = new Date(local_day).getUTCDay() as Weekday
    if (!days.includes(weekday)) continue
    // In a day the clock changes, two times can fall on one moment: they are one due time.
    const due = minutes.map((minute) => local_due_ms(local_day, minute, zone))
    const due_ms = Math.min(...due.filter((at_ms) => at_ms > after_ms))

    if (Number.isFinite(due_ms)) {
      assert(
        due_ms + zone(due_ms) * 60_000 - local_now <= 11 * day_ms,
        'a due time comes within the week',
      )
      return due_ms
    }
  }

  assert(false, 'some day of the next ten is due')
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

// As the When sheet and the lists say it: "Daily 9 am", "Fridays 6 pm", "Mon, Thu 8:30 am",
// "Daily 9 am, 3 pm".
export function schedule_said(days: readonly Weekday[], minutes: readonly number[]): string {
  assert(schedule_days_valid(days), 'a schedule said names its days')
  assert(schedule_minutes_valid(minutes), 'a schedule said names its times')
  const time = minutes.map(time_said).join(', ')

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
  const named = Object.hasOwn(days_named, said) ? days_named[said] : undefined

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

// Times of day as typed, "09:00" or "09:40,15:00,21:00", in any order.
export function schedule_minutes_read(text: string): number[] | null {
  const minutes = text.split(',').map(schedule_minute_read)
  const read = minutes.filter((minute) => minute !== null)
  assert(minutes.length > 0, 'splitting leaves one part at least')

  if (read.length !== minutes.length) return null

  const sorted = [...new Set(read)].sort((a, b) => a - b)
  assert(sorted.length <= minutes.length, 'a time given twice is one time')
  return schedule_minutes_valid(sorted) ? sorted : null
}

const date_pattern = /^(\d{4})-(\d{2})-(\d{2})$/u

export function schedule_date_valid(value: unknown): value is ScheduleDate {
  const match = typeof value === 'string' ? date_pattern.exec(value) : null

  if (match === null) return false

  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(Date.UTC(year, month - 1, day))
  assert(!Number.isNaN(date.getTime()), 'a year of four digits is within what a clock counts')
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  )
}

// Earliest minute in [lo, hi] whose local clock has reached `target`.
function gap_end_ms(lo: number, hi: number, target: number, zone: ZoneOffset): number {
  assert(hi >= lo && hi + zone(hi) * 60_000 >= target, 'a bracket reaches the target time')
  let low = lo
  let high = hi
  while (high - low > 60_000) {
    const mid = low + Math.floor((high - low) / 120_000) * 60_000
    if (mid + zone(mid) * 60_000 >= target) high = mid
    else low = mid + 60_000
  }
  const at_ms = low + zone(low) * 60_000 >= target ? low : high
  assert(at_ms >= lo && at_ms + zone(at_ms) * 60_000 >= target, 'the gap ends on or after target')
  return at_ms
}

// The first moment of a calendar day on this computer's clock, refining the zone offset once so
// eastern zones and midnight transitions resolve to exact local midnight.
function day_start_ms(local: number, zone: ZoneOffset): number {
  assert(Number.isSafeInteger(local), 'a day is a moment')
  const first = local - zone(local) * 60_000
  const second = local - zone(first) * 60_000
  let start_ms = second + zone(second) * 60_000 >= local ? second : first
  const prior_bases = [local, start_ms]
  for (let back = day_ms; back <= 8 * day_ms; back += day_ms) {
    for (const base of prior_bases) {
      const prior = local - zone(base - back) * 60_000
      if (prior < start_ms && prior + zone(prior) * 60_000 >= local) start_ms = prior
    }
  }
  const before_ms = start_ms - 60_000
  if (before_ms + zone(before_ms) * 60_000 >= local) {
    const earlier = local - zone(before_ms) * 60_000
    if (earlier < start_ms) {
      start_ms =
        earlier + zone(earlier) * 60_000 >= local
          ? earlier
          : gap_end_ms(earlier, start_ms, local, zone)
    }
  }
  assert(
    Number.isSafeInteger(start_ms) && start_ms + zone(start_ms) * 60_000 >= local,
    'a day starts at or after its midnight',
  )
  return start_ms
}

// A time of day as a moment on this clock. A local time the zone skips, such as a midnight or
// 2 am it springs over, runs at the first moment on or after it.
function local_due_ms(local: number, minute: number, zone: ZoneOffset): number {
  assert(Number.isSafeInteger(local), 'a day is a moment')
  assert(schedule_minute_valid(minute), 'a due time names a minute of the day')
  const start_ms = day_start_ms(local, zone)
  const local_due = local + minute * 60_000
  if (start_ms + zone(start_ms) * 60_000 >= local_due) return start_ms

  const t1 = local_due - zone(start_ms) * 60_000
  if (t1 >= start_ms && t1 + zone(t1) * 60_000 === local_due) return t1

  const t2 = local_due - zone(t1) * 60_000
  if (t2 >= start_ms && t2 + zone(t2) * 60_000 === local_due) return t2

  // `local_due` fell in a spring-forward gap bracketed by `t2` and `t1`: find its first minute.
  let lo = Math.max(start_ms, Math.min(t1, t2))
  let hi = Math.max(start_ms, t1, t2)
  if (lo + zone(lo) * 60_000 >= local_due) lo = start_ms
  if (hi + zone(hi) * 60_000 < local_due) hi = start_ms + 2 * day_ms
  const due_ms = gap_end_ms(lo, hi, local_due, zone)
  assert(due_ms >= start_ms && due_ms + zone(due_ms) * 60_000 >= local_due, 'due is in the day')
  return due_ms
}

// The first moment of a day on this computer's clock.
export function schedule_day_start_ms(date: ScheduleDate, zone: ZoneOffset): number {
  assert(schedule_date_valid(date), 'a day is named as year, month and day')
  const start_ms = day_start_ms(Date.parse(`${date}T00:00:00Z`), zone)
  assert(Number.isSafeInteger(start_ms), 'a day starts at a moment')
  return start_ms
}

// The first moment after a day, which is not always 24 hours away when the clock changes, and
// equals the day's own start when a dateline change skips the entire calendar day.
function schedule_day_end_ms(date: ScheduleDate, zone: ZoneOffset): number {
  assert(schedule_date_valid(date), 'a last day is named as year, month and day')
  const end_ms = day_start_ms(Date.parse(`${date}T00:00:00Z`) + day_ms, zone)
  assert(end_ms >= schedule_day_start_ms(date, zone), 'a day does not end before it starts')
  return end_ms
}

// The window's ends as moments: from the first moment of `from` to the first moment after
// `until`. An open end is no bound; a skipped day yields an empty window (`start_ms === end_ms`).
function window_of(schedule: Schedule, zone: ZoneOffset) {
  assert(
    schedule.from === null || schedule.until === null || schedule.from <= schedule.until,
    'a window orders its days',
  )
  const start_ms = schedule.from === null ? -Infinity : schedule_day_start_ms(schedule.from, zone)
  const end_ms = schedule.until === null ? Infinity : schedule_day_end_ms(schedule.until, zone)
  assert(start_ms <= end_ms, 'a window does not run backward')
  return { start_ms, end_ms }
}

// Its agent has said the work is done.
export function schedule_done(schedule: Schedule): boolean {
  const done = schedule.done
  assert(done === undefined || schedule.until === null, 'until done, there is no last day')
  assert(!done || (done.at_ms === null) === (done.why === null), 'done is said with its why')
  return done !== undefined && done.at_ms !== null
}

// Whether a due time runs, found at `now_ms` (formal/Schedule.tla, Within): the due time is in
// the window, the window has not closed, and its agent has not said it is done.
export function schedule_within(
  schedule: Schedule,
  due_ms: number,
  now_ms: number,
  zone: ZoneOffset,
): boolean {
  assert(now_ms >= due_ms, 'a due time is looked at once it has come')
  assert(schedule_days_valid(schedule.days), 'a schedule looked at names its days')
  const { start_ms, end_ms } = window_of(schedule, zone)
  if (schedule_done(schedule)) return false
  return start_ms <= due_ms && due_ms < end_ms && now_ms < end_ms
}

// Past its last day, or done: the schedule shows as ended, and only Play runs the workflow.
export function schedule_ended(schedule: Schedule, now_ms: number, zone: ZoneOffset): boolean {
  assert(Number.isSafeInteger(now_ms), 'the clock reads a time')
  assert(schedule.until === null || schedule_date_valid(schedule.until), 'a last day is a day')
  return schedule_done(schedule) || now_ms >= window_of(schedule, zone).end_ms
}
