// Where every mark, tick and word of a plot goes, from its rows and its size alone. Nothing here
// draws or measures the page, so a layout is tested as plain numbers.

import { assert } from '../shared/assert'
import type { PlotScale, PlotUnit, SqlRow } from '../shared/data_feed'

export type Span = readonly [low: number, high: number]
export type Tick = { readonly at: number; readonly value: number; readonly text: string }
export type Box = { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
export type Placed = {
  readonly x: number
  readonly y: number
  readonly anchor: 'start' | 'end' | 'middle'
}

// A letter of the small label role, wide enough that a word is never cut.
const letter_px = 7
const label_h = 18
const hour_ms = 3_600_000

export const word_w = (text: string) => Math.ceil(text.length * letter_px)
// Text kept whole by code point inside its unit limit, with a mark when more was left out.
export function cut_text(text: string, units_max: number): string {
  if (units_max <= 0) return ''
  if (text.length <= units_max) return text
  let head = ''
  for (const character of text) {
    if (head.length + character.length > units_max - 1) break
    head += character
  }
  return `${head}…`
}

// A name in lines no wider than its room: broken between words, and a word too long for a line
// of its own cut with an ellipsis. Two lines at most, so the last says when more was left out.
export function name_lines(name: string, room: number): string[] {
  assert(room > 0, 'a name has room')
  const most = Math.max(2, Math.floor(room / letter_px))
  const cut = (text: string) => cut_text(text, most)
  const words = name.split(' ')
  let first = words.shift() ?? ''
  while (words.length > 0 && `${first} ${words[0]}`.length <= most) first += ` ${words.shift()}`
  const lines = words.length === 0 ? [cut(first)] : [cut(first), cut(words.join(' '))]
  assert(lines.length <= 2, 'a name stands in two lines')
  return lines
}

export const cell_num = (row: SqlRow, key: string): number | null => {
  const value = row[key]
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}
export const cell_text = (row: SqlRow, key: string) => String(row[key] ?? '')

// Room is given on a square-root or log scale to the crowded low end, as counts have.
function bend(value: number, scale: PlotScale): number {
  if (scale === 'sqrt') return Math.sqrt(Math.max(0, value))
  if (scale === 'log') return Math.log10(Math.max(1, value))
  return value
}

export function scale_to(domain: Span, range: Span, scale: PlotScale): (value: number) => number {
  const low = bend(domain[0], scale)
  const high = bend(domain[1], scale)
  assert(high > low, 'a scale has a span')
  const span = high - low
  const ratio = low / high
  return (value) => {
    const at = bend(value, scale)
    const fraction = Number.isFinite(span)
      ? (at - low) / span
      : (at / high - ratio) / (1 - ratio)
    return range[0] + fraction * (range[1] - range[0])
  }
}

export function step_nice(span: number, count: number): number {
  assert(span > 0 && count > 0, 'a step divides a span')
  const rough = span / count
  const ten = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 2.5, 5, 10].find((each) => each * ten >= rough * 0.999)! * ten
  assert(step > 0, 'a step is positive')
  return step
}

export function domain_of(values: readonly number[], scale: PlotScale): Span {
  if (values.length === 0) return scale === 'log' ? [1, 10] : [0, 1]
  const low = Math.min(...values)
  const high = Math.max(...values)
  let domain: Span
  if (scale === 'time') {
    domain = low === high ? [low - hour_ms, high + hour_ms] : [low, high]
  } else if (scale === 'log') {
    domain = [Math.max(1, low * 0.8), Math.max(10, high * 1.25)]
  } else if (scale === 'sqrt') {
    domain = [Math.min(0, low), Math.max(1, high * 1.06)]
  } else {
    const top = Math.max(high, 1e-9)
    const step = step_nice(top - Math.min(0, low), 4)
    domain = [
      Math.min(0, Math.floor(low / step) * step),
      Math.ceil((high * 1.02) / step) * step || 1,
    ]
  }
  if (Number.isFinite(domain[0]) && Number.isFinite(domain[1]) && domain[1] > domain[0]) {
    return domain
  }
  const padding = Math.max(1, Math.abs(low) * 0.02)
  return [
    Math.max(-Number.MAX_VALUE, low - padding),
    Math.min(Number.MAX_VALUE, high + padding),
  ]
}

export function value_text(value: number, unit: PlotUnit): string {
  const round = Math.abs(value) >= 10 || Number.isInteger(value) ? Math.round(value) : value
  if (unit === 'usd') return `$${value !== 0 && Math.abs(value) < 10 ? value.toFixed(2) : round}`
  const plain =
    Math.abs(value) >= 10_000
      ? `${Number((value / 1000).toFixed(1))}K`
      : round.toLocaleString('en-US', { maximumFractionDigits: 2 })
  return unit === 'percent' ? `${plain}%` : plain
}

