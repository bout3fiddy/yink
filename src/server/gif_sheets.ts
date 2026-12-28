// The pictures that stand for GIFs, kept a while so that a message only names them
// (formal/GifSent.tla). One from Giphy is fetched and drawn here, and the device that chose it
// sends its id; one of the person's own comes once, as it is chosen. They are in memory alone:
// for one let go, or lost to a restart, the page sends the picture itself.

import { assert } from '../shared/assert'
import { base64_length, crop_bytes_max, crop_dimensions_valid } from '../shared/chat_crop'
import {
  gif_moments,
  gif_pictures,
  gif_read,
  pixels_plain,
  pixels_shrunk,
  type Gif,
} from '../shared/gif'
import {
  gap_px, gif_heads, gif_label, gif_sheet, label_px, moments_seen, type Cell,
} from '../shared/gif_sheet'
import { gif_frame_edge_max, gif_frames_seen_max, picture_name } from '../shared/gifs'
import { picture_shrink } from '../shared/picture_fit'
import type { Time } from '../shared/time'
import { letters_write } from './gif_letters'
import { png_decode, png_encode, png_encode_apart, type Pixels } from './png_scale'

export type Sheet = {
  readonly name: string
  readonly width: number
  readonly height: number
  readonly png: string

  // The few frames it is put in words from.
  readonly frames: readonly Uint8Array[]
}

// Three rows of three: enough to follow a motion.
const frames_shown_max = 9
const cell_edge_max = 256

// A message has room for four of them.
const sheet_bytes_max = crop_bytes_max / 2
const attempts_max = 8
const kept_max = 16

// Drawing is work of a tenth of a second or two: the boards are served in the middle of it.
type Breathe = () => Promise<void>
const work_ms = 6

function breather(time: Time): Breathe {
  let rested = time.elapsed_ms()
  assert(Number.isFinite(rested), 'a clock tells the time')
  return async () => {
    if (time.elapsed_ms() - rested < work_ms) return

    const { promise, resolve } = Promise.withResolvers<void>()
    time.timeout_set(resolve, 0, true)
    await promise
    rested = time.elapsed_ms()
    assert(Number.isFinite(rested), 'a clock tells the time')
  }
}

type Moment = { readonly at_ms: number; readonly pixels: Pixels }

function shrunk({ width, height, rgba }: Pixels, to: { width: number; height: number }): Pixels {
  assert(to.width <= width && to.height <= height, 'a frame is only made smaller')
  const from = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength)
  const small = pixels_shrunk(from, { width, height }, to)
  assert(small.byteLength === 4 * to.width * to.height, 'every pixel is there')
  return { ...to, rgba: new Uint8Array(small.buffer) }
}

// The moments shown, none longer than the largest any is looked at.
async function moments_drawn(gif: Gif, breathe: Breathe): Promise<Moment[]> {
  const chosen = gif_moments(gif, frames_shown_max)
  const scale = Math.min(1, gif_frame_edge_max / Math.max(gif.width, gif.height))
  const size = {
    width: Math.max(1, Math.round(gif.width * scale)),
    height: Math.max(1, Math.round(gif.height * scale)),
  }
  const moments: Moment[] = []

  for (const { at_ms, pixels } of gif_pictures(gif, chosen)) {
    if (pixels !== null) {
      const { width, height } = gif
      const whole = { width, height, rgba: new Uint8Array(pixels.buffer) }
      moments.push({ at_ms, pixels: shrunk(whole, size) })
    }
    await breathe()
  }

  assert(moments.length === chosen.length, 'every moment chosen is drawn')
  assert(moments.length > 1, 'a motion is more than one frame')
  return moments
}

// Puts a frame on the sheet, over white where it is clear.
function placed(sheet: Pixels, frame: Pixels, { x, y }: Cell): void {
  assert(x + frame.width <= sheet.width, 'a frame is on the sheet')
  assert(y + frame.height <= sheet.height, 'a frame is on the sheet')

  for (let row = 0; row < frame.height; row++) {
    for (let column = 0; column < frame.width; column++) {
      const from = 4 * (row * frame.width + column)
      const to = 4 * ((y + row) * sheet.width + x + column)
      const alpha = frame.rgba[from + 3]! / 255
      for (let c = 0; c < 3; c++) {
        sheet.rgba[to + c] = Math.round(255 + (frame.rgba[from + c]! - 255) * alpha)
      }
    }
  }
}

