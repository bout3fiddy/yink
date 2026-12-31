import { expect, test } from 'bun:test'
import { kept_prefix } from './kept'
import { strokes_dropped, strokes_write } from './page_hold'

function sockets(room: import('@tldraw/sync-core').TLSocketRoom<import('tldraw').TLRecord>) {
  let release = () => {}
  let started = false
  class Socket extends EventTarget {
    readyState = 0; onopen?: (event: Event) => void; onmessage?: (event: MessageEvent) => void
    constructor(readonly url: string) {
      super()
      started = true
      void (async () => {
        await new Promise<void>((done) => { release = done })
        this.readyState = 1
        const server = { readyState: 1, close() {}, send: (data: string) => {
          setTimeout(() => this.onmessage?.({ data } as MessageEvent), 0)
        } }
        room.handleSocketConnect({ sessionId: 'page', socket: server as never })
        this.onopen?.({} as Event)
      })()
    }
    send(data: string) { room.handleSocketMessage('page', data) }
    close() { room.handleSocketClose('page') }
  }
  return { Socket, release: () => release(), started: () => started }
}

test('a pending stroke survives another tab taking it before sync', async () => {
  const React = await import('react'), { createRoot } = await import('react-dom/client')
  const h = await import('happy-dom')
  const t = await import('tldraw'), { TLSocketRoom } = await import('@tldraw/sync-core')
  const { use_board_store } = await import('./board_store')
  const board = '0123456789abcdef', schema = t.createTLSchema()
  const page = t.PageRecordType.createId('board')
  const records = [t.DocumentRecordType.create({ id: t.TLDOCUMENT_ID }),
    t.PageRecordType.create({ id: page, name: 'Board', index: 'a1' as never })]
  const room = new TLSocketRoom({ schema, initialSnapshot: {
    clock: 1, documentClock: 1, schema: schema.serialize(), tombstones: {},
    documents: records.map((state) => ({ state, lastChangedClock: 1 })),
  } as never })
  const first = { id: t.PageRecordType.createId('first'), typeName: 'page' }
  const second = { id: t.PageRecordType.createId('second'), typeName: 'page' }
  const name = `strokes.${board}`
  const win = new h.Window({ url: 'http://192.168.1.9:8080/' })
  win.localStorage.setItem(kept_prefix + name, JSON.stringify({
    added: [first], updated: [], removed: [],
  }))
  const fake = sockets(room)
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT', 'WebSocket',
    'requestAnimationFrame', 'cancelAnimationFrame'] as const
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  Object.assign(globalThis, {
    window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true, WebSocket: fake.Socket,
    requestAnimationFrame: setTimeout, cancelAnimationFrame: clearTimeout,
  })
  let root: ReturnType<typeof createRoot> | null = null
  const tick = (ms: number) => React.act(async () => new Promise((done) => setTimeout(done, ms)))
  try {
    let state: { status: string } = { status: 'loading' }
    const Harness = () => { state = use_board_store('draw', board); return null }
    root = createRoot(win.document.createElement('div') as unknown as Element)
    await React.act(async () => root!.render(React.createElement(Harness)))
    await tick(0)
    expect(fake.started()).toBe(true)
    strokes_write(name, { added: [second], updated: [], removed: [] })
    fake.release()
    for (let i = 0; i < 80 && state.status !== 'synced-remote'; i++) await tick(5)
    expect(state.status).toBe('synced-remote')
    expect(win.localStorage.getItem(kept_prefix + name)).toContain(second.id)
  } finally {
    await React.act(async () => root?.unmount())
    strokes_dropped(board)
    win.localStorage.removeItem(kept_prefix + name)
    room.close()
    for (const [key, was] of [...prior].reverse())
      if (was) Object.defineProperty(globalThis, key, was)
      else Reflect.deleteProperty(globalThis, key)
  }
})

