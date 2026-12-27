import { afterEach, expect, jest, test } from 'bun:test'
import { data_widget_newer } from '../shared/data_feed'
import { feed_follow, ping_read } from './feed_stream'

const real_fetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real_fetch
  jest.useRealTimers()
})

const event = (rev: number) =>
  `id: ${rev}\nevent: rev\ndata: ${JSON.stringify({ feed: 'runs', rev, updated_ms: rev })}\n\n`
const settled = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

// A computer whose streams the test speaks on, each let go of when the page's request ends.
function streams() {
  const open: { say: (text: string) => void; end: () => void; gone: () => boolean }[] = []
  globalThis.fetch = (async (_path: string, init: RequestInit) => {
    let speak!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start: (each) => void (speak = each) })
    init.signal!.addEventListener('abort', () => {
      try {
        speak.error(init.signal!.reason)
      } catch {
        // Ended already.
      }
    })
    open.push({
      say: (text) => speak.enqueue(new TextEncoder().encode(text)),
      end: () => speak.close(),
      gone: () => init.signal!.aborted,
    })
    return new Response(body)
  }) as unknown as typeof fetch
  return open
}

test('a change is told however its words are cut, and a keepalive tells nothing', async () => {
  const open = streams()
  const told: number[] = []
  const stop = feed_follow('runs', (ping) => told.push(ping.rev))
  await settled()
  const words = event(1) + ': ping 5\n\n' + event(2)
  open[0]!.say(words.slice(0, 30))
  open[0]!.say(words.slice(30, words.length - 1))
  await settled()
  expect(told).toEqual([1])
  open[0]!.say('\n')
  await settled()
  expect(told).toEqual([1, 2])
  stop()
  expect(open[0]!.gone()).toBe(true)
})

test('a stream that ends or falls silent is asked for again, until it is let go', async () => {
  jest.useFakeTimers()
  const open = streams()
  const told: number[] = []
  const stop = feed_follow('runs', (ping) => told.push(ping.rev))
  await settled()
  open[0]!.end()
  await settled()
  jest.advanceTimersByTime(4_000)
  await settled()
  expect(open).toHaveLength(2)

  // One that still speaks is kept. One a tablet slept through is not.
  jest.advanceTimersByTime(15_000)
  open[1]!.say(': ping\n\n')
  await settled()
  jest.advanceTimersByTime(15_000)
  expect(open[1]!.gone()).toBe(false)
  jest.advanceTimersByTime(5_000)
  expect(open[1]!.gone()).toBe(true)
  await settled()
  jest.advanceTimersByTime(4_000)
  await settled()
  open[2]!.say(event(9))
  await settled()
  expect(told).toEqual([9])

  stop()
  await settled()
  jest.advanceTimersByTime(60_000)
  await settled()
  expect(open).toHaveLength(3)
})

test('words that are no event of ours are passed over', () => {
  expect(ping_read(': ping 1')).toBeNull()
  expect(ping_read('data: {')).toBeNull()
  expect(ping_read('data: null')).toBeNull()
  expect(ping_read('data: {"rev":"2"}')).toBeNull()
})

test('only a block of a kind or form this app has no name for is a newer one', () => {
  const widget = (more: object) => ({ widget: { feed: 'runs', ...more } })
  expect(data_widget_newer(widget({ kind: 'orrery' }))).toBe(true)
  expect(data_widget_newer(widget({ kind: 'plot', form: 'spiral' }))).toBe(true)
  expect(data_widget_newer(widget({ kind: 'plot', form: 'spans' }))).toBe(false)
  expect(data_widget_newer(widget({ kind: 'header' }))).toBe(false)
  expect(data_widget_newer({ widget: { kind: 'orrery' } })).toBe(false)
  expect(data_widget_newer({})).toBe(false)
})

test('feeds followed together leave a connection for the rest of the page', async () => {
  const open = streams()
  const stops = ['one', 'two', 'three', 'four', 'five', 'six'].map((feed) =>
    feed_follow(feed, () => {}))
  try {
    await settled()
    const live = open.filter((one) => !one.gone()).length
    expect(live).toBeGreaterThan(0)
    expect(live).toBeLessThan(6)
  } finally {
    for (const stop of stops) stop()
    await settled()
  }
})
