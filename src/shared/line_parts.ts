import { assert } from './assert'
import { head_bytes_max, piece_bytes_max } from './relay_frames'

export const part_bytes_max = 16 * 1024
export const sync_encoding_header = 'x-board-sync-encoding'
export const whole_bytes_max = 5 + Math.max(piece_bytes_max, head_bytes_max)

const last = 0
const more = 1

export const line_ping = new Uint8Array([2])
export const line_pong = new Uint8Array([3])
export const line_ping_ms = 10_000
export const line_silent_ms_max = 35_000

export function line_word(part: Uint8Array): 'ping' | 'pong' | null {
  assert(part instanceof Uint8Array, 'a message is bytes')
  if (part.length !== 1) return null
  assert(line_ping.length === 1 && line_pong.length === 1, 'a word is one byte')
  return part[0] === line_ping[0] ? 'ping' : part[0] === line_pong[0] ? 'pong' : null
}

export function parts_cut(whole: Uint8Array): Uint8Array[] {
  assert(whole.length > 0 && whole.length <= whole_bytes_max, 'a frame is within its bound')
  const step = part_bytes_max - 1
  const parts: Uint8Array[] = []

  for (let at = 0; at < whole.length; at += step) {
    const body = whole.subarray(at, at + step)
    const part = new Uint8Array(1 + body.length)
    part[0] = at + step < whole.length ? more : last
    part.set(body, 1)
    parts.push(part)
  }

  assert(parts.length >= 1 && parts.every((p) => p.length <= part_bytes_max), 'parts are small')
  return parts
}

export class PartsJoiner {
  private scratch?: Uint8Array
  private held = 0

  take(part: Uint8Array): Uint8Array | null | { refused: string } {
    assert(part instanceof Uint8Array, 'a part is bytes')
    assert(this.held <= whole_bytes_max, 'what is held is within a frame')

    if (part.length < 2 || part.length > part_bytes_max) return { refused: 'a part size' }
    if (part[0] !== last && part[0] !== more) return { refused: 'a part head' }
    const size = this.held + part.length - 1
    if (size > whole_bytes_max) return { refused: 'a frame too long' }

    if (this.held === 0 && part[0] === last) return part.slice(1)
    const scratch = this.scratch ??= new Uint8Array(whole_bytes_max)
    scratch.set(part.subarray(1), this.held)
    if (part[0] === more) {
      this.held = size
      return null
    }
    this.held = 0
    assert(size > 0 && size <= scratch.length, 'a frame joined is bounded')
    return scratch.slice(0, size)
  }
}
