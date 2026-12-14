import { expect, test } from 'bun:test'
import { held_answer_bytes_max } from '../shared/held'
import { follow_read } from './follow_client'
import { multiplayer_me } from './multiplayer_data'
import { Polls } from './poll_fetch'
import { todos_read } from './todos_data'

// Home asks all three before it has versions for the held connection. On a
// stalled HTTP network the third used to take the last free slot in each window.
test('Home shares two slots for the first Follow, identity and to-do reads', async () => {
  const before = globalThis.fetch
  const address = Object.getOwnPropertyDescriptor(globalThis, 'location')
  const calls: string[] = []
  const stalled = async (input: RequestInfo | URL) => {
    calls.push(String(input))
    return new Response(new ReadableStream<Uint8Array>())
  }
  const leave = new AbortController()
  Object.defineProperty(globalThis, 'location', {
    configurable: true, value: new URL('http://localhost/draw'),
  })
  globalThis.fetch = Object.assign(stalled, { preconnect: before.preconnect })
  try {
    const done = Promise.allSettled([
      follow_read(null, leave.signal),
      multiplayer_me(leave.signal),
      todos_read(null, leave.signal),
    ])
    leave.abort()
    const results = await done
    expect(calls).toEqual(['/api/follow', '/api/multiplayer/me'])
    expect(results.map((entry) => entry.status)).toEqual(['rejected', 'rejected', 'rejected'])
  } finally {
    globalThis.fetch = before
    if (address) Object.defineProperty(globalThis, 'location', address)
    else Reflect.deleteProperty(globalThis, 'location')
  }
})

test('a silent network keeps two polls and drops a cancelled board before it reads', async () => {
  const polls = new Polls()
  const calls: number[] = []
  const wait = (id: number, signal?: AbortSignal) => {
    let finish!: () => void
    const pending = new Promise<void>((done) => { finish = done })
    const result = polls.run(signal, async () => {
      calls.push(id)
      await pending
      return new Response(null)
    })
    return { result, finish }
  }
  const leave = new AbortController()
  const a = wait(1)
  const b = wait(2)
  const c = wait(3, leave.signal)
  const d = wait(4)
  expect(calls).toEqual([1, 2])
  leave.abort()
  await expect(c.result).rejects.toHaveProperty('name', 'AbortError')
  b.finish()
  await b.result
  expect(calls).toEqual([1, 2, 4])
  a.finish()
  d.finish()
  await Promise.all([a.result, d.result])
})

test('failure and abort at handoff both release their place', async () => {
  const polls = new Polls()
  const gone = new AbortController()
  const read = async () => { throw new Error('offline') }
  const a = polls.run(null, read)
  const b = polls.run(null, read)
  const c = polls.run(gone.signal, async () => new Response(null))
  const d = polls.run(null, async () => new Response(null))
  queueMicrotask(() => gone.abort())
  const results = await Promise.allSettled([a, b, c, d])
  expect(results.map((entry) => entry.status)).toEqual([
    'rejected', 'rejected', 'rejected', 'fulfilled',
  ])
})

test('a stalled body occupies a connection until the board is left', async () => {
  const polls = new Polls()
  const stalled = () => {
    const leave = new AbortController()
    let reading!: () => void
    const started = new Promise<void>((ready) => { reading = ready })
    const stream = new ReadableStream<Uint8Array>({
      pull() {
        reading()
        return new Promise<void>(() => undefined)
      },
    }, { highWaterMark: 0 })
    const result = polls.run(leave.signal, async () => new Response(stream))
    return { leave, started, result }
  }
  const a = stalled()
  const b = stalled()
  await Promise.all([a.started, b.started])
  let asked = false
  const next = polls.run(null, async () => {
    asked = true
    return Response.json({ code: 'unpaired' }, { status: 403 })
  })
  expect(asked).toBe(false)
  a.leave.abort()
  await expect(a.result).rejects.toHaveProperty('name', 'AbortError')
  const refusal = await next
  expect(refusal.status).toBe(403)
  expect(await refusal.json()).toEqual({ code: 'unpaired' })
  b.leave.abort()
  await expect(b.result).rejects.toHaveProperty('name', 'AbortError')
})

test('a poll preserves bytes across chunks and leaves out spare capacity', async () => {
  const text = '["Café"]'
  const bytes = new TextEncoder().encode(text)
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  })
  const response = await new Polls().run(null, async () => new Response(body))
  expect(await response.text()).toBe(text)
})

test('polls bound the body as it arrives even without a content length', async () => {
  const polls = new Polls()
  let cancelled = false
  let sent = 0
  const part = new Uint8Array(held_answer_bytes_max / 16)
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent++ === 20) return controller.close()
      controller.enqueue(part)
    },
    cancel() { cancelled = true },
  })
  await expect(polls.run(null, async () => new Response(body))).rejects.toThrow(RangeError)
  expect(cancelled).toBe(true)
})
