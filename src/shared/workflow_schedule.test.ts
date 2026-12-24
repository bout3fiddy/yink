// When a schedule is next due, on a given clock zone, and how the lists say it.

import { expect, test } from 'bun:test'
import {
  day_ms,
  schedule_after,
  schedule_days_read,
  schedule_minute_read,
  schedule_minutes,
  schedule_minutes_read,
  schedule_times,
  schedule_said,
  schedule_date_valid,
  schedule_day_start_ms,
  schedule_ended,
  schedule_within,
} from './workflow_schedule'

// Friday 2026-12-11, 10:00 UTC.
const friday_10 = Date.UTC(2026, 11, 11, 10, 0)

test('the next due time is the first chosen day and time strictly after now', () => {
  const utc = () => 0
  expect(schedule_after([5], [18 * 60], friday_10, utc)).toBe(Date.UTC(2026, 11, 11, 18, 0))
  expect(schedule_after([5], [9 * 60], friday_10, utc)).toBe(Date.UTC(2026, 11, 18, 9, 0))
  expect(schedule_after([5], [10 * 60], friday_10, utc)).toBe(friday_10 + 7 * day_ms)
  const daily = [0, 1, 2, 3, 4, 5, 6] as const
  expect(schedule_after(daily, [9 * 60], friday_10, utc)).toBe(Date.UTC(2026, 11, 12, 9, 0))
})

test('the time of day is on this computer clock', () => {
  const berlin = () => 60
  expect(schedule_after([5], [18 * 60], friday_10, berlin)).toBe(Date.UTC(2026, 11, 11, 17, 0))
})

test('the lists say a schedule in a few plain words', () => {
  expect(schedule_said([0, 1, 2, 3, 4, 5, 6], [9 * 60])).toBe('Daily 9 am')
  expect(schedule_said([5], [18 * 60])).toBe('Fridays 6 pm')
  expect(schedule_said([1, 2, 3, 4, 5], [8 * 60 + 30])).toBe('Weekdays 8:30 am')
  expect(schedule_said([1, 4], [0])).toBe('Mon, Thu 12 am')
})

test('days and a time of day read as typed', () => {
  expect(schedule_days_read('daily')).toEqual([0, 1, 2, 3, 4, 5, 6])
  expect(schedule_days_read('Weekdays')).toEqual([1, 2, 3, 4, 5])
  expect(schedule_days_read('thu, mon,thu')).toEqual([1, 4])
  expect(schedule_days_read('someday')).toBeNull()
  expect(schedule_days_read('constructor')).toBeNull()
  expect(schedule_days_read('__proto__')).toBeNull()
  expect(schedule_days_read('toString')).toBeNull()
  expect(schedule_minute_read('09:00')).toBe(540)
  expect(schedule_minute_read('18:30')).toBe(1110)
  expect(schedule_minute_read('24:00')).toBeNull()
  expect(schedule_minute_read('9 am')).toBeNull()
})

test('a window bounds the days a schedule runs, by this computer clock', () => {
  expect(schedule_date_valid('2027-01-31')).toBe(true)
  expect(schedule_date_valid('2027-02-30')).toBe(false)
  expect(schedule_date_valid('31/01/2027')).toBe(false)
  const berlin = () => 60
  expect(schedule_day_start_ms('2026-12-11', berlin)).toBe(Date.UTC(2026, 11, 10, 23, 0))
  const schedule = {
    days: [5] as const,
    minute: 600,
    due_ms: friday_10,
    on: true,
    from: '2026-12-11',
    until: '2026-12-11',
  }
  expect(schedule_within(schedule, friday_10, friday_10, () => 0)).toBe(true)
  expect(schedule_within(schedule, friday_10, friday_10 + day_ms, () => 0)).toBe(false)
  const later = { ...schedule, from: '2026-12-12', until: null }
  expect(schedule_within(later, friday_10, friday_10, () => 0)).toBe(false)
  expect(schedule_ended(schedule, friday_10, () => 0)).toBe(false)
  expect(schedule_ended(schedule, Date.UTC(2026, 11, 12), () => 0)).toBe(true)
  expect(schedule_ended({ ...schedule, until: null }, friday_10 + 99 * day_ms, () => 0)).toBe(false)
})

