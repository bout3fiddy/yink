// The one picture an agent is given of a GIF: one frame of it, and over the frame what it is. The
// page draws it for a GIF of the person's own, and the computer for one from Giphy.

import { assert } from './assert'
import { crop_dimensions_valid } from './chat_crop'

// Large enough to read a face and the words printed on it.
const frame_edge_max = 320
export const head_x_px = 4
export const label_px = 22

// The picture says itself what it is: whoever is given it may have no other word of it.
const heads = 2
const head_width_min_px = 260

// A second and a half is 1.5 s; twelve are 12 s.
export function gif_length(seconds: number): string {
  assert(seconds > 0, 'a GIF lasts a while')
  return `${seconds < 10 ? Math.max(0.1, Math.round(seconds * 10) / 10) : Math.round(seconds)} s`
}

export function gif_heads(ms: number): readonly string[] {
  const said = [`GIF, ${gif_length(ms / 1000)}, one frame of it`, 'Sent alone: a mood, never a yes']
  assert(said.length === heads, 'there is room for each line')
  return said
}

type Size = { readonly width: number; readonly height: number }
export type SheetLaid = Size & { readonly frame: Size & { readonly x: number; readonly y: number } }

// Where the frame goes, under what is said of it. It is only ever made smaller.
export function gif_sheet(width: number, height: number): SheetLaid {
  assert(width > 0 && height > 0, 'a GIF has a size')
  const scale = Math.min(1, frame_edge_max / Math.max(width, height))
  const frame = {
    x: 0,
    y: heads * label_px,
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
  const laid = { width: Math.max(head_width_min_px, frame.width), height: frame.y + frame.height }
  assert(crop_dimensions_valid(laid.width, laid.height), 'the picture fits a message')
  return { ...laid, frame }
}
