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

test('a stroke drawn just before the page hides is kept', async () => {
  const { createTLSchema, createTLStore, PageRecordType } = await import('tldraw')
  const keys = [
    'window', 'tlsync', '__FORCE_RAF_IN_TESTS__',
    'requestAnimationFrame', 'cancelAnimationFrame',
  ]
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  const store = createTLStore({ schema: createTLSchema() })
  const record = PageRecordType.create({
    id: PageRecordType.createId('hidden'), name: 'Hidden', index: 'a1' as never,
  })
  const client = {
    speculativeChanges: {
      added: {} as Record<string, unknown>,
      updated: {} as Record<string, [unknown, unknown]>,
      removed: {} as Record<string, unknown>,
    },
    pendingPushRequests: [] as unknown[],
    unsentChanges: {},
    store,
    pushStoreId: 's'.repeat(21),
    isConnectedToRoom: false,
  }
  store.listen(({ changes }) => {
    client.speculativeChanges.added = { ...client.speculativeChanges.added, ...changes.added }
    client.speculativeChanges.updated = { ...client.speculativeChanges.updated, ...changes.updated }
    client.speculativeChanges.removed = { ...client.speculativeChanges.removed, ...changes.removed }
  }, { source: 'user', scope: 'document' })
  const define = (key: string, value: unknown) =>
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  define('window', globalThis)
  define('__FORCE_RAF_IN_TESTS__', true)
  define('requestAnimationFrame', () => 1)
  define('cancelAnimationFrame', () => {})
  define('tlsync', client)
  let saved: Pending | null = null
  let leave: (() => void) | null = null
  try {
    leave = strokes_hold(
      'board:hidden', (run) => store.listen(run), (pending) => { saved = pending },
    )
    store.put([record])
    window.dispatchEvent(new Event('pagehide'))
    expect(pending_from_json(saved)?.added.map((r) => r.id) ?? []).toContain(record.id)
  } finally {
    if (leave !== null) leave()
    store.dispose()
    for (const [key, was] of [...prior].reverse()) {
      if (was) Object.defineProperty(globalThis, key, was)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