test('a kept row without an owner survives another tab saving', async () => {
  const page_hold = await import('./page_hold')
  const values = new Map<string, string>()
  const local = {
    get length() { return values.size },
    key: (at: number) => [...values.keys()][at] ?? null,
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
  }
  const session = 'legacy'
  const name = `strokes.${session}`
  const old = { id: 'shape:old', typeName: 'shape' }
  const own = { id: 'shape:own', typeName: 'shape' }
  local.setItem(kept_prefix + name, JSON.stringify({ added: [old], updated: [], removed: [] }))
  page_hold.strokes_write(
    name, { added: [own], updated: [], removed: [] }, () => local, 'ownerB',
  )
  const ids = (pending: import('./page_hold').Pending | null) =>
    (pending?.added ?? []).map((row) => row.id).sort()
  const text = local.getItem(kept_prefix + name)
  expect(ids(page_hold.pending_from_json(JSON.parse(text!)))).toEqual([old.id, own.id])
  expect(ids(page_hold.strokes_take(session, () => local))).toEqual([old.id, own.id])
})

test('a stroke kept only in memory returns after a visit that never syncs', async () => {
  const React = await import('react'), { createRoot } = await import('react-dom/client')
  const h = await import('happy-dom')
  const page_hold = await import('./page_hold')
  const { use_board_store } = await import('./board_store')
  const board = '0123456789abcdef'
  const name = `strokes.${board}`
  const late = { id: 'shape:late', typeName: 'shape', x: 1 }
  const client = {
    speculativeChanges: { added: { [late.id]: late }, updated: {}, removed: {} },
    pendingPushRequests: [], unsentChanges: {},
  }
  const win = new h.Window({ url: 'http://192.168.1.9:8080/' })
  Object.defineProperty(win, 'localStorage', {
    configurable: true,
    value: {
      getItem: () => null,
      setItem: () => {
        throw new Error('full')
      },
      removeItem: () => {
        throw new Error('full')
      },
    },
  })
  class Never extends EventTarget {
    readyState = 0
    onopen?: (event: Event) => void
    onmessage?: (event: MessageEvent) => void
    constructor(readonly url: string) {
      super()
    }
    send(): void {}
    close(): void {
      this.readyState = 3
    }
  }
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT', 'WebSocket',
    'requestAnimationFrame', 'cancelAnimationFrame', 'tlsync'] as const
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  Object.assign(globalThis, {
    window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true, WebSocket: Never,
    requestAnimationFrame: setTimeout, cancelAnimationFrame: clearTimeout, tlsync: client,
  })
  let root: ReturnType<typeof createRoot> | null = null
  const tick = (ms: number) => React.act(async () => new Promise((done) => setTimeout(done, ms)))
  try {
    const leave = page_hold.strokes_hold(board, undefined,
      (pending, owner) => page_hold.strokes_write(name, pending, undefined, owner))
    leave()
    expect(page_hold.strokes_held(board).map((row) => row.id)).toEqual([late.id])
    const Harness = () => {
      use_board_store('draw', board)
      return null
    }
    root = createRoot(win.document.createElement('div') as unknown as Element)
    await React.act(async () => root!.render(React.createElement(Harness)))
    await tick(4)
    expect(page_hold.strokes_held(board)).toEqual([])
    await React.act(async () => root!.unmount())
    root = null
    expect(page_hold.strokes_take(board)?.added.map((row) => row.id)).toEqual([late.id])
  } finally {
    await React.act(async () => root?.unmount())
    page_hold.strokes_dropped(board)
    for (const [key, was] of [...prior].reverse())
      if (was) Object.defineProperty(globalThis, key, was)
      else Reflect.deleteProperty(globalThis, key)
  }
})

