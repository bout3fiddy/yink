import { afterEach, expect, test } from 'bun:test'
import { app_files, app_id, app_pack_encode } from '../shared/app_pack'
import { license_ours } from '../shared/canvas_license_key'
import {
  app_file,
  app_pack,
  app_page,
  app_said,
  build_unknown,
  mac_state_said,
  type AppEnv,
} from './handshake_app'

const real_fetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real_fetch
})

let builds = 0

async function build() {
  builds += 1
  const files = app_files(
    new Map(
      [
        ['/index.html', `<!doctype html><html lang="en"><body>build ${builds}</body></html>`],
        ['/assets/index-a1.js', `console.log(${builds})`],
        ['/icon.svg', '<svg/>'],
      ].map(([path, text]) => [path!, { bytes: new TextEncoder().encode(text) }]),
    ),
  )
  return { files, id: await app_id(files), pack: app_pack_encode(files) }
}

function env_with(store = new Map<string, ArrayBuffer>()): AppEnv & { kept: typeof store } {
  return {
    kept: store,
    APP_RELEASES: 'https://releases.example/download/app/',
    APPS: {
      get: async (key) => store.get(key) ?? null,
      put: async (key, value) => void store.set(key, value),
    },
  }
}

function published(packs: Record<string, Uint8Array | number>): string[] {
  const asked: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    asked.push(url)
    const found = packs[url.split('/').pop()!]
    if (typeof found === 'number') return new Response('no', { status: found })
    if (found === undefined) return new Response('', { status: 404 })
    return new Response(found as Uint8Array<ArrayBuffer>)
  }) as typeof fetch
  return asked
}

test('a build is fetched once, by the name it is published under, and kept', async () => {
  const { id, pack } = await build()
  const asked = published({ [`app-${id}.pack`]: pack })
  const env = env_with()
  const loading = app_pack(env, id, 0)
  expect(app_pack(env, id, 0)).toBe(loading)
  const first = await loading
  expect([...first!.keys()].sort()).toEqual(['/assets/index-a1.js', '/icon.svg', '/index.html'])
  expect(asked).toEqual([`https://releases.example/download/app/app-${id}.pack`])
  expect(env.kept.has(`app:${id}`)).toBe(true)

  await app_pack(env, id, 1000)
  expect(asked.length).toBe(1)
})

test('a handshake server that held no build reads the copy kept before fetching it', async () => {
  const { id, pack } = await build()
  const asked = published({})
  const env = env_with(new Map([[`app:${id}`, pack.slice().buffer]]))
  expect((await app_pack(env, id, 0))?.has('/index.html')).toBe(true)
  expect(asked).toEqual([])
})

test('a pack whose files are not the ones its name says is not taken', async () => {
  const ours = await build()
  const theirs = await build()
  published({ [`app-${ours.id}.pack`]: theirs.pack })
  const env = env_with()
  expect(await app_pack(env, ours.id, 0)).toBeNull()
  expect(env.kept.size).toBe(0)
})

test('a build never published is unknown, and asked for again a minute on', async () => {
  const { id, pack } = await build()
  const asked = published({})
  const env = env_with()
  expect(await app_pack(env, id, 0)).toBeNull()
  expect(await app_pack(env, id, 30_000)).toBeNull()
  expect(asked.length).toBe(1)
  published({ [`app-${id}.pack`]: pack })
  expect(await app_pack(env, id, 61_000)).not.toBeNull()
})

test('a store that cannot answer is no answer: the next visit asks again', async () => {
  const { id, pack } = await build()
  published({ [`app-${id}.pack`]: 500 })
  const env = env_with()
  await expect(app_pack(env, id, 0)).rejects.toThrow()
  await Bun.sleep(1)
  published({ [`app-${id}.pack`]: pack })
  expect(await app_pack(env, id, 1)).not.toBeNull()
})

