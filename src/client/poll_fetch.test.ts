import { expect, test } from 'bun:test'
import { held_answer_bytes_max } from '../shared/held'
import { follow_read, follow_write } from './follow_client'
import { features_subscribe } from './features_data'
import { multiplayer_chat, multiplayer_me } from './multiplayer_data'
import { linked_read } from './use_linked'
import { held_turn } from './held_fetch'
import { poll_fetch, Polls } from './poll_fetch'
import { chat_fetch } from './chat_delivery'
import { todos_read } from './todos_data'

// Follow changes the address before React has unloaded the old canvas. Leave
// the component alive and stall each plain request after its headers arrive.
const board_reads = {
  status: linked_read,
  multiplayer: multiplayer_chat,
  chat: (board: string, signal: AbortSignal) => chat_fetch(board, null, signal),
}
for (const [name, read] of Object.entries(board_reads)) {
  test(name + ' gives up its body at the board turn, before React cleanup', async () => {
    const before = globalThis.fetch
    const owner = new AbortController()
    const reading = Promise.withResolvers<void>()
    let cancelled = false
    let sent = 0
    const stall = async () => {
      sent++
      return new Response(new ReadableStream<Uint8Array>({
        pull() { reading.resolve() },
        cancel() { cancelled = true },
      }, { highWaterMark: 0 }))
    }
    globalThis.fetch = Object.assign(stall, { preconnect: before.preconnect })
    held_turn('default')
    try {
      const pending = read('default', owner.signal).catch((error: Error) => error.name)
      await reading.promise
      held_turn('default')
      expect(cancelled).toBe(false)
      held_turn('other')
      expect(cancelled).toBe(true)
      expect(await pending).toBe('AbortError')
      await expect(read('default', owner.signal)).rejects.toHaveProperty('name', 'AbortError')
      expect(sent).toBe(1)
    } finally {
      owner.abort()
      held_turn(null)
      globalThis.fetch = before
    }
  })
}

test('a queued status read never takes a slot from the next board', async () => {
  const before = globalThis.fetch
  const address = Object.getOwnPropertyDescriptor(globalThis, 'location')
  const owner = new AbortController()
  const release = Promise.withResolvers<void>()
  const sent: string[] = []
  const send = async (input: RequestInfo | URL) => {
    sent.push(String(input))
    await release.promise
    return Response.json({})
  }
  Object.defineProperty(globalThis, 'location', {
    configurable: true, value: new URL('http://localhost/s/default'),
  })
  globalThis.fetch = Object.assign(send, { preconnect: before.preconnect })
  held_turn('default')
  try {
    const slots = [poll_fetch('/api/features', {}), poll_fetch('/api/sessions', {})]
    const old = linked_read('default', owner.signal).catch((error: Error) => error.name)
    expect(sent).toHaveLength(2)
    const next = 'fedcba9876543210'
    held_turn(next)
    const current = linked_read(next, owner.signal)
    release.resolve()
    await Promise.all(slots)
    expect((await current).ok).toBe(true)
    expect(sent).toEqual(['/api/features', '/api/sessions', '/api/status?session=' + next])
    expect(await old).toBe('AbortError')
  } finally {
    release.resolve()
    owner.abort()
    held_turn(null)
    globalThis.fetch = before
    if (address) Object.defineProperty(globalThis, 'location', address)
    else Reflect.deleteProperty(globalThis, 'location')
  }
})

