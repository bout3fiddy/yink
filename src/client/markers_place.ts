// Numbered markers over the canvas, such as an agent's pinned notes: where each sits. Pure.

import { assert } from '../shared/assert'

export type Point = { readonly x: number; readonly y: number }
export type Size = { readonly w: number; readonly h: number }

// Where markers sit, given the corner each belongs at, in the order given. A marker is kept
// whole inside the pane, and one that would lie on an earlier marker steps down past it, so
// every marker can be read and pressed. Null for a corner too far outside the pane to show.
export function markers_place(
  corners: readonly (Point | null)[],
  marker_px: number,
  pane: Size,
  gap_px = 4,
): (Point | null)[] {
  assert(marker_px > 0 && gap_px >= 0, 'a marker has a size')
  const placed: (Point | null)[] = []
  const reach = marker_px * 2

  for (const corner of corners) {
    const inside =
      corner !== null &&
      corner.x > -reach &&
      corner.y > -reach &&
      corner.x < pane.w + reach &&
      corner.y < pane.h + reach

    if (!inside || pane.w < marker_px || pane.h < marker_px) {
      placed.push(null)
      continue
    }

    const x = Math.round(Math.min(Math.max(corner.x, 0), pane.w - marker_px))
    let y = Math.round(Math.min(Math.max(corner.y, 0), pane.h - marker_px))
    const over = (other: Point | null) =>
      other !== null && Math.abs(other.x - x) < marker_px && Math.abs(other.y - y) < marker_px

    // Each step clears one earlier marker, so the walk ends within their number.
    for (let step = 0; step < placed.length && placed.some(over); step++) {
      y = Math.max(...placed.filter(over).map((other) => other!.y)) + marker_px + gap_px
    }

    placed.push({ x, y })
  }

  assert(placed.length === corners.length, 'each corner has an answer')
  return placed
}
