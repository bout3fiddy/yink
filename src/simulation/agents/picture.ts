// Pictures, whole and right. Those a page draws are as small as a file of one can be. Those that
// are files are as programs of all makes write them: in all colours or in few, grey, to be seen
// through, and with their rows told in any of the ways the form allows (PNG, ISO 15948).

import { deflateSync } from 'node:zlib'
import { assert } from '../../shared/assert'
import { pick } from '../outside/chance'
import type { Prng } from '../prng'

// Red, green, blue, and how little it lets through: each up to 255.
export type Colour = readonly [number, number, number, number]
// By its colour type: how many samples a point has, and how many bits each may have.
const samples: Readonly<Record<number, { channels: number; depths: readonly number[] }>> = {
  0: { channels: 1, depths: [1, 2, 4, 8, 16] }, 2: { channels: 3, depths: [8, 16] },
  3: { channels: 1, depths: [1, 2, 4, 8] }, 4: { channels: 2, depths: [8, 16] },
  6: { channels: 4, depths: [8, 16] },
}
// Where each part of a picture told in seven parts begins, and how far apart its points are.
const parts_seven = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4],
  [1, 0, 2, 2], [0, 1, 1, 2]] as const
const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'latin1')
  out.set(data, 8)
  out.writeUInt32BE(Bun.hash.crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

function head(width: number, height: number, depth: number, type: number, seven: boolean): Buffer {
  const data = Buffer.alloc(13)
  data.writeUInt32BE(width, 0)
  data.writeUInt32BE(height, 4)
  data.set([depth, type, 0, 0, seven ? 1 : 0], 8)
  return chunk('IHDR', data)
}

// What a picture shows on the whole: its colours, each weighed by how little it lets through, and
// how little that is.
const shown = new WeakMap<Uint8Array, Colour>()
export const picture_shows = (bytes: Uint8Array): Colour | null => shown.get(bytes) ?? null

export function colour_mean(colours: Iterable<readonly [Colour, number]>): Colour {
  const sums: [number, number, number, number] = [0, 0, 0, 0]
  let count = 0
  for (const [[red, green, blue, solid], times] of colours) {
    sums[0] += red * solid / 255 * times
    sums[1] += green * solid / 255 * times
    sums[2] += blue * solid / 255 * times
    sums[3] += solid * times
    count += times
  }
  assert(count > 0, 'a picture has points')
  return [sums[0] / count, sums[1] / count, sums[2] / count, sums[3] / count]
}

// Of one colour, but for its first point.
export const png = (prng: Prng, width: number, height: number): Uint8Array =>
  png_of(width, height, [prng.below(256), prng.below(256), prng.below(256)])

// A file that somebody has.
export const png_file = (prng: Prng, width: number, height: number): Uint8Array =>
  prng.chance(0.4) ? png(prng, width, height) : png_any(prng, width, height)

export function png_of(width: number, height: number, first: readonly number[]): Uint8Array {
  const rows = Buffer.alloc((width * 3 + 1) * height, 0)
  rows.set(first, 1)
  return Buffer.concat([signature, head(width, height, 8, 2, false),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', new Uint8Array())])
}

type Inks = {
  readonly type: number
  readonly depth: number
  // The samples of each of its colours, and what they show.
  readonly samples: readonly (readonly number[])[]
  readonly colours: readonly Colour[]
  readonly chunks: readonly Buffer[]
}

function inks_some(prng: Prng): Inks {
  const type = pick(prng, [0, 2, 3, 4, 6])
  const { channels, depths } = samples[type]!
  const depth = pick(prng, depths)
  const most = 2 ** depth - 1
  const count = Math.min(prng.between(1, 9), most + 1)
  if (type === 3) return palette_some(prng, depth, count)
  const all = Array.from({ length: count }, () =>
    Array.from({ length: channels }, () => prng.chance(0.3) ? most : prng.below(most + 1)))
  const level = (sample: number) => sample * 255 / most
  // One without a sample for it can name one of its colours as clear.
  const clear = channels % 2 === 1 && prng.chance(0.4) ? pick(prng, all) : null
  const colours = all.map((one): Colour => {
    const [red, green, blue] = channels > 2 ? one : [one[0]!, one[0]!, one[0]!]
    const solid = channels % 2 === 0 ? level(one.at(-1)!)
      : clear !== null && one.every((sample, at) => sample === clear[at]) ? 0 : 255
    return [level(red!), level(green!), level(blue!), solid]
  })
  const named = clear?.flatMap((sample) => [sample >> 8, sample & 255])
  return { type, depth, samples: all, colours,
    chunks: named === undefined ? [] : [chunk('tRNS', Buffer.from(named))] }
}

// A list of colours, of which each point names one. Some of the first may be seen through.
function palette_some(prng: Prng, depth: number, count: number): Inks {
  const colours = Array.from({ length: count }, (): [number, number, number, number] =>
    [prng.below(256), prng.below(256), prng.below(256), 255])
  const clear = prng.chance(0.5) ? colours.slice(0, prng.between(1, count)) : []
  for (const one of clear) one[3] = prng.below(256)
  const list = chunk('PLTE', Buffer.from(colours.flatMap((one) => one.slice(0, 3))))
  return { type: 3, depth, samples: colours.map((_, at) => [at]), colours,
    chunks: clear.length === 0 ? [list]
      : [list, chunk('tRNS', Buffer.from(clear.map((one) => one[3])))] }
}

// A row of points as bytes, each sample in as many bits as it has.
function row_packed(points: readonly (readonly number[])[], depth: number): Buffer {
  const channels = points[0]!.length
  const row = Buffer.alloc(Math.ceil(points.length * channels * depth / 8))
  points.forEach((one, x) => one.forEach((sample, channel) => {
    const at = x * channels + channel
    if (depth === 16) row.writeUInt16BE(sample, at * 2)
    else row[at * depth >> 3]! |= sample << (8 - depth - (at * depth & 7))
  }))
  return row
}

// What is foretold of a byte by the one to its left, the one above, and the one left of that.
export function foretold(way: number, left: number, above: number, corner: number): number {
  if (way < 4) return [0, left, above, (left + above) >> 1][way]!
  const guess = left + above - corner
  const far = (from: number) => Math.abs(guess - from)
  if (far(left) <= far(above) && far(left) <= far(corner)) return left
  return far(above) <= far(corner) ? above : corner
}

function png_any(prng: Prng, width: number, height: number): Uint8Array {
  const { type, depth, samples: inks, colours, chunks } = inks_some(prng)
  const seven = prng.chance(0.3)
  const edge = prng.between(1, 40)
  const ink = (x: number, y: number) => (Math.floor(x / edge) + Math.floor(y / edge)) % inks.length
  const back = Math.max(1, inks[0]!.length * depth / 8)
  const told: Buffer[] = []
  const times = inks.map(() => 0)
  for (const [x0, y0, dx, dy] of seven ? parts_seven : [[0, 0, 1, 1]] as const) {
    if (x0 >= width) continue
    let above: Buffer | null = null
    for (let y = y0; y < height; y += dy) {
      const points: (readonly number[])[] = []
      for (let x = x0; x < width; x += dx) {
        const one = ink(x, y)
        times[one]! += 1
        points.push(inks[one]!)
      }
      const row = row_packed(points, depth)
      const over: Buffer = above ?? Buffer.alloc(row.length)
      const way = prng.below(5)
      told.push(Buffer.from([way]), row.map((byte, at) =>
        byte - foretold(way, row[at - back] ?? 0, over[at]!, over[at - back] ?? 0)) as Buffer)
      above = row
    }
  }
  const drawn = deflateSync(Buffer.concat(told))
  // In one piece, or in several.
  const cut = prng.chance(0.4) ? prng.between(1, drawn.length - 1) : drawn.length
  const pieces = [drawn.subarray(0, cut), drawn.subarray(cut)].filter((one) => one.length > 0)
  const about = [chunk('sRGB', Buffer.from([0])), chunk('gAMA', Buffer.from([0, 0, 0xb1, 0x8f])),
    chunk('tEXt', Buffer.from('Software\0Pictures'))].filter(() => prng.chance(0.3))
  const bytes = Buffer.concat([signature, head(width, height, depth, type, seven), ...about,
    ...chunks, ...pieces.map((one) => chunk('IDAT', one)), chunk('IEND', new Uint8Array())])
  shown.set(bytes, colour_mean(colours.map((one, at) => [one, times[at]!] as const)))
  return bytes
}
