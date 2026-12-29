import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, test } from 'bun:test'
import { app_file, app_page, handshake_headers, pair_first } from '../relay/handshake_app'
import { nothing_here } from '../relay/handshake_core'
import { page_guard_headers, pair_page } from '../server/http_gate'
import { kept_forget, kept_prefix, kept_write } from './kept'
import { page_turn } from './kept_page'

const origin = 'https://board.example'
const generation_id = 'n1-' + '0'.repeat(32)
const script = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8')

const html_of = (files: string[], generation = generation_id, mark = '') =>
  `<!doctype html><html data-board-native="true" data-board-generation="${generation}">` +
  `<head><meta name="yink-files" content="${files.join(' ')}"></head>` +
  `<body>${mark}</body></html>`

const url_path = (asked: Request | string) =>
  new URL(typeof asked === 'string' ? asked : asked.url, origin).pathname

type Fetcher = (request: Request | string, init?: RequestInit) => Promise<Response>
type Client = { messages: unknown[]; postMessage: (msg: unknown) => void }
type ShellApi = {
  page_refused?: (status: number) => boolean
  page_headers?: (sent: Headers) => Headers
  page_headers_same?: (a: Headers, b: Headers) => boolean
}

function shell_api(): ShellApi {
  const probe =
    script +
    '\n({ ' +
    'page_refused: typeof page_refused === "function" ? page_refused : undefined, ' +
    'page_headers: typeof page_headers === "function" ? page_headers : undefined, ' +
    'page_headers_same: typeof page_headers_same === "function" ? page_headers_same : undefined })'
  return runInNewContext(probe, {
    self: { location: { origin }, addEventListener() {}, clients: { matchAll: async () => [] } },
    caches: { open: async () => ({}), delete: async () => true },
    Request, Response, Headers, URL,
  }) as ShellApi
}

function cache_stores() {
  const stores = new Map<string, Map<string, Response>>()
  const key_of = (key: string | Request) =>
    new URL(typeof key === 'string' ? key : key.url, origin).href
  const cache_for = (name: string) => {
    let map = stores.get(name)
    if (!map) stores.set(name, (map = new Map()))
    return {
      match: async (key: string | Request) => map!.get(key_of(key))?.clone(),
      put: async (key: string | Request, value: Response) => void map!.set(key_of(key), value),
      keys: async () => [...map!.keys()].map((href) => new Request(href)),
      delete: async (key: string | Request) => map!.delete(key_of(key)),
    }
  }
  const caches = {
    open: async (name: string) => cache_for(name),
    delete: async (name: string) => stores.delete(name),
  }
  return { stores, caches }
}

function worker(fetcher: Fetcher) {
  const { stores, caches } = cache_stores()
  const clients: Client[] = []
  const client_open = (): Client => {
    const one: Client = { messages: [], postMessage: (msg) => void one.messages.push(msg) }
    clients.push(one)
    return one
  }
  let on_fetch: ((event: unknown) => void) | null = null
  let on_message: ((event: unknown) => void) | null = null
  runInNewContext(script, {
    self: {
      location: { origin },
      addEventListener: (type: string, run: (event: unknown) => void) => {
        if (type === 'fetch') on_fetch = run
        if (type === 'message') on_message = run
      },
      clients: { matchAll: async () => clients, get: async () => null },
      skipWaiting() {},
    },
    caches,
    fetch: fetcher,
    Request, Response, Headers, URL, ReadableStream, Uint8Array, setTimeout, clearTimeout,
  })

  const dispatch_fetch = (url: string, mode: 'navigate' | 'cors' = 'navigate') => {
    const request = new Request(origin + url)
    Object.defineProperty(request, 'mode', { value: mode })
    const waiting: Promise<unknown>[] = []
    let answered: Promise<Response> | undefined
    on_fetch!({
      request,
      waitUntil: (p: Promise<unknown>) => void waiting.push(Promise.resolve(p)),
      respondWith: (r: Response | Promise<Response>) => void (answered = Promise.resolve(r)),
    })
    return { answered, settled: () => Promise.all(waiting) }
  }
  const run = async (url: string, mode: 'navigate' | 'cors') => {
    const { answered, settled } = dispatch_fetch(url, mode)
    const response = answered ? await answered : null
    await settled()
    return response
  }
  const message = async (data: unknown, source: Client = client_open(), ports: Client[] = []) => {
    const waiting: Promise<unknown>[] = []
    on_message!({
      data,
      source,
      ports,
      waitUntil: (p: Promise<unknown>) => void waiting.push(Promise.resolve(p)),
    })
    await Promise.all(waiting)
    return source
  }
  const seed_media = () => {
    const media = new Map<string, Response>([
      [origin + '/api/picture?hash=abc', new Response('img', { status: 200 })],
    ])
    stores.set('board-media-1', media)
  }
  return {
    stores, client_open, dispatch_fetch, message, seed_media,
    open: (url = '/draw') => run(url, 'navigate'),
    asset: (url: string) => run(url, 'cors'),
    kept_page: () => stores.get('yink-app-1')?.get(origin + '/kept/page'),
    kept_code: () => stores.get('yink-app-1')?.get(origin + '/kept/code'),
  }
}