test('a window follows local midnight across DST fall-back and spring-forward days', () => {
  // America/New_York: 2026-11-01 falls back at 06:00 UTC (-240 -> -300); 2026-03-08 springs ahead
  // at 07:00 UTC (-300 -> -240).
  const ny_fall = (at_ms: number) => (at_ms < Date.UTC(2026, 10, 1, 6, 0) ? -240 : -300)
  const ny_spring = (at_ms: number) => (at_ms < Date.UTC(2026, 2, 8, 7, 0) ? -300 : -240)
  const fall_due = Date.UTC(2026, 10, 2, 4, 30) // 2026-11-01 23:30 EST
  const fall_end = Date.UTC(2026, 10, 2, 5, 0) // 2026-11-02 00:00 EST
  const fall_schedule = {
    days: [0] as const,
    minute: 23 * 60 + 30,
    due_ms: fall_due,
    on: true,
    from: '2026-11-01',
    until: '2026-11-01',
  }
  expect(schedule_within(fall_schedule, fall_due, fall_due, ny_fall)).toBe(true)
  expect(schedule_ended(fall_schedule, fall_due, ny_fall)).toBe(false)
  expect(schedule_ended(fall_schedule, fall_end, ny_fall)).toBe(true)

  const spring_next = Date.UTC(2026, 2, 9, 4, 30) // 2026-03-09 00:30 EDT (after 23h last day)
  const spring_schedule = {
    days: [0, 1] as const,
    minute: 30,
    due_ms: spring_next,
    on: true,
    from: '2026-03-08',
    until: '2026-03-08',
  }
  expect(schedule_within(spring_schedule, spring_next, spring_next, ny_spring)).toBe(false)
  expect(schedule_ended(spring_schedule, Date.UTC(2026, 2, 9, 4, 0), ny_spring)).toBe(true)

  // Eastern zone crossing DST before UTC midnight (Auckland +12 -> +13 at 2026-09-26 14:00 UTC)
  // and midnight spring-forward (Havana -5 -> -4 at 2026-03-08 05:00 UTC), plus year 9999 bound.
  const auckland = (at_ms: number) => (at_ms < Date.UTC(2026, 8, 26, 14, 0) ? 720 : 780)
  expect(schedule_day_start_ms('2026-09-27', auckland)).toBe(Date.UTC(2026, 8, 26, 12, 0))
  const havana = (at_ms: number) => (at_ms < Date.UTC(2026, 2, 8, 5, 0) ? -300 : -240)
  expect(schedule_day_start_ms('2026-03-08', havana)).toBe(Date.UTC(2026, 2, 8, 5, 0))
  const daily = [0, 1, 2, 3, 4, 5, 6] as const
  const havana_sat = Date.UTC(2026, 2, 7, 20, 0)
  const havana_due = schedule_after(daily, [0], havana_sat, havana)
  expect(havana_due).toBe(Date.UTC(2026, 2, 8, 5, 0))
  expect(schedule_after(daily, [30], havana_sat, havana)).toBe(Date.UTC(2026, 2, 8, 5, 0))
  const havana_schedule = {
    days: daily,
    minute: 0,
    due_ms: havana_due,
    on: true,
    from: '2026-03-08',
    until: '2026-03-08',
  }
  expect(schedule_within(havana_schedule, havana_due, havana_due, havana)).toBe(true)

  // Spring-forward skipped 02:30 lands on 03:00 EDT; fall-back 01:30 runs once at first 01:30.
  expect(schedule_after([0], [2 * 60 + 30], Date.UTC(2026, 2, 7, 20, 0), ny_spring)).toBe(
    Date.UTC(2026, 2, 8, 7, 0),
  )
  const fall_first = schedule_after([0], [90], Date.UTC(2026, 9, 31, 20, 0), ny_fall)
  expect(fall_first).toBe(Date.UTC(2026, 10, 1, 5, 30))
  expect(schedule_after([0], [90], fall_first, ny_fall)).toBe(Date.UTC(2026, 10, 8, 6, 30))

  // Eastern midnight fall-back (01:00 -> 00:00 at 22:00 UTC) starts the day at first midnight.
  const beirut = (at_ms: number) => (at_ms < Date.UTC(2026, 9, 24, 22, 0) ? 180 : 120)
  expect(schedule_day_start_ms('2026-10-25', beirut)).toBe(Date.UTC(2026, 9, 24, 21, 0))
  expect(schedule_after([0], [0], Date.UTC(2026, 9, 24, 15, 0), beirut)).toBe(
    Date.UTC(2026, 9, 24, 21, 0),
  )
  const far = { ...fall_schedule, from: null, until: '9999-12-31' }
  expect(schedule_ended(far, Date.UTC(2026, 10, 2, 5, 0), () => 0)).toBe(false)
})