test('the latest unanswered edit to each record survives tab order', async () => {
  const hold = await import('./page_hold')
  type Pending = import('./page_hold').Pending
  const values = new Map<string, string>()
  const store = () => ({
    get length() { return values.size },
    key: (at: number) => [...values.keys()][at] ?? null,
    getItem: (at: string) => values.get(at) ?? null,
    setItem: (at: string, value: string) => void values.set(at, value),
    removeItem: (at: string) => void values.delete(at),
  })
  const board = '0123456789abcdef', name = `strokes.${board}`
  const shape = (x: number) => ({ id: 'shape:one', typeName: 'shape', x })
  const moves = (x: number): Pending => ({
    added: [], updated: [[shape(x - 1), shape(x)]], removed: [], store: 's'.repeat(21),
  })
  const client = {
    speculativeChanges: {} as { added?: unknown; updated?: unknown; removed?: unknown },
    pendingPushRequests: [] as unknown[], pushStoreId: 's'.repeat(21),
  }
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'tlsync')
  Object.defineProperty(globalThis, 'tlsync', { configurable: true, writable: true, value: client })
  const x = () => (client.speculativeChanges.updated as Record<string, Pending['updated'][number]>)
    ['shape:one']?.[1].x
  const ids = (part: 'added' | 'removed') =>
    Object.keys(client.speculativeChanges[part] as Record<string, unknown>)
  const apply = () => expect(hold.strokes_restore(hold.strokes_take(board, store)!)).toBe(true)
  let release = () => {}
  try {
    hold.strokes_write(name, moves(1), store)
    hold.strokes_write(name, moves(2), store)
    apply()
    expect(x()).toBe(2)
    hold.strokes_write(name, moves(3), store, 'tabA')
    hold.strokes_write(name, moves(4), store, 'tabB')
    apply()
    expect(x()).toBe(4)
    hold.strokes_dismiss(
      name,
      hold.pending_from_json(JSON.parse(values.get('yink.kept.' + name)!)),
      store,
    )
    expect(hold.strokes_take(board, store)).toBeNull()
    hold.strokes_write(name, { ...moves(0), updated: [], removed: [shape(0)] }, store, 'gone')
    hold.strokes_write(name, { ...moves(0), updated: [], added: [shape(0)] }, store, 'back')
    apply()
    expect([ids('added'), ids('removed')]).toEqual([['shape:one'], []])
    client.speculativeChanges = { added: { 'shape:one': shape(1) } }
    release = hold.strokes_hold(board, undefined, (p, o) => hold.strokes_write(name, p, store, o))
    release()
    hold.strokes_write(name, { ...moves(0), updated: [], removed: [shape(0)] }, store, 'next')
    apply()
    expect([ids('added'), ids('removed')]).toEqual([[], ['shape:one']])
  } finally {
    release()
    hold.strokes_dropped(board)
    if (prior) Object.defineProperty(globalThis, 'tlsync', prior)
    else Reflect.deleteProperty(globalThis, 'tlsync')
  }
})

test('a repeated edit after a restored edit settles keeps its newer time', async () => {
  const hold = await import('./page_hold')
  const values = new Map<string, string>()
  const store = () => ({
    get length() { return values.size },
    key: (at: number) => [...values.keys()][at] ?? null,
    getItem: (at: string) => values.get(at) ?? null,
    setItem: (at: string, value: string) => void values.set(at, value),
    removeItem: (at: string) => void values.delete(at),
  })
  const board = '0123456789abcdef', id = 'shape:one', stream = 's'.repeat(21)
  const shape = (x: number) => ({ id, typeName: 'shape', x })
  const client = () => ({
    speculativeChanges: { added: {}, updated: {}, removed: {} } as {
      added: Record<string, unknown>; updated: Record<string, unknown>
      removed: Record<string, unknown>
    },
    pendingPushRequests: [] as unknown[], pushStoreId: stream,
  })
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'tlsync')
  const first = client(), second = client()
  const use = (c: ReturnType<typeof client>) =>
    Object.defineProperty(globalThis, 'tlsync', { configurable: true, writable: true, value: c })
  let tick_first = () => {}
  let leave_first = () => {}
  let leave_second = () => {}
  try {
    use(first)
    expect(hold.strokes_restore({
      added: [], updated: [[shape(1), shape(2)]], removed: [],
      store: stream, times: { [id]: Date.now() - 1_000 },
    })).toBe(true)
    leave_first = hold.strokes_hold(board, (run) => {
      tick_first = run
      return () => {}
    }, (p, o) => hold.strokes_write(`strokes.${board}`, p, store, o))
    tick_first()
    first.speculativeChanges.updated = {}
    tick_first()
    use(second)
    leave_second = hold.strokes_hold(board, undefined,
      (p, o) => hold.strokes_write(`strokes.${board}`, p, store, o))
    second.speculativeChanges.updated = { [id]: [shape(2), shape(1)] }
    leave_second()
    use(first)
    tick_first()
    first.speculativeChanges.updated = { [id]: [shape(1), shape(2)] }
    leave_first()
    hold.strokes_dropped(board)
    const taken = hold.strokes_take(board, store)
    expect(taken?.updated.map((pair) => pair[1].x)).toEqual([2])
  } finally {
    leave_first()
    leave_second()
    hold.strokes_dropped(board)
    if (prior) Object.defineProperty(globalThis, 'tlsync', prior)
    else Reflect.deleteProperty(globalThis, 'tlsync')
  }
})
