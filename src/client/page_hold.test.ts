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
