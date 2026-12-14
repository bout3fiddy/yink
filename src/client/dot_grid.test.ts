// The squared paper's lines lie wholly inside their tile. A line drawn across a tile's edge was
// cut in half by it, and one a pixel wide drawn on a pixel's edge covered two halves: WebKit
// painted either one way or the other from one paint to the next.

import { expect, test } from 'bun:test'
import { grid_major_every, grid_tile } from './dot_grid'

function lines_at(gap: number, line: number) {
  const { size, minor, major } = grid_tile(gap, line)
  const path = minor + major
  const across = [...path.matchAll(/M([\d.]+) 0V/g)].map((match) => Number(match[1]))
  const down = [...path.matchAll(/M0 ([\d.]+)H/g)].map((match) => Number(match[1]))
  return { size, across, down }
}

test('a line a pixel wide lies on the middle of a pixel', () => {
  const { size, across, down } = lines_at(24, 1)

  expect(size).toBe(120)
  expect(across.sort((a, b) => a - b)).toEqual([0.5, 24.5, 48.5, 72.5, 96.5])
  expect(down.sort((a, b) => a - b)).toEqual([0.5, 24.5, 48.5, 72.5, 96.5])
})

test('every line lies wholly inside its tile, at any scale', () => {
  for (const scale of [0.25, 0.4, 1, 1.5, 2]) {
    const line = 1 / scale
    const { size, across, down } = lines_at(24 / scale, line)

    expect(across).toHaveLength(grid_major_every)
    expect(down).toHaveLength(grid_major_every)

    for (const at of [...across, ...down]) {
      expect(at - line / 2).toBeGreaterThanOrEqual(0)
      expect(at + line / 2).toBeLessThanOrEqual(size)
    }
  }
})