test('the page is the build\'s own, marked as the board marks it, with our key', async () => {
  const { id, pack } = await build()
  published({ [`app-${id}.pack`]: pack })
  const held = (await app_pack(env_with(), id, 0))!
  const generation = `n1-${'b'.repeat(32)}`
  const cookie = `__Host-tldraw-sync-device=${'c'.repeat(64)}; Path=/; Secure; HttpOnly`
  const page = app_page(held, { id, generation }, cookie, false)
  const html = await page.text()
  expect(html).toContain(`data-canvas-license="${license_ours}"`)
  expect(html).toContain(`data-board-generation="${generation}"`)
  expect(html).toContain(`build ${builds}`)
  expect(page.headers.get('set-cookie')).toBe(cookie)
  expect(page.headers.get('cache-control')).toBe('no-store')
  expect(page.headers.get('x-frame-options')).toBe('DENY')

  const script = app_file(held, '/assets/index-a1.js', false)
  expect(script.headers.get('content-type')).toBe('text/javascript;charset=utf-8')
  expect(script.headers.get('cache-control')).toContain('immutable')
  expect(script.headers.get('x-content-type-options')).toBe('nosniff')
  expect(app_file(held, '/icon.svg', false).headers.get('cache-control')).toBe('no-cache')
  expect(app_file(held, '/index.html', false).status).toBe(404)
  expect(app_file(held, '/elsewhere.js', false).status).toBe(404)
  expect(await app_file(held, '/icon.svg', true).text()).toBe('')
  expect(build_unknown).toContain('never published')
})

test('a handshake server woken from sleep knows the build its Mac named, or knows none', () => {
  const app = { id: 'a'.repeat(64), generation: `n1-${'b'.repeat(32)}` }
  expect(app_said([app])).toEqual(app)
  expect(app_said([app, null])).toEqual(app)
  expect(app_said([app, { ...app }])).toEqual(app)
  expect(app_said([app, { id: 'c'.repeat(64), generation: null }])).toBeNull()
  expect(app_said([null])).toBeNull()
  expect(app_said([{ id: '../x', generation: null }])).toBeNull()
  expect(app_said([{ id: 'a'.repeat(64), generation: '"><script>' }])).toBeNull()
  expect(app_said([])).toBeNull()
})

test('mac_state_said accepts only { app, epoch } and rejects legacy App attachments', () => {
  const app = { id: 'a'.repeat(64), generation: `n1-${'b'.repeat(32)}` }
  expect(mac_state_said([])).toBeNull()
  expect(mac_state_said([app])).toBeNull()
  expect(mac_state_said([{ ...app, direct: true }])).toBeNull()
  expect(mac_state_said([null])).toBeNull()
  expect(mac_state_said([{ app, epoch: 1 }, app])).toBeNull()
  expect(mac_state_said([{ app, epoch: 3 }])).toEqual({ app, epoch: 3 })
  expect(mac_state_said([{ app: { ...app, direct: true }, epoch: 0 }])).toEqual({
    app: { ...app, direct: true },
    epoch: 0,
  })
  expect(mac_state_said([{ app: null, epoch: 5 }])).toEqual({ app: null, epoch: 5 })
  expect(mac_state_said([{ app, epoch: 1 }, { app, epoch: 4 }])).toEqual({ app, epoch: 4 })
  const other = { id: 'c'.repeat(64), generation: null }
  expect(mac_state_said([{ app, epoch: 1 }, { app: other, epoch: 4 }])).toEqual({
    app: null,
    epoch: 4,
  })
  expect(mac_state_said([{ app, epoch: -1 }])).toBeNull()
  expect(mac_state_said([{ app, epoch: 0x10000 }])).toBeNull()
  expect(mac_state_said([{ app: undefined, epoch: 0 }])).toBeNull()
})

test('a handshake server loads few builds at once, and asks little for names of none', async () => {
  const asked = published({})
  let reading = 0
  let reading_most = 0
  const env = env_with()
  const store = env.APPS
  const slow: AppEnv = {
    ...env,
    APPS: {
      ...store,
      get: async (key, options) => {
        reading += 1
        reading_most = Math.max(reading_most, reading)
        await Bun.sleep(20)
        reading -= 1
        return store.get(key, options)
      },
    },
  }
  const names = Array.from({ length: 24 }, (_, n) => n.toString(16).padStart(64, '7'))
  const settled = await Promise.allSettled(names.map((id) => app_pack(slow, id, 0)))
  expect(reading_most).toBeLessThanOrEqual(2)
  expect(settled.filter((s) => s.status === 'rejected').length).toBeGreaterThan(0)

  for (let n = 0; n < 200; n++) {
    await app_pack(env, n.toString(16).padStart(64, '6'), 120_000).catch(() => null)
  }
  expect(asked.length).toBeLessThanOrEqual(22)
})

