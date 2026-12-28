// A GIF, read frame by frame: a browser plays one, but not every browser says what is in it. Only
// what is needed to show its motion is read: its size, how long each frame stands, and the pixels
// of the few frames asked for. The file is not trusted: its size, its frames and the work of
// reading it are bounded, and one that ends early is what came before.

import { assert } from './assert'

export const gif_bytes_max = 16 * 1024 * 1024
export const gif_pixels_max = 4_000_000
export const gif_frames_max = 2_000

// All the pixels drawn on the way to its last frame: a second or two of work on a phone.
export const gif_work_max = 600_000_000

// Browsers show a frame said to last less than this for a tenth of a second.
const frame_ms_min = 20
const frame_ms_default = 100

// Codes are at most twelve bits long.
const codes_max = 4096

type Frame = {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly ms: number
  readonly disposal: number
  readonly clear: number | null
  readonly interlaced: boolean
  readonly colours: Uint8Array

  // Where its pixels start, at the byte that gives the size of the first code.
  readonly at: number
}

export type Gif = {
  readonly width: number
  readonly height: number
  readonly frames: readonly Frame[]
  readonly bytes: Uint8Array

  // From its first frame to its first again.
  readonly ms: number
}

// A frame reached: its pixels when it was asked for, or null on the way to one that was.
export type GifPicture = { readonly at_ms: number; readonly pixels: Uint8ClampedArray | null }

export function gif_signed(bytes: Uint8Array): boolean {
  if (bytes.length < 13) return false

  assert(bytes.length >= 13, 'the header is whole')
  const name = String.fromCharCode(...bytes.subarray(0, 6))
  return name === 'GIF87a' || name === 'GIF89a'
}

// A number of two bytes, the lower first.
const u16 = (bytes: Uint8Array, at: number) => bytes[at]! | (bytes[at + 1]! << 8)

// Past a run of blocks, each led by its length, to what follows the empty one; null when the file
// ends first.
function blocks_end(bytes: Uint8Array, from: number): number | null {
  assert(from > 0, 'blocks follow the header')
  let at = from

  while (at < bytes.length) {
    const size = bytes[at]!
    at += size + 1

    if (size === 0) return at
  }

  return null
}

// What the file holds, or null when it is not a GIF this reads.
export function gif_read(bytes: Uint8Array): Gif | null {
  if (bytes.length > gif_bytes_max || !gif_signed(bytes)) return null

  const width = u16(bytes, 6)
  const height = u16(bytes, 8)

  if (width < 1 || height < 1 || width * height > gif_pixels_max) return null

  const table = (flags: number, at: number) =>
    flags & 0x80 ? bytes.subarray(at, at + 3 * (2 << (flags & 7))) : null
  const shared = table(bytes[10]!, 13)
  const frames: Frame[] = []
  let at = 13 + (shared?.length ?? 0)
  let control = { ms: frame_ms_default, disposal: 0, clear: null as number | null }

  while (at < bytes.length && frames.length < gif_frames_max) {
    const kind = bytes[at]!

    if (kind === 0x21) {
      if (bytes[at + 1] === 0xf9 && at + 7 < bytes.length) {
        const flags = bytes[at + 3]!
        const ms = u16(bytes, at + 4) * 10
        control = {
          ms: ms < frame_ms_min ? frame_ms_default : ms,
          disposal: (flags >> 2) & 7,
          clear: flags & 1 ? bytes[at + 6]! : null,
        }
      }

      const end = blocks_end(bytes, at + 2)

      if (end === null) break

      at = end
      continue
    }

    if (kind !== 0x2c || at + 11 > bytes.length) break

    const flags = bytes[at + 9]!
    const own = table(flags, at + 10)
    const start = at + 10 + (own?.length ?? 0)
    const colours = own ?? shared
    const end = blocks_end(bytes, start + 1)

    if (end === null || colours === null) break

    frames.push({
      x: u16(bytes, at + 1),
      y: u16(bytes, at + 3),
      width: u16(bytes, at + 5),
      height: u16(bytes, at + 7),
      ...control,
      interlaced: (flags & 0x40) !== 0,
      colours,
      at: start,
    })
    control = { ms: frame_ms_default, disposal: 0, clear: null }
    at = end
  }

  if (frames.length === 0 || frames.length * width * height > gif_work_max) return null

  const ms = frames.reduce((total, frame) => total + frame.ms, 0)
  assert(ms >= frames.length * frame_ms_min, 'every frame stands for a while')
  assert(frames.length <= gif_frames_max, 'the frames read are bounded')
  return { width, height, frames, bytes, ms }
}

