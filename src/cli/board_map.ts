import { assert } from '../shared/assert'

export type Box = { x: number; y: number; w: number; h: number }

export type MapItem = { id: string; box: Box; words: string | null; connector: boolean }

export type Region = { box: Box; ids: string[]; words: string[] }

export const region_gap = 80
export const regions_max = 12
const widenings_max = 8
export const map_items_max = 4000
export const map_found_max = 40

export function regions_of(items: readonly MapItem[], max = regions_max): Region[] {
  assert(max >= 1, 'a map has room for a region')

  if (items.length === 0) return []

  const solid = items.filter((item) => !item.connector)
  const joined = solid.length > 0 ? solid : [...items]
  let gap = region_gap
  let regions = grouped(joined, gap)

  for (let round = 0; round < widenings_max && regions.length > max; round++) {
    gap *= 1.5
    regions = grouped(joined, gap)
  }

  if (regions.length > max) regions = folded(capped(regions, max))

  for (const item of solid.length > 0 ? items.filter((item) => item.connector) : []) {
    region_nearest(regions, item.box).items.push(item)
  }

  return regions
    .sort((a, b) => reading_order(a.box, b.box))
    .map(({ box, items: held }) => {
      const read = [...held].sort((a, b) => reading_order(a.box, b.box))
      return {
        box: box_rounded(box),
        ids: read.map((item) => item.id),
        words: read.flatMap((item) => (item.words === null ? [] : [item.words])),
      }
    })
}

export function reading_order(a: Box, b: Box): number {
  return Math.round(a.y / 40) - Math.round(b.y / 40) || a.x - b.x
}

export function boxes_touch(a: Box, b: Box, gap = 0): boolean {
  return (
    a.x <= b.x + b.w + gap &&
    b.x <= a.x + a.w + gap &&
    a.y <= b.y + b.h + gap &&
    b.y <= a.y + a.h + gap
  )
}

export function box_around(items: readonly { box: Box }[]): Box {
  assert(items.length > 0, 'a box is drawn around something')
  const left = Math.min(...items.map(({ box }) => box.x))
  const top = Math.min(...items.map(({ box }) => box.y))
  const right = Math.max(...items.map(({ box }) => box.x + box.w))
  const bottom = Math.max(...items.map(({ box }) => box.y + box.h))
  return { x: left, y: top, w: right - left, h: bottom - top }
}

export function box_rounded(box: Box): Box {
  const x = Math.floor(box.x)
  const y = Math.floor(box.y)
  return { x, y, w: Math.ceil(box.x + box.w) - x, h: Math.ceil(box.y + box.h) - y }
}

export const area_text = (box: Box) =>
  `${box.x},${box.y},${Math.max(1, box.w)},${Math.max(1, box.h)}`

type Held = { box: Box; items: MapItem[] }
const folds_max = 200

function grouped(items: readonly MapItem[], gap: number): Held[] {
  return folded(
    groups_of(items, gap).map((group) => ({ box: box_around(group), items: [...group] })),
  )
}

function capped(regions: readonly Held[], max: number): Held[] {
  const sorted = [...regions].sort((a, b) => reading_order(a.box, b.box))
  const buckets = Array.from({ length: max }, () => [] as Held[])

  sorted.forEach((region, index) => {
    buckets[Math.floor((index * max) / sorted.length)]!.push(region)
  })

  return buckets.filter((bucket) => bucket.length > 0).map((bucket) => ({
    box: box_around(bucket),
    items: bucket.flatMap((region) => region.items),
  }))
}

function folded(regions: Held[]): Held[] {
  if (regions.length > folds_max) return regions

  const within = (a: Box, b: Box) =>
    a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h
  const kept: Held[] = []

  for (const region of [...regions].sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h)) {
    const holder = kept.find((other) => within(region.box, other.box))

    if (holder === undefined) kept.push(region)
    else holder.items.push(...region.items)
  }

  return kept
}

function groups_of(items: readonly MapItem[], gap: number): MapItem[][] {
  const sorted = [...items].sort((a, b) => a.box.x - b.box.x)
  const parent = sorted.map((_, index) => index)
  const root = (index: number): number => {
    let at = index

    while (parent[at] !== at) {
      parent[at] = parent[parent[at]!]!
      at = parent[at]!
    }

    return at
  }
  const paired = sorted.length <= map_items_max

  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!.box
    const last = paired ? sorted.length : Math.min(sorted.length, i + 2)

    for (let j = i + 1; j < last; j++) {
      const b = sorted[j]!.box

      if (b.x > a.x + a.w + gap) break

      if (boxes_touch(a, b, gap)) parent[root(i)] = root(j)
    }
  }

  const groups = new Map<number, MapItem[]>()

  for (let i = 0; i < sorted.length; i++) {
    const key = root(i)
    groups.set(key, [...(groups.get(key) ?? []), sorted[i]!])
  }

  return [...groups.values()]
}

function region_nearest<T extends { box: Box }>(regions: readonly T[], box: Box): T {
  assert(regions.length > 0, 'a connector has a region to belong to')
  const x = box.x + box.w / 2
  const y = box.y + box.h / 2
  let best = regions[0]!
  let best_far = Infinity

  for (const region of regions) {
    const far_x = Math.max(region.box.x - x, 0, x - region.box.x - region.box.w)
    const far_y = Math.max(region.box.y - y, 0, y - region.box.y - region.box.h)
    const far = Math.hypot(far_x, far_y)

    if (far < best_far) [best, best_far] = [region, far]
  }

  return best
}
