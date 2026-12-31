import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { device_cookie, frame, frame_decode, frame_encode } from '../shared/relay_frames'
import { Door } from './worker'

const origin = 'https://example.tldraw-sync.com'
const token = 'a'.repeat(64)
const devices = [createHash('sha256').update(token).digest('hex')]

async function wake(sockets: WebSocket[], tags: (ws: WebSocket) => string[] = () => ['mac']) {
  const values = new Map<string, unknown>([['origin', origin], ['keys', { devices, codes: [] }]])
  let ready: Promise<unknown> | undefined
  const ctx = {
    storage: {
      get: async (key: string) => values.get(key),
      put: async (key: string, value: unknown) => void values.set(key, value),
    },
    blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
    setWebSocketAutoResponse() {},
    acceptWebSocket() {},
    getWebSockets: (tag?: string) => sockets.filter((ws) => !tag || tags(ws).includes(tag)),
    getTags: tags,
  } as unknown as DurableObjectState
  const old = globalThis.WebSocketRequestResponsePair
  globalThis.WebSocketRequestResponsePair = class {
    constructor(readonly request: string, readonly response: string) {}
  }
  try {
    const door = new Door(ctx, {} as ConstructorParameters<typeof Door>[1])
    await ready
    return { door, values }
  } finally {
    globalThis.WebSocketRequestResponsePair = old
  }
}

function page(door: Door) {
  const headers = { 'x-relay-origin': origin, cookie: device_cookie + '=' + token }
  return door.fetch(new Request(origin + '/draw', { headers }))
}

test('a closing Mac cannot break a paired visit or keep a disconnected Mac online', async () => {
  const app_old = { id: 'b'.repeat(64), generation: null }
  const stale = {
    readyState: WebSocket.CLOSING,
    deserializeAttachment: () => ({ app: app_old, epoch: 0 }),
    serializeAttachment() {},
    close() {},
    send() { throw new TypeError("Can't call WebSocket send() after close().") },
  } as unknown as WebSocket
  const sent: number[] = []
  const current = {
    readyState: WebSocket.OPEN,
    deserializeAttachment: stale.deserializeAttachment,
    serializeAttachment() {},
    close() {},
    send(bytes: Uint8Array) {
      const f = frame_decode(bytes)
      if ('refused' in f) throw Error(f.refused)
      sent.push(f.type)
      if (f.type !== frame.request) return
      const answer = frame_encode({ type: frame.response, id: f.id, status: 403, headers: [] })
      void door.webSocketMessage(current, answer.buffer as ArrayBuffer)
    },
  } as unknown as WebSocket
  const { door } = await wake([stale, current])
  await door.webSocketClose(stale, 1006, '')
  expect(await (await page(door)).text()).toContain('Pair this device')
  expect(sent).toEqual([frame.request, frame.end, frame.abort])
  Object.assign(current, { readyState: WebSocket.CLOSED })
  await door.webSocketClose(current, 1006, '')
  expect((await page(door)).status).toBe(503)
  expect((await page((await wake([stale])).door)).status).toBe(503)
})

test('a visitor that left while the handshake server slept is told to the Mac', async () => {
  const sent: number[] = []
  const mac = {
    readyState: WebSocket.OPEN,
    deserializeAttachment: () => ({ app: { id: 'b'.repeat(64), generation: null }, epoch: 0 }),
    serializeAttachment() {},
    close() {},
    send: (bytes: Uint8Array) => void sent.push((frame_decode(bytes) as { type: number }).type),
  } as unknown as WebSocket
  const visitor = { readyState: WebSocket.CLOSED, deserializeAttachment: () => ({ id: 1 }) }
  const left = visitor as unknown as WebSocket
  const { door } = await wake([mac, left], (ws) => ws === mac ? ['mac'] : ['v:1'])
  await door.webSocketClose(left, 1006, '')
  expect(sent).toEqual([frame.ws_close])
})