test('public/sw.js exposes page_refused for Mac and handshake refusal statuses', () => {
  const { page_refused } = shell_api()
  expect(typeof page_refused).toBe('function')
  for (const status of [401, 403, 404]) expect(page_refused!(status)).toBe(true)
  for (const status of [200, 204, 301, 302, 304, 400, 405, 408, 429, 500, 502, 503, 504]) {
    expect(page_refused!(status)).toBe(false)
  }
})

test('public/sw.js exposes page_headers keeping all sent headers except cookie and framing', () => {
  const { page_headers } = shell_api()
  expect(typeof page_headers).toBe('function')
  const sent = new Headers([
    ['content-type', 'text/html; charset=utf-8'],
    ['cache-control', 'no-store'],
    ['x-frame-options', 'DENY'],
    ['referrer-policy', 'no-referrer'],
    ['x-content-type-options', 'nosniff'],
    ['strict-transport-security', 'max-age=31536000'],
    ['cross-origin-resource-policy', 'same-origin'],
    ['content-security-policy', "default-src 'self'; frame-ancestors 'none'"],
    ['permissions-policy', 'camera=(), geolocation=()'],
    ['x-yink-guard', 'whole'],
    ['set-cookie', '__Host-tldraw-sync-device=secret; Path=/; HttpOnly; Secure'],
    ['content-encoding', 'br'],
    ['content-length', '42'],
    ['transfer-encoding', 'chunked'],
  ])
  const kept = page_headers!(sent)
  expect(kept).toBeInstanceOf(Headers)
  expect(kept).not.toBe(sent)
  for (const [name, value] of [
    ['content-type', 'text/html; charset=utf-8'],
    ['cache-control', 'no-store'],
    ['x-frame-options', 'DENY'],
    ['referrer-policy', 'no-referrer'],
    ['x-content-type-options', 'nosniff'],
    ['strict-transport-security', 'max-age=31536000'],
    ['cross-origin-resource-policy', 'same-origin'],
    ['content-security-policy', "default-src 'self'; frame-ancestors 'none'"],
    ['permissions-policy', 'camera=(), geolocation=()'],
    ['x-yink-guard', 'whole'],
  ] as const) {
    expect(kept.get(name)).toBe(value)
  }
  for (const dropped of ['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding']) {
    expect(kept.get(dropped)).toBeNull()
  }
  expect(sent.get('set-cookie')).not.toBeNull()
})

