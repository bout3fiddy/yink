import { expect, test } from 'bun:test'
import { holes_max, leaf_place, veins_max, words_apart } from './data_leaf_layout'

const place = (over: Partial<Parameters<typeof leaf_place>[0]> = {}) =>
  leaf_place({ parts: [], marks: [], lines: 400, w: 900, h: 440, ...over })

test('a file reads along the leaf: a later line stands nearer the tip', () => {
  const marks = [20, 200, 390].map((line) => ({ label: `f${line}`, line }))
  const { holes } = place({ marks })
  expect(holes.map((hole) => hole.where)).toEqual(['line 20', 'line 200', 'line 390'])
  expect(holes[0]!.x).toBeLessThan(holes[1]!.x)
  expect(holes[1]!.x).toBeLessThan(holes[2]!.x)
  for (const { x, y } of holes) {
    expect(x).toBeGreaterThan(0)
    expect(x).toBeLessThan(900)
    expect(y).toBeGreaterThan(0)
    expect(y).toBeLessThan(440)
  }
})

test('marks close together in one function are one hole, and only so many are drawn', () => {
  const near = place({ marks: [64, 67, 70].map((line) => ({ label: 'control_name', line })) })
  expect(near.holes).toHaveLength(1)
  expect(near.holes[0]!.where).toBe('lines 64, 67, 70')
  const many = Array.from({ length: 12 }, (_, k) => ({ label: `f${k}`, line: k * 30 }))
  expect(place({ marks: many }).holes).toHaveLength(holes_max)
})

test('the largest functions are the veins, in the order they stand', () => {
  const parts = Array.from({ length: 60 }, (_, k) => ({
    label: `f${k}`,
    line: k * 6,
    lines: k + 1,
  }))
  const { veins } = place({ parts })
  expect(veins).toHaveLength(veins_max)
  expect(veins.some((vein) => vein.label === 'f59')).toBe(true)
  expect(veins.some((vein) => vein.label === 'f0')).toBe(false)
  expect(veins.map((vein) => vein.line)).toEqual(
    [...veins.map((v) => v.line)].sort((a, b) => a - b),
  )
})

test('an empty file, a line past the end and a small shape are still drawn', () => {
  const odd = place({ lines: 0, marks: [{ label: '', line: 9000 }], w: 60, h: 40 })
  expect(odd.holes).toHaveLength(1)
  expect(odd.outline).not.toContain('NaN')
  expect(odd.walk).not.toContain('NaN')
})

test('words over one edge never lie on each other', () => {
  const wanted = [
    { x: 700, w: 120 },
    { x: 720, w: 120 },
    { x: 760, w: 120 },
  ]
  const placed = words_apart(wanted, 900)
  expect(placed.at(-1)! + 120).toBeLessThanOrEqual(900)
  expect(placed[1]!).toBeGreaterThanOrEqual(placed[0]! + 120)
  expect(placed[2]!).toBeGreaterThanOrEqual(placed[1]! + 120)
})
