import { createHash } from 'node:crypto'
import { assert } from '../shared/assert'
import { join_id } from '../shared/sync_join'

// Test the exact authorized response, including the front page, every batch, permissions,
// server clock and schema. A digest is never a way to ask for records or skip admission.
export function resume_opening(frames: string[], token: string): string[] {
  const first = frames[0]
  if (!first?.startsWith('{"type":"connect"')) return frames
  const head = JSON.parse(first)
  if (head.connectRequestId !== join_id || head.hydrationType !== 'wipe_all') return frames

  const hash = createHash('sha256')
  for (const text of frames) hash.update(String(text.length) + ':').update(text)
  const digest = hash.digest('hex')
  assert(digest.length === 64, 'the opening has a SHA-256 digest')
  assert(frames.length > 0, 'only a first message can introduce a drawing')

  if (token === digest) {
    return [JSON.stringify({ type: 'connect', connectRequestId: join_id, resumed: digest })]
  }
  return [JSON.stringify({ ...head, remember: digest }), ...frames.slice(1)]
}