test('names of nothing take no place from builds a handshake server is using', async () => {
  const ours = await build()
  const asked = published({ [`app-${ours.id}.pack`]: ours.pack })
  const kept = env_with()
  const read: string[] = []
  const env: AppEnv = {
    ...kept,
    APPS: { ...kept.APPS, get: (key, options) => (read.push(key), kept.APPS.get(key, options)) },
  }
  expect(await app_pack(env, ours.id, 10_000_000)).not.toBeNull()
  for (let n = 0; n < 8; n++) {
    await app_pack(env, n.toString(16).padStart(64, '5'), 20_000_000 + n * 61_000).catch(() => null)
  }
  const fetched = asked.length
  const reads = read.filter((key) => key === `app:${ours.id}`).length
  expect(await app_pack(env, ours.id, 30_000_000)).not.toBeNull()
  expect(asked.length).toBe(fetched)
  expect(read.filter((key) => key === `app:${ours.id}`).length).toBe(reads)
})

test('a kept copy whose files are not the ones its name says is not served', async () => {
  const ours = await build()
  const theirs = await build()
  published({})
  const env = env_with(new Map([[`app:${ours.id}`, theirs.pack.slice().buffer]]))
  expect(await app_pack(env, ours.id, 40_000_000)).toBeNull()
})

type DirectMacSocket = {
  readyState: number
  attachment: unknown
  sent: Uint8Array[]
  serializeAttachment(value: unknown): void
  deserializeAttachment(): unknown
  send(bytes: Uint8Array): void
  close(): void
}

test('a reconnecting legacy direct Mac still has board traffic refused', async () => {
  const { Door } = await import('./worker')
  const { device_cookie } = await import('../shared/relay_frames')
  const origin = 'https://example.yink.app'
  const sock = (attachment: unknown): DirectMacSocket => {
    const ws: DirectMacSocket = {
      readyState: WebSocket.OPEN, attachment, sent: [],
      serializeAttachment(value) { ws.attachment = value },
      deserializeAttachment: () => ws.attachment,
      send(bytes) { ws.sent.push(bytes) },
      close() { ws.readyState = WebSocket.CLOSED },
    }
    return ws
  }
  const old_mac = sock({ id: 'a'.repeat(64), generation: null, direct: true })
  old_mac.readyState = WebSocket.CLOSING
  const fresh = sock(null)
  const sockets = [old_mac], tags = new WeakMap<object, string[]>()
  tags.set(old_mac, ['mac'])
  const values = new Map<string, unknown>([['origin', origin]])
  let ready: Promise<unknown> | undefined
  const ctx = {
    storage: {
      get: async (key: string) => values.get(key),
      put: async (key: string, value: unknown) => void values.set(key, value),
      delete: async (key: string) => void values.delete(key),
    },
    blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
    setWebSocketAutoResponse() {},
    acceptWebSocket(ws: object, names?: string[]) {
      tags.set(ws, names ?? []); sockets.push(ws as DirectMacSocket)
    },
    getWebSockets: (tag?: string) =>
      sockets.filter((ws) => !tag || (tags.get(ws) ?? []).includes(tag)),
    getTags: (ws: object) => tags.get(ws) ?? [],
  } as unknown as DurableObjectState
  const old_pair = globalThis.WebSocketRequestResponsePair
  const old_ws = (globalThis as { WebSocketPair?: unknown }).WebSocketPair
  globalThis.WebSocketRequestResponsePair = class {
    constructor(readonly request: string, readonly response: string) {}
  }
  ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = class { 0 = sock(null); 1 = fresh }
  try {
    const door = new Door(ctx, {} as ConstructorParameters<typeof Door>[1])
    await ready
    const up = await door.fetch(new Request('https://handshake.internal/mac', {
      headers: { upgrade: 'websocket', 'x-relay-origin': origin },
    }))
    expect(up.status).toBe(101)
    const visit = door.fetch(new Request(`${origin}/api/status?session=0123456789abcdef`, {
      headers: { 'x-relay-origin': origin, cookie: `${device_cookie}=${'a'.repeat(64)}` },
    }))
    expect(fresh.sent).toEqual([])
    expect((await visit).status).toBe(404)
  } finally {
    globalThis.WebSocketRequestResponsePair = old_pair
    ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = old_ws
  }
})

