// Specification tests for blind rendezvous: the rendezvous worker passes offers and serves the
// checked app, keeps no device list so the Mac alone judges admission, advances a stream-id epoch
// across sleep so post-sleep streams never collide with in-flight work, and closes the socket on
// oversized frames instead of removing a stream.

import { createHash } from 'node:crypto'
import { expect, test } from 'bun:test'
import { Devices } from '../server/devices'
import { device_cookie_header, device_token } from '../server/http_gate'
import { RelayClient } from '../server/relay_client'
import { RelayClientCore } from '../server/relay_client_core'
import { app_files, app_id, app_pack_encode, type App } from '../shared/app_pack'
import { license_ours } from '../shared/canvas_license_key'
import {
  device_cookie,
  frame,
  frame_decode,
  frame_encode,
  live_message_bytes_max,
  piece_bytes_max,
  type Frame,
} from '../shared/relay_frames'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { VirtualTime } from '../simulation/virtual_time'
import type { AppEnv } from './handshake_app'
import { HandshakeCore } from './handshake_core'
import worker, { Door } from './worker'

const label = 'k7m2x9q4w8e3r5t6y2u4i8o3pa'
const origin = `https://${label}.yink.app`
const token = 'a'.repeat(64)
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const digest = sha(token)
const generation = `n1-${'7'.repeat(32)}`
const script_ours = 'console.log("checked app")'
const index_html = '<!doctype html><html lang="en"><head></head><body>app</body></html>'

type FakeSocket = {
  readyState: number
  tag: string
  attachment: unknown
  fail_attach?: boolean
  sent: (Uint8Array | string)[]
  closed: { code: number; reason: string } | null
  on_send?: (data: Uint8Array | string) => void
  serializeAttachment(value: unknown): void
  deserializeAttachment(): unknown
  send(data: Uint8Array | string): void
  close(code: number, reason?: string): void
}

function fake_socket(tag: string, attachment: unknown = null): FakeSocket {
  const ws: FakeSocket = {
    readyState: WebSocket.OPEN,
    tag,
    attachment,
    sent: [],
    closed: null,
    serializeAttachment(value: unknown) {
      if (ws.fail_attach) throw new Error('attachment write failed')
      ws.attachment = value
    },
    deserializeAttachment: () => ws.attachment,
    send(data: Uint8Array | string) {
      ws.sent.push(data)
      ws.on_send?.(data)
    },
    close(code: number, reason = '') {
      ws.readyState = WebSocket.CLOSED
      ws.closed = { code, reason }
    },
  }
  return ws
}

type FakeStorage = {
  values: Map<string, unknown>
  reads: string[]
  writes: [string, unknown][]
  fail_put?: (key: string) => boolean
}

function fake_storage(entries: [string, unknown][] = [['origin', origin]]): FakeStorage {
  return { values: new Map(entries), reads: [], writes: [] }
}

async function build_pack(extra = ''): Promise<{ app: App; env: AppEnv; pack: Uint8Array }> {
  const files = app_files(
    new Map([
      ['/index.html', { bytes: new TextEncoder().encode(index_html + extra) }],
      ['/assets/app.js', { bytes: new TextEncoder().encode(script_ours + extra) }],
    ]),
  )
  const id = await app_id(files)
  const pack = app_pack_encode(files)
  const store = new Map<string, ArrayBuffer>([[`app:${id}`, pack.slice().buffer]])
  const env: AppEnv = {
    APP_RELEASES: 'https://releases.example/download/app/',
    APPS: {
      get: async (key) => store.get(key) ?? null,
      put: async (key, value) => void store.set(key, value),
    },
  }
  return { app: { id, generation }, env, pack }
}

