// The handshake server's copy of the app: fetched once for the build a Mac names, taken only if its
// files are the ones the name says, kept, and served as the board serves it, with our key on the
// page.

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

// A build of its own for each test: the handshake server holds builds by id across every handshake
// server it runs.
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

// Whoever could publish under the name, the files must be the ones the id names: a pack of other
// files, a Mac's own or anyone's, is no build of ours.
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

// A handshake server that slept reads the build its Mac named from the Mac's connection: only a
// build plainly named, and only when the connections it has agree.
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

// Found in review: a handshake server's Mac could name build after build, and the copy of the
// handshake server that serves many handshake servers loaded each at once, fetched each it did not
// know, and let go of the builds other handshake servers were using to hold names of nothing.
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

// Found in review: the handshake server checked a pack against its name when it fetched one, and
// not when it read the copy it had kept.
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
