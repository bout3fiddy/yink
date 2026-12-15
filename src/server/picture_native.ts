// One short-lived child inside the copy worker. Neither a blocked child nor its failure
// blocks the board's thread. Unsupported jobs or an unavailable helper use the TS scaler.
import { spawnSync } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { crc32 } from 'node:zlib'
import { assert } from '../shared/assert'
import { picture_bytes_max, picture_pixels_max } from '../shared/board_picture'

type Copy = { readonly channels: 3 | 4; readonly data: Uint8Array }
export type Scale = (
  width: number,
  height: number,
  channels: 3 | 4,
  target: number,
  pixels: Uint8Array,
) => Copy | null

// Check every bit in YPG1. Buffer's ASCII decoder would mask the high bit.
const header_bytes = 13
export function picture_reply(reply: Buffer): Copy | null {
  if (reply.length <= header_bytes || reply.readUInt32BE(0) !== 0x59504731) return null

  const channels = reply[4]
  const bytes = reply.readUInt32BE(5)
  if (channels !== 3 && channels !== 4) return null
  if (bytes > picture_bytes_max || reply.length !== header_bytes + bytes) return null

  const data = reply.subarray(header_bytes)
  const checksum = crc32(data, crc32(reply.subarray(4, 5)))
  if (checksum !== reply.readUInt32BE(9)) return null

  assert(data.length === bytes, 'a copy contains its declared bytes')
  assert(bytes > 0, 'a copy has pixel data')
  return { channels, data }
}

// A warm 51k-pixel copy already beats the process launch. See native/png/bench.ts.
export const native_pixels_min = 256 * 1024

export function picture_native(binary: string, pixels_min = native_pixels_min): Scale {
  assert(isAbsolute(binary), 'only an installed helper can be launched')
  return (width, height, channels, target, pixels) => {
    assert(width * height <= picture_pixels_max, 'each side checks the input area')
    assert(target >= 1 && target < width, 'copies only shrink')

    if (width * height < pixels_min || pixels.length > picture_bytes_max) return null

    const args = [width, height, channels, target, pixels.length].map(String)
    let result
    try {
      result = spawnSync(binary, args, {
        input: pixels,
        stdio: ['pipe', 'pipe', 'ignore'],
        env: {},
        timeout: 5000,
        killSignal: 'SIGKILL',
        maxBuffer: header_bytes + picture_bytes_max,
      })
    } catch {
      return null
    }

    if (result.error || result.status !== 0 || !result.stdout) return null

    return picture_reply(result.stdout)
  }
}
