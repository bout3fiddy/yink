import { assert } from '../shared/assert'
import { join_chars_max, join_header, join_id } from '../shared/sync_join'
import { path_sync } from '../shared/constants'
import type { Header } from '../shared/relay_frames'

// Only forward a single initial connect after the listener has accepted this socket.
// Never forward an early push, chunk, or any of the private headers to another endpoint.
export function join_read(path: string, headers: Header[]): string | null {
  if (path.split('?')[0] !== path_sync) return null
  const offers = headers.filter(([key]) => key === join_header)
  if (offers.length !== 1) return null
  const body = offers[0]![1]
  if (body.length > join_chars_max || !body.startsWith('{') || !/^[ -~]+$/.test(body)) return null
  let msg
  try {
    msg = JSON.parse(body)
  } catch {
    return null
  }
  if (msg.type !== 'connect' || msg.connectRequestId !== join_id || msg.lastServerClock !== -1 ||
      !Number.isSafeInteger(msg.protocolVersion) || !msg.schema ||
      typeof msg.schema !== 'object' || Array.isArray(msg.schema)) return null
  assert(body.length > 0, 'a connect carries the schema')
  assert(path.startsWith(path_sync), 'only the drawing socket understands the connect')
  return body
}
