import { expect, test } from 'bun:test'
import { history_max, history_ms, type Attempt } from '../shared/line_history'
import { LineHistory } from './line_history'

const origin = 'https://test.invalid'
const receipt = () => new Response(null, { status: 204, headers: { 'x-yink-history': 'kept' } })

function setup() {
  let now = Date.UTC(2026, 0, 1)
  let text: string | null = null
  const store = {
    getItem: () => text,
    setItem: (_key: string, value: string) => { text = value },
    removeItem: () => { text = null },
  }
  const open = () => new LineHistory('ipad', () => now, () => store)
  const list = (): Attempt[] => JSON.parse(text ?? '[]')
  const tick = (ms: number) => { now += ms }
  return { open, list, tick }
}

test('a bounded history survives reopening and discards stale failures', () => {
  const { open, list, tick } = setup()
  const page = open()
  for (let i = 0; i < history_max + 5; i++) {
    const a = page.begin()
    a.stage = 'handshake'
    tick(1000)
    page.finish(a, { unmet: 'now' })
  }
  expect(list()).toHaveLength(history_max)
  const again = open()
  again.begin().stage = 'checks'
  again.interrupted()
  expect(list().at(-1)).toMatchObject({ stage: 'checks', why: 'interrupted' })
  expect(list()).toHaveLength(history_max)
  tick(history_ms)
  open()
  expect(list()).toHaveLength(0)
})

test('a line is told of with no failure before it, and says how the page came to it', async () => {
  const { open, list, tick } = setup()
  const page = open()
  tick(40)
  expect(page.begin()).toMatchObject({ came: 'load', came_ms: 40 })
  tick(5000)
  page.shown()
  tick(300)
  const up = { ...page.begin(), why: 'open', stage: 'open' } as const
  expect(up).toMatchObject({ came: 'sight', came_ms: 300 })
  const told: unknown[] = []
  const line = { fetch: async (r: Request) => (told.push(await r.json()), receipt()) }
  await page.deliver(line, origin, up)
  expect(told).toEqual([{ failures: [], recovered: up }])
  expect(list()).toHaveLength(0)
})

test('only an acknowledged snapshot goes, even when another page records a failure', async () => {
  const { open, list, tick } = setup()
  const page = open()
  page.finish(page.begin(), { why: 'turned_away' })
  tick(1234)
  const up = { ...page.begin(), why: 'open', stage: 'open' } as const
  await page.deliver({ fetch: async () => { throw new Error('dropped') } }, origin, up)
  await page.deliver({ fetch: async () => new Response() }, origin, up)
  expect(list()).toHaveLength(1)
  await page.deliver({
    fetch: async (request) => {
      expect(request.url).toBe(origin + '/api/telemetry')
      expect(await request.json()).toEqual({ failures: list(), recovered: up })
      const other = open()
      other.finish(other.begin(), { unmet: 'now' })
      return receipt()
    },
  }, origin, up)
  expect(list().map((a) => a.why)).toEqual(['unmet'])
  await page.deliver({ fetch: async () => receipt() }, origin, up)
  expect(list()).toHaveLength(0)
})
