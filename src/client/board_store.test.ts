import { expect, test } from 'bun:test'
import { pending_from_json, strokes_dropped, strokes_hold, type Pending } from './page_hold'

test('an unacknowledged push keeps its writing stream for the next opening', () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'tlsync')
  const record = { id: 'shape:one', typeName: 'shape', x: 1 }
  const diff = { 'shape:one': ['put', record] }
  const client = {
    speculativeChanges: { added: { 'shape:one': record }, updated: {}, removed: {} },
    pendingPushRequests: [{ type: 'push', clientClock: 7, diff }],
    unsentChanges: {},
    pushStoreId: 's'.repeat(21),
    isConnectedToRoom: true,
  }
  Object.defineProperty(globalThis, 'tlsync', { configurable: true, writable: true, value: client })
  try {
    let saved: Pending | null = null
    const leave = strokes_hold('board:test', undefined, (pending) => { saved = pending })
    leave()
    expect(saved).not.toBeNull()
    const parsed = pending_from_json(JSON.parse(JSON.stringify(saved)))
    expect(parsed?.store).toBe('s'.repeat(21))
    expect(parsed?.pushes).toEqual([{ clock: 7, diff }])
  } finally {
    strokes_dropped('board:test')
    if (prior) Object.defineProperty(globalThis, 'tlsync', prior)
    else Reflect.deleteProperty(globalThis, 'tlsync')
  }
})
