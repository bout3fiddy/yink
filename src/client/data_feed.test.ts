import { afterEach, expect, jest, test } from 'bun:test'
import { DataFeedStore } from './data_feed'

const real_fetch = globalThis.fetch
const settled = async () => {
  for (let i = 0; i < 50; i += 1) await Promise.resolve()
}
const reply = (rows: readonly Record<string, number>[]) =>
  Response.json({
    feed: 'runs',
    rev: 1,
    updated_ms: 1000,
    results: { q0: { ok: true, rows } },
  })

afterEach(() => {
  globalThis.fetch = real_fetch
  jest.useRealTimers()
})

test('a failed feed question is asked again until its rows show', async () => {
  jest.useFakeTimers()
  let asks = 0
  globalThis.fetch = (async () => {
    asks += 1
    if (asks === 1) return new Response('{}', { status: 503 })
    if (asks === 2) throw new TypeError('The line lost this request.')
    return reply([{ v: 7 }])
  }) as unknown as typeof fetch
  const store = new DataFeedStore('sess')
  const { key, unregister } = store.register('runs', 'SELECT v FROM t', {})
  try {
    await settled()
    for (let step = 0; step < 40; step += 1) {
      jest.advanceTimersByTime(1_000)
      await settled()
    }
    const result = store.results.get().get(key)
    expect(result?.ok && result.rows).toEqual([{ v: 7 }])
    expect(asks).toBe(3)
  } finally {
    unregister()
    store.dispose()
  }
})

test('an answered question shows its rows without asking again', async () => {
  let asks = 0
  globalThis.fetch = (async () => {
    asks += 1
    return reply([{ v: 3 }])
  }) as unknown as typeof fetch
  const store = new DataFeedStore('sess')
  const { key, unregister } = store.register('runs', 'SELECT v FROM t', {})
  try {
    await settled()
    const result = store.results.get().get(key)
    expect(result?.ok && result.rows).toEqual([{ v: 3 }])
    expect(asks).toBe(1)
  } finally {
    unregister()
    store.dispose()
  }
})

test('an extreme anchored shape opens the board at a finite camera', async () => {
  const { Box } = await import('tldraw')
  const saved = {
    document: globalThis.document,
    getComputedStyle: globalThis.getComputedStyle,
    KeyframeEffect: globalThis.KeyframeEffect,
    Animation: globalThis.Animation,
  }
  Object.assign(globalThis, {
    document: { documentElement: {} },
    getComputedStyle: () => ({
      getPropertyValue: (name: string) => (name === '--open' ? '280ms' : ''),
    }),
    KeyframeEffect: class {
      getComputedTiming() {
        return { progress: null }
      }
    },
    Animation: class {
      currentTime = 0
    },
  })
  jest.useFakeTimers()
  try {
    const bounds = new Box(2 ** 53, 0, 1e308, 100)
    const shape = {
      id: 'shape:big',
      meta: { view_anchor: { id: 'big', label: 'Big', order: 0, home: true } },
    }
    let camera = { x: 0, y: 0, z: 1 }
    const ticks = new Set<(ms: number) => void>()
    const editor = {
      getCurrentPageShapes: () => [shape],
      getOnlySelectedShape: () => null,
      getShapePageBounds: (id: string) => (id === shape.id ? bounds : undefined),
      getCamera: () => camera,
      setCamera: (next: { x: number; y: number; z: number }) => {
        camera = { x: next.x, y: next.y, z: next.z }
      },
      getViewportScreenBounds: () => ({ w: 900, h: 600 }),
      on: (name: string, fn: (ms: number) => void) => {
        if (name === 'tick') ticks.add(fn)
      },
      off: (name: string, fn: (ms: number) => void) => {
        if (name === 'tick') ticks.delete(fn)
      },
    } as never
    const store = new DataFeedStore('extreme')
    try {
      store.attach(editor)
      expect(() => store.go('big')).not.toThrow()
      for (const tick of [...ticks]) tick(10_000)
      expect([camera.x, camera.y, camera.z].every(Number.isFinite)).toBe(true)
      expect(camera.z).toBeGreaterThan(0)
    } finally {
      store.dispose()
    }
  } finally {
    Object.assign(globalThis, saved)
  }
})