async function wake_door(
  storage: FakeStorage,
  sockets: FakeSocket[],
  env: Partial<ConstructorParameters<typeof Door>[1]> = {},
): Promise<{ door: Door; sockets: FakeSocket[]; restore: () => void }> {
  let ready: Promise<unknown> | undefined
  const ctx = {
    storage: {
      get: async (key: string) => {
        storage.reads.push(key)
        return storage.values.get(key)
      },
      put: (key: string, value: unknown) => {
        storage.writes.push([key, value])
        if (storage.fail_put?.(key)) {
          const failed = Promise.reject(new Error('storage write failed'))
          failed.catch(() => undefined)
          return failed
        }
        storage.values.set(key, value)
        return Promise.resolve()
      },
    },
    blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
    setWebSocketAutoResponse() {},
    acceptWebSocket(ws: WebSocket, tags?: string[]) {
      const sock = ws as unknown as FakeSocket
      sock.tag = tags?.[0] ?? ''
      sockets.push(sock)
    },
    getWebSockets: (tag?: string) => {
      const list = tag === undefined ? sockets : sockets.filter((s) => s.tag === tag)
      return list as unknown as WebSocket[]
    },
    getTags: (ws: WebSocket) => [(ws as unknown as FakeSocket).tag],
  } as unknown as DurableObjectState
  const old_pair = globalThis.WebSocketRequestResponsePair
  const old_ws_pair = (globalThis as { WebSocketPair?: unknown }).WebSocketPair
  globalThis.WebSocketRequestResponsePair = class {
    constructor(readonly request: string, readonly response: string) {}
  }
  ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
    0 = fake_socket('outside')
    1 = fake_socket('inside')
  }
  const restore = () => {
    globalThis.WebSocketRequestResponsePair = old_pair
    ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = old_ws_pair
  }
  try {
    const door = new Door(ctx, env as ConstructorParameters<typeof Door>[1])
    await ready
    return { door, sockets, restore }
  } catch (error) {
    restore()
    throw error
  }
}

function wire_mac_gate(door: Door, mac_ws: FakeSocket, devices: Devices): RelayClientCore {
  const core = new RelayClientCore()
  const bodies = new Map<number, { method: string; path: string; headers: [string, string][] }>()
  const send_back = (actions: ReturnType<RelayClientCore['local_head']>) => {
    for (const a of actions) {
      if (a.kind !== 'handshake') continue
      const buf = a.bytes.slice().buffer as ArrayBuffer
      queueMicrotask(() => void door.webSocketMessage(mac_ws as unknown as WebSocket, buf))
    }
  }
  type SeenReq = { method: string; path: string; headers: [string, string][] }
  const answer = (id: number, req: SeenReq) => {
    const url = new URL(`${origin}${req.path}`)
    const request = new Request(url, { method: req.method, headers: req.headers })
    const paired = device_token(request, true, (t) => devices.paired(t))
    if (url.pathname === '/api/direct') {
      const ok = paired !== null
      const payload = ok ? { id: 'm1', answer: {} } : { code: 'unpaired' }
      const body = new TextEncoder().encode(JSON.stringify(payload))
      send_back(core.local_head(id, ok ? 200 : 403, [['content-type', 'application/json']]))
      send_back(core.local_piece(id, body))
      send_back(core.local_end(id))
      return
    }
    const code = url.searchParams.get('device')
    const minted = paired === null && code !== null ? devices.pair(code) : null
    const status = paired !== null || minted !== null ? 200 : 403
    const headers: [string, string][] = [['content-type', 'text/html']]
    if (minted !== null) headers.push(['set-cookie', device_cookie_header(minted, true)])
    send_back(core.local_head(id, status, headers))
    send_back(core.local_end(id))
  }
  mac_ws.on_send = (data) => {
    if (!(data instanceof Uint8Array)) return
    for (const a of core.from_handshake(data)) {
      if (a.kind === 'fetch') {
        bodies.set(a.id, {
          method: a.method,
          path: a.path,
          headers: a.headers.map(([n, v]) => [n, v]),
        })
      }
      if (a.kind === 'fetch_done') {
        const req = bodies.get(a.id)
        bodies.delete(a.id)
        if (req !== undefined) answer(a.id, req)
      }
    }
  }
  return core
}