export function time_text(ms: number): string {
  const at = new Date(ms)
  const day = at.toLocaleDateString('en-GB', { weekday: 'short' })
  const minutes = String(at.getMinutes()).padStart(2, '0')
  return `${day} ${String(at.getHours()).padStart(2, '0')}:${minutes}`
}

function time_ticks(domain: Span, room_px: number): { value: number; text: string }[] {
  const hours = (domain[1] - domain[0]) / hour_ms
  const most = Math.max(2, Math.floor(room_px / 50))
  const step = [1, 2, 3, 4, 6, 12, 24, 48, 168, 720].find((each) => hours / each <= most) ?? 8760
  const at = new Date(domain[0])
  at.setMinutes(0, 0, 0)
  at.setHours(step >= 24 ? 0 : Math.floor(at.getHours() / step) * step)
  const found: { value: number; text: string }[] = []
  // Steps by the local clock, so a day that is an hour short still ticks at midnight.
  for (let turn = 0; turn < 64 && at.getTime() <= domain[1]; turn += 1) {
    const midnight = at.getHours() === 0
    const text = midnight
      ? at.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' })
      : `${String(at.getHours()).padStart(2, '0')}:00`
    if (at.getTime() >= domain[0]) found.push({ value: at.getTime(), text })
    at.setHours(at.getHours() + step)
  }
  return found
}

export function ticks_of(
  domain: Span,
  range: Span,
  scale: PlotScale,
  unit: PlotUnit,
  room: number,
): Tick[] {
  assert(room > 0, 'ticks need room')
  const place = scale_to(domain, range, scale)
  const length = Math.abs(range[1] - range[0])
  if (scale === 'time') {
    return time_ticks(domain, length).map(({ value, text }) => ({ value, text, at: place(value) }))
  }
  let values: number[] = []
  if (scale === 'linear') {
    const step = step_nice(
      domain[1] - domain[0],
      Math.max(2, Math.min(5, Math.floor(length / room))),
    )
    const first = Math.ceil(domain[0] / step - 1e-6)
    const last = Math.floor(domain[1] / step + 1e-6)
    for (let k = first; k <= last && values.length < 32; k += 1) values.push(k * step || 0)
  } else {
    values = [0, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1e3, 2e3, 5e3, 1e4, 2e4, 5e4, 1e5, 1e6]
    values = values.filter((v) => v >= domain[0] && v <= domain[1] && (scale !== 'log' || v > 0))
  }
  const ticks: Tick[] = []
  for (const value of values) {
    const at = place(value)
    const last = ticks.at(-1)
    if (last && Math.abs(at - last.at) < room) continue
    ticks.push({ at, value, text: value_text(value, unit) })
  }
  // On a scale of whole dollars none bears cents: $0, $5, $10.
  if (unit !== 'usd' || !ticks.every(({ value }) => Number.isInteger(value))) return ticks
  return ticks.map((tick) => ({ ...tick, text: `$${tick.value}` }))
}

const meets = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

type Dot = {
  readonly x: number
  readonly y: number
  readonly r: number
  readonly label: string
  readonly quiet?: boolean
}

// Names the dots asked for, in their order, each beside its dot where no dot or earlier name is.
// A quiet dot gives way: a name may lie over it.
// One with no clear place goes unnamed: its name is a tap away.
export function names_place(
  dots: readonly Dot[],
  named: readonly number[],
  inside: Box,
): Map<number, Placed> {
  const taken: Box[] = []
  const placed = new Map<number, Placed>()
  const solid = dots.map(({ x, y, r }) => ({ x: x - r, y: y - r, w: 2 * r, h: 2 * r }))
  for (const index of named) {
    const dot = dots[index]
    assert(dot !== undefined, 'a named dot exists')
    const w = word_w(dot.label)
    const gap = dot.r + 5
    const tries: { box: Box; at: Placed }[] = [
      {
        box: { x: dot.x + gap, y: dot.y - 9, w, h: label_h },
        at: { x: dot.x + gap, y: dot.y + 4, anchor: 'start' },
      },
      {
        box: { x: dot.x - gap - w, y: dot.y - 9, w, h: label_h },
        at: { x: dot.x - gap, y: dot.y + 4, anchor: 'end' },
      },
      {
        box: { x: dot.x - w / 2, y: dot.y - gap - label_h, w, h: label_h },
        at: { x: dot.x, y: dot.y - gap - 4, anchor: 'middle' },
      },
      {
        box: { x: dot.x - w / 2, y: dot.y + gap, w, h: label_h },
        at: { x: dot.x, y: dot.y + gap + 13, anchor: 'middle' },
      },
      {
        box: { x: dot.x - dot.r, y: dot.y - gap - label_h, w, h: label_h },
        at: { x: dot.x - dot.r, y: dot.y - gap - 4, anchor: 'start' },
      },
    ]
    const clear = tries.find(({ box }) => {
      const within =
        box.x >= inside.x &&
        box.x + box.w <= inside.x + inside.w &&
        box.y >= inside.y &&
        box.y + box.h <= inside.y + inside.h
      return (
        within &&
        !taken.some((each) => meets(each, box)) &&
        !solid.some((each, at) => at !== index && !dots[at]!.quiet && meets(each, box))
      )
    })
    if (!clear) continue
    taken.push(clear.box)
    placed.set(index, clear.at)
  }
  return placed
}