function feed_editor(shape: object) {
  return {
    getCurrentPageShapes: () => [shape],
    getOnlySelectedShape: () => null,
    on: () => {},
    off: () => {},
    getCamera: () => ({ x: 0, y: 0, z: 1 }),
    setCamera: () => {},
    getShapePageBounds: () => null,
    getViewportScreenBounds: () => ({ w: 900, h: 600 }),
  } as never
}

const ping_text = (rev: number, updated_ms: number) =>
  `event: rev\ndata: ${JSON.stringify({ feed: 'runs', rev, updated_ms })}\n\n`

test('a backward wall clock step does not freeze a live feed on stale rows', async () => {
  const encoder = new TextEncoder()
  const stream: { current: ReadableStreamDefaultController<Uint8Array> | null } = { current: null }
  let state = { rev: 1, updated_ms: 1_700_000_100_000, v: 1 }
  const shape = {
    id: 'shape:feed',
    meta: { widget: { kind: 'table', feed: 'runs', sql: 'SELECT v FROM t' } },
  }
  globalThis.fetch = (async (input: unknown) => {
    if (String(input).includes('/api/feeds/stream')) {
      const body = new ReadableStream<Uint8Array>({ start: (c) => void (stream.current = c) })
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }
    return Response.json({
      feed: 'runs',
      rev: state.rev,
      updated_ms: state.updated_ms,
      results: { q0: { ok: true, rows: [{ v: state.v }] } },
    })
  }) as unknown as typeof fetch
  const store = new DataFeedStore('backward-clock')
  let unregister: (() => void) | null = null
  try {
    store.attach(feed_editor(shape))
    await settled()
    stream.current!.enqueue(encoder.encode(ping_text(1, 1_700_000_100_000)))
    const { key, unregister: stop } = store.register('runs', 'SELECT v FROM t', {})
    unregister = stop
    await settled()
    const shown = () => {
      const result = store.results.get().get(key)
      return result?.ok ? (result.rows[0] as { v: number }).v : null
    }
    expect(shown()).toBe(1)
    state = { rev: 2, updated_ms: 1_700_000_200_000, v: 2 }
    stream.current!.enqueue(encoder.encode(ping_text(2, 1_700_000_200_000)))
    await settled()
    expect(shown()).toBe(2)
    state = { rev: 3, updated_ms: 1_700_000_050_000, v: 3 }
    stream.current!.enqueue(encoder.encode(ping_text(3, 1_700_000_050_000)))
    await settled()
    expect(shown()).toBe(3)
  } finally {
    unregister?.()
    store.dispose()
    stream.current?.close()
  }
})

import { sql_param_names } from './data_feed'

test('query parameters survive quotes and comments', () => {
  const sql = [
    `SELECT "it's done", \`owner's note\`, [buyer's mark]`,
    'FROM runs',
    "WHERE day = :day AND note = ':not_a_param'",
    "-- :line_comment '",
    "/* :block_comment ' */",
    'AND kind = :kind',
  ].join('\n')
  expect(sql_param_names(sql)).toEqual(['day', 'kind'])
})

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import { DataFeedStore as FeedStore, use_feed_query } from './data_feed'
import { row_act } from './data_widget_parts'