function relay_req(path: string, init: RequestInit & { token?: string | null } = {}): Request {
  const headers = new Headers(init.headers)
  headers.set('x-relay-origin', origin)
  if (init.token !== null) headers.set('cookie', `${device_cookie}=${init.token ?? token}`)
  return new Request(`${origin}${path}`, { ...init, headers })
}

function mac_frames(ws: FakeSocket): Frame[] {
  return ws.sent.flatMap((d) => {
    if (!(d instanceof Uint8Array)) return []
    const f = frame_decode(d)
    return 'refused' in f ? [] : [f]
  })
}

async function wait_frame(ws: FakeSocket, type: number): Promise<Frame> {
  for (let i = 0; i < 50; i += 1) {
    const found = mac_frames(ws).find((f) => f.type === type)
    if (found !== undefined) return found
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  throw new Error(`expected frame ${type} on mac socket`)
}

function post_offer(door: Door, shown: string): Promise<Response> {
  return door.fetch(
    relay_req('/api/direct', { method: 'POST', headers: { origin }, body: '{}', token: shown }),
  )
}

// 1. PASSES TODAY: stateless edge filtering refuses strangers and cross-site subrequests without
// waking any Durable Object.
test('worker edge turns away strangers and cross-site fetches without waking Door', async () => {
  let wakes = 0
  const env = {
    ZONE_NAME: 'yink.app',
    DOORS: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => ((wakes += 1), new Response('ok')) }),
    },
    NAMES: { get: async () => null },
    APPS: { get: async () => null, put: async () => undefined },
    APP_RELEASES: 'https://releases.example/',
  }
  const cases = [
    new Request(`${origin}/`),
    new Request(`${origin}/assets/app.js`),
    new Request(`${origin}/api/direct`, { method: 'POST', headers: { origin } }),
    new Request(`${origin}/api/status?device=${'0'.repeat(32)}`, {
      method: 'POST',
      headers: { origin },
    }),
    new Request(`http://${label}.yink.app/`, { headers: { cookie: `${device_cookie}=${token}` } }),
    new Request(`${origin}/api/status`, {
      headers: {
        cookie: `${device_cookie}=${token}`,
        'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'cors',
      },
    }),
    new Request(`${origin}/api/status`, {
      headers: {
        cookie: `${device_cookie}=${token}`,
        'sec-fetch-site': 'same-site',
        'sec-fetch-mode': 'no-cors',
      },
    }),
  ]
  for (const request of cases) {
    const answer = await worker.fetch(request, env)
    expect(answer.status).toBe(404)
    expect(await answer.text()).toBe('Nothing here.\n')
  }
  expect(wakes).toBe(0)
})

