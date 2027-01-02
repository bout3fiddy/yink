import { expect, test } from 'bun:test'
import { press_fresh } from './home_press'
import { looks_parse, looks_with } from './home_snapshot'
import { kept_chars_max, kept_forget, kept_json, kept_prefix, kept_read, kept_write } from './kept'
import { page_turn } from './kept_page'

function storage(full = false) {
  const held = new Map<string, string>()
  const store = {
    get length() {
      return held.size
    },
    key: (i: number) => [...held.keys()][i] ?? null,
    getItem: (name: string) => held.get(name) ?? null,
    setItem: (name: string, value: string) => {
      if (full) throw new Error('QuotaExceededError')
      held.set(name, value)
    },
    removeItem: (name: string) => void held.delete(name),
  }
  return { held, at: () => store }
}

test('an answer is kept and read again by its own parser', () => {
  const { at } = storage()
  kept_write('latest', '{"n":1}', at)
  expect(kept_read('latest', kept_json, at)).toEqual({ n: 1 })
  expect(kept_read('latest', () => null, at)).toBeNull()
  expect(kept_read('sessions', kept_json, at)).toBeNull()
})

test('an answer that cannot be kept leaves no older one in its place', () => {
  const roomy = storage()
  kept_write('latest', 'old', roomy.at)
  kept_write('latest', 'x'.repeat(kept_chars_max + 1), roomy.at)
  expect(roomy.held.size).toBe(0)

  const full = storage(true)
  full.held.set(kept_prefix + 'latest', 'old')
  kept_write('latest', 'new', full.at)
  expect(full.held.size).toBe(0)
})

test('storage that is refused is as none', () => {
  const refused = () => {
    throw new Error('SecurityError')
  }
  kept_write('latest', 'x', refused)
  kept_forget(refused)
  expect(kept_read('latest', kept_json, refused)).toBeNull()
})

test('forgetting takes what is kept of the computer and nothing else', () => {
  const { held, at } = storage()
  for (const name of ['latest', 'sessions', 'home']) kept_write(name, 'x', at)
  held.set('tldraw-sync.chat.1', 'a draft')
  kept_forget(at)
  expect([...held.keys()]).toEqual(['tldraw-sync.chat.1'])
})

test('Home is kept upright and on its side, the last look of each', () => {
  const look = (width: number, html: string) => ({ width, html, styles: 'a.css' })
  const two = looks_with(looks_with([look(390, 'old')], look(844, 'side')), look(390, 'new'))
  expect(two.map((one) => one.html)).toEqual(['new', 'side'])
  expect(looks_with(two, look(1024, 'wide')).map((one) => one.width)).toEqual([1024, 390])
  expect(looks_parse(JSON.stringify(two))).toEqual(two)
  expect(looks_parse('[{"width":1}]')).toBeNull()
  expect(looks_parse('nonsense')).toBeNull()
})

test('a newer build takes an untouched page once; a refusal always empties the device', () => {
  expect(page_turn('newer', false, null, 100_000)).toBe('reload')
  expect(page_turn('newer', true, null, 100_000)).toBe('stay')
  expect(page_turn('newer', false, 99_000, 100_000)).toBe('stay')
  expect(page_turn('newer', false, 60_000, 100_000)).toBe('reload')
  expect(page_turn('refused', true, 99_000, 100_000)).toBe('forget')
})

test('a press on the picture of Home is not answered long after', () => {
  expect(press_fresh(0, 200)).toBe(true)
  expect(press_fresh(0, 3001)).toBe(false)
})