async function sheet_drawn(
  gif: Gif, moments: readonly Moment[], shrink: number, breathe: Breathe,
) {
  const { cells, width, height } =
    gif_sheet(gif.width, gif.height, moments.length, cell_edge_max, shrink)
  assert(cells.length === moments.length, 'every moment has its place')
  const sheet = { width, height, rgba: new Uint8Array(4 * width * height).fill(255) }
  gif_heads(gif.ms).forEach((line, at) => letters_write(sheet, line, gap_px, at * label_px + 4))

  for (const [index, { at_ms, pixels }] of moments.entries()) {
    const cell = cells[index]!
    letters_write(sheet, gif_label(index, at_ms), cell.x, cell.y - label_px + 2)
    const { width: across, height: down } = cell
    placed(sheet, shrunk(pixels, { width: across, height: down }), cell)
    await breathe()
  }

  pixels_plain(new Uint8ClampedArray(sheet.rgba.buffer))
  assert(crop_dimensions_valid(width, height), 'the sheet fits a message')
  return { width, height, png: await png_encode_apart(sheet, breathe) }
}

// The same GIF always gives the same picture, so a message sent again is the same message. Null
// for one that does not move, or cannot be read.
export async function gif_sheet_made(bytes: Uint8Array, time: Time): Promise<Sheet | null> {
  const gif = gif_read(bytes)

  if (gif === null || gif.frames.length < 2) return null

  const breathe = breather(time)
  const moments = await moments_drawn(gif, breathe)
  const frames: Uint8Array[] = []
  assert(moments.length <= frames_shown_max, 'a few moments are shown')

  for (const at of moments_seen(moments.length)) {
    frames.push(await png_encode_apart(moments[at]!.pixels, breathe))
  }

  let shrink = 1

  for (let attempt = 0; attempt < attempts_max; attempt++) {
    const { width, height, png } = await sheet_drawn(gif, moments, shrink, breathe)

    if (png.byteLength <= sheet_bytes_max) {
      const base64 = Buffer.from(png).toString('base64')
      assert(base64.length === base64_length(png.byteLength), 'the picture is whole')
      return { name: picture_name(base64), width, height, png: base64, frames }
    }

    shrink = picture_shrink(shrink, png.byteLength, sheet_bytes_max)
  }

  assert(frames.length > 0, 'it was read')
  return null
}

const place = (value: unknown, max: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= max

// The frames on a picture a page made, cut out of it again; null where it has none.
export function gif_frames_cut(png: Uint8Array, cells: unknown): Uint8Array[] | null {
  assert(png.byteLength > 0, 'a picture was read')
  if (!Array.isArray(cells) || cells.length < 1 || cells.length > gif_frames_seen_max) return null

  const sheet = png_decode(png)
  if (sheet === null) return null

  const frames: Uint8Array[] = []

  for (const one of cells as (Partial<Cell> | null)[]) {
    const { x, y, width, height } = one ?? {}
    if (!place(x, sheet.width) || !place(y, sheet.height)) return null
    if (!place(width, gif_frame_edge_max) || !place(height, gif_frame_edge_max)) return null
    if (width * height === 0) return null
    if (x + width > sheet.width || y + height > sheet.height) return null

    const rgba = new Uint8Array(4 * width * height)
    for (let row = 0; row < height; row++) {
      const from = 4 * ((y + row) * sheet.width + x)
      rgba.set(sheet.rgba.subarray(from, from + 4 * width), 4 * row * width)
    }
    frames.push(png_encode({ width, height, rgba }))
  }

  assert(frames.length === cells.length, 'every frame was cut')
  return frames
}

export class GifSheets {
  // By id on Giphy or by name, the newest last.
  private readonly kept = new Map<string, Promise<Sheet | null>>()

  hold(sheet: Sheet): void {
    assert(sheet.name === picture_name(sheet.png), 'a picture is named by its hash')
    this.keep(`held ${sheet.name}`, Promise.resolve(sheet))
    assert(this.kept.size <= kept_max, 'only the newest are kept')
  }

  async held(name: string): Promise<Sheet | null> {
    assert(name.length > 0, 'a picture has a name')
    const sheet = (await this.kept.get(`held ${name}`)) ?? null
    assert(sheet === null || sheet.name === name, 'a name gives its own picture')
    return sheet
  }

  // One at a time is made for each GIF. Who made it may have gone away in the middle: whoever
  // waited then makes it.
  async giphy(id: string, make: () => Promise<Sheet | null>): Promise<Sheet | null> {
    assert(id.length > 0, 'a GIF has its id')
    const key = `giphy ${id}`
    const before = await this.kept.get(key)
    if (before) return before

    const made = make()
    this.keep(key, made)
    let sheet: Sheet | null = null
    try {
      sheet = await made
    } finally {
      if (sheet === null && this.kept.get(key) === made) this.kept.delete(key)
    }
    assert(this.kept.size <= kept_max, 'only the newest are kept')
    return sheet
  }

  private keep(key: string, sheet: Promise<Sheet | null>): void {
    this.kept.delete(key)
    this.kept.set(key, sheet)
    for (const old of [...this.kept.keys()].slice(0, -kept_max)) this.kept.delete(old)
    assert(this.kept.has(key), 'the newest is kept')
    assert(this.kept.size <= kept_max, 'only the newest are kept')
  }
}

export const gif_sheets = new GifSheets()
