import { expect, test } from 'bun:test'
import { schedule_date_valid } from '../shared/workflow_schedule'
import {
  arc,
  arc_away,
  arc_minute,
  arc_point,
  bead_at,
  date_add,
  day_joins,
  days_phrase,
  every_few_hours,
  fortnight,
  last_monday,
  monday_of,
  month_said,
  runs_on,
  time_added,
  time_dropped,
  time_moved,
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

test('week stepping and fortnights stay distinct and valid at supported year bounds', () => {
  const end_monday = monday_of('9999-12-31')
  expect(end_monday).toBe('9999-12-27')
  expect(last_monday).toBe(end_monday)
  expect(date_add(end_monday, 7)).toBe('9999-12-27')
  expect(date_add(end_monday, 4)).toBe('9999-12-31')
  expect(month_said(end_monday, 2026)).toBe('December 9999')

  const prior_monday = date_add(last_monday, -7)
  expect(prior_monday).toBe('9999-12-20')
  expect(prior_monday < last_monday).toBe(true)
  expect(date_add(prior_monday, 7)).toBe(last_monday)

  const final_two = fortnight(prior_monday)
  expect(final_two).toEqual([
    [
      '9999-12-20',
      '9999-12-21',
      '9999-12-22',
      '9999-12-23',
      '9999-12-24',
      '9999-12-25',
      '9999-12-26',
    ],
    ['9999-12-27', '9999-12-28', '9999-12-29', '9999-12-30', '9999-12-31'],
  ])
  expect(final_two.flat().every(schedule_date_valid)).toBe(true)

  const last_week = fortnight(end_monday)
  expect(last_week).toEqual([
    ['9999-12-27', '9999-12-28', '9999-12-29', '9999-12-30', '9999-12-31'],
  ])
  expect(last_week.flat().every(schedule_date_valid)).toBe(true)

  const first = monday_of('0100-01-01')
  expect(first).toBe('0100-01-04')
  expect(date_add(first, -7)).toBe('0100-01-04')
  expect(fortnight(first).flat().every(schedule_date_valid)).toBe(true)
})

test('beads are taken, added, moved and dropped, and one time always stays', () => {
  const times = [580, 900, 1260]
  const bead = arc_point(900)
  expect(bead_at(times, bead.x + 5, bead.y - 5)).toBe(900)
  expect(bead_at(times, arc.cx, arc.cy - 20)).toBeNull()
  expect(arc_away(bead.x, bead.y)).toBeLessThan(2)
  expect(arc_away(arc.cx, arc.cy)).toBe(arc.r)
  expect(time_added(times, 340)).toEqual([340, 580, 900, 1260])
  expect(time_added(times, 900)).toEqual(times)
  const full = Array.from({ length: 12 }, (_, i) => i * 60)
  expect(time_added(full, 1000)).toEqual(full)
  expect(time_moved(times, 580, 1000)).toEqual([900, 1000, 1260])
  expect(time_moved(times, 580, 900)).toEqual(times)
  expect(time_dropped(times, 900)).toEqual([580, 1260])
  expect(time_dropped([900], 900)).toEqual([900])
  // Every third hour from the morning to midnight, through the time held.
  expect(every_few_hours(9 * 60)).toEqual([360, 540, 720, 900, 1080, 1260])
  expect(every_few_hours(22 * 60)).toEqual([420, 600, 780, 960, 1140, 1320])
})
