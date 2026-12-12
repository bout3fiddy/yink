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
      expect(a.x >= 0 && a.x <= pane.w - 28 && a.y >= 0).toBe(true)

      for (const b of placed.slice(index + 1)) {
        expect(Math.abs(a.x - b.x) >= 28 || Math.abs(a.y - b.y) >= 28, `round ${round}`).toBe(true)
      }
    }
  }
})