test('a Mac reconnecting under yink.app updates the stored Durable Object origin', async () => {
  const { door, values } = await wake([])
  const migrated = 'https://example.yink.app'
  const old_pair = (globalThis as { WebSocketPair?: unknown }).WebSocketPair
  ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
    0 = {}
    1 = {}
  }
  try {
    const response = await door.fetch(
      new Request('https://handshake.internal/mac', {
        headers: { upgrade: 'websocket', 'x-relay-origin': migrated },
      }),
    )
    expect(response.status).toBe(101)
    expect(values.get('origin')).toBe(migrated)
  } finally {
    ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = old_pair
  }
})

function stub_socket(attachment: unknown, readyState: number = WebSocket.OPEN) {
  const closed: { code: number; reason: string }[] = []
  const sent: Uint8Array[] = []
  let kept = attachment
  const ws = {
    readyState,
    closed,
    sent,
    deserializeAttachment: () => kept,
    serializeAttachment(value: unknown) {
      kept = value
    },
    close(code: number, reason = '') {
      ws.readyState = WebSocket.CLOSED
      closed.push({ code, reason })
    },
    send(bytes: Uint8Array) {
      sent.push(bytes)
    },
  }
  return ws
}

test('a woken Door closes a Mac socket with an old attachment and keeps no stream', async () => {
  const old_app = { id: 'b'.repeat(64), generation: null }
  for (const legacy of [old_app, { ...old_app, direct: true }, null]) {
    const mac = stub_socket(legacy)
    const open_visitor = stub_socket({ id: 1 })
    const gone_visitor = stub_socket({ id: 2 }, WebSocket.CLOSED)
    const sockets = [mac, open_visitor, gone_visitor] as unknown as WebSocket[]
    const tags = (ws: WebSocket) =>
      ws === (mac as unknown as WebSocket)
        ? ['mac']
        : ws === (open_visitor as unknown as WebSocket)
          ? ['v:1']
          : ['v:2']
    const { door } = await wake(sockets, tags)

    expect(mac.closed).toEqual([{ code: 1012, reason: 'Handshake server updated.' }])
    expect(open_visitor.closed).toEqual([{ code: 1012, reason: 'The computer went away.' }])
    expect(mac.sent).toEqual([])
    expect((await page(door)).status).toBe(503)

    const late = frame_encode({ type: frame.response, id: 65_537, status: 200, headers: [] })
    await door.webSocketMessage(mac as unknown as WebSocket, late.buffer as ArrayBuffer)
    await door.webSocketClose(gone_visitor as unknown as WebSocket, 1006, '')
    expect(mac.sent).toEqual([])
  }
})

test('a Mac reconnecting after an old-attachment close starts clean at epoch 0', async () => {
  const old_app = { id: 'b'.repeat(64), generation: null }
  const old_mac = stub_socket(old_app)
  const sockets: WebSocket[] = [old_mac as unknown as WebSocket]
  const tags = (ws: WebSocket) => (sockets.includes(ws) ? ['mac'] : [])
  const values = new Map<string, unknown>([['origin', origin]])
  let ready: Promise<unknown> | undefined
  const ctx = {
    storage: {
      get: async (key: string) => values.get(key),
      put: async (key: string, value: unknown) => void values.set(key, value),
    },
    blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
    setWebSocketAutoResponse() {},
    acceptWebSocket(ws: WebSocket) {
      sockets.push(ws)
    },
    getWebSockets: (tag?: string) => sockets.filter((ws) => !tag || tags(ws).includes(tag)),
    getTags: tags,
  } as unknown as DurableObjectState
  const fresh = stub_socket(null)
  const old_req_pair = globalThis.WebSocketRequestResponsePair
  const old_ws_pair = (globalThis as { WebSocketPair?: unknown }).WebSocketPair
  globalThis.WebSocketRequestResponsePair = class {
    constructor(readonly request: string, readonly response: string) {}
  }
  ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
    0 = stub_socket(null)
    1 = fresh
  }
  try {
    const door = new Door(ctx, {} as ConstructorParameters<typeof Door>[1])
    await ready
    expect(old_mac.closed).toEqual([{ code: 1012, reason: 'Handshake server updated.' }])

    const up = await door.fetch(
      new Request('https://handshake.internal/mac', {
        headers: { upgrade: 'websocket', 'x-relay-origin': origin },
      }),
    )
    expect(up.status).toBe(101)
    expect(fresh.deserializeAttachment()).toEqual({ app: null, epoch: 0 })

    const named = frame_encode({ type: frame.app, id: 0, app: old_app.id, generation: null })
    const keys = frame_encode({ type: frame.keys, id: 0, devices, codes: [] })
    await door.webSocketClose(old_mac as unknown as WebSocket, 1012, 'Handshake server updated.')
    await door.webSocketMessage(fresh as unknown as WebSocket, named.buffer as ArrayBuffer)
    await door.webSocketMessage(fresh as unknown as WebSocket, keys.buffer as ArrayBuffer)
    expect(fresh.closed).toEqual([])
    expect(fresh.deserializeAttachment()).toEqual({ app: old_app, epoch: 0 })

    const visit = page(door)
    const req = frame_decode(fresh.sent[0]!)
    expect('refused' in req).toBe(false)
    if (!('refused' in req)) expect(req.id).toBe(1)
    const reply = frame_encode({ type: frame.response, id: 1, status: 403, headers: [] })
    await door.webSocketMessage(fresh as unknown as WebSocket, reply.buffer as ArrayBuffer)
    expect((await visit).status).toBe(403)
  } finally {
    globalThis.WebSocketRequestResponsePair = old_req_pair
    ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = old_ws_pair
  }
})