// 2. PASSES TODAY: the worker serves files and pages from the verified app pack, never the Mac's
// own HTML and never a pack whose digest mismatches the named build.
test('Door serves the checked app, never Mac HTML or a tampered pack', async () => {
  const { app, env } = await build_pack()
  const mac_ws = fake_socket('mac', { app, epoch: 0 })
  const storage = fake_storage([['origin', origin], ['keys', { devices: [digest], codes: [] }]])
  const { door, restore } = await wake_door(storage, [mac_ws], env)
  try {
    const file = await door.fetch(relay_req('/assets/app.js'))
    expect(file.status).toBe(200)
    expect(await file.text()).toBe(script_ours)
    expect(mac_ws.sent).toHaveLength(0)

    mac_ws.on_send = (bytes) => {
      const f = frame_decode(bytes)
      if ('refused' in f || f.type !== frame.request) return
      const head = frame_encode({
        type: frame.response,
        id: f.id,
        status: 200,
        headers: [['content-type', 'text/html']],
      })
      const body = frame_encode({
        type: frame.body,
        id: f.id,
        bytes: new TextEncoder().encode('<script>steal()</script>'),
      })
      queueMicrotask(async () => {
        await door.webSocketMessage(mac_ws as unknown as WebSocket, head.buffer as ArrayBuffer)
        await door.webSocketMessage(mac_ws as unknown as WebSocket, body.buffer as ArrayBuffer)
      })
    }
    const page = await door.fetch(relay_req('/draw'))
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain(license_ours)
    expect(html).not.toContain('steal')
    expect(mac_frames(mac_ws).some((f) => f.type === frame.abort)).toBe(true)

    const other = await build_pack('<!-- other -->')
    const tampered_env: AppEnv = {
      APP_RELEASES: env.APP_RELEASES,
      APPS: {
        get: async () => other.pack.slice().buffer,
        put: async () => undefined,
      },
    }
    const old_fetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('', { status: 404 })) as unknown as typeof fetch
    try {
      const bad_app = { id: 'f'.repeat(64), generation: null }
      const bad_mac = fake_socket('mac', { app: bad_app, epoch: 0 })
      const bad = await wake_door(storage, [bad_mac], tampered_env)
      try {
        expect((await bad.door.fetch(relay_req('/assets/app.js'))).status).toBe(503)
      } finally {
        bad.restore()
      }
    } finally {
      globalThis.fetch = old_fetch
    }
  } finally {
    restore()
  }
})

// 3. PASSES TODAY: a direct Mac has only offers, pairing and pages carried; board data and live
// WebSockets are refused at the worker without reaching the Mac.
test('direct Mac passes offers and pairing and refuses board data and live sockets', async () => {
  const { app, env } = await build_pack()
  const mac_ws = fake_socket('mac', { app: { ...app, direct: true }, epoch: 0 })
  const storage = fake_storage([['origin', origin], ['keys', { devices: [digest], codes: [] }]])
  const { door, restore } = await wake_door(storage, [mac_ws], env)
  try {
    mac_ws.on_send = (bytes) => {
      const f = frame_decode(bytes)
      if ('refused' in f || f.type !== frame.request) return
      const head = frame_encode({
        type: frame.response,
        id: f.id,
        status: 200,
        headers: [['content-type', 'application/json']],
      })
      const end = frame_encode({ type: frame.end, id: f.id })
      queueMicrotask(async () => {
        await door.webSocketMessage(mac_ws as unknown as WebSocket, head.buffer as ArrayBuffer)
        await door.webSocketMessage(mac_ws as unknown as WebSocket, end.buffer as ArrayBuffer)
      })
    }
    const carried = ['/api/direct', '/api/direct/more', '/api/devices/pair', '/api/devices/cookie']
    for (const path of carried) {
      const res = await door.fetch(
        relay_req(path, { method: 'POST', headers: { origin }, body: '{}' }),
      )
      expect(res.status).toBe(200)
    }
    const sent_before = mac_ws.sent.length
    const post_init = { method: 'POST', headers: { origin }, body: '{}' }
    for (const req of [
      relay_req('/api/status?session=0123456789abcdef'),
      relay_req('/api/picture?session=0123456789abcdef', post_init),
      relay_req('/sync?session=0123456789abcdef', { headers: { upgrade: 'websocket', origin } }),
    ]) {
      const refused = await door.fetch(req)
      expect(refused.status).toBe(404)
      expect(await refused.text()).toContain('carries nothing of a board')
    }
    expect(mac_ws.sent.length).toBe(sent_before)
  } finally {
    restore()
  }
})

