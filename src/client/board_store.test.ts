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

function socket_class(
  room: import('@tldraw/sync-core').TLSocketRoom<import('tldraw').TLRecord>,
  opening: (data: string, kept?: string) => string[] | null,
) {
  return class FakeSocket extends EventTarget {
    readyState = 0; onopen?: (event: Event) => void; onmessage?: (event: MessageEvent) => void
    constructor(readonly url: string) {
      super()
      setTimeout(() => {
        this.readyState = 1
        const server = { readyState: 1, close() {}, send: (data: string) => {
          const url = new URL(this.url)
          const frames = url.searchParams.get('parts') === '1'
            ? opening(data, url.searchParams.get('front') ?? undefined) ?? [data] : [data]
          for (const frame of frames) setTimeout(() =>
            this.onmessage?.({ data: frame } as MessageEvent), 0)
        } }
        room.handleSocketConnect({ sessionId: 'test', socket: server as never })
        this.onopen?.({} as Event)
      }, 0)
    }
    send(data: string) { room.handleSocketMessage('test', data) }
    close() {}
  }
}
test('an offline edit on a page left for another is not lost on reload', async () => {
  const React = await import('react'), { createRoot } = await import('react-dom/client')
  const h = await import('happy-dom'), parts = await import('../server/opening_parts')
  const t = await import('tldraw'), { TLSocketRoom } = await import('@tldraw/sync-core')
  const board = '0123456789abcdef', schema = t.createTLSchema(), prior = globalThis.WebSocket
  const P = t.PageRecordType, k = P.createId('k'), o = P.createId('o')
  const tg = t.createShapeId('t')
  const shape = (id: string, parent: string, index: string) => ({
    id, typeName: 'shape', type: 'group', x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1,
    index, parentId: parent, meta: {}, props: {} })
  const from = shape(tg, o, 'a2'), to = { ...from, x: 77 }
  const records = [
    t.DocumentRecordType.create({ id: t.TLDOCUMENT_ID }),
    P.create({ id: k, name: 'K', index: 'a2' as never }),
    P.create({ id: o, name: 'O', index: 'a1' as never }),
    shape(t.createShapeId('o1'), o, 'a1'), from, shape(t.createShapeId('o3'), o, 'a3'),
  ]
  const snapshot = {
    clock: 1, documentClock: 1, schema: schema.serialize(), tombstones: {},
    documents: records.map((state) => ({ state, lastChangedClock: 1 })),
  }
  const room = new TLSocketRoom({ schema, initialSnapshot: snapshot as never })
  const win = new h.Window({ url: 'http://192.168.1.9:8080/' })
  Object.assign(globalThis, {
    window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: setTimeout, cancelAnimationFrame: clearTimeout,
    WebSocket: socket_class(room, parts.opening_parts),
  })
  win.localStorage.setItem('yink.kept.strokes.' + board, JSON.stringify({
    added: [], updated: [[from, to]], removed: [], store: 's'.repeat(21),
  }))
  let store: import('tldraw').TLStore | null = null
  try {
    const b = await import('./board_store')
    let state: { status: string; store?: import('tldraw').TLStore } = { status: 'loading' }
    const Harness = () => { state = b.use_board_store('draw', board); return null }
    const root = createRoot(win.document.createElement('div') as unknown as Element)
    await React.act(async () => root.render(React.createElement(Harness)))
    for (let i = 0; i < 50 && store === null; i++) {
      await React.act(async () => new Promise<void>((done) => setTimeout(done, 5)))
      if (state.status === 'synced-remote') store = state.store ?? null
    }
    await React.act(async () => root.unmount())
  } finally {
    Object.assign(globalThis, { WebSocket: prior })
    const gone = ['window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame']
    for (const key of gone) Reflect.deleteProperty(globalThis, key)
    Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
    room.close()
  }
  expect(store).not.toBeNull()
  expect((room.getRecord(tg) as { x?: number } | undefined)?.x).toBe(77)
  expect((store!.get(tg) as { x?: number } | undefined)?.x).toBe(77)
})