test('a woken Door deletes a legacy device roster and keeps origin and direct', async () => {
  const values = new Map<string, unknown>([
    ['origin', origin],
    ['direct', true],
    ['keys', { devices: [token], codes: [] }],
    ['keys_recovered', { devices: ['c'.repeat(64)], codes: [] }],
  ])
  let ready: Promise<unknown> | undefined
  const ctx = {
    storage: {
      get: async (key: string) => values.get(key),
      put: async (key: string, value: unknown) => void values.set(key, value),
      delete: async (key: string) => void values.delete(key),
    },
    blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
    setWebSocketAutoResponse() {},
    getWebSockets: () => [],
    getTags: () => [],
  } as unknown as DurableObjectState
  const old_pair = globalThis.WebSocketRequestResponsePair
  globalThis.WebSocketRequestResponsePair = class {
    constructor(readonly request: string, readonly response: string) {}
  }
  try {
    const door = new Door(ctx, {} as ConstructorParameters<typeof Door>[1])
    await ready
    expect(door).toBeDefined()
    expect(values.get('keys')).toBeUndefined()
    expect(values.get('keys_recovered')).toBeUndefined()
    expect(values.get('origin')).toBe(origin)
    expect(values.get('direct')).toBe(true)
  } finally {
    globalThis.WebSocketRequestResponsePair = old_pair
  }
})

function direct_door(values: Map<string, unknown>, fail: { once: boolean }) {
  let ready: Promise<unknown> | undefined
  const sockets: WebSocket[] = []
  const tags = new WeakMap<WebSocket, string>()
  const ctx = {
    storage: {
      get: async (key: string) => values.get(key),
      put: async (key: string, value: unknown) => {
        if (key === 'direct' && fail.once) {
          fail.once = false
          throw new Error('storage write failed')
        }
        values.set(key, value)
      },
    },
    blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
    setWebSocketAutoResponse() {},
    acceptWebSocket(ws: WebSocket, names?: string[]) {
      tags.set(ws, names?.[0] ?? '')
      sockets.push(ws)
    },
    getWebSockets: (tag?: string) => sockets.filter((ws) => !tag || tags.get(ws) === tag),
    getTags: (ws: WebSocket) => [tags.get(ws) ?? ''],
  } as unknown as DurableObjectState
  const door = new Door(ctx, {} as ConstructorParameters<typeof Door>[1])
  return {
    door,
    ready,
    mac: async () => {
      await door.fetch(
        new Request('https://handshake.internal/mac', {
          headers: { upgrade: 'websocket', 'x-relay-origin': origin },
        }),
      )
      return sockets.filter((ws) => tags.get(ws) === 'mac').at(-1)!
    },
  }
}

