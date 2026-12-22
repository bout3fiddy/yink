// Where everything on the leaf goes: a file drawn as a leaf, its first line at the stem and its
// last at the tip, a vein for each large function and a hole where a claim points. Plain numbers
// in and out, so the drawing is tested without drawing it.

import { assert } from '../shared/assert'
import { word_w } from './data_plot_layout'

export type Spot = { readonly x: number; readonly y: number }
export type LeafPart = { readonly label: string; readonly line: number; readonly lines: number }
export type LeafMark = { readonly label: string; readonly line: number }
export type Vein = LeafPart & { readonly d: string; readonly width: number; readonly tip: Spot }
export type Hole = Spot & {
  readonly side: 1 | -1
  readonly turn: number
  readonly inside: string
  readonly where: string
  readonly words: Spot
  readonly edge: Spot
}
export type LeafPlaces = {
  readonly outline: string
  readonly rib: string
  readonly stem: string
  readonly walk: string
  readonly tip: Spot
  readonly veins: readonly Vein[]
  readonly holes: readonly Hole[]
}

export const veins_max = 26
export const holes_max = 5
const outline_steps = 48
const words_room = 44
const edge_room = 12
const together = 0.035

const mix = (a: number, b: number, t: number) => a + (b - a) * t
const px = (value: number) => value.toFixed(1)

type Shape = {
  readonly at: (t: number) => Spot
  readonly out: (t: number) => Spot
  readonly half: (t: number) => number
}

// The rib bends up a little, and the leaf is widest before its middle, as a beech leaf is.
function leaf_shape(w: number, top: number, foot: number): Shape {
  assert(w > 0 && foot > top, 'a leaf has room')
  const h = foot - top
  const middle = top + h / 2
  const from = { x: Math.min(70, w * 0.08), y: middle + h * 0.06 }
  const bend = { x: w * 0.5, y: middle - h * 0.07 }
  const to = { x: w - 18, y: middle - h * 0.01 }
  const at = (t: number) => ({
    x: mix(mix(from.x, bend.x, t), mix(bend.x, to.x, t), t),
    y: mix(mix(from.y, bend.y, t), mix(bend.y, to.y, t), t),
  })
  const out = (t: number) => {
    const dx = mix(bend.x - from.x, to.x - bend.x, t)
    const dy = mix(bend.y - from.y, to.y - bend.y, t)
    const length = Math.hypot(dx, dy)
    return { x: -dy / length, y: dx / length }
  }
  const most = Math.max(20, h / 2 - edge_room)
  const half = (t: number) => most * Math.sin(Math.PI * Math.min(1, Math.max(0, t)) ** 0.78) ** 0.86
  return { at, out, half }
}

function beside(shape: Shape, t: number, side: number, share: number): Spot {
  const spot = shape.at(t)
  const way = shape.out(t)
  const far = shape.half(t) * share * side
  return { x: spot.x + way.x * far, y: spot.y + way.y * far }
}

const line_t = (line: number, lines: number) =>
  0.05 + 0.9 * Math.min(1, Math.max(0, line / Math.max(1, lines)))

function round_path(spots: readonly Spot[], closed: boolean): string {
  assert(spots.length > 2, 'a round path has a middle')
  const first = spots[0]!
  let d = `M${px(first.x)} ${px(first.y)}`
  for (let k = 1; k < spots.length - 1; k += 1) {
    const here = spots[k]!
    const next = spots[k + 1]!
    d += `Q${px(here.x)} ${px(here.y)} ${px((here.x + next.x) / 2)} ${px((here.y + next.y) / 2)}`
  }
  const last = spots.at(-1)!
  return `${d}L${px(last.x)} ${px(last.y)}${closed ? 'Z' : ''}`
}

function veins_of(shape: Shape, parts: readonly LeafPart[], lines: number): Vein[] {
  const large = [...parts].sort((a, b) => b.lines - a.lines).slice(0, veins_max)
  const longest = Math.max(1, ...large.map((part) => part.lines))
  return large
    .sort((a, b) => a.line - b.line)
    .map((part, index) => {
      const side = index % 2 === 0 ? -1 : 1
      const t = line_t(part.line, lines)
      const size = Math.sqrt(part.lines / longest)
      const start = shape.at(t)
      const bend = beside(shape, Math.min(0.98, t + 0.03), side, 0.4)
      const tip = beside(shape, Math.min(0.985, t + 0.085), side, 0.5 + 0.38 * size)
      const from = `M${px(start.x)} ${px(start.y)}`
      const d = `${from}Q${px(bend.x)} ${px(bend.y)} ${px(tip.x)} ${px(tip.y)}`
      return { ...part, d, width: 1 + 2.2 * size, tip }
    })
}

