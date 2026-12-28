import { describe, expect, test } from 'bun:test'
import { gif_moments, gif_pictures, gif_read, gif_signed, pixels_shrunk } from './gif'
import { gif_made } from './gif_fixture'

const red = 1
const green = 2
const pixel = (pixels: Uint8ClampedArray, at: number) => [...pixels.subarray(4 * at, 4 * at + 4)]
const seen = (bytes: Uint8Array) => {
  const gif = gif_read(bytes)!
  return [...gif_pictures(gif, gif.frames.map((_, index) => index))]
}

describe('a GIF read', () => {
  test('gives each frame over the one before, and when it comes', () => {
    const bytes = gif_made(4, 2, [
      { ms: 200, fill: red },
      { ms: 300, fill: green, x: 1, y: 0, width: 2, height: 1 },
    ])
    const [first, second] = seen(bytes)
    expect(gif_read(bytes)!.ms).toBe(500)
    expect([first!.at_ms, second!.at_ms]).toEqual([0, 200])
    expect(pixel(first!.pixels!, 1)).toEqual([255, 0, 0, 255])
    expect(pixel(second!.pixels!, 0)).toEqual([255, 0, 0, 255])
    expect(pixel(second!.pixels!, 1)).toEqual([0, 255, 0, 255])
    expect(pixel(second!.pixels!, 5)).toEqual([255, 0, 0, 255])
  })

  test('puts a frame away as it asks', () => {
    const over = { ms: 100, fill: green, x: 0, y: 0, width: 1, height: 1 }
    const base = { ms: 100, fill: red }
    const after = { ms: 100, fill: green, x: 3, y: 1, width: 1, height: 1 }
    const cleared = seen(gif_made(4, 2, [base, { ...over, disposal: 2 }, after]))
    const restored = seen(gif_made(4, 2, [base, { ...over, disposal: 3 }, after]))
    expect(pixel(cleared[2]!.pixels!, 0)).toEqual([0, 0, 0, 0])
    expect(pixel(restored[2]!.pixels!, 0)).toEqual([255, 0, 0, 255])
  })

  test('a frame said to last no time stands a tenth of a second', () => {
    expect(gif_read(gif_made(1, 1, [{ ms: 0, fill: red }]))!.ms).toBe(100)
  })

  test('is null for what is not one, and stops where the file ends', () => {
    const bytes = gif_made(4, 2, [{ ms: 100, fill: red }, { ms: 100, fill: green }])
    expect(gif_signed(new Uint8Array(20))).toBe(false)
    expect(gif_read(new Uint8Array(20))).toBeNull()

    for (let end = 0; end < bytes.length; end++) {
      const cut = gif_read(bytes.subarray(0, end))
      if (cut) [...gif_pictures(cut, cut.frames.map((_, index) => index))]
    }

    // Any byte changed is still read, or refused, and never throws.
    for (let at = 6; at < bytes.length; at++) {
      const odd = bytes.slice()
      odd[at] = 255 - odd[at]!
      const gif = gif_read(odd)
      if (gif) [...gif_pictures(gif, gif.frames.map((_, index) => index))]
    }
  })
})

test('the moments chosen keep both ends and are even in time', () => {
  const gif = gif_read(gif_made(1, 1, Array.from({ length: 25 }, () => ({ ms: 40, fill: red }))))!
  expect(gif_moments(gif, 9)).toEqual([0, 3, 6, 9, 12, 15, 18, 21, 24])
  const slow = [1000, 20, 20, 20].map((ms) => ({ ms, fill: red }))
  expect(gif_moments(gif_read(gif_made(1, 1, slow))!, 3)).toEqual([0, 1, 3])
})

test('pixels made fewer are the mean of what they stand for, and clear ones count for none', () => {
  const row = [[200, 0, 0, 255], [100, 0, 0, 255], [9, 9, 9, 0], [0, 80, 0, 255]].flat()
  const pixels = new Uint8ClampedArray([...row, ...row])
  const small = pixels_shrunk(pixels, { width: 4, height: 2 }, { width: 2, height: 1 })
  expect([...small]).toEqual([150, 0, 0, 255, 0, 80, 0, 128])
  const same = { width: 4, height: 2 }
  expect(
    pixels_shrunk(new Uint8ClampedArray(32).fill(255), same, same).every((n) => n === 255),
  ).toBe(true)
})