test('a failed direct write is retried so a woken Door refuses board traffic', async () => {
  const old_pair = globalThis.WebSocketRequestResponsePair
  const old_ws = (globalThis as { WebSocketPair?: unknown }).WebSocketPair
  globalThis.WebSocketRequestResponsePair = class {
    constructor(readonly request: string, readonly response: string) {}
  }
  ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
    0 = stub_socket(null)
    1 = stub_socket(null)
  }
  try {
    const values = new Map<string, unknown>([['origin', origin]])
    const fail = { once: true }
    const direct = frame_encode({
      type: frame.app, id: 0, app: 'b'.repeat(64), generation: null, direct: true,
    })
    const first = direct_door(values, fail)
    await first.ready
    const a = await first.mac()
    await first.door
      .webSocketMessage(a, direct.slice().buffer as ArrayBuffer)
      .catch(() => undefined)
    const b = await first.mac()
    await first.door.webSocketMessage(b, direct.slice().buffer as ArrayBuffer)
    fail.once = false
    const second = direct_door(values, fail)
    await second.ready
    const mac = (await second.mac()) as unknown as ReturnType<typeof stub_socket>
    const visit = second.door.fetch(
      new Request(`${origin}/api/status?session=0123456789abcdef`, {
        headers: { 'x-relay-origin': origin },
      }),
    )
    expect(mac.sent.length).toBe(0)
    expect((await visit).status).toBe(404)
  } finally {
    globalThis.WebSocketRequestResponsePair = old_pair
    ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = old_ws
  }
})

test('a stale closed visitor socket cannot close a newer stream reusing its id', async () => {
  const mac = stub_socket({ app: null, epoch: 0 })
  const old_visitor = stub_socket({ id: 1 }, WebSocket.CLOSING)
  const new_visitor = stub_socket({ id: 1 })
  const sockets = [mac, old_visitor, new_visitor] as unknown as WebSocket[]
  const tags = (ws: WebSocket) => (ws === (mac as unknown as WebSocket) ? ['mac'] : ['v:1'])
  const { door } = await wake(sockets, tags)

  await door.webSocketClose(old_visitor as unknown as WebSocket, 1006, '')

  expect(new_visitor.closed).toEqual([])
  expect(mac.sent).toEqual([])
})

test('a Mac reconnecting under another origin fails requests in flight', async () => {
  const mac = stub_socket({ app: null, epoch: 0 })
  const { door } = await wake([mac as unknown as WebSocket])
  const migrated = 'https://example.yink.app'
  const old_pair = (globalThis as { WebSocketPair?: unknown }).WebSocketPair
  ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
    0 = stub_socket(null)
    1 = stub_socket(null)
  }
  try {
    const visit = door.fetch(
      new Request(`${origin}/api/status?session=0123456789abcdef`, {
        headers: { 'x-relay-origin': origin },
      }),
    )
    expect(mac.sent.length).toBe(2)
    const response = await door.fetch(
      new Request('https://handshake.internal/mac', {
        headers: { upgrade: 'websocket', 'x-relay-origin': migrated },
      }),
    )
    expect(response.status).toBe(101)
    const answered: Response[] = []
    void visit.then((value) => {
      answered.push(value)
    })
    await Bun.sleep(0)
    expect(answered[0]?.status).toBe(503)
  } finally {
    ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = old_pair
  }
})

test('a wake closes the stream whose message start was lost, and keeps one whole', async () => {
  const mac = stub_socket({ app: null, epoch: 0 })
  const visitor = stub_socket({ id: 1 })
  const sockets = [mac, visitor] as unknown as WebSocket[]
  const tags = (ws: WebSocket) => [ws === (mac as unknown as WebSocket) ? 'mac' : 'v:1']
  const { door } = await wake(sockets, tags)
  const tail = frame_encode({
    type: frame.ws_data,
    id: 1,
    binary: false,
    more: false,
    bytes: new TextEncoder().encode('"v":1}'),
  })
  await door.webSocketMessage(mac as unknown as WebSocket, tail.buffer as ArrayBuffer)
  expect(visitor.sent).toEqual([])
  expect(visitor.closed).toEqual([{ code: 1011, reason: 'A live message lost its start.' }])

  const mac_keeps = stub_socket({ app: null, epoch: 0 })
  const visitor_keeps = stub_socket({ id: 1, partial: false })
  const kept = [mac_keeps, visitor_keeps] as unknown as WebSocket[]
  const kept_tags = (ws: WebSocket) => [ws === (mac_keeps as unknown as WebSocket) ? 'mac' : 'v:1']
  const { door: again } = await wake(kept, kept_tags)
  const whole = new TextEncoder().encode('whole')
  const data = frame_encode({
    type: frame.ws_data,
    id: 1,
    binary: true,
    more: false,
    bytes: whole,
  })
  await again.webSocketMessage(
    mac_keeps as unknown as WebSocket,
    data.buffer as ArrayBuffer,
  )
  expect(visitor_keeps.sent).toEqual([whole])
  expect(visitor_keeps.closed).toEqual([])
  expect(mac_keeps.sent.map((bytes) => frame_decode(bytes))).toEqual([])
})

