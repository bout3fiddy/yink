// A small GIF made for a test: each frame one flat colour (1 red, 2 green, 3 blue), with codes
// never longer than they start, so that it needs no compressor.

import { assert } from './assert'

export type FrameMade = {
  readonly ms: number
  readonly fill: number
  readonly x?: number
  readonly y?: number
  readonly width?: number
  readonly height?: number
  readonly disposal?: number
}

const u16 = (value: number) => [value & 255, value >> 8]

function codes(fill: number, count: number): number[] {
  assert(fill < 4 && count > 0, 'a frame has a colour and pixels')
  const bytes: number[] = []
  let [bits, held] = [0, 0]
  const put = (code: number) => {
    bits |= code << held
    held += 3
    while (held >= 8) {
      bytes.push(bits & 255)
      bits >>= 8
      held -= 8
    }
  }

  // The table is cleared before its codes would grow past three bits.
  for (let at = 0; at < count; at++) {
    if (at % 2 === 0) put(4)
    put(fill)
  }

  assert(held < 8, 'whole bytes are put away')
  put(5)
  if (held > 0) bytes.push(bits & 255)
  return bytes
}

export function gif_made(width: number, height: number, frames: readonly FrameMade[]): Uint8Array {
  assert(width > 0 && height > 0 && frames.length > 0, 'a GIF has a size and a frame')
  const out = [...new TextEncoder().encode('GIF89a'), ...u16(width), ...u16(height), 0x81, 0, 0]
  out.push(255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255)

  for (const frame of frames) {
    const { x = 0, y = 0, width: wide = width, height: high = height, disposal = 1 } = frame
    out.push(0x21, 0xf9, 4, disposal << 2, ...u16(frame.ms / 10), 0, 0)
    out.push(0x2c, ...u16(x), ...u16(y), ...u16(wide), ...u16(high), 0, 2)
    const data = codes(frame.fill, wide * high)

    for (let at = 0; at < data.length; at += 255) {
      const block = data.slice(at, at + 255)
      out.push(block.length, ...block)
    }

    out.push(0)
  }

  assert(out.length > 25, 'a header, its colours and a frame are written')
  return new Uint8Array([...out, 0x3b])
}