test('two tabs on one board keep both unanswered strokes', async () => {
  const page_hold = await import('./page_hold')
  const kept = await import('./kept')
  const values = new Map<string, string>()
  const local = {
    get length() { return values.size },
    key: (at: number) => [...values.keys()][at] ?? null,
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => { values.set(name, value) },
    removeItem: (name: string) => { values.delete(name) },
  }
  const session = 'board:shared'
  const name = `strokes.${session}`
  const shape = (id: string) => ({ id: `shape:${id}`, typeName: 'shape', x: 1 })
  const save = (pending: import('./page_hold').Pending | null) =>
    kept.kept_write(name, pending === null ? '' : JSON.stringify(pending), () => local)
  const open = (id: string, stream: string) => {
    const record = shape(id)
    const client = {
      speculativeChanges: { added: { [record.id]: record }, updated: {}, removed: {} },
      pendingPushRequests: [],
      unsentChanges: {},
      pushStoreId: stream,
      isConnectedToRoom: false,
    }
    Object.defineProperty(globalThis, 'tlsync',
      { configurable: true, writable: true, value: client })
    return page_hold.strokes_hold(session, undefined, save)

  }
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'tlsync')
  try {
    const first = open('first', 'a'.repeat(21))
    const second = open('second', 'b'.repeat(21))
    first()
    second()
    const pending = kept.kept_read(
      name, (text) => page_hold.pending_from_json(kept.kept_json(text)), () => local,
    )
    expect(pending?.added.map((record) => record.id).sort()).toEqual([
      'shape:first',
      'shape:second',
    ])
  } finally {
    page_hold.strokes_dropped(session)
    if (prior) Object.defineProperty(globalThis, 'tlsync', prior)
    else Reflect.deleteProperty(globalThis, 'tlsync')
  }
})

test('a board connection retries after its clock moves backwards', async () => {
  const React = await import('react')
  const { createRoot } = await import('react-dom/client')
  const h = await import('happy-dom')
  const board = '0123456789abcdef'
  const win = new h.Window({ url: `http://192.168.1.9:8080/s/${board}` })
  const created: Socket[] = []
  class Socket {
    readyState = 0
    onopen: ((event: unknown) => void) | null = null
    onmessage: ((event: unknown) => void) | null = null
    onclose: ((event: { code: number; reason: string }) => void) | null = null
    onerror: ((event: unknown) => void) | null = null
    constructor(readonly url: string) { created.push(this) }
    send(): void {}
    close(): void { this.readyState = 3 }
  }
  const realNow = Date.now
  const keys = [
    'window', 'document', 'IS_REACT_ACT_ENVIRONMENT', 'WebSocket',
    'requestAnimationFrame', 'cancelAnimationFrame',
  ] as const
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  let wall = realNow()
  Object.assign(globalThis, {
    window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true,
    WebSocket: Socket as unknown as typeof WebSocket,
    requestAnimationFrame: (run: (at: number) => void) => setTimeout(() => run(0), 0),
    cancelAnimationFrame: clearTimeout,
  })
  Date.now = () => wall
  let root: ReturnType<typeof createRoot> | null = null
  const turn = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve()
  }
  try {
    const { use_board_store } = await import('./board_store')
    const Harness = () => {
      use_board_store('draw', board)
      return null
    }
    const el = win.document.createElement('div') as unknown as Element
    root = createRoot(el)
    await React.act(async () => root!.render(React.createElement(Harness)))
    await turn()
    for (let i = 0; i < 20 && created.length === 0; i++) {
      await new Promise<void>((done) => setTimeout(done, 2))
      await turn()
    }
    expect(created).toHaveLength(1)
    wall = realNow() - 24 * 60 * 60 * 1000
    created[0]!.readyState = 3
    created[0]!.onclose?.({ code: 1006, reason: '' })
    await turn()
    expect(created).toHaveLength(2)
  } finally {
    Date.now = realNow
    try {
      if (root !== null) await React.act(async () => root!.unmount())
    } catch {}
    for (const [key, was] of [...prior].reverse()) {
      if (was) Object.defineProperty(globalThis, key, was)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}, 15_000)

test('a board still sends and shows after the clock is put back', async () => {
  const React = await import('react'), { createRoot } = await import('react-dom/client')
  const h = await import('happy-dom'), parts = await import('../server/opening_parts')
  const t = await import('tldraw'), { TLSocketRoom } = await import('@tldraw/sync-core')
  const { use_board_store } = await import('./board_store')
  const board = '0123456789abcdef', schema = t.createTLSchema(), P = t.PageRecordType
  const page = P.createId('board'), remote = P.createId('remote'), local = P.createId('local')
  const snapshot = {
    clock: 1, documentClock: 1, schema: schema.serialize(), tombstones: {},
    documents: [t.DocumentRecordType.create({ id: t.TLDOCUMENT_ID }),
      P.create({ id: page, name: 'Board', index: 'a1' as never }),
      P.create({ id: remote, name: 'Remote', index: 'a2' as never }),
      P.create({ id: local, name: 'Local', index: 'a3' as never }),
    ].map((state) => ({ state, lastChangedClock: 1 })),
  }
  const room = new TLSocketRoom({ schema, initialSnapshot: snapshot as never })
  const win = new h.Window({ url: 'http://192.168.1.9:8080/' })
  const realNow = Date.now, frames = new Map<number, FrameRequestCallback>()
  let wall = realNow(), next = 1
  Date.now = () => wall
  const advance = async (turns: number) => {
    for (let i = 0; i < turns; i++) {
      await new Promise<void>((done) => setTimeout(done, 1))
      wall += 40; const run = [...frames.values()]; frames.clear()
      await React.act(async () => run.forEach((frame) => frame(wall)))
    }
  }
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT', 'WebSocket',
    'requestAnimationFrame', 'cancelAnimationFrame', '__FORCE_RAF_IN_TESTS__', 'tlsync'] as const
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  Object.assign(globalThis, {
    window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true,
    WebSocket: socket_class(room, parts.opening_parts),
    requestAnimationFrame: (run: FrameRequestCallback) => (frames.set(next, run), next++),
    cancelAnimationFrame: (id: number) => void frames.delete(id), __FORCE_RAF_IN_TESTS__: true,
  })
  let state: { status: string; store?: import('tldraw').TLStore } = { status: 'loading' }
  const Harness = () => { state = use_board_store('draw', board); return null }
  const root = createRoot(win.document.createElement('div') as unknown as Element)
  let store: import('tldraw').TLStore | null = null
  try {
    await React.act(async () => root.render(React.createElement(Harness)))
    for (let i = 0; i < 100 && store === null; i++) {
      await advance(1); if (state.status === 'synced-remote') store = state.store ?? null
    }
    expect(store).not.toBeNull()
    await room.updateStore((s) => s.put({ ...(s.get(remote) as object), name: '11' } as never))
    await advance(26)
    store!.put([{ ...(store!.get(local) as object), name: '22' } as never])
    store!._flushHistory()
    await advance(26)
    const shown = () => [
      (store!.get(remote) as { name?: string }).name,
      (room.getRecord(local) as { name?: string }).name,
    ]
    expect(shown()).toEqual(['11', '22'])
    wall -= 60 * 60 * 1000
    await room.updateStore((s) => s.put({ ...(s.get(remote) as object), name: '33' } as never))
    await advance(26)
    store!.put([{ ...(store!.get(local) as object), name: '44' } as never])
    store!._flushHistory()
    await advance(26)
    expect(shown()).toEqual(['33', '44'])
  } finally {
    Date.now = realNow
    try { await React.act(async () => root.unmount()) } catch {}
    room.close()
    restore_keys(prior)
  }
}, 15_000)