import { app_files, app_id, app_pack_encode } from '../shared/app_pack'

test('an app admitted before the Mac reconnects is not served unnamed', async () => {
  const script = 'console.log("checked build")'
  const files = app_files(
    new Map([['/assets/app.js', { bytes: new TextEncoder().encode(script) }]]),
  )
  const app = { id: await app_id(files), generation: null }
  const pack = app_pack_encode(files)
  const mac = stub_socket({ app, epoch: 0 })
  const sockets = [mac] as unknown as WebSocket[]
  const tags = (ws: WebSocket) => (ws === (mac as unknown as WebSocket) ? ['mac'] : [])
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  let entered: () => void = () => {}
  const started = new Promise<void>((resolve) => (entered = resolve))
  const values = new Map<string, unknown>([['origin', origin]])
  let ready: Promise<unknown> | undefined
  const ctx = {
    storage: {
      get: async (key: string) => values.get(key),
      put: async (key: string, value: unknown) => void values.set(key, value),
    },
    blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
    setWebSocketAutoResponse() {},
    acceptWebSocket() {},
    getWebSockets: (tag?: string) => sockets.filter((ws) => !tag || tags(ws).includes(tag)),
    getTags: tags,
  } as unknown as DurableObjectState
  const env = {
    APPS: {
      get: async (key: string) => {
        entered()
        await gate
        return key === `app:${app.id}` ? pack.slice().buffer : null
      },
      put: async () => undefined,
    },
    APP_RELEASES: 'https://releases.example/download/app/',
  } as unknown as ConstructorParameters<typeof Door>[1]
  const old_pair = globalThis.WebSocketRequestResponsePair
  const old_ws = (globalThis as { WebSocketPair?: unknown }).WebSocketPair
  globalThis.WebSocketRequestResponsePair = class {
    constructor(readonly request: string, readonly response: string) {}
  }
  ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
    0 = stub_socket(null)
    1 = stub_socket(null)
  }
  try {
    const door = new Door(ctx, env)
    await ready
    const headers = { 'x-relay-origin': origin, cookie: device_cookie + '=' + token }
    const visit = door.fetch(new Request(origin + '/assets/app.js', { headers }))
    await started
    const up = await door.fetch(
      new Request('https://handshake.internal/mac', {
        headers: { upgrade: 'websocket', 'x-relay-origin': origin },
      }),
    )
    expect(up.status).toBe(101)
    const fresh = await door.fetch(new Request(origin + '/assets/app.js', { headers }))
    expect(fresh.status).toBe(503)
    release()
    expect((await visit).status).toBe(503)
  } finally {
    globalThis.WebSocketRequestResponsePair = old_pair
    ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = old_ws
  }
})

