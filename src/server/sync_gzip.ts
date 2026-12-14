// A large sync message, gzipped for a page that asked (`src/shared/sync_gzip_bounds.ts`).
// Compressed at once, as the room sends it, so nothing the board says can pass it: about 6 ms
// for a board of 1.3 MB on an Apple silicon Mac, once per page that opens it.

import { gzipSync } from 'node:zlib'
import { assert } from '../shared/assert'
import { gzip_message_bytes_max } from '../shared/sync_gzip_bounds'

// The message as one gzip member, or null to send it as text: larger than a page will inflate.
export function sync_gzip(data: string): Uint8Array | null {
  assert(data.length > 0, 'the room sends no empty message')
  if (data.length > gzip_message_bytes_max) return null

  const bytes = Buffer.byteLength(data, 'utf8')
  assert(bytes >= data.length, 'text is at least a byte a character')

  if (bytes > gzip_message_bytes_max) return null

  const packed = gzipSync(Buffer.from(data, 'utf8'))
  assert(packed[0] === 0x1f && packed[1] === 0x8b, 'a gzip member begins with its magic')
  return packed.length < bytes ? packed : null
}
