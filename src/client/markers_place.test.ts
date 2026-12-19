import { expect, test } from 'bun:test'
import { Prng } from '../simulation/prng'
import { markers_place } from './markers_place'

test('markers stay whole in the pane and never lie on one another', () => {
  const pane = { w: 400, h: 300 }
  expect(markers_place([{ x: 100, y: 50 }], 28, pane)).toEqual([{ x: 100, y: 50 }])

  // Out past the edges, a marker is held at the edge; far outside, it is not shown.
  expect(markers_place([{ x: 395, y: -10 }, { x: 900, y: 50 }, null], 28, pane)).toEqual([
    { x: 372, y: 0 },
    null,
    null,
  ])

  // Three at one corner step down in the order given.
  const corner = { x: 100, y: 50 }
  expect(markers_place([corner, corner, { x: 110, y: 60 }], 28, pane)).toEqual([
    { x: 100, y: 50 },
    { x: 100, y: 82 },
    { x: 110, y: 114 },
  ])
  const prng = new Prng(11)

  for (let round = 0; round < 300; round++) {
    const corners = Array.from({ length: prng.between(1, 17) }, () => ({
      x: prng.between(-80, 480),
      y: prng.between(-80, 380),
    }))
    const placed = markers_place(corners, 28, pane).filter((point) => point !== null)

    for (const [index, a] of placed.entries()) {
      expect(a.x >= 0 && a.x <= pane.w - 28 && a.y >= 0 && a.y <= pane.h - 28).toBe(true)

      for (const b of placed.slice(index + 1)) {
        expect(Math.abs(a.x - b.x) >= 28 || Math.abs(a.y - b.y) >= 28, `round ${round}`).toBe(true)
      }
    }
  }
})

test('markers stepped at the foot of the pane stay inside and drop only when full', () => {
  const marker = 28
  const pane = { w: 400, h: 300 }
  const corner = { x: 100, y: pane.h - marker }
  const placed = markers_place(Array.from({ length: 12 }, () => corner), marker, pane)

  expect(placed.slice(0, 9)).toEqual([
    { x: 100, y: 272 },
    { x: 100, y: 240 },
    { x: 100, y: 208 },
    { x: 100, y: 176 },
    { x: 100, y: 144 },
    { x: 100, y: 112 },
    { x: 100, y: 80 },
    { x: 100, y: 48 },
    { x: 100, y: 16 },
  ])
  expect(placed.slice(9)).toEqual([null, null, null])
})

test('markers fit tight panes, ignore other columns, and respect fractional pane bounds', () => {
  expect(
    markers_place(
      [
        { x: 100, y: 2 },
        { x: 100, y: 2 },
        { x: 100, y: 2 },
      ],
      28,
      { w: 400, h: 60 },
    ),
  ).toEqual([{ x: 100, y: 2 }, { x: 100, y: 30 }, null])

  // A marker in a distant x column must not alter y spacing in this column.
  expect(
    markers_place(
      [
        { x: 300, y: 97 },
        { x: 100, y: 100 },
        { x: 100, y: 110 },
      ],
      28,
      { w: 400, h: 300 },
    ),
  ).toEqual([
    { x: 300, y: 97 },
    { x: 100, y: 100 },
    { x: 100, y: 132 },
  ])

  // Fractional viewport sizes keep markers whole inside the pane rather than dropping them.
  const fractional = markers_place([{ x: 400, y: 300 }], 28, { w: 400.6, h: 300.6 })
  expect(fractional).toEqual([{ x: 372, y: 272 }])
  expect(fractional[0]!.x + 28).toBeLessThanOrEqual(400.6)
  expect(fractional[0]!.y + 28).toBeLessThanOrEqual(300.6)
})