test('a superseded load that found nothing does not hide a verified build', async () => {
  const x = await build()
  const others = await Promise.all([1, 2, 3, 4, 5, 6].map(build))
  const store = new Map<string, ArrayBuffer>()
  const env = env_with(store)
  for (const o of others) store.set(`app:${o.id}`, o.pack.slice().buffer)

  let release_first: (value: Response) => void = () => {}
  let release_second: (value: Response) => void = () => {}
  const first_pending = new Promise<Response>((resolve) => (release_first = resolve))
  const second_pending = new Promise<Response>((resolve) => (release_second = resolve))
  let calls = 0
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).endsWith(`app-${x.id}.pack`)) {
      calls += 1
      return calls === 1 ? first_pending : second_pending
    }
    return new Response('', { status: 404 })
  }) as typeof fetch

  const base = 200_000_000
  const first = app_pack(env, x.id, base)
  await Promise.resolve()
  for (const o of others.slice(0, 3)) {
    expect(await app_pack(env, o.id, base)).not.toBeNull()
  }
  const second = app_pack(env, x.id, base + 10)
  await Promise.resolve()
  release_first(new Response(x.pack as Uint8Array<ArrayBuffer>))
  expect(await first).not.toBeNull()
  release_second(new Response('', { status: 404 }))
  expect(await second).toBeNull()
  for (const o of others.slice(3)) {
    expect(await app_pack(env, o.id, base + 20)).not.toBeNull()
  }
  expect(await app_pack(env, x.id, base + 1000)).not.toBeNull()
})

test('the handshake refusal page empties what the device kept', async () => {
  const { runInNewContext } = await import('node:vm')
  const { kept_prefix } = await import('../client/kept')
  const { pair_first } = await import('./handshake_app')
  const page = pair_first()
  const html = await page.text()
  const local: Record<string, unknown> = {
    [`${kept_prefix}latest`]: '{"n":1}',
    'tldraw-sync.chat.1': 'a draft',
    removeItem(this: Record<string, unknown>, name: string) { delete this[name] },
  }
  const removed: string[] = []
  for (const match of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
    runInNewContext(match[1]!, {
      localStorage: local,
      caches: { delete: async (name: string) => void removed.push(name) },
    })
  }
  expect(local[`${kept_prefix}latest`]).toBeUndefined()
  expect(local['tldraw-sync.chat.1']).toBe('a draft')
  expect(removed.sort()).toEqual(['board-media-1', 'yink-app-1'])
  expect(page.headers.get('content-security-policy')).toContain("script-src 'unsafe-inline'")
})

test('concurrent claims from one address share the hourly limit', async () => {
  const { names_handle } = await import('../names/worker')
  const kv = new Map<string, string>()
  const env = {
    NAMES: {
      get: async (key: string) => kv.get(key) ?? null,
      put: async (key: string, value: string) => void kv.set(key, value),
    },
    ZONE_NAME: 'yink.app',
  }
  const now = 20 * 3_600_000 + 123_456
  const claim = async () => {
    const text = JSON.stringify({})
    const request = new Request('https://names.yink.app/claim', {
      method: 'POST',
      headers: { 'content-length': String(text.length), 'cf-connecting-ip': '192.0.2.1' },
      body: text,
    })
    return (await names_handle(request, env, now)).status
  }
  const statuses = await Promise.all(Array.from({ length: 20 }, () => claim()))
  expect(statuses.filter((status) => status === 200).length).toBeLessThanOrEqual(10)
})