test('a window handles dateline-skipped days, multi-hour jumps and midnight-crossing gaps', () => {
  // Pacific/Apia skipped 2011-12-30: 23:59 -10 was followed by 2011-12-31 00:00 +14.
  const apia = (at_ms: number) => (at_ms < Date.UTC(2011, 11, 30, 10) ? -600 : 840)
  const next_midnight = Date.UTC(2011, 11, 30, 10)
  expect(schedule_day_start_ms('2011-12-30', apia)).toBe(next_midnight)
  expect(schedule_day_start_ms('2011-12-31', apia)).toBe(next_midnight)
  const skipped = {
    days: [5] as const,
    minute: 0,
    due_ms: next_midnight,
    on: true,
    from: '2011-12-30',
    until: '2011-12-30',
  }
  expect(schedule_ended(skipped, next_midnight - 60_000, apia)).toBe(false)
  expect(schedule_ended(skipped, next_midnight, apia)).toBe(true)
  expect(schedule_within(skipped, next_midnight, next_midnight, apia)).toBe(false)

  // Windows ending or starting on the skipped day resolve without running backward.
  const prev_moment = next_midnight - 60_000
  const ending_on_skip = { ...skipped, from: '2011-12-29', until: '2011-12-30' }
  expect(schedule_within(ending_on_skip, prev_moment, prev_moment, apia)).toBe(true)
  expect(schedule_ended(ending_on_skip, next_midnight, apia)).toBe(true)
  const starting_on_skip = { ...skipped, from: '2011-12-30', until: '2011-12-31' }
  expect(schedule_within(starting_on_skip, next_midnight, next_midnight, apia)).toBe(true)
  expect(schedule_ended(starting_on_skip, next_midnight + day_ms, apia)).toBe(true)

  // Antarctica/Casey shifted +08 -> +11 at 00:01 local on 2020-10-04 (a 21-hour calendar day).
  const casey = (at_ms: number) => (at_ms < Date.UTC(2020, 9, 3, 16, 1) ? 480 : 660)
  const casey_due = Date.UTC(2020, 9, 4, 12, 0) // 2020-10-04 23:00 +11
  const casey_sched = {
    days: [0] as const,
    minute: 23 * 60,
    due_ms: casey_due,
    on: true,
    from: '2020-10-04',
    until: '2020-10-04',
  }
  expect(schedule_within(casey_sched, casey_due, casey_due, casey)).toBe(true)
  expect(schedule_ended(casey_sched, Date.UTC(2020, 9, 4, 13, 0), casey)).toBe(true)

  // A spring-forward jumping across midnight (23:30 -> 00:30) starts the next day at 00:30.
  const across = (at_ms: number) => (at_ms < Date.UTC(2026, 5, 16, 1, 30) ? -120 : -60)
  expect(schedule_day_start_ms('2026-06-16', across)).toBe(Date.UTC(2026, 5, 16, 1, 30))

  // A rollback from 00:30 Monday back to 23:00 Sunday keeps Monday's first midnight and skips
  // re-firing Monday 00:00 if queried during the repeated Sunday hour.
  const rollback = (at_ms: number) => (at_ms < Date.UTC(2026, 0, 11, 16, 0) ? 510 : 420)
  const first_midnight = Date.UTC(2026, 0, 11, 15, 30)
  expect(schedule_day_start_ms('2026-01-12', rollback)).toBe(first_midnight)
  expect(schedule_after([1], [0], Date.UTC(2026, 0, 11, 15, 0), rollback)).toBe(first_midnight)
  expect(schedule_after([1], [0], Date.UTC(2026, 0, 11, 16, 30), rollback)).toBe(
    Date.UTC(2026, 0, 18, 17, 0),
  )
  expect(schedule_after([1], [45], Date.UTC(2026, 0, 11, 16, 30), rollback)).toBe(
    Date.UTC(2026, 0, 11, 17, 45),
  )
  const mon_sched = {
    days: [1] as const,
    minute: 0,
    due_ms: first_midnight,
    on: true,
    from: '2026-01-12',
    until: '2026-01-12',
  }
  expect(schedule_within(mon_sched, first_midnight, first_midnight, rollback)).toBe(true)
  expect(schedule_ended(mon_sched, Date.UTC(2026, 0, 12, 17, 0), rollback)).toBe(true)
})

