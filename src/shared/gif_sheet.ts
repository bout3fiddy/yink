// The one picture an agent is given of a GIF: its frames in order, each under the moment it
// comes, and over them what it is. The page draws it for a GIF of the person's own, and the
// computer for one from Giphy.

import { assert } from './assert'
import { crop_edge_max, crop_pixels_max } from './chat_crop'
import { gif_frames_seen_max } from './gifs'

const columns_max = 3
export const gap_px = 8
export const label_px = 22

// The picture says itself what it is, over the frames: whoever is given it may have no other
// word of it.
const heads = 2
const head_width_min_px = 260

// A second and a half is 1.5 s; twelve are 12 s.
export function gif_length(seconds: number): string {
  assert(seconds > 0, 'a GIF lasts a while')
  return `${seconds < 10 ? Math.max(0.1, Math.round(seconds * 10) / 10) : Math.round(seconds)} s`
}

export function gif_heads(ms: number): readonly string[] {
  const said = [`GIF, ${gif_length(ms / 1000)}, frames in order`, 'Sent alone: a mood, never a yes']
  assert(said.length === heads, 'there is room for each line')
  return said
}

export function gif_label(index: number, ms: number): string {
  assert(index >= 0 && ms >= 0, 'a frame has its place and its moment')
  return `${index + 1}  ${(ms / 1000).toFixed(ms % 100 === 0 ? 1 : 2)} s`
}

export type Cell = {
  readonly x: number; readonly y: number; readonly width: number; readonly height: number
}
export type SheetLaid = {
  readonly width: number; readonly height: number; readonly cells: readonly Cell[]
}

// Where each frame goes, under its moment, none longer than `edge`, and all of them within what
// a message carries.
export function gif_sheet(
  width: number, height: number, count: number, edge: number, shrink = 1,
): SheetLaid {
  assert(width > 0 && height > 0 && count > 1, 'a motion is more than one frame')
  assert(shrink > 0 && shrink <= 1, 'a sheet is only ever made smaller')
  const columns = count === 4 ? 2 : Math.min(columns_max, count)
  const rows = Math.ceil(count / columns)
  const across = (columns + 1) * gap_px
  const down = heads * label_px + rows * (label_px + gap_px)
  let scale = Math.min(edge / Math.max(width, height), 1)
  scale = Math.min(scale, (crop_edge_max - across) / (columns * width))
  scale = Math.min(scale, (crop_edge_max - down) / (rows * height))
  let laid = { width: 0, height: 0, cell: { width: 0, height: 0 } }

  // The gaps do not shrink with the frames, so the size that fits is stepped to.
  for (let at = scale * shrink; ; at *= 0.95) {
    const cell = {
      width: Math.max(1, Math.floor(width * at)),
      height: Math.max(1, Math.floor(height * at)),
    }
    const width_px = Math.max(head_width_min_px, across + columns * cell.width)
    laid = { width: width_px, height: down + rows * cell.height, cell }

    if (laid.width * laid.height <= crop_pixels_max) break
  }

  const { cell } = laid
  const cells = Array.from({ length: count }, (_, index) => ({
    x: gap_px + (index % columns) * (cell.width + gap_px),
    y: (heads + 1) * label_px + Math.floor(index / columns) * (cell.height + label_px + gap_px),
    ...cell,
  }))
  assert(laid.width <= crop_edge_max && laid.height <= crop_edge_max, 'the sheet fits a message')
  return { width: laid.width, height: laid.height, cells }
}

// The moments the computer looks at, evenly apart, the first among them.
export function moments_seen(count: number): number[] {
  assert(count > 0, 'there is a moment to see')
  const seen = Math.min(count, gif_frames_seen_max)
  const moments = Array.from({ length: seen }, (_, at) => Math.floor((at * count) / seen))
  assert(new Set(moments).size === seen, 'each moment is seen once')
  return moments
}
