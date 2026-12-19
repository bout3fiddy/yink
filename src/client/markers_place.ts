// Numbered markers over the canvas, such as an agent's pinned notes: where each sits. Pure.

import { assert } from '../shared/assert'

export type Point = { readonly x: number; readonly y: number }
export type Size = { readonly w: number; readonly h: number }

// Walks from wanted along dir (+1 down, -1 up) by step until a non-overlapping whole slot
// inside [0, max_y] is found, or null if none fits.
function slot_find(
  column: readonly number[],
  wanted: number,
  max_y: number,
  marker_px: number,
  step: number,
  dir: 1 | -1,
): number | null {
  let y = wanted
  for (let i = 0; i <= column.length; i++) {
    if (y < 0 || y > max_y) return null
    let edge: number | null = null
    for (const other of column) {
      if (Math.abs(other - y) >= marker_px) continue
      edge = edge === null ? other : dir === 1 ? Math.max(edge, other) : Math.min(edge, other)
    }
    if (edge === null) return y
    y = edge + dir * step
  }
  return null
}

// Where markers sit, given the corner each belongs at, in the order given. A marker is kept
// whole inside the pane, and one that would lie on an earlier marker steps down past it (or
// up when no room remains below), so every marker can be read and pressed. Null for a corner
// too far outside the pane to show, or when no whole slot remains in its column.
export function markers_place(
  corners: readonly (Point | null)[],
  marker_px: number,
  pane: Size,
  gap_px = 4,
): (Point | null)[] {
  assert(
    Number.isFinite(marker_px) && marker_px > 0 && Number.isFinite(gap_px) && gap_px >= 0,
    'a marker has a size',
  )
  const placed: (Point | null)[] = []
  const reach = marker_px * 2
  const step = marker_px + gap_px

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

    const max_x = Math.floor(pane.w - marker_px)
    const max_y = Math.floor(pane.h - marker_px)
    const x = Math.min(Math.max(Math.round(corner.x), 0), max_x)
    const wanted = Math.min(Math.max(Math.round(corner.y), 0), max_y)
    const column: number[] = []
    for (const other of placed) {
      if (other !== null && Math.abs(other.x - x) < marker_px) column.push(other.y)
    }

    // Prefer a gapped slot below then above; if none fits, accept a tight non-overlapping slot.
    const y =
      slot_find(column, wanted, max_y, marker_px, step, 1) ??
      slot_find(column, wanted, max_y, marker_px, step, -1) ??
      (gap_px > 0
        ? (slot_find(column, wanted, max_y, marker_px, marker_px, 1) ??
          slot_find(column, wanted, max_y, marker_px, marker_px, -1))
        : null)

    placed.push(y === null ? null : { x, y })
  }

  assert(placed.length === corners.length, 'each corner has an answer')
  return placed
}
