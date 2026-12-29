// The pictures that stand for GIFs, kept a while so that a message only names them
// (formal/GifSent.tla). One from Giphy is fetched and drawn here, and the device that chose it
// sends its id; one of the person's own comes once, as it is chosen. They are in memory alone:
// for one let go, or lost to a restart, the page sends the picture itself.

import { assert } from '../shared/assert'
import { base64_length, crop_bytes_max } from '../shared/chat_crop'
import { gif_moment, gif_pictures, gif_read, pixels_plain, pixels_shrunk } from '../shared/gif'
import { gif_heads, gif_sheet, head_x_px, label_px, type SheetLaid } from '../shared/gif_sheet'
import { picture_name } from '../shared/gifs'
import type { Time } from '../shared/time'
import { letters_write } from './gif_letters'
import { png_encode_apart, type Pixels } from './png_scale'

export type Sheet = {
  readonly name: string
  readonly width: number
  readonly height: number
  readonly png: string
}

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

// Puts the frame on the picture, over white where it is clear.
function placed(sheet: Pixels, pixels: Uint8ClampedArray, frame: SheetLaid['frame']): void {
  assert(pixels.length === 4 * frame.width * frame.height, 'every pixel is there')
  assert(frame.x + frame.width <= sheet.width, 'the frame is on the picture')
  assert(frame.y + frame.height <= sheet.height, 'the frame is on the picture')
  const stride = 4 * frame.width

  for (let row = 0; row < frame.height; row++) {
    const to = 4 * ((frame.y + row) * sheet.width + frame.x)
    sheet.rgba.set(pixels.subarray(row * stride, (row + 1) * stride), to)
  }
}

// The same GIF always gives the same picture, so a message sent again is the same message. Null
// for one that does not move, or cannot be read.
export async function gif_sheet_made(bytes: Uint8Array, time: Time): Promise<Sheet | null> {
  const gif = gif_read(bytes)

  if (gif === null || gif.frames.length < 2) return null

  const breathe = breather(time)
  const { width, height, frame } = gif_sheet(gif.width, gif.height)
  const sheet = { width, height, rgba: new Uint8Array(4 * width * height).fill(255) }
  gif_heads(gif.ms).forEach((line, at) => letters_write(sheet, line, head_x_px, at * label_px + 4))

  for (const { pixels } of gif_pictures(gif, [gif_moment(gif)])) {
    if (pixels !== null) placed(sheet, pixels_plain(pixels_shrunk(pixels, gif, frame)), frame)
    await breathe()
  }

  const png = await png_encode_apart(sheet, breathe)
  assert(png.byteLength <= crop_bytes_max, 'one small frame fits a message')
  const base64 = Buffer.from(png).toString('base64')
  assert(base64.length === base64_length(png.byteLength), 'the picture is whole')
  return { name: picture_name(base64), width, height, png: base64 }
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
