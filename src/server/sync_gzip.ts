import { gzipSync } from 'node:zlib'
import { assert } from '../shared/assert'
import { gzip_message_bytes_max } from '../shared/sync_gzip_bounds'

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