// Words at the ends of lines keep their order and a line's height between them.
export function ends_apart(wanted: readonly number[], low: number, high: number): number[] {
  const order = wanted.map((y, index) => ({ y, index })).sort((a, b) => a.y - b.y)
  for (let k = 1; k < order.length; k += 1) {
    order[k]!.y = Math.max(order[k]!.y, order[k - 1]!.y + label_h)
  }
  const over = Math.max(0, (order.at(-1)?.y ?? 0) - high)
  for (const each of order) each.y -= over
  for (let k = order.length - 2; k >= 0; k -= 1) {
    order[k]!.y = Math.min(order[k]!.y, order[k + 1]!.y - label_h)
  }
  const placed = new Array<number>(wanted.length)
  for (const each of order) placed[each.index] = Math.max(low, each.y)
  return placed
}

export type Point = { readonly x: number; readonly y: number; readonly row: SqlRow }
export type Series = {
  readonly name: string
  readonly tone: string
  readonly runs: readonly (readonly Point[])[]
}

// A series is broken where a row has no y, never drawn across what was not measured.
export function series_of(
  rows: readonly SqlRow[],
  x: (v: number) => number,
  y: (v: number) => number,
): Series[] {
  const found = new Map<string, { tone: string; runs: Point[][] }>()
  for (const row of rows) {
    const name = cell_text(row, 'series')
    const kept = found.get(name) ?? { tone: cell_text(row, 'tone'), runs: [[]] }
    found.set(name, kept)
    const at = cell_num(row, 'x')
    const value = cell_num(row, 'y')
    if (at === null) continue
    if (value === null) {
      if (kept.runs.at(-1)!.length > 0) kept.runs.push([])
      continue
    }
    kept.runs.at(-1)!.push({ x: x(at), y: y(value), row })
  }
  return [...found].map(([name, { tone, runs }]) => ({
    name,
    tone,
    runs: runs.filter((run) => run.length > 0),
  }))
}

// A running count holds its value until the next one, so its line goes along, then up.
export function path_of(points: readonly Point[], step: boolean): string {
  return points
    .map(({ x, y }, index) => {
      if (index === 0) return `M${x.toFixed(1)} ${y.toFixed(1)}`
      return step ? `H${x.toFixed(1)}V${y.toFixed(1)}` : `L${x.toFixed(1)} ${y.toFixed(1)}`
    })
    .join('')
}

function edge_of(points: readonly Point[], step: boolean): { x: number; y: number }[] {
  const edge: { x: number; y: number }[] = []
  points.forEach((point, index) => {
    if (step && index > 0) edge.push({ x: point.x, y: points[index - 1]!.y })
    edge.push({ x: point.x, y: point.y })
  })
  return edge
}

export function between_path(
  upper: readonly Point[],
  lower: readonly Point[],
  step: boolean,
): string {
  if (upper.length < 2 || lower.length < 2) return ''
  const round = [...edge_of(upper, step), ...edge_of(lower, step).reverse()]
  return `M${round.map(({ x, y }) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`
}

export function nearest(
  points: readonly { readonly x: number; readonly y: number }[],
  at: { readonly x: number; readonly y: number },
  reach: number,
): number | null {
  let best: number | null = null
  let least = reach
  points.forEach((point, index) => {
    const far = Math.hypot(point.x - at.x, point.y - at.y)
    if (far > least) return
    least = far
    best = index
  })
  return best
}

// Stretches of time in as few rows as keep them apart: each takes the first row that is free.
export function rows_packed(
  spans: readonly { readonly from: number; readonly to: number }[],
  gap: number,
): number[] {
  const free: number[] = []
  const order = spans.map((span, index) => ({ ...span, index })).sort((a, b) => a.from - b.from)
  const placed = new Array<number>(spans.length)
  for (const { from, to, index } of order) {
    const open = free.findIndex((until) => until + gap <= from)
    const row = open === -1 ? free.length : open
    free[row] = to
    placed[index] = row
  }
  assert(placed.length === spans.length, 'every stretch has a row')
  return placed
}