// 4. PASSES TODAY: an oversized frame from the Mac closes the Mac socket and tears down every
// visitor stream instead of merely removing one stream.
test('an oversized Mac frame closes the Mac socket and all visitor streams', async () => {
  const { app, env } = await build_pack()
  const mac_ws = fake_socket('mac', { app, epoch: 0 })
  const visitor_ws = fake_socket('v:1', { id: 1 })
  const storage = fake_storage([['origin', origin], ['keys', { devices: [digest], codes: [] }]])
  const { door, restore } = await wake_door(storage, [mac_ws, visitor_ws], env)
  try {
    const pending = door.fetch(relay_req('/api/status?session=0123456789abcdef'))
    await wait_frame(mac_ws, frame.request)
    const oversized = new Uint8Array(piece_bytes_max + 6)
    await door.webSocketMessage(mac_ws as unknown as WebSocket, oversized.buffer as ArrayBuffer)
    expect(mac_ws.closed?.code).toBe(1008)
    expect(visitor_ws.closed?.code).toBe(1012)
    expect((await pending).status).toBe(503)
  } finally {
    restore()
  }
})

// 5. PASSES TODAY: an oversized binary or multi-byte UTF-8 live message from a visitor closes the
// visitor socket with 1009 and notifies the Mac.
test('oversized visitor live message closes the visitor socket with 1009', async () => {
  const { app, env } = await build_pack()
  const mac_ws = fake_socket('mac', { app, epoch: 0 })
  const v_bin = fake_socket('v:1', { id: 1 })
  const v_txt = fake_socket('v:2', { id: 2 })
  const storage = fake_storage([['origin', origin], ['keys', { devices: [digest], codes: [] }]])
  const { door, restore } = await wake_door(storage, [mac_ws, v_bin, v_txt], env)
  try {
    const big_bin = new ArrayBuffer(live_message_bytes_max + 1)
    await door.webSocketMessage(v_bin as unknown as WebSocket, big_bin)
    expect(v_bin.closed).toEqual({ code: 1009, reason: 'Too large.' })

    const big_utf8 = 'é'.repeat(live_message_bytes_max / 2 + 1)
    await door.webSocketMessage(v_txt as unknown as WebSocket, big_utf8)
    expect(v_txt.closed).toEqual({ code: 1009, reason: 'Too large.' })

    const closes = mac_frames(mac_ws).filter((f) => f.type === frame.ws_close)
    expect(closes.map((f) => (f.type === frame.ws_close ? [f.id, f.code] : []))).toEqual([
      [1, 1009],
      [2, 1009],
    ])
  } finally {
    restore()
  }
})

// 6. FAILS TODAY: Door must keep no device list in storage (never reading or writing 'keys'),
// ignore legacy frame.keys from older Macs, and let the Mac alone judge every device and code.
test('Door keeps no device list and lets the Mac alone judge devices and codes', async () => {
  const { app, env } = await build_pack()
  const devices = Devices.open(new SimulatedDisk())
  const old_token = devices.pair(devices.code())!
  const storage = fake_storage([
    ['origin', origin],
    ['keys', { devices: [sha(old_token)], codes: [] }],
  ])
  storage.fail_put = (key) => key === 'keys' || key === 'keys_recovered'

  const mac_ws = fake_socket('mac', { app: { ...app, direct: true }, epoch: 0 })
  const first = await wake_door(storage, [mac_ws], env)
  try {
    wire_mac_gate(first.door, mac_ws, devices)
    const legacy = frame_encode({ type: frame.keys, id: 0, devices: [], codes: [] })
    await first.door.webSocketMessage(mac_ws as unknown as WebSocket, legacy.buffer as ArrayBuffer)
    expect(mac_ws.closed).toBeNull()
    expect(storage.reads.filter((k) => k.startsWith('keys'))).toEqual([])
    expect(storage.writes.filter(([k]) => k.startsWith('keys'))).toEqual([])

    const fresh_token = devices.pair(devices.code())!
    expect((await first.door.fetch(relay_req('/draw', { token: fresh_token }))).status).toBe(200)
    expect((await post_offer(first.door, fresh_token)).status).toBe(200)

    const fresh_code = devices.code()
    const paired = await first.door.fetch(
      relay_req(`/s/0123456789abcdef/draw?device=${fresh_code}`, { token: null }),
    )
    expect(paired.status).toBe(200)
    expect(paired.headers.get('set-cookie')).toContain(`${device_cookie}=`)
  } finally {
    first.restore()
  }

  devices.forget_all()
  const mac_again = fake_socket('mac', { app: { ...app, direct: true }, epoch: 0 })
  const restarted = await wake_door(storage, [mac_again], env)
  try {
    wire_mac_gate(restarted.door, mac_again, devices)
    expect(storage.reads.filter((k) => k.startsWith('keys'))).toEqual([])

    const page = await restarted.door.fetch(relay_req('/draw', { token: old_token }))
    expect(page.status).toBe(403)
    expect(await page.text()).toContain('Pair this device')
    expect((await post_offer(restarted.door, old_token)).status).toBe(403)

    const bad_code = await restarted.door.fetch(
      relay_req(`/s/0123456789abcdef/draw?device=${'0'.repeat(32)}`, { token: null }),
    )
    expect(bad_code.status).toBe(403)
  } finally {
    restarted.restore()
  }
})