test('a refused device forgets the page names kept in visit history', async () => {
  const { kept_refuse } = await import('./kept')
  const { page_visit_keep } = await import('./page_visits')
  const values = new Map<string, string>()
  const store: Storage = {
    get length() {
      return values.size
    },
    clear: () => void values.clear(),
    key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
  }
  const board = '0123456789abcdef'
  page_visit_keep(board, 'page:secret', 1_000, () => store, 'Secret page name')
  const kept = new Map<string, string>([
    [kept_prefix + 'latest', 'host answer'],
    ['tldraw-sync.chat.1', 'a draft'],
  ])
  const window_before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        get length() {
          return kept.size + values.size
        },
        key: (i: number) => [...kept.keys(), ...values.keys()][i] ?? null,
        getItem: (name: string) => kept.get(name) ?? values.get(name) ?? null,
        setItem: (name: string, value: string) => void values.set(name, value),
        removeItem: (name: string) => void (kept.delete(name), values.delete(name)),
      },
    },
  })
  try {
    kept_refuse()
    expect([...kept.keys()]).toEqual(['tldraw-sync.chat.1'])
    expect([...values.keys()]).toEqual([])
  } finally {
    if (window_before) Object.defineProperty(globalThis, 'window', window_before)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
const window_with = (room: ReturnType<typeof storage>, extra = {}) => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true,
    value: { localStorage: room.at(), addEventListener() {}, ...extra } })
  return () => prior
    ? Object.defineProperty(globalThis, 'window', prior)
    : Reflect.deleteProperty(globalThis, 'window')
}
const flush = async (n = 80) => { for (let i = 0; i < n; i += 1) await Promise.resolve() }
function pair_local(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    [`${kept_prefix}latest`]: 'host', 'yink.data-feed.v1.0123456789abcdef': 'rows',
    'yink.chat.drawn.0123456789abcdef': 'drawn', 'tldraw-sync.chat.1': 'a draft',
    'tldraw-sync.device': 'a'.repeat(64), ...extra,
    getItem(this: Record<string, unknown>, n: string) { return this[n] ?? null },
    setItem(this: Record<string, unknown>, n: string, v: string) { this[n] = v },
    removeItem(this: Record<string, unknown>, n: string) { delete this[n] },
  }
}
async function pair_script(local: object, fetch: () => Promise<Response>, reload: () => void) {
  const { runInNewContext } = await import('node:vm')
  const { pair_page } = await import('../server/http_gate')
  const html = await pair_page(false).text()
  for (const m of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
    runInNewContext(m[1]!, { localStorage: local, fetch, location: { reload },
      sessionStorage: { getItem: () => null, setItem() {} },
      caches: { delete: async () => true } })
  }
}
test('a refused device forgets host rows but keeps guest strokes', async () => {
  const { kept_refuse } = await import('./kept')
  const room = storage()
  room.held.set('yink.data-feed.v1.0123456789abcdef', '{"secret":"board-row"}')
  const restore = window_with(room)
  try {
    kept_refuse()
    kept_write('strokes.guest:0123456789abcdef', '{"rows":{}}', room.at)
    expect([...room.held.keys()]).toEqual([
      'yink.refused.signal', 'yink.kept.strokes.guest:0123456789abcdef'])
  } finally { restore() }
})
test('the pair page clears host data before restore settles and keeps it on pairing', async () => {
  const pending = pair_local({ 'yink.refused.signal': 'old' })
  let reloads = 0
  await pair_script(pending, () => new Promise(() => {}), () => void reloads++)
  expect([pending['yink.refused.signal'], pending['tldraw-sync.chat.1']]).toEqual(['1', 'a draft'])
  expect(Object.keys(pending).filter((n) => n.startsWith('yink.') &&
    n !== 'yink.refused.signal')).toEqual([])
  const paired = pair_local()
  await pair_script(paired, async () => new Response(null, { status: 204 }),
    () => void reloads++)
  await flush(20)
  expect([reloads, paired['yink.refused.signal'], paired['yink.data-feed.v1.0123456789abcdef'],
    paired['yink.chat.drawn.0123456789abcdef']]).toEqual([1, undefined, 'rows', 'drawn'])
})
test('a feed reply that lands after refusal keeps no rows', async () => {
  const { DataFeedStore } = await import('./data_feed')
  const { kept_refuse } = await import('./kept')
  const room = storage()
  const restore = window_with(room)
  const prior_fetch = globalThis.fetch
  let release!: (res: Response) => void
  globalThis.fetch = (() => new Promise<Response>((r) => { release = r })) as unknown as
    typeof fetch
  const feed = new DataFeedStore('0123456789abcdef')
  feed.register('runs', 'SELECT secret FROM t', {})
  try {
    await flush(20)
    kept_refuse()
    release(Response.json({ feed: 'runs', rev: 1, updated_ms: 1000,
      results: { q0: { ok: true, rows: [{ secret: 'board-row' }] } } }))
    await flush()
    expect([...feed.results.get().values()]).toEqual([])
  } finally {
    feed.dispose()
    globalThis.fetch = prior_fetch
    restore()
  }
})
test('a refused page reloads again after pairing when session storage refuses writes', async () => {
  const { refusal_reload, refusal_reload_clear } = await import('./kept')
  const held = new Map<string, string>()
  let reloads = 0
  const refused = {
    name: '',
    location: { reload: () => void (reloads += 1) },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: {
      getItem: (name: string) => held.get(name) ?? null,
      setItem() { throw new Error('QuotaExceededError') },
      removeItem: (name: string) => void held.delete(name),
    },
    addEventListener() {},
    setTimeout, clearTimeout,
  }
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const caches_before = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: refused })
  Object.defineProperty(globalThis, 'caches', {
    configurable: true, value: { delete: async () => true },
  })
  try {
    refusal_reload()
    await flush(20)
    expect(reloads).toBe(1)
    refusal_reload_clear()
    refusal_reload()
    await flush(20)
    expect(reloads).toBe(2)
  } finally {
    if (before) Object.defineProperty(globalThis, 'window', before)
    else Reflect.deleteProperty(globalThis, 'window')
    if (caches_before) Object.defineProperty(globalThis, 'caches', caches_before)
    else Reflect.deleteProperty(globalThis, 'caches')
  }
})
