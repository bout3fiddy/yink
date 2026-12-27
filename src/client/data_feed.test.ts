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
