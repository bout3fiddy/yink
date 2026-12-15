// Node requires duplex for a streamed body. Use its own Request, stopping before any I/O.
import { deepStrictEqual, strictEqual } from 'node:assert'
import { relay_request } from '../../src/server/http_gate'
import { RelayCarrier } from '../../src/server/relay_carrier'
import { frame, frame_decode, frame_encode } from '../../src/shared/relay_frames'

export async function relay_upload(): Promise<void> {
  const before = globalThis.fetch
  const done = Promise.withResolvers<void>()
  const replies: unknown[] = []
  const listener = async (input: RequestInfo | URL, init?: RequestInit) => {
    try {
      const request = relay_request(new Request(input, init), 'https://board.test')
      strictEqual(request.headers.get('content-length'), '4')
      strictEqual(await request.text(), 'ink!')
      return new Response(null, { status: 204 })
    } catch (error) {
      done.reject(error)
      throw error
    }
  }
  const carrier = new RelayCarrier({
    local: 'http://127.0.0.1:8000',
    left: done.reject,
    send(bytes) {
      const reply = frame_decode(bytes)
      replies.push(reply)
      if ('refused' in reply) return done.reject(new Error(reply.refused))
      if (reply.type === frame.abort || reply.type === frame.end) done.resolve()
    },
  })
  try {
    globalThis.fetch = Object.assign(listener, { preconnect: before.preconnect })
    carrier.heard(frame_encode({
      type: frame.request, id: 1, method: 'POST', path: '/echo', headers: [['content-length', '4']],
    }))
    carrier.heard(frame_encode({ type: frame.body, id: 1, bytes: Buffer.from('ink!') }))
    carrier.heard(frame_encode({ type: frame.end, id: 1 }))
    await done.promise
  } finally {
    globalThis.fetch = before
    carrier.closed()
  }
  deepStrictEqual(replies, [
    { type: frame.credit, id: 1, pieces: 1 },
    { type: frame.response, id: 1, status: 204, headers: [] },
    { type: frame.end, id: 1 },
  ])
}