// Reads codes of any width out of a run of blocks, lowest bit first; null once they have ended.
function codes_from(bytes: Uint8Array, start: number): (width: number) => number | null {
  assert(start > 0 && start <= bytes.length, 'the blocks are in the file')
  let [bits, held, at, left] = [0, 0, start, 0]

  return (width) => {
    assert(width > 1 && width <= 12, 'a code is two to twelve bits')

    while (held < width) {
      if (left === 0) left = bytes[at++] ?? 0
      if (left === 0 || at >= bytes.length) return null

      bits |= bytes[at++]! << held
      held += 8
      left--
    }

    const code = bits & ((1 << width) - 1)
    bits >>>= width
    held -= width
    assert(held >= 0 && held < 8 + width, 'only what was read is given')
    return code
  }
}

// The frame's colour numbers, row by row as they are stored. What a damaged frame leaves out is 0.
function frame_codes({ bytes }: Gif, frame: Frame, size: number): Uint8Array {
  assert(size >= 0 && size <= gif_pixels_max, 'a frame is bounded')
  const out = new Uint8Array(size)
  const first = bytes[frame.at]!

  if (first < 1 || first > 11) return out

  const clear = 1 << first
  const prefix = new Uint16Array(codes_max)
  const suffix = new Uint8Array(codes_max)
  const stack = new Uint8Array(codes_max + 1)

  for (let code = 0; code < clear; code++) suffix[code] = code & 255

  const code_next = codes_from(bytes, frame.at + 1)
  let width = first + 1
  let [next, before, head, filled] = [clear + 2, -1, 0, 0]

  while (filled < size) {
    const code = code_next(width)

    // The last block, or the file, ended before the frame did.
    if (code === null) return out

    if (code === clear) {
      ;[width, next, before] = [first + 1, clear + 2, -1]
      continue
    }

    if (code === clear + 1 || code > next || (before === -1 && code >= clear)) return out

    // A code not yet known is the last one again, and its first colour after it.
    let depth = 0
    let walk = code

    if (code === next) {
      if (before === -1) return out

      stack[depth++] = head
      walk = before
    }

    while (walk >= clear) {
      stack[depth++] = suffix[walk]!
      walk = prefix[walk]!
    }

    assert(depth <= codes_max && walk < clear, 'a code leads back to one colour')
    head = suffix[walk]!
    stack[depth++] = head

    while (depth > 0 && filled < size) out[filled++] = stack[--depth]!

    if (before !== -1 && next < codes_max) {
      prefix[next] = before
      suffix[next] = head
      next++

      if (next === 1 << width && width < 12) width++
    }

    before = code
  }

  return out
}

// The rows of an interlaced frame come every eighth, then those between.
function row_of(row: number, height: number, interlaced: boolean): number {
  if (!interlaced) return row

  assert(row >= 0 && row < height, 'a row is within its frame')
  let left = row

  for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]] as const) {
    const rows = Math.max(0, Math.ceil((height - start) / step))

    if (left < rows) return start + left * step

    left -= rows
  }

  assert(false, 'every row of a frame has its place')
}

function frame_draw(gif: Gif, frame: Frame, onto: Uint8ClampedArray): void {
  assert(onto.length === 4 * gif.width * gif.height, 'a frame is drawn onto the whole GIF')
  const size = frame.width * frame.height

  if (size === 0 || size > gif_pixels_max) return

  const codes = frame_codes(gif, frame, size)
  assert(codes.length === size, 'every pixel of a frame has its code')

  for (let row = 0; row < frame.height; row++) {
    const y = frame.y + row_of(row, frame.height, frame.interlaced)

    if (y >= gif.height) continue

    for (let column = 0; column < frame.width; column++) {
      const x = frame.x + column
      const code = codes[row * frame.width + column]!

      if (x >= gif.width || code === frame.clear) continue

      const to = 4 * (y * gif.width + x)
      onto[to] = frame.colours[3 * code] ?? 0
      onto[to + 1] = frame.colours[3 * code + 1] ?? 0
      onto[to + 2] = frame.colours[3 * code + 2] ?? 0
      onto[to + 3] = 255
    }
  }
}

function frame_clear(gif: Gif, frame: Frame, onto: Uint8ClampedArray): void {
  assert(onto.length === 4 * gif.width * gif.height, 'a frame is cleared from the whole GIF')
  const right = Math.min(gif.width, frame.x + frame.width)
  const foot = Math.min(gif.height, frame.y + frame.height)

  for (let y = frame.y; y < foot && frame.x < right; y++) {
    onto.fill(0, 4 * (y * gif.width + frame.x), 4 * (y * gif.width + right))
  }
}

