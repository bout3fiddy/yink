import { expect, test } from 'bun:test'
import { update_read } from './update_data'

// Both Home and the rail read the dot. Settings asks for a fresh answer.
for (const fresh of [false, true]) {
  test('leaving cancels ' + (fresh ? 'a fresh update' : 'the Settings dot'), async () => {
    const before = globalThis.fetch
    const leave = new AbortController()
    const seen: AbortSignal[] = []
    const read = async (_: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init!.signal!)
      return Response.json({ version: '1', latest: '2', refused: null, state: 'idle' })
    }
    globalThis.fetch = Object.assign(read, { preconnect: before.preconnect })
    try {
      const waiting = update_read(fresh, leave.signal)
      leave.abort()
      expect(seen).toHaveLength(1)
      expect(seen[0]!.aborted).toBe(true)
      expect(await waiting).toBeNull()
    } finally {
      globalThis.fetch = before
    }
  })
}