test('a rollback longer than a day keeps the first midnight and skips its repeat', () => {
  const zone = (at_ms: number) => (at_ms < Date.UTC(2026, 0, 1, 12) ? 13 * 60 : -12 * 60)
  const first = Date.UTC(2026, 0, 1, 11)
  expect(schedule_day_start_ms('2026-01-02', zone)).toBe(first)
  expect(schedule_after([5], [0], Date.UTC(2026, 0, 1, 10), zone)).toBe(first)
  expect(schedule_after([5], [0], first, zone)).toBe(Date.UTC(2026, 0, 9, 12))
  expect(schedule_after([5], [0], Date.UTC(2026, 0, 1, 16, 30), zone)).toBe(
    Date.UTC(2026, 0, 9, 12),
  )

  const early = (at_ms: number) => (at_ms < Date.UTC(2026, 0, 1, 11, 30) ? 13 * 60 : -12 * 60)
  expect(schedule_day_start_ms('2026-01-02', early)).toBe(first)
  expect(schedule_after([5], [0], Date.UTC(2026, 0, 1, 11, 30), early)).toBe(
    Date.UTC(2026, 0, 9, 12),
  )
})

test('several times a day come due each in turn, and are read and said in order', () => {
  const utc = () => 0
  const times = schedule_minutes_read('21:00, 09:40,15:00,15:00')!
  expect(times).toEqual([580, 900, 1260])
  expect(schedule_minutes_read('09:40,25:00')).toBeNull()
  expect(schedule_minutes_read(Array.from({ length: 13 }, (_, i) => `${i}:00`).join())).toBeNull()
  expect(schedule_times(times)).toEqual({ minute: 580, also: [900, 1260] })
  expect(schedule_minutes(schedule_times([540]))).toEqual([540])
  expect(schedule_said([0, 1, 2, 3, 4, 5, 6], times)).toBe('Daily 9:40 am, 3 pm, 9 pm')
  const afternoon = schedule_after([5], times, friday_10, utc)
  expect(afternoon).toBe(Date.UTC(2026, 11, 11, 15, 0))
  const night = schedule_after([5], times, afternoon, utc)
  expect(night).toBe(Date.UTC(2026, 11, 11, 21, 0))
  expect(schedule_after([5], times, night, utc)).toBe(Date.UTC(2026, 11, 18, 9, 40))

  // Two times in the hour the clocks skip are one moment, due once.
  const ny = (at_ms: number) => (at_ms < Date.UTC(2026, 2, 8, 7, 0) ? -300 : -240)
  const skipped = schedule_after([0], [130, 150], Date.UTC(2026, 2, 8, 5, 0), ny)
  expect(skipped).toBe(Date.UTC(2026, 2, 8, 7, 0))
  expect(schedule_after([0], [130, 150], skipped, ny)).toBeGreaterThan(skipped + 6 * day_ms)
})