// Marks a few lines apart in one function are one hole.
type Cluster = { inside: string; lines: number[]; t: number }

function clusters_of(marks: readonly LeafMark[], lines: number): Cluster[] {
  const found: Cluster[] = []
  for (const mark of [...marks].sort((a, b) => a.line - b.line)) {
    const t = line_t(mark.line, lines)
    const near = found.find((each) => each.inside === mark.label && Math.abs(each.t - t) < together)
    if (near) near.lines.push(mark.line)
    else found.push({ inside: mark.label, lines: [mark.line], t })
  }
  return found.slice(0, holes_max)
}

const where_text = (lines: readonly number[]) => {
  const each = [...new Set(lines)]
  return each.length === 1 ? `line ${each[0]}` : `lines ${each.slice(0, 3).join(', ')}`
}

// Words over one edge of the leaf stand side by side, each as near its own hole as it can.
export function words_apart(
  wanted: readonly { readonly x: number; readonly w: number }[],
  right: number,
): number[] {
  const placed: number[] = []
  let free = 0
  for (const { x, w } of wanted) {
    const at = Math.max(free, x)
    placed.push(at)
    free = at + w + 18
  }
  let limit = right
  for (let k = wanted.length - 1; k >= 0; k -= 1) {
    placed[k] = Math.max(0, Math.min(placed[k]!, limit - wanted[k]!.w))
    limit = placed[k]! - 18
  }
  assert(placed.length === wanted.length, 'every word has a place')
  return placed
}

// A few holes stand on the upper half, so their words take room over one edge only.
const one_side_max = 3
const side_of = (index: number, count: number): 1 | -1 =>
  count > one_side_max && index % 2 === 1 ? 1 : -1

function holes_of(shape: Shape, marks: readonly LeafMark[], lines: number, w: number, h: number) {
  const clusters = clusters_of(marks, lines)
  const sides = ([-1, 1] as const).map((side) => {
    const mine = clusters.filter((_, index) => side_of(index, clusters.length) === side)
    const xs = words_apart(
      mine.map(({ inside, lines: at, t }) => ({
        x: beside(shape, t, side, 1).x - 10,
        w: Math.max(word_w(inside), word_w(where_text(at))),
      })),
      w,
    )
    return mine.map((cluster, index): Hole => {
      const spot = beside(shape, cluster.t, side, 0.5)
      return {
        ...spot,
        side,
        turn: Math.round(cluster.t * 360),
        inside: cluster.inside,
        where: where_text(cluster.lines),
        words: { x: xs[index]!, y: side < 0 ? 14 : h - 22 },
        edge: { x: xs[index]! + 6, y: side < 0 ? 38 : h - 40 },
      }
    })
  })
  return sides.flat().sort((a, b) => a.x - b.x)
}

export function leaf_place(input: {
  readonly parts: readonly LeafPart[]
  readonly marks: readonly LeafMark[]
  readonly lines: number
  readonly w: number
  readonly h: number
}): LeafPlaces {
  const { parts, marks, w, h } = input
  const lines = Math.max(1, input.lines)
  assert(Number.isFinite(lines), 'a file has a length')
  // Words stand over an edge only when there are holes to tell of. Else the leaf has their room.
  const told = clusters_of(marks, lines).length
  const shape = leaf_shape(
    w,
    told > 0 ? words_room : 0,
    Math.max(60, told > one_side_max ? h - words_room : h),
  )
  const steps = Array.from({ length: outline_steps + 1 }, (_, k) => k / outline_steps)
  // The edge waves a little, always the same way, so the leaf looks grown and never moves.
  const wave = (k: number) => 1 + 0.018 * Math.sin(k * 1.9) + 0.012 * Math.sin(k * 3.7)
  const edge = (side: 1 | -1) => steps.map((t, k) => beside(shape, t, side, wave(k + side)))
  const loop = [...steps.slice(3, -4)]
  const out_way = loop.map((t) => beside(shape, t, -1, 0.42))
  const back_way = loop.map((t) => beside(shape, t, 1, 0.42)).reverse()
  const base = shape.at(0)
  return {
    outline: round_path([...edge(-1), ...edge(1).reverse()], true),
    rib: round_path([0, 0.25, 0.5, 0.75, 0.97].map(shape.at), false),
    stem: `M${px(base.x)} ${px(base.y)}Q4 ${px(base.y + 12)} 4 ${px(h - 16)}`,
    walk: round_path([...out_way, ...back_way, out_way[0]!], false),
    tip: beside(shape, 0.86, 1, 0.1),
    veins: veins_of(shape, parts, lines),
    holes: holes_of(shape, marks, lines, w, h),
  }
}