test('a page request across a reconnect carries no old build generation', async () => {
  const index = new TextEncoder().encode('<html><body>x</body></html>')
  const files = app_files(new Map([['/index.html', { bytes: index }]]))
  const id = await app_id(files)
  const pack = app_pack_encode(files)
  const old_app = { id, generation: `n1-${'1'.repeat(32)}` }
  const new_app = { id, generation: `n1-${'2'.repeat(32)}` }
  const mac = stub_socket({ app: old_app, epoch: 0 })
  const inside = stub_socket(null)
  const sockets = [mac] as unknown as WebSocket[]
  const values = new Map<string, unknown>([['origin', origin]])
  let ready: Promise<unknown> | undefined
  const ctx = {
    storage: {
      get: async (key: string) => values.get(key),
      put: async (key: string, value: unknown) => void values.set(key, value),
    },
    blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
    setWebSocketAutoResponse() {},
    acceptWebSocket: (ws: WebSocket) => void sockets.push(ws),
    getWebSockets: () => sockets,
    getTags: () => ['mac'],
  } as unknown as DurableObjectState
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<ArrayBuffer>()
  const env = {
    APP_RELEASES: 'https://releases.example/download/app/',
    APPS: {
      get: async () => {
        entered.resolve()
        return gate.promise
      },
      put: async () => undefined,
    },
  } as unknown as ConstructorParameters<typeof Door>[1]
  const old_pair = globalThis.WebSocketRequestResponsePair
  const old_ws = (globalThis as { WebSocketPair?: unknown }).WebSocketPair
  globalThis.WebSocketRequestResponsePair = class {
    constructor(readonly request: string, readonly response: string) {}
  }
  ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
    0 = stub_socket(null)
    1 = inside
  }
  try {
    const door = new Door(ctx, env)
    await ready
    const headers = { 'x-relay-origin': origin, cookie: `${device_cookie}=${token}` }
    const visit = door.fetch(new Request(`${origin}/s/0123456789abcdef/draw`, { headers }))
    const asked = mac.sent.map(frame_decode).find((f) => 'type' in f && f.type === frame.request)
    if (asked === undefined || 'refused' in asked) throw new Error('no page asked')
    const answer = frame_encode({ type: frame.response, id: asked.id, status: 200, headers: [] })
    await door.webSocketMessage(mac as unknown as WebSocket, answer.slice().buffer as ArrayBuffer)
    await entered.promise
    const upgrade = { upgrade: 'websocket', 'x-relay-origin': origin }
    const up = await door.fetch(new Request('https://handshake.internal/mac', { headers: upgrade }))
    expect(up.status).toBe(101)
    const named = frame_encode({
      type: frame.app, id: 0, app: new_app.id, generation: new_app.generation,
    })
    await door.webSocketMessage(inside as unknown as WebSocket, named.slice().buffer as ArrayBuffer)
    gate.resolve(pack.slice().buffer as ArrayBuffer)
    const served = await visit
    expect(served.status === 503 || (await served.text()).includes(new_app.generation)).toBe(true)
  } finally {
    globalThis.WebSocketRequestResponsePair = old_pair
    ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = old_ws
  }
})

async function wake_app_door(app: { id: string; generation: string | null }, env: unknown) {
  const mac = {
    readyState: WebSocket.OPEN as number,
    attachment: { app, epoch: 0 } as unknown,
    serializeAttachment(value: unknown) {
      mac.attachment = value
    },
    deserializeAttachment: () => mac.attachment,
    send() {},
    close() {
      mac.readyState = WebSocket.CLOSED
    },
  }
  const sockets = [mac]
  let ready: Promise<unknown> | undefined
  const values = new Map<string, unknown>([['origin', origin]])
  const ctx = {
    storage: {
      get: async (key: string) => values.get(key),
      put: async (key: string, value: unknown) => void values.set(key, value),
      delete: async (key: string) => void values.delete(key),
    },
    blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
    setWebSocketAutoResponse() {},
    acceptWebSocket() {},
    getWebSockets: (tag?: string) => (tag === undefined || tag === 'mac' ? sockets : []),
    getTags: (ws: WebSocket) => (ws === (mac as unknown as WebSocket) ? ['mac'] : []),
  } as unknown as DurableObjectState
  const door = new Door(ctx, env as ConstructorParameters<typeof Door>[1])
  await ready
  return door
}