test('legal parameter names stay own values through widget actions and defaults', async () => {
  const win = new Window({ url: 'http://localhost/' })
  const values = {
    window: win, document: win.document, navigator: win.navigator,
    HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node,
    localStorage: win.localStorage, ResizeObserver: win.ResizeObserver,
    MutationObserver: win.MutationObserver, getComputedStyle: win.getComputedStyle,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (n: number) => clearTimeout(n),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const saved = Object.entries(values).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  const real_fetch = globalThis.fetch
  const bodies: { queries: { params: Record<string, unknown> }[] }[] = []
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as (typeof bodies)[number]
    bodies.push(body)
    const own = Object.prototype.hasOwnProperty.call(body.queries[0]!.params, '__proto__')
    const rows = own ? [{ label: 'mon' }] : [{ label: 'mon' }, { label: 'tue' }]
    return Response.json({
      feed: 'runs', rev: 1, updated_ms: 1000, results: { q0: { ok: true, rows } },
    })
  }) as unknown as typeof fetch
  const store = new FeedStore('__proto__')
  const defaults = JSON.parse('{"__proto__":"mon","constructor":"first"}')
  const params = JSON.parse('{"__proto__":"mon"}') as Record<string, string>
  const sql = 'SELECT day AS label FROM runs WHERE (:__proto__ IS NULL OR day = :__proto__)'
  function Probe() {
    const result = use_feed_query(store, 'runs', sql, params)
    const rows = result?.ok ? (result.rows as { label: string }[]) : []
    return createElement('span', null, rows.map((row) => row.label).join(''))
  }
  const box = win.document.createElement('div')
  const root = createRoot(box as unknown as Element)
  try {
    store.attach(feed_editor({ id: 'shape:defaults', meta: { state_defaults: defaults } }))
    await act(async () => {
      root.render(createElement(Probe))
    })
    for (let i = 0; i < 50 && bodies.length === 0; i += 1) {
      await act(async () => {
        await settled()
      })
    }
    expect(bodies.length).toBe(1)
    expect(Object.hasOwn(bodies[0]!.queries[0]!.params, '__proto__')).toBe(true)
    expect(box.textContent).toBe('mon')
    expect(store.state.get()['__proto__']).toBe('mon')
    expect(store.state.get()['constructor']).toBe('first')
    await act(async () => {
      row_act(store, {
        set_key: 'day', set_val: 'mon', set_key_2: '__proto__', set_val_2: 'tue',
      })
    })
    expect(store.state.get()['day']).toBe('mon')
    expect(store.state.get()['__proto__']).toBe('tue')
  } finally {
    try { await act(async () => root.unmount()) } catch {}
    store.dispose()
    globalThis.fetch = real_fetch
    win.close()
    for (const [key, prior] of [...saved].reverse()) prior
      ? Object.defineProperty(globalThis, key, prior)
      : Reflect.deleteProperty(globalThis, key)
  }
})

test('a timed out feed question is asked again until its rows show', async () => {
  jest.useFakeTimers()
  let asks = 0
  globalThis.fetch = (async () => {
    asks += 1
    if (asks === 1) {
      return Response.json({
        feed: 'runs',
        rev: 1,
        updated_ms: 1000,
        results: { q0: { ok: false, error: 'Query did not finish in time.' } },
      })
    }
    return reply([{ v: 9 }])
  }) as unknown as typeof fetch
  const store = new DataFeedStore('timeout')
  const { key, unregister } = store.register('runs', 'SELECT v FROM t', {})
  try {
    await settled()
    expect(asks).toBe(1)
    for (let step = 0; step < 40; step += 1) {
      jest.advanceTimersByTime(1_000)
      await settled()
    }
    const result = store.results.get().get(key)
    expect(result?.ok && result.rows).toEqual([{ v: 9 }])
    expect(asks).toBe(2)
  } finally {
    unregister()
    store.dispose()
  }
})