test('a woken handshake server keeps its release fetch budget', async () => {
  const { Door } = await import('./worker')
  const { device_cookie, frame, frame_encode } = await import('../shared/relay_frames')
  const origin = 'https://example.yink.app'
  const token = 'a'.repeat(64)
  const sock = (): DirectMacSocket => {
    const ws: DirectMacSocket = {
      readyState: WebSocket.OPEN, attachment: null, sent: [],
      serializeAttachment(value) { ws.attachment = value },
      deserializeAttachment: () => ws.attachment,
      send(bytes) { ws.sent.push(bytes) },
      close() { ws.readyState = WebSocket.CLOSED },
    }
    return ws
  }
  const storage = new Map<string, unknown>([['origin', origin]])
  const sockets: DirectMacSocket[] = [], tags = new Map<DirectMacSocket, string[]>()
  const env = env_with() as unknown as ConstructorParameters<typeof Door>[1]
  let ready: Promise<unknown> | undefined
  const ctx = {
    storage: {
      get: async (key: string) => storage.get(key),
      put: async (key: string, value: unknown) => void storage.set(key, value),
      delete: async (key: string) => void storage.delete(key),
    },
    blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
    setWebSocketAutoResponse() {},
    acceptWebSocket(ws: DirectMacSocket, names?: string[]) {
      tags.set(ws, names ?? []); sockets.push(ws)
    },
    getWebSockets: (tag?: string) =>
      sockets.filter((ws) => !tag || (tags.get(ws) ?? []).includes(tag)),
    getTags: (ws: DirectMacSocket) => tags.get(ws) ?? [],
  } as unknown as DurableObjectState
  const old_pair = globalThis.WebSocketRequestResponsePair
  const old_ws = (globalThis as { WebSocketPair?: unknown }).WebSocketPair
  const asked = published({})
  globalThis.WebSocketRequestResponsePair = class {
    constructor(readonly request: string, readonly response: string) {}
  }
  ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
    0 = sock()
    1 = sock()
  }
  const fetch_named = async (door: InstanceType<typeof Door>, id: string) => {
    await door.fetch(new Request('https://handshake.internal/mac', {
      headers: { upgrade: 'websocket', 'x-relay-origin': origin },
    }))
    const mac = sockets.filter((ws) => (tags.get(ws) ?? []).includes('mac')).at(-1)!
    const named = frame_encode({ type: frame.app, id: 0, app: id, generation: null })
    await door.webSocketMessage(mac as unknown as WebSocket, named.slice().buffer as ArrayBuffer)
    return door.fetch(new Request(`${origin}/assets/app.js`, {
      headers: { 'x-relay-origin': origin, cookie: `${device_cookie}=${token}` },
    }))
  }
  try {
    const first = new Door(ctx, env)
    await ready
    for (let n = 0; n < 20; n++) await fetch_named(first, n.toString(16).padStart(64, '0'))
    expect(asked.length).toBe(20)
    const woken = new Door(ctx, env)
    await ready
    await fetch_named(woken, 'f'.repeat(64))
    expect(asked.length).toBeLessThanOrEqual(20)
  } finally {
    globalThis.WebSocketRequestResponsePair = old_pair
    ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = old_ws
  }
})

test('a handshake server fetches at most twenty releases in a rolling minute', async () => {
  const { app_builds } = await import('./handshake_app')
  const asked = published({})
  const env = env_with()
  const builds = app_builds()
  const ids = Array.from({ length: 40 }, (_, n) => n.toString(16).padStart(64, 'a'))
  for (let n = 0; n < 20; n++) await app_pack(env, ids[n]!, 59_999, builds).catch(() => null)
  for (let n = 20; n < 40; n++) await app_pack(env, ids[n]!, 60_001, builds).catch(() => null)
  expect(asked.length).toBeLessThanOrEqual(20)
})

test('claims across an hour boundary share the hourly limit', async () => {
  const { names_handle } = await import('../names/worker')
  const kv = new Map<string, string>()
  const env = {
    NAMES: {
      get: async (key: string) => kv.get(key) ?? null,
      put: async (key: string, value: string) => void kv.set(key, value),
    },
    ZONE_NAME: 'yink.app',
  }
  const claim = async (now_ms: number) => {
    const text = JSON.stringify({})
    const request = new Request('https://names.yink.app/claim', {
      method: 'POST',
      headers: { 'content-length': String(text.length), 'cf-connecting-ip': '192.0.2.1' },
      body: text,
    })
    return (await names_handle(request, env, now_ms)).status
  }
  const hour = 3_600_000
  let granted = 0
  for (let n = 0; n < 10; n++) if ((await claim(hour - 1)) === 200) granted += 1
  for (let n = 0; n < 10; n++) if ((await claim(hour + 1)) === 200) granted += 1
  expect(granted).toBeLessThanOrEqual(10)
})
