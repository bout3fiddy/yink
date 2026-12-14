import { assert } from '../shared/assert'

// The canvas is squared paper: a faint line every square and a firmer one every fifth.
// Double or halve the page-aligned spacing with zoom so the grid never becomes dense.
export const grid_major_every = 5
const dot_spacing_units = 24
const dot_gap_px_min = 24
const dot_gap_px_max = 48
const dot_steps_max = 64

export function dot_gap_px(zoom: number): number {
  assert(zoom > 0 && Number.isFinite(zoom), 'a zoom is positive')
  let gap = dot_spacing_units * zoom

  for (let step = 0; step < dot_steps_max && gap < dot_gap_px_min; step += 1) gap *= 2

  for (let step = 0; step < dot_steps_max && gap >= dot_gap_px_max; step += 1) gap /= 2

  return gap
}

type Tile = { size: number; minor: string; major: string }

// One tile of the squared paper, `grid_major_every` squares a side: the path of its faint
// lines and the path of its firm ones, which lie along the tile's top and left edges. Each line,
// `line` wide, lies wholly inside its square and the tile, so a line a pixel wide covers one
// whole pixel. Drawn across a square's edge it covered two halves, and the tile cut the firm
// ones in half, which WebKit painted one way or the other from one paint to the next.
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