test('a Mac spending its server fetches leaves another server its app load', async () => {
  const { app_files, app_id, app_pack_encode } = await import('../shared/app_pack')
  const script = 'console.log("another server")'
  const files = app_files(
    new Map([
      [
        '/index.html',
        {
          bytes: new TextEncoder().encode('<!doctype html><html lang="en"><body>app</body></html>'),
        },
      ],
      ['/assets/app.js', { bytes: new TextEncoder().encode(script) }],
    ]),
  )
  const id = await app_id(files)
  const pack = app_pack_encode(files)
  const real_fetch = globalThis.fetch
  const old_pair = globalThis.WebSocketRequestResponsePair
  globalThis.WebSocketRequestResponsePair = class {
    constructor(readonly request: string, readonly response: string) {}
  }
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).endsWith(`app-${id}.pack`)) return new Response(pack.slice().buffer)
    return new Response('', { status: 404 })
  }) as typeof fetch
  const env = {
    APP_RELEASES: 'https://releases.example/download/app/',
    APPS: { get: async () => null, put: async () => undefined },
  }
  const file = () =>
    new Request(`${origin}/assets/app.js`, {
      headers: { 'x-relay-origin': origin, cookie: `${device_cookie}=${token}` },
    })
  try {
    for (let n = 1; n <= 20; n++) {
      const junk = { id: n.toString(16).padStart(64, '0'), generation: null }
      const door = await wake_app_door(junk, env)
      expect((await door.fetch(file())).status).toBe(503)
    }
    const theirs = await wake_app_door({ id, generation: null }, env)
    const answer = await theirs.fetch(file())
    expect(answer.status).toBe(200)
    expect(await answer.text()).toBe(script)
  } finally {
    globalThis.fetch = real_fetch
    globalThis.WebSocketRequestResponsePair = old_pair
  }
})

type Stub = ReturnType<typeof stub_socket>
type Clock = import('../simulation/virtual_time').VirtualTime

const budget_env = {
  APP_RELEASES: 'https://releases.example/download/app/',
  APPS: { get: async () => null, put: async () => undefined },
} as unknown as ConstructorParameters<typeof Door>[1]

function budget_context(storage: Map<string, unknown>, mac: Stub) {
  let ready: Promise<unknown> | undefined
  const ctx = {
    storage: {
      get: async (key: string) => storage.get(key),
      put: async (key: string, value: unknown) => void storage.set(key, value),
    },
    blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
    setWebSocketAutoResponse() {},
    getWebSockets: (tag?: string) => (tag === undefined || tag === 'mac' ? [mac] : []),
    getTags: (ws: unknown) => (ws === mac ? ['mac'] : []),
  } as unknown as DurableObjectState
  return { ctx, ready: () => ready }
}

async function fetch_named(storage: Map<string, unknown>, clock: Clock, id: string) {
  const mac = stub_socket({ app: { id, generation: null }, epoch: 0 })
  const { ctx, ready } = budget_context(storage, mac)
  const door = new Door(ctx, budget_env, clock)
  await ready()
  const answer = await door.fetch(new Request(`${origin}/assets/app.js`, {
    headers: { 'x-relay-origin': origin, cookie: `${device_cookie}=${token}` },
  }))
  expect(answer.status).toBe(503)
}

test('a fresh isolate keeps the release fetch budget after a wake', async () => {
  const { VirtualTime } = await import('../simulation/virtual_time')
  const storage = new Map<string, unknown>([['origin', origin]])
  const asked: string[] = []
  const real_fetch = globalThis.fetch
  const old_pair = globalThis.WebSocketRequestResponsePair
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input))
    return new Response('', { status: 404 })
  }) as typeof fetch
  globalThis.WebSocketRequestResponsePair = class {
    constructor(readonly request: string, readonly response: string) {}
  }
  try {
    const clock = new VirtualTime()
    clock.advance(600_000)
    for (let n = 0; n < 20; n++) {
      await fetch_named(storage, clock, n.toString(16).padStart(64, '0'))
    }
    expect(asked.length).toBe(20)
    const woken_clock = new VirtualTime()
    woken_clock.wall_step(590_000)
    await fetch_named(storage, woken_clock, 'f'.repeat(64))
    expect(asked.length).toBe(20)
    storage.set('builds', { fetches: Array(20).fill(1000) })
    await fetch_named(storage, woken_clock, 'e'.repeat(64))
    expect(asked.length).toBe(20)
    expect((storage.get('builds') as { clock?: string }).clock).toBe('wall')
    const after = new VirtualTime()
    after.wall_step(590_000)
    await fetch_named(storage, after, 'd'.repeat(64))
    expect(asked.length).toBe(20)
  } finally {
    globalThis.fetch = real_fetch
    globalThis.WebSocketRequestResponsePair = old_pair
  }
})