test('only a view move that happens is recorded in the back stack', async () => {
  const { Box } = await import('tldraw')
  const stubs = {
    document: { documentElement: {} },
    getComputedStyle: () => ({
      getPropertyValue: (name: string) => (name === '--open' ? '0ms' : ''),
    }),
    KeyframeEffect: class {
      getComputedTiming() {
        return { progress: null }
      }
    },
    Animation: class {
      currentTime = 0
    },
  }
  const saved = Object.entries(stubs).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  const anchor = (id: string, label: string, order: number, home = false) => ({
    id: `shape:${id}`,
    meta: { view_anchor: { id, label, order, home } },
  })
  const shapes = [anchor('home', 'Home', 0, true), anchor('desk', 'Desk', 1)]
  let camera = { x: 11, y: 22, z: 1 }
  const editor = {
    getCurrentPageShapes: () => shapes,
    getOnlySelectedShape: () => null,
    getShapePageBounds: () => new Box(0, 0, 400, 300),
    getCamera: () => camera,
    setCamera: (next: { x: number; y: number; z: number }) => {
      camera = { x: next.x, y: next.y, z: next.z }
    },
    getViewportScreenBounds: () => ({ w: 900, h: 600 }),
    on: () => {},
    off: () => {},
  } as never
  const store = new DataFeedStore('history-move')
  try {
    store.attach(editor)
    store.go('desk')
    expect(store.active_view.get()).toBe('desk')
    expect(store.history.get().map((h) => h.view)).toEqual(['all'])

    store.go('not-a-view')
    store.go('not-a-view')
    expect(store.history.get().map((h) => h.view)).toEqual(['all'])
    expect(store.active_view.get()).toBe('desk')

    store.back()
    expect(store.active_view.get()).toBe('all')
    expect(store.history.get()).toHaveLength(0)
  } finally {
    store.dispose()
    for (const [key, prior] of [...saved].reverse())
      prior
        ? Object.defineProperty(globalThis, key, prior)
        : Reflect.deleteProperty(globalThis, key)
  }
})

test('SQLite-valid named parameters survive client extraction and server compilation', async () => {
  const { compile_readonly_sql } = await import('../shared/data_feed')
  const { Database } = await import('bun:sqlite')
  const names = ['größe', '1', 'a$b', '::a', 'a::b', 'é']
  const db = new Database(':memory:')
  try {
    for (const name of names) {
      const sql = `SELECT :${name} AS v`
      expect(sql_param_names(sql)).toEqual([name])
      const compiled = compile_readonly_sql(sql, { [name]: 7 })
      expect(compiled.ok).toBe(true)
      if (!compiled.ok) continue
      expect(compiled.param_names).toEqual([name])
      expect(compiled.args).toEqual([7])
      expect(compiled.sql).toBe('SELECT ? AS v')
      expect(db.query(compiled.sql).all(...compiled.args)).toEqual([{ v: 7 }])
    }
  } finally {
    db.close()
  }
})

test('a patched numeric value is stored as its text like every other state value', () => {
  const store = new DataFeedStore('numeric-patch')
  try {
    store.patch({ code: 7 as unknown as string })
    expect(store.state.get().code).toBe('7')
    store.patch({ code: 0 as unknown as string })
    expect(store.state.get().code).toBe('0')
    store.patch({ code: '7' })
    expect(store.state.get().code).toBe('7')
  } finally {
    store.dispose()
  }
})