test('a stalled Follow write and a wake-up read leave the third HTTP slot free', async () => {
  const before = globalThis.fetch
  const address = Object.getOwnPropertyDescriptor(globalThis, 'location')
  const sent: string[] = []
  const body = Promise.withResolvers<void>()
  const patch = { kind: 'read', board: 'default', writer: 'tab_first', all: 0 } as const
  const send = async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push((init?.method ?? 'GET') + ' ' + input)
    if (init?.method !== 'POST') return Response.json({ ok: true })
    expect(JSON.parse(String(init.body))).toEqual(patch)
    return new Response(new ReadableStream({
      async start(controller) {
        await body.promise
        controller.enqueue(new TextEncoder().encode('{"version":4}'))
        controller.close()
      },
    }))
  }
  Object.defineProperty(globalThis, 'location', {
    configurable: true, value: new URL('http://localhost/draw'),
  })
  globalThis.fetch = Object.assign(send, { preconnect: before.preconnect })
  try {
    const update = follow_write(patch)
    const flags = poll_fetch('/api/features', {})
    const chat = poll_fetch('/api/whiteboard/chat', {})
    expect(sent).toEqual(['POST /api/follow', 'GET /api/features'])
    await flags
    expect((await chat).ok).toBe(true)
    expect(sent.at(-1)).toBe('GET /api/whiteboard/chat')
    body.resolve()
    expect(await (await update).json()).toEqual({ version: 4 })
  } finally {
    body.resolve()
    globalThis.fetch = before
    if (address) Object.defineProperty(globalThis, 'location', address)
    else Reflect.deleteProperty(globalThis, 'location')
  }
})

test('a waking page releases its stalled feature read before taking another slot', () => {
  const before = globalThis.fetch
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { document } })
  const reads: AbortSignal[] = []
  const stall = (_: RequestInfo | URL, init?: RequestInit) => {
    const signal = init!.signal!
    reads.push(signal)
    return new Promise<Response>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  }
  globalThis.fetch = Object.assign(stall, { preconnect: before.preconnect })
  const wake = () => document.dispatchEvent(new Event('visibilitychange'))
  const first = features_subscribe(() => {})
  const other = features_subscribe(() => {})
  try {
    expect(reads).toHaveLength(1)
    document.visibilityState = 'hidden'
    wake()
    expect(reads).toHaveLength(1)
    document.visibilityState = 'visible'
    wake()
    expect(reads.map((read) => read.aborted)).toEqual([true, false])
    first()
    expect(reads[1]!.aborted).toBe(false)
    other()
    expect(reads[1]!.aborted).toBe(true)
    wake()
    expect(reads).toHaveLength(2)
  } finally {
    first()
    other()
    globalThis.fetch = before
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

// The sheet and reply both ask for the conversation. Either may leave first.
test('one stalled chat read for two views and immediate cancellation for each', async () => {
  const before = globalThis.fetch
  const calls: AbortSignal[] = []
  const stall = (_: RequestInfo | URL, init?: RequestInit) => {
    const signal = init!.signal!
    calls.push(signal)
    return new Promise<Response>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  }
  globalThis.fetch = Object.assign(stall, { preconnect: before.preconnect })
  const sheet = new AbortController()
  const reply = new AbortController()
  const next = new AbortController()
  const read = (owner: AbortController) =>
    chat_fetch('default', null, owner.signal).catch(() => null)
  try {
    const first = read(sheet)
    const second = read(reply)
    expect(calls).toHaveLength(1)
    sheet.abort()
    expect(await first).toBeNull()
    expect(calls[0]!.aborted).toBe(false)
    reply.abort()
    expect(calls[0]!.aborted).toBe(true)
    const again = read(next)
    expect(calls).toHaveLength(2)
    next.abort()
    expect(await Promise.all([second, again])).toEqual([null, null])
    expect(calls[1]!.aborted).toBe(true)
  } finally {
    for (const owner of [sheet, reply, next]) owner.abort()
    globalThis.fetch = before
  }
})

// Home asks for these before it has versions for the held connection. On a
// stalled HTTP network the third used to take the last free slot in each window.
test('Home shares two slots for initial Follow, identity, to-do and chat reads', async () => {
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
      chat_fetch('default', null, leave.signal),
    ])
    leave.abort()
    const results = await done
    expect(calls).toEqual(['/api/follow', '/api/multiplayer/me'])
    expect(results.map((entry) => entry.status)).toEqual(Array(4).fill('rejected'))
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