test('public/sw.js exposes page_headers_same comparing normalized header sets', () => {
  const { page_headers_same } = shell_api()
  expect(typeof page_headers_same).toBe('function')
  const a = new Headers({ 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin' })
  const b = new Headers({ 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' })
  const changed = new Headers({ 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' })
  const extra = new Headers({
    'x-frame-options': 'DENY',
    'referrer-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
  })
  expect(page_headers_same!(a, b)).toBe(true)
  expect(page_headers_same!(a, changed)).toBe(false)
  expect(page_headers_same!(a, extra)).toBe(false)
})

test('kept Mac page preserves all headers the Mac sent, including cache-control', async () => {
  const html = html_of(['/assets/app.js'])
  const mac_headers = {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    ...page_guard_headers,
  }
  const sw = worker(async (asked) =>
    url_path(asked) === '/assets/app.js'
      ? new Response('app()', { headers: { 'content-type': 'text/javascript' } })
      : new Response(html, { headers: mac_headers }),
  )
  await sw.open('/draw')
  const served = await sw.open('/draw')
  expect(served).not.toBeNull()
  for (const [name, value] of Object.entries(mac_headers)) {
    expect(served!.headers.get(name)).toBe(value)
  }
})

test('kept handshake page preserves every header app_page sent', async () => {
  const raw = '<!doctype html><html><head><meta name="yink-files" content="/assets/app.js"></head>'
  const pack = new Map<string, Uint8Array>([
    ['/index.html', new TextEncoder().encode(raw)],
    ['/assets/app.js', new TextEncoder().encode('app()')],
  ])
  const app = { id: 'a'.repeat(64), generation: generation_id }
  const expected = app_page(pack, app, null, false)
  const sw = worker(async (asked) =>
    url_path(asked) === '/assets/app.js'
      ? app_file(pack, '/assets/app.js', false)
      : app_page(pack, app, null, false),
  )
  await sw.open('/draw')
  const served = await sw.open('/s/0123456789abcdef/draw')
  expect(served).not.toBeNull()
  for (const [name, value] of expected.headers.entries()) {
    expect(served!.headers.get(name)).toBe(value)
  }
})

test('kept page preserves arbitrary future headers and exact server values verbatim', async () => {
  const html = html_of(['/assets/app.js'])
  const sent: Record<string, string> = {
    'content-type': 'text/html',
    'cache-control': 'no-store, private',
    'x-frame-options': 'SAMEORIGIN',
    'referrer-policy': 'strict-origin',
    'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
    'permissions-policy': 'microphone=(self), camera=()',
    'cross-origin-opener-policy': 'same-origin',
    'x-yink-policy': 'v2',
  }
  const sw = worker(async (asked) =>
    url_path(asked) === '/assets/app.js'
      ? new Response('app()')
      : new Response(html, { headers: sent }),
  )
  await sw.open('/draw')
  const served = await sw.open('/draw')
  for (const [name, value] of Object.entries(sent)) {
    expect(served!.headers.get(name)).toBe(value)
  }
})

test('kept page strips set-cookie and framing headers while keeping security headers', async () => {
  const html = html_of(['/assets/app.js'])
  const sw = worker(async (asked) =>
    url_path(asked) === '/assets/app.js'
      ? new Response('app()')
      : new Response(html, {
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            ...handshake_headers,
            'set-cookie': '__Host-tldraw-sync-device=0123456789abcdef; Path=/; HttpOnly; Secure',
            'content-encoding': 'gzip',
            'content-length': '12',
            'transfer-encoding': 'chunked',
          },
        }),
  )
  await sw.open('/draw')
  const served = await sw.open('/draw')
  for (const [name, value] of Object.entries(handshake_headers)) {
    expect(served!.headers.get(name)).toBe(value)
  }
  for (const dropped of ['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding']) {
    expect(served!.headers.get(dropped)).toBeNull()
  }
})

test('same HTML with changed headers refreshes cache without spurious newer reload', async () => {
  const html = html_of(['/assets/app.js'])
  let policy = 'v1'
  const sw = worker(async (asked) => {
    if (url_path(asked) === '/assets/app.js') return new Response('app()')
    return new Response(html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        ...page_guard_headers,
        'content-security-policy': `default-src 'self'; report-to ${policy}`,
        date: policy === 'v1' ? 'Thu, 17 Dec 2026 00:00:00 GMT' : 'Fri, 18 Dec 2026 00:00:00 GMT',
      },
    })
  })
  const page = sw.client_open()
  await sw.open('/draw')
  policy = 'v2'
  await sw.open('/draw')
  expect(page.messages).toEqual([])
  const third = await sw.open('/draw')
  expect(third!.headers.get('content-security-policy')).toBe("default-src 'self'; report-to v2")
})

test('a page open for days hears of a newer build when it asks, if the Mac is there', async () => {
  let build = html_of(['/assets/one.js'])
  let away = false
  const sw = worker(async (asked) => {
    if (away) throw new TypeError('no way there')
    return url_path(asked).startsWith('/assets/')
      ? new Response('app()')
      : new Response(build, { headers: { 'content-type': 'text/html' } })
  })
  await sw.open('/draw')
  const page = sw.client_open()
  const asks = { board_shown: `${generation_id}|/assets/one.js`, board_look: true }
  await sw.message(asks, page)
  expect(page.messages).toEqual([])

  build = html_of(['/assets/two.js'])
  away = true
  await sw.message(asks, page)
  expect(page.messages).toEqual([])
  expect(await sw.kept_page()!.clone().text()).toContain('/assets/one.js')

  away = false
  await sw.message(asks, page)
  expect(page.messages).toContainEqual({ board_page: 'newer' })
  expect(await sw.kept_page()!.clone().text()).toContain('/assets/two.js')
})

test('a page that asks is told when the look is over, with the Mac there or away', async () => {
  let build = html_of(['/assets/one.js'])
  let away = false
  const sw = worker(async (asked) => {
    if (away) throw new TypeError('no way there')
    return url_path(asked).startsWith('/assets/')
      ? new Response('app()')
      : new Response(build, { headers: { 'content-type': 'text/html' } })
  })
  await sw.open('/draw')
  const asks = { board_shown: `${generation_id}|/assets/one.js`, board_look: true }
  const kept: string[] = []
  const port: Client = {
    messages: [],
    postMessage: (said) => {
      port.messages.push(said)
      void sw.kept_page()!.clone().text().then((text) => kept.push(text))
    },
  }
  build = html_of(['/assets/two.js'])
  await sw.message(asks, sw.client_open(), [port])
  await Bun.sleep(0)
  expect(port.messages).toEqual([{ board_looked: true }])
  expect(kept[0]).toContain('/assets/two.js')
  away = true
  await sw.message(asks, sw.client_open(), [port])
  expect(port.messages.length).toBe(2)
})

test('direct Mac 403 refusal empties app and media caches and notifies open pages', async () => {
  const html = html_of(['/assets/app.js'])
  let paired = true
  const sw = worker(async (asked) => {
    if (url_path(asked) === '/assets/app.js') return new Response('app()')
    return paired
      ? new Response(html, { headers: { 'content-type': 'text/html', ...page_guard_headers } })
      : pair_page(false)
  })
  await sw.open('/draw')
  sw.seed_media()
  const page = sw.client_open()
  paired = false
  await sw.open('/draw')
  expect(sw.stores.has('yink-app-1')).toBe(false)
  expect(sw.stores.has('board-media-1')).toBe(false)
  expect(page.messages).toEqual([{ board_page: 'refused' }])
  const next = await sw.open('/draw')
  expect(next!.status).toBe(403)
})

test('handshake 404 and 401 refusals empty all caches and notify open pages', async () => {
  const html = html_of(['/assets/app.js'])
  for (const refusal of [
    () => new Response(nothing_here.words, { status: nothing_here.status }),
    () => new Response('Unauthorized', { status: 401 }),
  ]) {
    let paired = true
    const sw = worker(async (asked) => {
      if (url_path(asked) === '/assets/app.js') return new Response('app()')
      return paired
        ? new Response(html, { headers: { 'content-type': 'text/html', ...page_guard_headers } })
        : refusal()
    })
    await sw.open('/draw')
    sw.seed_media()
    const page = sw.client_open()
    paired = false
    await sw.open('/draw')
    expect(sw.stores.has('yink-app-1')).toBe(false)
    expect(sw.stores.has('board-media-1')).toBe(false)
    expect(page.messages).toEqual([{ board_page: 'refused' }])
  }
})

test('a transient 503 after a refusal does not hide refusal from board_shown', async () => {
  const html = html_of(['/assets/app.js'])
  let mode: 'ok' | 'refuse' | 'away' = 'ok'
  const sw = worker(async (asked) => {
    if (url_path(asked) === '/assets/app.js') return new Response('app()')
    if (mode === 'refuse') return pair_first()
    if (mode === 'away') return new Response('away', { status: 503 })
    return new Response(html, { headers: { 'content-type': 'text/html', ...page_guard_headers } })
  })
  await sw.open('/draw')
  mode = 'refuse'
  await sw.open('/draw')
  mode = 'away'
  await sw.open('/draw')
  const late = await sw.message({ board_shown: `${generation_id}|/assets/app.js` })
  expect(late.messages).toEqual([{ board_page: 'refused' }])
})

test('a stale in-flight 200 started before refusal cannot resurrect the cache', async () => {
  const html = html_of(['/assets/app.js'])
  const slow = Promise.withResolvers<Response>()
  let step = 0
  const sw = worker(async (asked) => {
    if (url_path(asked) === '/assets/app.js') return new Response('app()')
    step += 1
    if (step === 1) return new Response(html, { headers: { 'content-type': 'text/html' } })
    if (step === 2) return slow.promise
    return pair_page(false)
  })
  await sw.open('/draw')
  const first = sw.dispatch_fetch('/draw', 'navigate')
  await first.answered
  await sw.open('/draw')
  expect(sw.stores.has('yink-app-1')).toBe(false)
  slow.resolve(new Response(html, { headers: { 'content-type': 'text/html' } }))
  await first.settled()
  expect(sw.stores.has('yink-app-1')).toBe(false)
  expect(sw.kept_page()).toBeUndefined()
})

test('a stale in-flight 200 cannot overwrite a newer build and its headers', async () => {
  const v1 = html_of(['/assets/v1.js'], generation_id, 'v1')
  const v2 = html_of(['/assets/v2.js'], generation_id, 'v2')
  const started = Promise.withResolvers<void>()
  const slow = Promise.withResolvers<Response>()
  let step = 0
  const sw = worker(async (asked) => {
    const p = url_path(asked)
    if (p.startsWith('/assets/')) return new Response(p)
    step += 1
    if (step === 1) {
      started.resolve()
      return slow.promise
    }
    return new Response(v2, {
      headers: { 'content-type': 'text/html', ...page_guard_headers, 'x-yink-policy': 'v2' },
    })
  })
  const first = sw.dispatch_fetch('/draw', 'navigate')
  await started.promise
  await sw.open('/draw')
  slow.resolve(
    new Response(v1, {
      headers: { 'content-type': 'text/html', ...page_guard_headers, 'x-yink-policy': 'v1' },
    }),
  )
  await first.answered
  await first.settled()
  expect(await sw.kept_page()!.text()).toBe(v2)
  expect(sw.kept_page()!.headers.get('x-yink-policy')).toBe('v2')
})

test('board_keep leaves no pairing code cached when the computer refuses or is away', async () => {
  let refuse = true
  const sw = worker(async () =>
    refuse ? pair_page(false) : Promise.reject(new Error('offline')),
  )
  await sw.message({ board_keep: { code: 'a'.repeat(32) } })
  expect(sw.kept_code()).toBeUndefined()
  expect(sw.stores.has('yink-app-1')).toBe(false)

  refuse = false
  await sw.message({ board_keep: { code: 'b'.repeat(32) } })
  expect(sw.kept_code()).toBeUndefined()
})

test('baseline page_guard_headers stay kept on /draw and /s/<id>/draw', async () => {
  const html = html_of(['/assets/app.js'])
  const sw = worker(async (asked) =>
    url_path(asked) === '/assets/app.js'
      ? new Response('app()')
      : new Response(html, { headers: { 'content-type': 'text/html', ...page_guard_headers } }),
  )
  await sw.open('/draw')
  for (const path of ['/draw', '/s/0123456789abcdef/draw']) {
    const served = await sw.open(path)
    for (const [name, value] of Object.entries(page_guard_headers)) {
      expect(served!.headers.get(name)).toBe(value)
    }
  }
})

test('cached assets keep the headers the server sent', async () => {
  const raw = '<!doctype html><html><head><meta name="yink-files" content="/assets/app.js"></head>'
  const pack = new Map<string, Uint8Array>([
    ['/index.html', new TextEncoder().encode(raw)],
    ['/assets/app.js', new TextEncoder().encode('app()')],
  ])
  const app = { id: 'a'.repeat(64), generation: generation_id }
  let fetched = 0
  const sw = worker(async (asked) => {
    if (url_path(asked) === '/assets/app.js') {
      fetched += 1
      return app_file(pack, '/assets/app.js', false)
    }
    return app_page(pack, app, null, false)
  })
  await sw.open('/draw')
  const expected = app_file(pack, '/assets/app.js', false)
  const served = await sw.asset('/assets/app.js')
  expect(fetched).toBe(1)
  for (const [name, value] of expected.headers.entries()) {
    expect(served!.headers.get(name)).toBe(value)
  }
})

test('outages, redirects and non-app pages leave the kept shell intact', async () => {
  const html = html_of(['/assets/app.js'])
  let answer: () => Promise<Response> = async () =>
    new Response(html, { headers: { 'content-type': 'text/html', ...page_guard_headers } })
  const sw = worker(async (asked) =>
    url_path(asked) === '/assets/app.js' ? new Response('app()') : answer(),
  )
  await sw.open('/draw')
  sw.seed_media()
  const page = sw.client_open()
  const redirected = new Response(html, { status: 200 })
  Object.defineProperty(redirected, 'redirected', { value: true })
  const faults: (() => Promise<Response>)[] = [
    async () => new Response('away', { status: 503 }),
    async () => new Response('err', { status: 500 }),
    async () => Promise.reject(new Error('offline')),
    async () => redirected,
    async () => new Response('<html>portal</html>', { status: 200 }),
  ]
  for (const fault of faults) {
    answer = fault
    const served = await sw.open('/draw')
    expect(await served!.text()).toBe(html)
    expect(sw.kept_page()).toBeDefined()
    expect(sw.stores.has('board-media-1')).toBe(true)
    expect(page.messages).toEqual([])
  }
})

test('build upgrade notifies newer, keeps prior assets, and prunes older builds', async () => {
  const builds = [
    html_of(['/assets/v1.js'], generation_id, 'v1'),
    html_of(['/assets/v2.js'], generation_id, 'v2'),
    html_of(['/assets/v3.js'], generation_id, 'v3'),
  ]
  let current = 0
  const sw = worker(async (asked) => {
    const p = url_path(asked)
    if (p.startsWith('/assets/')) return new Response(p)
    return new Response(builds[current]!, {
      headers: { 'content-type': 'text/html', ...page_guard_headers },
    })
  })
  const page = sw.client_open()
  await sw.open('/draw')
  current = 1
  await sw.open('/draw')
  expect(page.messages).toEqual([{ board_page: 'newer' }])
  current = 2
  await sw.open('/draw')
  const kept_keys = [...(sw.stores.get('yink-app-1')?.keys() ?? [])]
  expect(kept_keys).not.toContain(origin + '/assets/v1.js')
  expect(kept_keys).toContain(origin + '/assets/v2.js')
  expect(kept_keys).toContain(origin + '/assets/v3.js')
})

test('missing asset keeps prior build whole; guest navigation bypasses cache', async () => {
  const v1 = html_of(['/assets/v1.js'], generation_id, 'one')
  const v2 = html_of(['/assets/v2.js'], generation_id, 'two')
  let build = 1
  const sw = worker(async (asked) => {
    const p = url_path(asked)
    if (p === '/assets/v1.js') return new Response('v1')
    if (p === '/assets/v2.js') return new Response('missing', { status: 503 })
    return new Response(build === 1 ? v1 : v2, {
      headers: { 'content-type': 'text/html', ...page_guard_headers },
    })
  })
  await sw.open('/draw')
  build = 2
  await sw.open('/draw')
  expect(await sw.kept_page()!.text()).toBe(v1)
  expect(await sw.open('/draw?guest=token')).toBeNull()
})

test('re-pairing after a refusal restores keeping and clears refused state', async () => {
  const html = html_of(['/assets/app.js'])
  let paired = true
  const sw = worker(async (asked) => {
    if (url_path(asked) === '/assets/app.js') return new Response('app()')
    return paired
      ? new Response(html, { headers: { 'content-type': 'text/html', ...page_guard_headers } })
      : pair_page(false)
  })
  await sw.open('/draw')
  paired = false
  await sw.open('/draw')
  expect(sw.stores.has('yink-app-1')).toBe(false)
  paired = true
  await sw.open('/draw')
  expect(sw.kept_page()).toBeDefined()
  const shown = await sw.message({ board_shown: `${generation_id}|/assets/app.js` })
  expect(shown.messages).toEqual([])
})

test('page side always forgets kept data on refusal even when touched', () => {
  expect(page_turn('refused', true, 99_000, 100_000)).toBe('forget')
  expect(page_turn('newer', true, null, 100_000)).toBe('stay')
  const held = new Map<string, string>([['draft', 'keep']])
  const store = () => ({
    get length() { return held.size },
    key: (i: number) => [...held.keys()][i] ?? null,
    getItem: (k: string) => held.get(k) ?? null,
    setItem: (k: string, v: string) => void held.set(k, v),
    removeItem: (k: string) => void held.delete(k),
  })
  kept_write('home', '[]', store)
  expect(held.has(kept_prefix + 'home')).toBe(true)
  kept_forget(store)
  expect([...held.keys()]).toEqual(['draft'])
})

test('refreshing only headers keeps the previous build available to open pages', async () => {
  let build = 1
  let policy = 'first'
  const sw = worker(async (asked) => {
    const path = url_path(asked)
    if (path.startsWith('/assets/')) return new Response(path, { status: build === 3 ? 404 : 200 })
    return new Response(html_of([`/assets/v${build}.js`]), { headers: { 'x-policy': policy } })
  })
  await sw.open()
  build = 2
  await sw.open()
  const page = sw.client_open()
  policy = 'second'
  await sw.open()
  expect(sw.kept_page()!.headers.get('x-policy')).toBe('second')
  expect(page.messages).toEqual([])
  build = 3
  expect((await sw.asset('/assets/v1.js'))!.status).toBe(200)
})

test('keeping a paired page twice needs one fetch and the icon still opens offline', async () => {
  const html = html_of(['/assets/app.js'])
  let visits = 0
  const sw = worker(async (asked) => {
    if (url_path(asked) === '/assets/app.js') return new Response('app()')
    if (++visits > 1) throw new Error('offline')
    return new Response(html)
  })
  const code = 'a'.repeat(32)
  await sw.message({ board_keep: { code } })
  await sw.message({ board_keep: { code } })
  expect(visits).toBe(1)
  expect(await (await sw.open('/draw?device=' + code))!.text()).toBe(html)
})

test('a refusal need not wait for a file and its late arrival cannot keep a code', async () => {
  const requested = Promise.withResolvers<void>()
  const file = Promise.withResolvers<Response>()
  let visits = 0
  const sw = worker(async (asked) => {
    if (url_path(asked) === '/assets/app.js') {
      requested.resolve()
      return file.promise
    }
    return ++visits === 1 ? new Response(html_of(['/assets/app.js'])) : pair_first()
  })
  const saving = sw.message({ board_keep: { code: 'a'.repeat(32) } })
  await requested.promise
  await sw.open()
  expect(sw.stores.has('yink-app-1')).toBe(false)
  file.resolve(new Response('app()'))
  await saving
  expect(sw.stores.has('yink-app-1')).toBe(false)
  const late = await sw.message({ board_shown: `${generation_id}|/assets/app.js` })
  expect(late.messages).toEqual([{ board_page: 'refused' }])
})