// Which frames tell its motion: the first, the last, and those between at even times, no frame
// twice.
export function gif_moments(gif: Gif, count_max: number): number[] {
  assert(count_max >= 2, 'a motion has a start and an end')
  const { frames } = gif
  assert(frames.length > 0, 'a GIF read has a frame')

  if (frames.length <= count_max) return frames.map((_, index) => index)

  assert(frames.length > count_max, 'there is something to leave out')
  const starts: number[] = []
  let ms = 0

  for (const frame of frames) {
    starts.push(ms)
    ms += frame.ms
  }

  const last = starts.at(-1)!
  const chosen = new Set<number>()

  for (let step = 0; step < count_max; step++) {
    const wanted = (last * step) / (count_max - 1)
    const after = starts.findIndex((start) => start >= wanted)
    assert(after >= 0, 'every moment is within the motion')
    const nearer = after > 0 && wanted - starts[after - 1]! < starts[after]! - wanted
    chosen.add(nearer ? after - 1 : after)
  }

  assert(chosen.has(0) && chosen.has(frames.length - 1), 'the ends are among them')
  return [...chosen].sort((a, b) => a - b)
}

// The chosen frames as they are seen, each drawn over what came before it. Every frame on the way
// is given too, without its pixels, so whoever asks can let the page breathe between them.
export function* gif_pictures(gif: Gif, chosen: readonly number[]): Generator<GifPicture> {
  const onto = new Uint8ClampedArray(4 * gif.width * gif.height)
  const wanted = new Set(chosen)
  const last = Math.max(...chosen)
  assert(chosen.length > 0 && last < gif.frames.length, 'the frames asked for are its own')
  let at_ms = 0

  for (let index = 0; index <= last; index++) {
    const frame = gif.frames[index]!
    const before = frame.disposal === 3 ? onto.slice() : null
    frame_draw(gif, frame, onto)

    yield { at_ms, pixels: wanted.has(index) ? onto.slice() : null }

    if (before !== null) onto.set(before)
    else if (frame.disposal === 2) frame_clear(gif, frame, onto)

    at_ms += frame.ms
  }

  assert(at_ms <= gif.ms, 'no moment is past the end')
}

type Size = { readonly width: number; readonly height: number }

// The pixels made fewer: each is the mean of those it stands for, what is clear counting for
// nothing.
export function pixels_shrunk(
  pixels: Uint8ClampedArray,
  from: Size,
  to: Size,
): Uint8ClampedArray<ArrayBuffer> {
  assert(pixels.length === 4 * from.width * from.height, 'the pixels are of that size')
  assert(to.width > 0 && to.width <= from.width, 'a picture is only made narrower')
  assert(to.height > 0 && to.height <= from.height, 'a picture is only made shorter')
  const out = new Uint8ClampedArray(4 * to.width * to.height)
  const edge = (at: number, count: number, of: number) => Math.floor((at * of) / count)

  for (let y = 0; y < to.height; y++) {
    const [top, foot] = [edge(y, to.height, from.height), edge(y + 1, to.height, from.height)]

    for (let x = 0; x < to.width; x++) {
      const [left, right] = [edge(x, to.width, from.width), edge(x + 1, to.width, from.width)]
      let [r, g, b, a] = [0, 0, 0, 0]

      for (let row = top; row < foot; row++) {
        for (let at = 4 * (row * from.width + left); at < 4 * (row * from.width + right); at += 4) {
          const alpha = pixels[at + 3]!
          r += pixels[at]! * alpha
          g += pixels[at + 1]! * alpha
          b += pixels[at + 2]! * alpha
          a += alpha
        }
      }

      const mean = a === 0 ? [0, 0, 0] : [r / a, g / a, b / a]
      out.set([...mean, a / ((foot - top) * (right - left))], 4 * (y * to.width + x))
    }
  }

  return out
}

// Fewer shades, which no agent misses, make a picture about a third shorter to send. Black and
// white stay themselves. What is clear is drawn over white.
export function pixels_plain(
  pixels: Uint8ClampedArray<ArrayBuffer>,
): Uint8ClampedArray<ArrayBuffer> {
  assert(pixels.length % 4 === 0, 'pixels are whole')
  for (let at = 0; at < pixels.length; at++) {
    if (at % 4 === 3) {
      pixels[at] = 255
      continue
    }

    const alpha = pixels[at - (at % 4) + 3]!
    const value = Math.round(255 + (pixels[at]! - 255) * (alpha / 255))
    pixels[at] = (value & 0xf8) | (value >> 5)
  }

  assert(pixels.length === 0 || pixels[3] === 255, 'nothing is clear')
  return pixels
}
