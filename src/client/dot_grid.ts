import { assert } from '../shared/assert'

export const grid_major_every = 5
const dot_spacing_units = 24
const dot_gap_px_min = 24
const dot_gap_px_max = 48

export function dot_gap_px(zoom: number): number {
  assert(zoom > 0 && Number.isFinite(zoom), 'a zoom is positive')
  let unit = zoom
  if (unit < 2 ** -512) unit *= 2 ** 540
  if (unit > 2 ** 512) unit *= 2 ** -540
  unit *= 2 ** -Math.floor(Math.log2(unit))
  if (unit >= 2) unit /= 2
  if (unit < 1) unit *= 2
  let gap = dot_spacing_units * unit
  if (gap >= dot_gap_px_max) gap /= 2
  assert(gap >= dot_gap_px_min && gap < dot_gap_px_max, 'a square stays in the grid band')
  return gap
}

type Tile = { size: number; minor: string; major: string }

export function grid_tile(gap: number, line: number): Tile {
  assert(gap > 0 && Number.isFinite(gap), 'a square has a size')
  assert(line > 0 && line < gap, 'a line is narrower than its square')
  const size = gap * grid_major_every
  const half = line / 2
  let minor = ''

  for (let square = 1; square < grid_major_every; square += 1) {
    const at = square * gap + half
    minor += `M${at} 0V${size}M0 ${at}H${size}`
  }

  assert(minor !== '', 'a tile has faint lines between its firm ones')
  return { size, minor, major: `M${half} 0V${size}M0 ${half}H${size}` }
}
