// The picture an agent is given of a GIF: one frame of it, drawn the same each time, and kept a
// while under its name.

import { expect, test } from 'bun:test'
import { crop_bytes_max } from '../shared/chat_crop'
import { gif_made } from '../shared/gif_fixture'
import { gif_sheet } from '../shared/gif_sheet'
import { picture_name } from '../shared/gifs'
import { time_real } from '../shared/time'
import { crop_decode } from './crop_images'
import { gif_sheet_made, GifSheets, type Sheet } from './gif_sheets'
import { png_decode, png_encode, png_encode_apart, type Pixels } from './png_scale'

const colours = [1, 2, 3]
const moving = new Uint8Array(gif_made(120, 80, colours.map((fill) => ({ ms: 400, fill }))))

const colour_at = ({ width, rgba }: Pixels, x: number, y: number) =>
  [...rgba.subarray(4 * (y * width + x), 4 * (y * width + x) + 3)]

test('a GIF is drawn as one frame under its heading, and always as the same picture', async () => {
  const sheet = (await gif_sheet_made(moving, time_real))!
  const again = (await gif_sheet_made(moving, time_real))!
  expect(again.png).toBe(sheet.png)
  expect(sheet.name).toBe(picture_name(sheet.png))
  const session = 'a'.repeat(16)
  const { width, height, png } = sheet
  // It goes the way of any picture a page sends.
  expect(crop_decode({ session, width, height, png }, session)).not.toBeNull()

  const pixels = png_decode(Buffer.from(png, 'base64'))!
  const { frame } = gif_sheet(120, 80)
  const corners = [[0, 0], [frame.width - 1, frame.height - 1]] as const
  for (const [x, y] of corners) {
    expect(colour_at(pixels, frame.x + x, frame.y + y)).toEqual([0, 0, 255])
  }
  // What it is stands over it, in dark on white.
  const dark = Array.from({ length: frame.y * width }, (_, at) => pixels.rgba[4 * at]!)
    .filter((value) => value < 60)
  expect(dark.length).toBeGreaterThan(300)
})

test('what does not move, or is no GIF, is not drawn', async () => {
  expect(await gif_sheet_made(new Uint8Array(gif_made(4, 4, [{ ms: 100, fill: 1 }])), time_real))
    .toBeNull()
  expect(await gif_sheet_made(new TextEncoder().encode('<script>'), time_real)).toBeNull()
})

test('a picture written between other work is the same picture', async () => {
  const rgba = crypto.getRandomValues(new Uint8Array(4 * 40 * 70))
  const pixels = { width: 40, height: 70, rgba }
  let breaths = 0
  const apart = await png_encode_apart(pixels, async () => void (breaths += 1))
  expect(png_decode(apart)).toEqual(png_decode(png_encode(pixels)))
  expect(breaths).toBe(5)
  expect(apart.byteLength).toBeLessThan(crop_bytes_max)
})

const sheet_named = (png: string): Sheet =>
  ({ name: picture_name(png), width: 1, height: 1, png })

test('a few are kept, the oldest let go first, each under its own name', async () => {
  const sheets = new GifSheets()
  const all = Array.from({ length: 20 }, (_, at) => sheet_named(`picture ${at}`))
  for (const one of all) sheets.hold(one)
  expect(await sheets.held(all[0]!.name)).toBeNull()
  expect(await sheets.held(all[19]!.name)).toBe(all[19]!)
})

test('one GIF is made once for all who wait, and again when it was not', async () => {
  const sheets = new GifSheets()
  const first = Promise.withResolvers<Sheet | null>()
  let made = 0
  const make = () => {
    made += 1
    return made === 1 ? first.promise : Promise.resolve(sheet_named('second'))
  }
  const chosen = sheets.giphy('cat1', make)
  const sent = sheets.giphy('cat1', make)
  // The device that chose it went away in the middle: the message still goes.
  first.resolve(null)
  expect(await chosen).toBeNull()
  expect(await sent).toMatchObject({ png: 'second' })
  expect(await sheets.giphy('cat1', make)).toMatchObject({ png: 'second' })
  expect(made).toBe(2)
})
