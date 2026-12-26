import { expect, test } from 'bun:test'
import {
  between_path,
  domain_of,
  ends_apart,
  names_place,
  rows_packed,
  nearest,
  path_of,
  scale_to,
  series_of,
  ticks_of,
  value_text,
  name_lines,
  word_w,
} from './data_plot_layout'

const same = (v: number) => v

test('a scale runs from one end of its place to the other, bent or straight', () => {
  for (const scale of ['linear', 'sqrt', 'log', 'time'] as const) {
    const place = scale_to([1, 100], [300, 0], scale)
    expect(place(1)).toBeCloseTo(300)
    expect(place(100)).toBeCloseTo(0)
    expect(place(10)).toBeLessThan(300)
    expect(place(10)).toBeGreaterThan(0)
  }

  // The crowded low end has more room on a bent scale.
  expect(scale_to([0, 100], [0, 100], 'sqrt')(25)).toBeCloseTo(50)
})

test('a domain holds every value, and one value or none still has a span', () => {
  expect(domain_of([], 'linear')).toEqual([0, 1])
  for (const scale of ['linear', 'sqrt', 'log', 'time'] as const) {
    // A plot is laid out before its rows have come.
    expect(scale_to(domain_of([], scale), [0, 9], scale)(1)).toBeFinite()
    for (const values of [[0], [7], [0, 0], [3, 88, 41]]) {
      expect(scale_to(domain_of(values, scale), [0, 9], scale)(1)).toBeFinite()
      const [low, high] = domain_of(values, scale)
      expect(high).toBeGreaterThan(low)
      if (scale !== 'log') expect(low).toBeLessThanOrEqual(Math.min(...values))
      expect(high).toBeGreaterThanOrEqual(Math.max(...values))
    }
  }
})

test('ticks stay inside the plot, with room between them and round values', () => {
  const ticks = ticks_of([0, 40], [200, 0], 'linear', 'count', 34)
  expect(ticks.map((tick) => tick.text)).toEqual(['0', '10', '20', '30', '40'])
  const dollars = ticks_of([0, 15], [200, 0], 'linear', 'usd', 34)
  expect(dollars.map((tick) => tick.text)).toEqual(['$0', '$5', '$10', '$15'])
  const bent = ticks_of([0, 2600], [0, 300], 'sqrt', 'count', 40)
  bent.slice(1).forEach((tick, index) => {
    expect(tick.at - bent[index]!.at).toBeGreaterThanOrEqual(40)
  })
  const day = 86_400_000
  const hours = ticks_of([0, day], [0, 400], 'time', 'count', 40)
  expect(hours.length).toBeGreaterThan(1)
  expect(hours.every((tick) => tick.at >= 0 && tick.at <= 400)).toBe(true)
})

test('values read as money, shares and short counts', () => {
  expect(value_text(1.5, 'usd')).toBe('$1.50')
  expect(value_text(42.4, 'usd')).toBe('$42')
  expect(value_text(31, 'percent')).toBe('31%')
  expect(value_text(12_400, 'count')).toBe('12.4K')
})

test('a line breaks where a value is missing, and a running count steps', () => {
  const rows = [
    { series: 'Found', x: 0, y: 1 },
    { series: 'Found', x: 1, y: null },
    { series: 'Found', x: 2, y: 3 },
    { series: 'Fixed', x: 0, y: 0 },
  ]
  const [found, fixed] = series_of(rows, same, same)
  expect(found!.runs.map((run) => run.length)).toEqual([1, 1])
  expect(fixed!.runs.map((run) => run.length)).toEqual([1])
  const points = [0, 4].map((x) => ({ x, y: x, row: {} }))
  expect(path_of(points, true)).toBe('M0.0 0.0H4.0V4.0')
  expect(path_of(points, false)).toBe('M0.0 0.0L4.0 4.0')
  expect(between_path(points, points.slice(1), false)).toBe('')
  expect(between_path(points, points, false)).toStartWith('M0.0 0.0')
})

test('names never cover a dot or one another, and one with no room is left off', () => {
  const inside = { x: 0, y: 0, w: 400, h: 200 }
  const dots = Array.from({ length: 24 }, (_, k) => ({
    x: 100 + (k % 6) * 14,
    y: 60 + Math.floor(k / 6) * 14,
    r: 5,
    label: 'agent_host.ts',
  }))
  const named = names_place(
    dots,
    dots.map((_, index) => index),
    inside,
  )
  expect(named.size).toBeGreaterThan(0)
  expect(named.size).toBeLessThan(dots.length)
  const quiet = names_place(
    dots.map((dot, index) => ({ ...dot, quiet: index > 0 })),
    [0],
    inside,
  )
  expect(quiet.size).toBe(1)
  const alone = names_place([{ x: 395, y: 100, r: 5, label: 'http.ts' }], [0], inside)
  expect(alone.get(0)?.anchor).toBe('end')
})

test('words at the ends of lines keep their order and a line between them', () => {
  const placed = ends_apart([100, 102, 40], 0, 200)
  expect(placed[1]! - placed[0]!).toBeGreaterThanOrEqual(18)
  expect(placed[2]).toBe(40)
  expect(Math.max(...ends_apart([199, 200], 0, 200))).toBeLessThanOrEqual(200)
})

test('a press finds the nearest mark within reach and nothing beyond it', () => {
  const points = [
    { x: 0, y: 0 },
    { x: 50, y: 0 },
  ]
  expect(nearest(points, { x: 40, y: 0 }, 28)).toBe(1)
  expect(nearest(points, { x: 25, y: 60 }, 28)).toBeNull()
})

test('stretches of time share a row only when one ends before the next begins', () => {
  const spans = [
    { from: 0, to: 40 },
    { from: 10, to: 20 },
    { from: 25, to: 60 },
    { from: 50, to: 70 },
  ]
  expect(rows_packed(spans, 2)).toEqual([0, 1, 1, 0])
  expect(rows_packed([], 2)).toEqual([])
})

test('a column keeps its name: in two lines where one is too narrow, then cut', () => {
  expect(name_lines('Client', 80)).toEqual(['Client'])
  expect(name_lines('Command line', 80)).toEqual(['Command', 'line'])
  expect(name_lines('Agents and hosts too', 80)).toEqual(['Agents and', 'hosts too'])
  expect(name_lines('Internationalisation', 80)).toEqual(['Internatio…'])
  for (const line of name_lines('One very long name of many words', 60)) {
    expect(word_w(line)).toBeLessThanOrEqual(60)
  }
})