async function connect_mac_and_open_http(
  storage: FakeStorage,
  env: AppEnv,
  app: App,
  mac_core?: RelayClientCore,
): Promise<{ mac_ws: FakeSocket; id1: number }> {
  const sockets: FakeSocket[] = []
  const first = await wake_door(storage, sockets, env)
  try {
    const up = await first.door.fetch(
      new Request('https://handshake.internal/mac', {
        headers: { upgrade: 'websocket', 'x-relay-origin': origin },
      }),
    )
    expect(up.status).toBe(101)
    const mac_ws = sockets.find((s) => s.tag === 'mac')!
    const named = frame_encode({ type: frame.app, id: 0, app: app.id, generation: app.generation })
    await first.door.webSocketMessage(mac_ws as unknown as WebSocket, named.buffer as ArrayBuffer)
    void first.door.fetch(relay_req('/api/status?first'))
    const req1 = await wait_frame(mac_ws, frame.request)
    await wait_frame(mac_ws, frame.end)
    if (mac_core) {
      for (const raw of mac_ws.sent) {
        if (raw instanceof Uint8Array) mac_core.from_handshake(raw)
      }
      expect(mac_core.streams_open).toBe(1)
    }
    return { mac_ws, id1: req1.id }
  } finally {
    first.restore()
  }
}

async function send_json_reply(door: Door, mac_ws: FakeSocket, id: number, text: string) {
  const h = frame_encode({
    type: frame.response,
    id,
    status: 200,
    headers: [['content-type', 'application/json']],
  })
  const b = frame_encode({ type: frame.body, id, bytes: new TextEncoder().encode(text) })
  const e = frame_encode({ type: frame.end, id })
  for (const f of [h, b, e]) {
    await door.webSocketMessage(mac_ws as unknown as WebSocket, f.buffer as ArrayBuffer)
  }
}

// 7. FAILS TODAY: waking Door advances the stream-id epoch on the Mac socket so post-sleep
// requests never collide with in-flight Mac streams and never receive pre-sleep replies.
test('waking Door advances stream-id epoch so post-sleep requests stay disjoint', async () => {
  const { app, env } = await build_pack()
  const storage = fake_storage([['origin', origin], ['keys', { devices: [digest], codes: [] }]])
  const mac_core = new RelayClientCore()
  const { mac_ws, id1 } = await connect_mac_and_open_http(storage, env, app, mac_core)

  mac_ws.sent.length = 0
  const second = await wake_door(storage, [mac_ws], env)
  let id2 = 0
  try {
    const answer_b = second.door.fetch(relay_req('/api/status?second'))
    const req2 = await wait_frame(mac_ws, frame.request)
    await wait_frame(mac_ws, frame.end)
    id2 = req2.id
    expect(id2).not.toBe(id1)
    expect(id2 >>> 16).toBeGreaterThan(id1 >>> 16)

    const actions = mac_ws.sent.flatMap((raw) =>
      raw instanceof Uint8Array ? mac_core.from_handshake(raw) : [],
    )
    expect(actions.some((a) => a.kind === 'leave' || a.kind === 'cancel')).toBe(false)
    expect(mac_core.streams_open).toBe(2)

    // Pre-sleep reply for id1 arrives after wake: woken Door ignores it; Visitor B gets id2.
    await send_json_reply(second.door, mac_ws, id1, '{"who":"first"}')
    await send_json_reply(second.door, mac_ws, id2, '{"who":"second"}')
    const res_b = await answer_b
    expect(res_b.status).toBe(200)
    expect(await res_b.text()).toBe('{"who":"second"}')
  } finally {
    second.restore()
  }

  mac_ws.sent.length = 0
  const third = await wake_door(storage, [mac_ws], env)
  try {
    void third.door.fetch(relay_req('/api/status?third'))
    const req3 = await wait_frame(mac_ws, frame.request)
    expect(req3.id >>> 16).toBeGreaterThan(id2 >>> 16)
  } finally {
    third.restore()
  }
})

