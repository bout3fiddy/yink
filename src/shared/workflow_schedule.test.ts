// When a schedule is next due, on a given clock zone, and how the lists say it.

import { expect, test } from 'bun:test'
import {
  day_ms,
  schedule_after,
  schedule_days_read,
  schedule_minute_read,
  schedule_said,
} from './workflow_schedule'

// Friday 2026-12-11, 10:00 UTC.
const friday_10 = Date.UTC(2026, 11, 11, 10, 0)

test('the next due time is the first chosen day and time strictly after now', () => {
  const utc = () => 0
  expect(schedule_after([5], 18 * 60, friday_10, utc)).toBe(Date.UTC(2026, 11, 11, 18, 0))
  expect(schedule_after([5], 9 * 60, friday_10, utc)).toBe(Date.UTC(2026, 11, 18, 9, 0))
  expect(schedule_after([5], 10 * 60, friday_10, utc)).toBe(friday_10 + 7 * day_ms)
  const daily = [0, 1, 2, 3, 4, 5, 6] as const
  expect(schedule_after(daily, 9 * 60, friday_10, utc)).toBe(Date.UTC(2026, 11, 12, 9, 0))
})

test('the time of day is on this computer clock', () => {
  const berlin = () => 60
  expect(schedule_after([5], 18 * 60, friday_10, berlin)).toBe(Date.UTC(2026, 11, 11, 17, 0))
})

test('the lists say a schedule in a few plain words', () => {
  expect(schedule_said([0, 1, 2, 3, 4, 5, 6], 9 * 60)).toBe('Daily 9 am')
  expect(schedule_said([5], 18 * 60)).toBe('Fridays 6 pm')
  expect(schedule_said([1, 2, 3, 4, 5], 8 * 60 + 30)).toBe('Weekdays 8:30 am')
  expect(schedule_said([1, 4], 0)).toBe('Mon, Thu 12 am')
})

test('days and a time of day read as typed', () => {
  expect(schedule_days_read('daily')).toEqual([0, 1, 2, 3, 4, 5, 6])
  expect(schedule_days_read('Weekdays')).toEqual([1, 2, 3, 4, 5])
  expect(schedule_days_read('thu, mon,thu')).toEqual([1, 4])
  expect(schedule_days_read('someday')).toBeNull()
  expect(schedule_minute_read('09:00')).toBe(540)
  expect(schedule_minute_read('18:30')).toBe(1110)
  expect(schedule_minute_read('24:00')).toBeNull()
  expect(schedule_minute_read('9 am')).toBeNull()
})
