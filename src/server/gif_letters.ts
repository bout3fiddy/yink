// The few letters a picture of a GIF's frames is labelled with (shared/gif_sheet.ts), for a
// computer with no canvas to write on: Figtree at 14 px, semibold, four bits of ink a pixel, row
// by row.

import { assert } from '../shared/assert'
import type { Pixels } from './png_scale'

const letters = ' ,.0123456789:FGISadefilmnorstvy'
const widths = [
  3, 3, 3, 9, 6, 8, 8, 9, 8, 8, 8, 9, 8, 4, 8, 10,
  4, 9, 7, 8, 8, 5, 4, 3, 12, 8, 8, 5, 7, 5, 8, 8,
]
const height_px = 18
const ink = Buffer.from([
  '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',
].join(''), 'base64')
const [red, green, blue] = [0x1c, 0x1b, 0x18]

const starts = widths.reduce<number[]>((sum, width) => [...sum, sum.at(-1)! + width], [0])
assert(letters.length === widths.length, 'every letter has its width')
assert(ink.length === Math.ceil((starts.at(-1)! * height_px) / 2), 'every letter has its ink')

// Writes a line on white, its top left corner there. What does not fit is left out.
export function letters_write(onto: Pixels, line: string, x: number, y: number): void {
  assert([...line].every((letter) => letters.includes(letter)), 'only known letters are written')
  assert(x >= 0 && y >= 0 && y + height_px <= onto.height, 'a line is within the picture')
  let left = x

  for (const letter of line) {
    const at = letters.indexOf(letter)
    const width = widths[at]!
    if (left + width > onto.width) return

    for (let pixel = 0; pixel < width * height_px; pixel++) {
      const nibble = starts[at]! * height_px + pixel
      const dark = ((ink[nibble >> 1]! >> (nibble % 2 === 0 ? 4 : 0)) & 15) / 15
      const row = y + Math.floor(pixel / width)
      const to = 4 * (row * onto.width + left + (pixel % width))
      for (const [channel, value] of [red, green, blue].entries()) {
        onto.rgba[to + channel] = Math.round(255 + (value - 255) * dark)
      }
    }

    left += width
  }
}