test('widgets on one page are all asked within the query body limit', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { Database } = await import('bun:sqlite')
  const { SqliteFeedStore } = await import('../server/sqlite_feed')
  const { feed_route } = await import('../server/http_feeds')
  const { feed_body_bytes_max } = await import('../shared/data_feed')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feed-widgets-'))
  const db = new Database(path.join(dir, 'runs.sqlite'))
  db.exec('CREATE TABLE t (v INTEGER); INSERT INTO t VALUES (7);')
  db.close()
  const feed = new SqliteFeedStore(dir)
  const sizes: number[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sizes.push(new TextEncoder().encode(String(init?.body)).byteLength)
    const request = new Request(`http://localhost${String(input)}`, init)
    return feed_route(request, new URL(request.url), feed)
  }) as unknown as typeof fetch
  const store = new DataFeedStore('widget-body-limit')
  const keys: string[] = []
  const stops: (() => void)[] = []
  try {
    for (let i = 0; i < 40; i += 1) {
      const asked = store.register('runs', `SELECT v FROM t /*${'x'.repeat(3850)}${i}*/`, {})
      keys.push(asked.key)
      stops.push(asked.unregister)
    }
    const huge = store.register('runs', 'SELECT v FROM t WHERE w = :w', {
      w: 'x'.repeat(140_000),
    })
    keys.push(huge.key)
    stops.push(huge.unregister)
    for (let round = 0; round < 100 && sizes.length < 2; round += 1) {
      await settled()
      await new Promise((done) => setTimeout(done, 0))
    }
    expect(sizes.length).toBeGreaterThan(1)
    expect(sizes.every((size) => size <= feed_body_bytes_max)).toBe(true)
    for (const key of keys.slice(0, 40)) {
      const result = store.results.get().get(key)
      expect(result?.ok && result.rows).toEqual([{ v: 7 }])
    }
    expect(store.results.get().get(huge.key)?.ok).toBe(false)
  } finally {
    for (const stop of stops) stop()
    store.dispose()
    feed.close()
    globalThis.fetch = real_fetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a temporary query failure keeps the rows already shown', async () => {
  jest.useFakeTimers()
  const encoder = new TextEncoder()
  const stream: { current: ReadableStreamDefaultController<Uint8Array> | null } = { current: null }
  const shape = {
    id: 'shape:feed',
    meta: { widget: { kind: 'table', feed: 'runs', sql: 'SELECT v FROM t' } },
  }
  let asks = 0
  let rev = 1
  globalThis.fetch = (async (input: unknown) => {
    if (String(input).includes('/api/feeds/stream')) {
      const body = new ReadableStream<Uint8Array>({ start: (c) => void (stream.current = c) })
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    asks += 1
    if (asks === 2) {
      return Response.json({
        feed: 'runs',
        rev,
        updated_ms: rev * 1000,
        results: { q0: { ok: false, error: 'Query did not finish in time.' } },
      })
    }
    return Response.json({
      feed: 'runs',
      rev,
      updated_ms: rev * 1000,
      results: { q0: { ok: true, rows: [{ v: asks }] } },
    })
  }) as unknown as typeof fetch
  const ping = (next: number) => {
    rev = next
    const said = { feed: 'runs', rev: next, updated_ms: next * 1000 }
    stream.current!.enqueue(encoder.encode(`event: rev\ndata: ${JSON.stringify(said)}\n\n`))
  }
  const store = new DataFeedStore('timeout-keeps-rows')
  let unregister: (() => void) | null = null
  try {
    store.attach(feed_editor(shape))
    await settled()
    ping(1)
    const { key, unregister: stop } = store.register('runs', 'SELECT v FROM t', {})
    unregister = stop
    await settled()
    expect(store.results.get().get(key)).toEqual({ ok: true, rows: [{ v: 1 }] })
    ping(2)
    await settled()
    expect(asks).toBe(2)
    const held = store.results.get().get(key)
    expect(held?.ok && held.rows).toEqual([{ v: 1 }])
    for (let step = 0; step < 10 && asks < 3; step += 1) {
      jest.advanceTimersByTime(1_000)
      await settled()
    }
    const next = store.results.get().get(key)
    expect(next?.ok && next.rows).toEqual([{ v: 3 }])
  } finally {
    unregister?.()
    store.dispose()
    stream.current?.close()
  }
})

