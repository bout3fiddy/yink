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