function restore_keys(prior: readonly (readonly [string, PropertyDescriptor | undefined])[]) {
  for (const [key, was] of [...prior].reverse())
    if (was) Object.defineProperty(globalThis, key, was)
    else Reflect.deleteProperty(globalThis, key)
}

test('a connection with unanswered pings is made again', async () => {
  const { reconnect_watch } = await import('./reconnect_watch')
  const listeners = new Set<(event: { status: 'online' | 'offline' }) => void>()
  let status: 'online' | 'offline' = 'online', restarts = 0
  const socket: import('./reconnect_watch').Watched = {
    get connectionStatus() { return status },
    onStatusChange(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    onReceiveMessage: () => () => {},
    sendMessage: () => {},
    restart() {
      restarts++
      status = 'offline'
      for (const listener of listeners) listener({ status })
    },
  }
  const stop = reconnect_watch(socket, () => true, () => () => {}, () => () => {})
  for (let i = 0; i < 4; i++) socket.sendMessage({ type: 'ping' })
  expect(restarts).toBe(1)
  stop()
})

test('a settled edit is no longer kept for the next visit', async () => {
  const page_hold = await import('./page_hold')
  const kept = await import('./kept')
  const values = new Map<string, string>()
  const local = {
    get length() { return values.size },
    key: (at: number) => [...values.keys()][at] ?? null,
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => { values.set(name, value) },
    removeItem: (name: string) => { values.delete(name) },
  }
  const session = 'board:settled'
  const name = `strokes.${session}`
  const record = { id: 'shape:settled', typeName: 'shape', x: 42 }
  const listeners: (() => void)[] = []
  const client = {
    speculativeChanges: { added: { [record.id]: record }, updated: {}, removed: {} },
    pendingPushRequests: [] as unknown[],
    unsentChanges: {},
    pushStoreId: 's'.repeat(21),
    isConnectedToRoom: false,
    socket: {
      onReceiveMessage: (run: () => void) => {
        listeners.push(run)
        return () => {}
      },
    },
  }
  const win = new EventTarget()
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'tlsync')
  const prior_window = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'tlsync', { configurable: true, writable: true, value: client })
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: win })
  const save = (pending: import('./page_hold').Pending | null, owner: string) =>
    page_hold.strokes_write(name, pending, () => local, owner)
  let leave: (() => void) | null = null
  try {
    leave = page_hold.strokes_hold(session, undefined, save)
    win.dispatchEvent(new Event('pagehide'))
    const stored = () => kept.kept_read(
      name, (text) => page_hold.pending_from_json(kept.kept_json(text)), () => local,
    )
    expect(stored()?.added.map((one) => one.id)).toEqual([record.id])
    client.speculativeChanges = { added: {}, updated: {}, removed: {} }
    for (const run of listeners) run()
    expect(stored()).toBeNull()
    win.dispatchEvent(new Event('pagehide'))
    expect(stored()).toBeNull()
    leave()
    leave = null
    expect(page_hold.strokes_take(session, () => local)).toBeNull()
  } finally {
    if (leave !== null) leave()
    page_hold.strokes_dropped(session)
    if (prior) Object.defineProperty(globalThis, 'tlsync', prior)
    else Reflect.deleteProperty(globalThis, 'tlsync')
    if (prior_window) Object.defineProperty(globalThis, 'window', prior_window)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

// The order take_saved, neighbour write, served, close follows board_store.ts: the kept text a
// neighbour rewrote meanwhile must not carry the taken strokes into the next opening.
test('strokes one tab took and served are not kept for the next opening', async () => {
  const board = '0123456789abcdef'
  const stored = new Map<string, string>()
  const store = () => ({
    get length() { return stored.size },
    key: (at: number) => [...stored.keys()][at] ?? null,
    getItem: (name: string) => stored.get(name) ?? null,
    setItem: (name: string, value: string) => { stored.set(name, value) },
    removeItem: (name: string) => { stored.delete(name) },
  })
  const page_hold = await import('./page_hold')
  expect(typeof (page_hold as { strokes_dismiss?: unknown }).strokes_dismiss).toBe('function')
  const name = `strokes.${board}`
  const shape = (x: number) => ({ id: 'shape:s', typeName: 'shape', x })
  const page = { id: 'page:q', typeName: 'page', name: 'Q' }
  page_hold.strokes_write(name, {
    added: [], updated: [[shape(0), shape(1)]], removed: [], store: 'a'.repeat(21),
  }, store)
  const taken = page_hold.strokes_take_kept(board, store)
  page_hold.strokes_write(name, {
    added: [page], updated: [], removed: [], store: 'b'.repeat(21),
  }, store)
  page_hold.strokes_dismiss(name, taken.pending, store)
  page_hold.strokes_write(name, null, store)
  const left = page_hold.pending_from_json(JSON.parse(stored.get(`yink.kept.${name}`) ?? 'null'))
  expect(left?.updated).toEqual([])
  expect(left?.added.map((row) => row.id)).toEqual(['page:q'])
  stored.clear()
  page_hold.strokes_write(name, {
    added: [{ id: 'shape:kept', typeName: 'shape', x: 0 }], updated: [], removed: [],
    store: 'c'.repeat(21),
  }, store)
  const made = page_hold.strokes_take_kept(board, store)
  page_hold.strokes_write(name, {
    added: [{ id: 'page:r', typeName: 'page', name: 'R' }], updated: [], removed: [],
    store: 'd'.repeat(21),
  }, store)
  page_hold.strokes_dismiss(name, made.pending, store)
  page_hold.strokes_write(name, null, store)
  const now = page_hold.pending_from_json(JSON.parse(stored.get(`yink.kept.${name}`) ?? 'null'))
  expect(now?.added.map((row) => row.id)).toEqual(['page:r'])
  stored.clear()
  page_hold.strokes_write(name, {
    added: [{ id: 'shape:made', typeName: 'shape', x: 0 }], updated: [], removed: [],
    store: 'e'.repeat(21),
  }, store, 'ownerA')
  const served = page_hold.strokes_take_kept(board, store)
  page_hold.strokes_write(name, {
    added: [{ id: 'page:t', typeName: 'page', name: 'T' }], updated: [], removed: [],
    store: 'f'.repeat(21),
  }, store, 'ownerB')
  page_hold.strokes_dismiss(name, served.pending, store)
  page_hold.strokes_write(name, null, store, 'ownerA')
  const opened = page_hold.pending_from_json(
    JSON.parse(stored.get(`yink.kept.${name}`) ?? 'null'))
  expect(opened?.added.map((row) => row.id)).toEqual(['page:t'])
  page_hold.strokes_write(name, null, store, 'ownerB')
  const finish = stored.get(`yink.kept.${name}`) ?? ''
  expect(finish === '' ? null : page_hold.pending_from_json(JSON.parse(finish))).toBeNull()
  page_hold.strokes_dropped(board)
})

test('a change waiting for its frame is drawn again at the next visit', async () => {
  const React = await import('react'), { createRoot } = await import('react-dom/client')
  const h = await import('happy-dom'), parts = await import('../server/opening_parts')
  const t = await import('tldraw'), { TLSocketRoom } = await import('@tldraw/sync-core')
  const { use_board_store } = await import('./board_store')
  const board = '0123456789abcdef', schema = t.createTLSchema(), P = t.PageRecordType
  const board_page = P.createId('board'), sid = P.createId('moved')
  const before = P.create({ id: sid, name: 'Before', index: 'a2' as never })
  const room = new TLSocketRoom({ schema, initialSnapshot: {
    clock: 1, documentClock: 1, schema: schema.serialize(), tombstones: {},
    documents: [t.DocumentRecordType.create({ id: t.TLDOCUMENT_ID }),
      P.create({ id: board_page, name: 'Board', index: 'a1' as never }), before,
    ].map((state) => ({ state, lastChangedClock: 1 })),
  } as never })
  const win = new h.Window({ url: 'http://192.168.1.9:8080/' })
  const frames = new Map<number, FrameRequestCallback>()
  let next = 1
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT', 'WebSocket',
    'requestAnimationFrame', 'cancelAnimationFrame', '__FORCE_RAF_IN_TESTS__', 'tlsync'] as const
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  Object.assign(globalThis, {
    window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true,
    WebSocket: socket_class(room, parts.opening_parts),
    requestAnimationFrame: (run: FrameRequestCallback) => (frames.set(next, run), next++),
    cancelAnimationFrame: (id: number) => void frames.delete(id), __FORCE_RAF_IN_TESTS__: true,
  })
  Object.defineProperty(globalThis, 'tlsync', {
    configurable: true, get: () => (win as unknown as { tlsync?: unknown }).tlsync,
    set: (value: unknown) => { (win as unknown as { tlsync?: unknown }).tlsync = value },
  })
  const advance = async (turns: number) => {
    for (let i = 0; i < turns; i++) {
      await new Promise<void>((done) => setTimeout(done, 1))
      const run = [...frames.values()]; frames.clear()
      await React.act(async () => run.forEach((frame) => frame(0)))
    }
  }
  const mount = async () => {
    let state: { status: string; store?: import('tldraw').TLStore } = { status: 'loading' }
    const Harness = () => { state = use_board_store('draw', board); return null }
    const root = createRoot(win.document.createElement('div') as unknown as Element)
    await React.act(async () => root.render(React.createElement(Harness)))
    for (let i = 0; i < 100 && state.status !== 'synced-remote'; i++) await advance(1)
    expect(state.status).toBe('synced-remote')
    return { root, state }
  }
  const roots: ReturnType<typeof createRoot>[] = []
  try {
    const first = await mount(); roots.push(first.root)
    await advance(5)
    first.state.store!.put([{ ...before, name: 'After' } as never])
    await React.act(async () => first.root.unmount())
    const second = await mount(); roots.push(second.root)
    const shown = (second.state.store!.get(sid) as { name?: string } | undefined)?.name ?? null
    expect(shown).toBe('After')
  } finally {
    for (const root of roots) {
      try { await React.act(async () => root.unmount()) } catch {}
    }
    room.close()
    restore_keys(prior)
  }
}, 15_000)