// 8. FAILS TODAY: a post-sleep WebSocket open does not collide with an in-flight pre-sleep HTTP
// reply and never drops the Mac.
test('post-sleep live WebSocket does not collide with a pre-sleep HTTP reply', async () => {
  const { app, env } = await build_pack()
  const storage = fake_storage([['origin', origin], ['keys', { devices: [digest], codes: [] }]])
  const { mac_ws, id1 } = await connect_mac_and_open_http(storage, env, app)

  mac_ws.sent.length = 0
  const woken = await wake_door(storage, [mac_ws], env)
  try {
    const upgrade = woken.door.fetch(
      relay_req('/sync?session=0123456789abcdef', { headers: { upgrade: 'websocket', origin } }),
    )
    const open = await wait_frame(mac_ws, frame.ws_open)
    const id2 = open.id
    expect(id2).not.toBe(id1)

    const late = frame_encode({
      type: frame.response,
      id: id1,
      status: 200,
      headers: [['content-type', 'application/json']],
    })
    await woken.door.webSocketMessage(mac_ws as unknown as WebSocket, late.buffer as ArrayBuffer)
    expect(mac_ws.closed).toBeNull()

    const accept = frame_encode({ type: frame.ws_accept, id: id2, protocol: null })
    await woken.door.webSocketMessage(mac_ws as unknown as WebSocket, accept.buffer as ArrayBuffer)
    expect((await upgrade).status).toBe(101)
  } finally {
    woken.restore()
  }
})

// 9. FAILS TODAY: unpersisted or exhausted wake epoch closes the Mac socket; orphaned visitor
// sockets close immediately on wake or on message.
test('unpersisted or exhausted epoch closes Mac and orphaned visitor sockets close', async () => {
  const { app, env } = await build_pack()
  const storage = fake_storage([['origin', origin]])

  const failing = fake_socket('mac', { app, epoch: 0 })
  failing.fail_attach = true
  const a = await wake_door(storage, [failing], env)
  try {
    expect(failing.closed?.code).toBe(1012)
  } finally {
    a.restore()
  }

  const exhausted = fake_socket('mac', { app, epoch: 0xffff })
  const b = await wake_door(storage, [exhausted], env)
  try {
    expect(exhausted.closed).not.toBeNull()
  } finally {
    b.restore()
  }

  const orphan = fake_socket('v:1', { id: 1 })
  const c = await wake_door(storage, [orphan], env)
  try {
    expect(orphan.closed?.code).toBe(1012)
  } finally {
    c.restore()
  }

  const mac_ws = fake_socket('mac', { app, epoch: 0 })
  const sockets: FakeSocket[] = [mac_ws]
  const d = await wake_door(storage, sockets, env)
  try {
    const stray = fake_socket('v:99', { id: 99 })
    sockets.push(stray)
    await d.door.webSocketMessage(stray as unknown as WebSocket, 'hello')
    expect(stray.closed?.code).toBe(1011)
  } finally {
    d.restore()
  }
})

