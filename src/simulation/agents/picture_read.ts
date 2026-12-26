// What a picture shows on the whole, read out of a file as Yink writes them: eight bits a sample,
// row after row, in colours that may be seen through or not. Null for any other.

import { inflateSync } from 'node:zlib'
import { colour_mean, foretold, type Colour } from './picture'

export type Read = { readonly width: number; readonly height: number; readonly mean: Colour }

export function picture_read(file: Uint8Array): Read | null {
  const bytes = Buffer.from(file)
  if (bytes.length < 45 || bytes.toString('latin1', 1, 4) !== 'PNG') return null
  const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
  const channels = bytes[25] === 6 ? 4 : bytes[25] === 2 ? 3 : 0
  if (bytes[24] !== 8 || channels === 0 || bytes[28] !== 0) return null
  const drawn: Buffer[] = []
  for (let at = 8; at + 12 <= bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    if (bytes.toString('latin1', at + 4, at + 8) !== 'IDAT') continue
    drawn.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)))
  }
  const rows = inflateSync(Buffer.concat(drawn))
  const length = width * channels
  if (rows.length !== (length + 1) * height) return null
  let above = Buffer.alloc(length)
  const points: [Colour, number][] = []
  for (let y = 0; y < height; y += 1) {
    const from = y * (length + 1)
    const row = Buffer.from(rows.subarray(from + 1, from + 1 + length))
    for (let at = 0; at < length; at += 1) {
      row[at]! += foretold(rows[from]!, row[at - channels] ?? 0, above[at]!,
        above[at - channels] ?? 0)
    }
    for (let at = 0; at < length; at += channels) {
      const solid = channels === 4 ? row[at + 3]! : 255
      points.push([[row[at]!, row[at + 1]!, row[at + 2]!, solid], 1])
    }
    above = row
  }
  return { width, height, mean: colour_mean(points) }
}