test('a lost feed answer is said in the widget until rows arrive', async () => {
  jest.useFakeTimers()
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { Window } = await import('happy-dom')
  const { use_feed_query, feed_problem, DataFeedContext } = await import('./data_feed')
  const win = new Window({ url: 'http://localhost/' })
  const stubs: [string, unknown][] = [
    ['window', win], ['document', win.document], ['navigator', win.navigator],
    ['HTMLElement', win.HTMLElement], ['Element', win.Element], ['Node', win.Node],
    ['localStorage', win.localStorage], ['IS_REACT_ACT_ENVIRONMENT', true],
  ]
  const saved = stubs.map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  const real_fetch = globalThis.fetch
  let asks = 0
  globalThis.fetch = (async () => {
    asks += 1
    if (asks === 1) throw new TypeError('The line lost this request.')
    return reply([{ v: 7 }])
  }) as unknown as typeof fetch
  const store = new DataFeedStore('lost-answer')
  function Probe() {
    const result = use_feed_query(store, 'runs', 'SELECT v FROM t', {})
    const said = feed_problem(result)
    const row = result?.ok ? result.rows[0] : undefined
    return createElement('span', null, said || String(row?.v ?? ''))
  }
  const box = win.document.createElement('div')
  const root = createRoot(box as unknown as Element)
  try {
    await act(async () => root.render(
      createElement(DataFeedContext.Provider, { value: store }, createElement(Probe))))
    for (let i = 0; i < 100 && asks === 0; i += 1) {
      await act(async () => { await settled() })
    }
    await act(async () => { await settled() })
    expect(asks).toBe(1)
    expect(box.textContent).toContain('could not be reached')
    for (let step = 0; step < 10 && asks < 2; step += 1) {
      jest.advanceTimersByTime(1_000)
      await act(async () => { await settled() })
    }
    expect(asks).toBe(2)
    expect(box.textContent).toBe('7')
  } finally {
    await act(async () => root.unmount())
    store.dispose()
    globalThis.fetch = real_fetch
    win.close()
    for (const [key, prior] of [...saved].reverse()) prior
      ? Object.defineProperty(globalThis, key, prior)
      : Reflect.deleteProperty(globalThis, key)
  }
})


test('a mounted feed answer stays cached after many other questions', async () => {
  const { Window } = await import('happy-dom')
  const win = new Window({ url: 'http://localhost/' })
  const saved = ['window', 'document', 'localStorage'].map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  for (const [key, value] of [
    ['window', win], ['document', win.document], ['localStorage', win.localStorage],
  ] as const) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  let rev = 1
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { queries: { id: string }[] }
    const results: Record<string, unknown> = {}
    for (const query of body.queries) {
      results[query.id] = { ok: true, rows: [{ value: rev }] }
    }
    return Response.json({ feed: 'runs', epoch: 'E1', rev, updated_ms: rev, results })
  }) as unknown as typeof fetch
  const store = new DataFeedStore('mounted-cache')
  try {
    const keep = store.register('runs', 'SELECT :x', { x: 0 })
    for (let turn = 0; turn < 40 && !store.results.get().has(keep.key); turn += 1) await settled()
    expect(store.results.get().has(keep.key)).toBe(true)
    for (let i = 1; i <= 120; i += 1) {
      rev += 1
      const one = store.register('runs', 'SELECT :x', { x: i })
      for (let turn = 0; turn < 40 && !store.results.get().has(one.key); turn += 1) {
        await settled()
      }
      one.unregister()
    }
    for (let turn = 0; turn < 80; turn += 1) {
      const shown = store.results.get().get(keep.key)
      if (shown?.ok && (shown.rows[0] as { value: number }).value === rev) break
      await settled()
    }
    store.dispose()
    globalThis.fetch = (async () => {
      throw new TypeError('offline')
    }) as unknown as typeof fetch
    const reloaded = new DataFeedStore('mounted-cache')
    try {
      reloaded.register('runs', 'SELECT :x', { x: 0 })
      expect(reloaded.results.get().has(keep.key)).toBe(true)
    } finally {
      reloaded.dispose()
    }
  } finally {
    store.dispose()
    win.close()
    for (const [key, descriptor] of [...saved].reverse()) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