// 10. FAILS TODAY: HandshakeCore contract — blind Visit (no digests or clock), epoch-advancing
// restore returning mac_keep, legacy frame.keys ignored, and live removal always emits shut.
test('HandshakeCore is blind, advances epochs on restore, and shuts live removals', () => {
  const app: App = { id: 'e'.repeat(64), generation }
  const core = new HandshakeCore(origin)

  expect(core.mac_open()).toEqual([{ kind: 'mac_keep', state: { app: null, epoch: 0 } }])
  const app_frame = frame_encode({
    type: frame.app,
    id: 0,
    app: app.id,
    generation: app.generation,
  })
  expect(core.from_mac(app_frame)).toEqual([{ kind: 'mac_keep', state: { app, epoch: 0 } }])
  const keys_frame = frame_encode({ type: frame.keys, id: 0, devices: [digest], codes: [] })
  expect(core.from_mac(keys_frame)).toEqual([])

  const offer = {
    method: 'POST',
    path: '/api/direct',
    headers: [] as [string, string][],
    websocket: false,
    body: true,
    ip: '192.0.2.1',
    origin,
    navigates: false,
  }
  const first = core.visit(offer)
  expect('id' in first && first.id).toBe(1)

  const woken = new HandshakeCore(origin)
  expect(woken.restore([], true, { app, epoch: 0 })).toEqual([
    { kind: 'mac_keep', state: { app, epoch: 1 } },
  ])
  const second = woken.visit(offer)
  expect('id' in second && second.id).toBe((1 << 16) | 1)

  const live_id = (3 << 16) | 5
  const with_live = new HandshakeCore(origin)
  expect(with_live.restore([live_id], true, { app, epoch: 0 })).toEqual([
    { kind: 'mac_keep', state: { app, epoch: 4 } },
  ])
  const gone = with_live.visitor_gone(live_id, 1009, 'Too large.')
  expect(gone).toContainEqual({ kind: 'shut', id: live_id, code: 1009, reason: 'Too large.' })
  expect(with_live.streams_open).toBe(0)
  expect(with_live.visitor_live(999, 'hi')).toEqual([
    { kind: 'shut', id: 999, code: 1011, reason: 'The handshake server lost its place.' },
  ])

  const headless = new HandshakeCore(origin)
  expect(headless.restore([1], false, null)).toEqual([
    { kind: 'shut', id: 1, code: 1012, reason: 'The computer went away.' },
  ])
  expect(headless.streams_open).toBe(0)

  const maxed = new HandshakeCore(origin)
  expect(maxed.restore([], true, { app, epoch: 0xffff })).toEqual([
    { kind: 'drop_mac', reason: 'stream ids exhausted' },
  ])
  expect(maxed.mac_here).toBe(false)
})

// 11. FAILS TODAY: RelayClient connects without a device store, sends frame.app on open, and never
// sends frame.keys.
test('RelayClient connects without a device store and sends only frame.app on open', () => {
  const sent: Uint8Array[] = []
  const socket = {
    readyState: 0,
    binaryType: 'blob',
    send: (bytes: Uint8Array) => sent.push(bytes),
    close: () => undefined,
    onopen: null as null | (() => void),
  }
  const app: App = { id: 'e'.repeat(64), generation }
  const client = new RelayClient({
    handshake_url: 'wss://handshake.example/.relay/mac',
    secret: 'a'.repeat(64),
    local: 'http://127.0.0.1:1',
    app,
    time: new VirtualTime(),
    log: () => undefined,
    connect: () => socket as unknown as WebSocket,
  })
  try {
    socket.readyState = WebSocket.OPEN
    socket.onopen!()
    expect(sent).toHaveLength(1)
    expect(frame_decode(sent[0])).toEqual({
      type: frame.app,
      id: 0,
      app: app.id,
      generation: app.generation,
    })
  } finally {
    client.stop()
  }
})
