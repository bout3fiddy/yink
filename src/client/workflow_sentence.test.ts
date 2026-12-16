import { expect, test } from 'bun:test'
import {
  arc_minute,
  arc_point,
  date_add,
  day_joins,
  days_phrase,
  fortnight,
  monday_of,
  month_said,
  runs_on,
} from './workflow_sentence'

test('the days are said as a person says them, Monday first', () => {
  expect(days_phrase([0, 1, 2, 3, 4, 5, 6])).toBe('day')
  expect(days_phrase([5, 1, 2, 3, 4])).toBe('weekday')
  expect(days_phrase([0, 6])).toBe('weekend day')
  expect(days_phrase([5])).toBe('Friday')
  expect(days_phrase([1, 2, 3, 4])).toBe('Monday to Thursday')
  expect(days_phrase([1, 3, 5])).toBe('Monday, Wednesday and Friday')
  expect(days_phrase([1, 2])).toBe('Monday and Tuesday')
  expect(days_phrase([5, 6, 0])).toBe('Friday to Sunday')
  expect(days_phrase([])).toBe('day you choose')
})

test('a run of painted days joins into one stroke', () => {
  expect(day_joins([1, 2, 3], 2)).toEqual({ before: true, after: true })
  expect(day_joins([1, 2, 3], 1)).toEqual({ before: false, after: true })
  expect(day_joins([1, 3], 3)).toEqual({ before: false, after: false })
  expect(day_joins([6, 0], 0)).toEqual({ before: true, after: false })
  expect(day_joins([1], 2)).toEqual({ before: false, after: false })
})

test('the bead reads the minute it lies on, to the quarter hour', () => {
  for (const minute of [0, 15, 9 * 60, 12 * 60, 17 * 60 + 45, 23 * 60 + 45]) {
    const { x, y } = arc_point(minute)
    expect(arc_minute(x, y)).toBe(minute)
  }
  // Noon is the top; below the feet holds to the nearer end, never the second midnight.
  expect(arc_minute(163, 0)).toBe(12 * 60)
  expect(arc_minute(0, 200)).toBe(0)
  expect(arc_minute(326, 200)).toBe(23 * 60 + 45)
})

test('two weeks begin on the Monday of the week, across a month and a year', () => {
  expect(monday_of('2026-12-16')).toBe('2026-12-14')
  expect(monday_of('2026-12-14')).toBe('2026-12-14')
  expect(monday_of('2027-01-03')).toBe('2026-12-28')
  expect(date_add('2026-12-28', 7)).toBe('2027-01-04')
  const weeks = fortnight('2026-12-28')
  expect(weeks[0]).toEqual([
    '2026-12-28',
    '2026-12-29',
    '2026-12-30',
    '2026-12-31',
    '2027-01-01',
    '2027-01-02',
    '2027-01-03',
  ])
  expect(weeks[1]![6]).toBe('2027-01-10')
  expect(month_said('2026-12-14', 2026)).toBe('December')
  expect(month_said('2026-12-28', 2026)).toBe('December')
  expect(month_said('2027-01-04', 2026)).toBe('January 2027')
})

test('a day runs where it is one of the days, from today or the first day, to the last', () => {
  const asked = { days: [1, 2, 3, 4], from: null, until: '2026-12-22' }
  expect(runs_on('2026-12-15', asked, '2026-12-16')).toBe(false)
  expect(runs_on('2026-12-16', asked, '2026-12-16')).toBe(true)
  expect(runs_on('2026-12-18', asked, '2026-12-16')).toBe(false)
  expect(runs_on('2026-12-22', asked, '2026-12-16')).toBe(true)
  expect(runs_on('2026-12-23', asked, '2026-12-16')).toBe(false)
  expect(runs_on('2026-12-17', { ...asked, from: '2026-12-21' }, '2026-12-16')).toBe(false)
})
