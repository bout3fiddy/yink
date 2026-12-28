import { expect, jest, test } from 'bun:test'
import { path_latest } from '../shared/board_latest'
import { path_sessions } from '../shared/constants'
import { path_follow } from '../shared/follow_state'
import {
  held_answer_encode,
  held_path_valid,
  held_paths,
  held_pong,
  held_said_read,
  type HeldSaid,
} from '../shared/held'
import { path_todos } from '../shared/todos'
import { path_workflows } from '../shared/workflows'
import {
  HeldReads,
  HeldSocket,
  held_alive_ms,
  held_fetch,
  held_href,
  held_plain_ms,
  held_turn,
  type HeldWire,
} from './held_fetch'

// The browser's end of a held connection, as a test holds it.
class Wire implements HeldWire {
  readyState = 0
  onopen: HeldWire['onopen'] = null
  onclose: HeldWire['onclose'] = null
  onerror: HeldWire['onerror'] = null
  onmessage: HeldWire['onmessage'] = null
  readonly said: HeldSaid[] = []
  readonly first = Promise.withResolvers<void>()

  send(text: string) {
    this.said.push(held_said_read(text)!)
    this.first.resolve()
  }
  close() {
    this.readyState = 3
  }
  open() {
    this.readyState = 1
    this.onopen?.(new Event('open'))
  }
  answer(id: number, status: number, body: string) {
    const data = held_answer_encode(id, status, 'application/json', body)
    this.onmessage?.(new MessageEvent('message', { data }))
  }
  end(code = 1006) {
    this.readyState = 3
    this.onclose?.(new CloseEvent('close', { code }))
  }
}

function page(answer = () => Promise.resolve(Response.json({ plain: true }))) {
  const wires: Wire[] = []
  const plain: string[] = []
  const clock = { now_ms: 1_000_000 }
  let wake!: () => void
  const held = new HeldSocket({
    href: 'ws://127.0.0.1:7357/api/held',
    connect: () => {
      const wire = new Wire()
      wires.push(wire)
      return wire
    },
    plain: async (path) => {
      plain.push(path)
      return answer()
    },
    now_ms: () => clock.now_ms,
    returns: (run) => {
      wake = run
      return () => undefined
    },
  })
  return { held, wires, plain, clock, wake }
}

const settle = () => new Promise((done) => setTimeout(done, 0))
const chat = '/api/whiteboard/chat?session=default&since=3&wait=1'
const follow = '/api/follow?since=8'

test('asking again on return cannot cancel the deadline for a silent connection', async () => {
  jest.useFakeTimers()
  try {
    const { held, wires, plain, wake } = page()
    const gone = new AbortController()
    const before = held.fetch(chat, { signal: gone.signal })
    const old = wires[0]!
    old.open()
    await old.first.promise
    wake()
    expect(old.said.at(-1)).toEqual({ ping: true })

    // Chat has its own return listener. Between giving up the old question and
    // asking again, the ping is all that waits on this connection.
    gone.abort()
    await expect(before).rejects.toHaveProperty('name', 'AbortError')
    expect(held.waiting).toBe(0)
    jest.advanceTimersByTime(held_alive_ms - 1)
    wake() // The network also came back. A second event must not extend the wait.
    const next = held.fetch(chat)
    await Promise.resolve()
    expect(old.said.at(-1)).toEqual({ ask: 2, path: chat })
    expect(wires).toHaveLength(1)
    jest.advanceTimersByTime(1)
    expect(old.readyState).toBe(3)
    expect(wires).toHaveLength(2)
    const fresh = wires[1]!
    fresh.open()
    await fresh.first.promise
    fresh.answer(3, 200, '{"awake":true}')
    expect(await (await next).json()).toEqual({ awake: true })
    expect(plain).toEqual([])
  } finally {
    jest.useRealTimers()
  }
})

test('a reset on return retries Chat and Follow together even on a young connection', async () => {
  const { held, wires, plain, wake } = page()
  const reads = [held.fetch(follow), held.fetch(chat)]
  wires[0]!.open()
  await wires[0]!.first.promise
  expect(held.waiting).toBe(2)
  wake()
  wires[0]!.end()
  expect(wires).toHaveLength(2)
  wires[1]!.open()
  await wires[1]!.first.promise
  expect(wires[1]!.said).toEqual([{ ask: 3, path: follow }, { ask: 4, path: chat }])
  wires[1]!.answer(4, 200, '{}')
  wires[1]!.answer(3, 200, '{}')
  expect((await Promise.all(reads)).every((reply) => reply.ok)).toBe(true)
  expect(plain).toEqual([])
})

for (const failure of ['refused', 'reset after pong']) {
  test('a connection ' + failure + ' on return still backs off', async () => {
    const { held, wires, plain, wake } = page()
    const read = held.fetch(chat)
    const wire = wires[0]!
    wire.open()
    await wire.first.promise
    wake()
    if (failure === 'refused') wire.end(1013)
    else {
      wire.onmessage?.(new MessageEvent('message', { data: held_pong }))
      wire.end()
    }
    expect(await (await read).json()).toEqual({ plain: true })
    expect(wires).toHaveLength(1)
    expect(plain).toEqual([chat])
  })
}

test('a board switch releases chat before rendering, while Follow stays subscribed', async () => {
  const { held, wires } = page()
  const read = held.fetch(chat)
  const watch = held.fetch(follow)
  wires[0]!.open()
  await settle()
  held.turn('default')
  expect(held.waiting).toBe(2)
  held.turn('other')
  expect(wires[0]!.said.at(-1)).toEqual({ gone: 1 })
  expect(held.waiting).toBe(1)
  await expect(read).rejects.toHaveProperty('name', 'AbortError')
  wires[0]!.answer(2, 200, '{}')
  expect((await watch).status).toBe(200)
})

test('a restart cannot put three long polls back on HTTP in one window', async () => {
  let release!: () => void
  const pending = new Promise<void>((done) => { release = done })
  const { held, wires, plain } = page(async () => {
    await pending
    return Response.json({ plain: true })
  })
  const now = '/api/whiteboard/take/now?session=default&rev=1&wait=1'
  const first = [held.fetch(chat), held.fetch(follow), held.fetch(now)]
  wires[0]!.end()
  await settle()
  expect(plain).toEqual([chat, '/api/follow', now.replace('&wait=1', '')])
  const stop = new AbortController()
  const next = held.fetch(now, { signal: stop.signal })
  await settle()
  stop.abort()
  await expect(next).rejects.toHaveProperty('name', 'AbortError')
  expect(plain).toHaveLength(3)
  release()
  await Promise.all(first)
  await held.fetch(now)
  expect(plain.at(-1)).toBe(now)
})

test('a page’s held questions share one connection, each answered as by fetch', async () => {
  const { held, wires } = page()
  const first = held.fetch(chat, { cache: 'no-store' })
  const second = held.fetch(follow)
  await settle()
  expect(wires).toHaveLength(1)
  wires[0]!.open()
  await settle()
  expect(wires[0]!.said).toEqual([
    { ask: 1, path: chat },
    { ask: 2, path: follow },
  ])

  wires[0]!.answer(2, 200, '{"version":9}')
  wires[0]!.answer(1, 403, '{"code":"unlinked"}')
  const [chat_answer, follow_answer] = await Promise.all([first, second])
  expect([chat_answer.status, await chat_answer.json()]).toEqual([403, { code: 'unlinked' }])
  expect(follow_answer.headers.get('content-type')).toBe('application/json')
  expect(await follow_answer.json()).toEqual({ version: 9 })
  expect(held.waiting).toBe(0)
})

test('a question given up tells the board at once, and is never answered', async () => {
  const { held, wires } = page()
  const opened = held.fetch(follow)
  await settle()
  wires[0]!.open()
  await settle()
  wires[0]!.answer(1, 200, '{}')
  expect((await opened).status).toBe(200)

  const gone = new AbortController()
  const asked = held.fetch(chat, { signal: gone.signal })
  await settle()
  gone.abort()
  expect(wires[0]!.said.at(-1)).toEqual({ gone: 2 })
  await expect(asked).rejects.toThrow(/given up/)
  wires[0]!.answer(2, 200, '{}')
  expect(held.waiting).toBe(0)
})

test('a board with no held connection is asked plainly, and tried again less often', async () => {
  const { held, wires, plain, clock } = page()
  const asked = held.fetch(chat)
  await settle()
  wires[0]!.onerror?.(new Event('error'))
  expect(await (await asked).json()).toEqual({ plain: true })
  expect(await (await held.fetch(follow)).json()).toEqual({ plain: true })
  expect([wires.length, plain]).toEqual([1, [chat, follow]])

  clock.now_ms += held_plain_ms
  void held.fetch(follow)
  await settle()
  expect(wires).toHaveLength(2)

  // Refused again, it is tried again after twice as long.
  wires[1]!.onerror?.(new Event('error'))
  await settle()
  clock.now_ms += held_plain_ms
  void held.fetch(follow)
  await settle()
  expect(wires).toHaveLength(2)
  clock.now_ms += held_plain_ms
  void held.fetch(follow)
  await settle()
  expect(wires).toHaveLength(3)
})

test('the questions of a connection that closes are asked again on the next', async () => {
  const { held, wires, plain, clock } = page()
  const asked = held.fetch(chat)
  await settle()
  wires[0]!.open()
  await settle()
  clock.now_ms += 60_000
  wires[0]!.end()
  await settle()
  expect(wires).toHaveLength(2)
  wires[1]!.open()
  await settle()
  expect(wires[1]!.said).toEqual([{ ask: 2, path: chat }])
  wires[1]!.answer(2, 200, '{"items":null}')
  expect(await (await asked).json()).toEqual({ items: null })

  // One that hardly lasted is no way to ask: its questions, and the next, go plainly.
  const again = held.fetch(follow)
  await settle()
  wires[1]!.end()
  expect(await (await again).json()).toEqual({ plain: true })
  expect(plain).toEqual([follow])
})

test('a connection let go as it opens: asked plainly, and tried less often', async () => {
  const { held, wires, plain, clock } = page()

  // Refused as it opens, as a device with as many as it may keep is: asked plainly at once.
  const asked = held.fetch(chat)
  await settle()
  wires[0]!.open()
  await settle()
  wires[0]!.end()
  expect(await (await asked).json()).toEqual({ plain: true })

  // Tried again later, refused again: the wait after it is twice as long, not begun again.
  clock.now_ms += held_plain_ms
  void held.fetch(follow)
  await settle()
  expect(wires).toHaveLength(2)
  wires[1]!.open()
  await settle()
  wires[1]!.end()
  await settle()
  clock.now_ms += held_plain_ms
  void held.fetch(follow)
  await settle()
  expect(wires).toHaveLength(2)
  clock.now_ms += held_plain_ms
  void held.fetch(follow)
  await settle()
  expect(wires).toHaveLength(3)
  expect(plain.length).toBeGreaterThanOrEqual(3)
})

// Over https a page reaches its computer by the handshake server, Tailscale's front or its own
// direct line, each of which carries many requests at once on one connection: there are no six
// to run out of, and the handshake server's own bounds on what it carries stay whole.
test('only a page at a plain http address keeps a held connection', () => {
  expect(held_href({ protocol: 'http:', host: '192.168.1.20:7357' })).toBe(
    'ws://192.168.1.20:7357/api/held',
  )
  expect(held_href({ protocol: 'https:', host: 'mac-one.tldraw-sync.com' })).toBeNull()
  expect(held_href({ protocol: 'https:', host: 'mac.tail1234.ts.net' })).toBeNull()
  expect(held_href({ protocol: 'file:', host: '' })).toBeNull()
})

// Exercise the registry itself. Every new held route must pass the board lifetime
// checks unless it follows the person between boards.
const everywhere = [path_follow, path_todos, path_sessions, path_latest, path_workflows]
const routes = held_paths.map((path) => {
  const across_boards = everywhere.includes(path)
  const query = across_boards ? 'since=1' : 'session=default&rev=1&since=1&wait=1'
  return { path, url: path + '?' + query, across_boards }
})

for (const { path, url, across_boards } of routes) {
  if (across_boards) continue
  for (const when of ['opening', 'retry', 'callback']) {
    test(path + ' cannot outlive a board turn during ' + when, async () => {
      const { held, wires, plain } = page()
      const watch = held.fetch(follow)
      const socket = wires[0]!
      if (when === 'callback') held.turn('another')
      const pending = held.fetch(url).catch((error: Error) => error.name)
      if (when === 'opening') held.turn('another')
      socket.open()
      await settle()
      socket.answer(1, 200, '{}')
      await watch
      if (when === 'retry') {
        socket.end()
        held.turn('another')
        await settle()
      }
      const left = held.waiting
      held.turn(null)
      expect(left).toBe(0)
      expect(plain).toEqual([])
      expect(await pending).toBe('AbortError')
    })
  }
}

test('plain and paired reads end at the turn and Home can open any chat', async () => {
  const reads = new HeldReads()
  reads.turn('default')
  const flight = reads.read(chat, {}, (_, init) => new Promise((_, reject) => {
    init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
  }))
  reads.turn('other')
  await expect(flight).rejects.toHaveProperty('name', 'AbortError')
  const answer = async () => Response.json({})
  await expect(reads.read(chat, {}, answer)).rejects.toHaveProperty('name', 'AbortError')
  expect((await reads.read(follow, {}, answer)).ok).toBe(true)
  reads.turn(null)
  expect((await reads.read(chat, {}, answer)).ok).toBe(true)
})

// Exercise the public paired path. The browser reports headers before a body finishes.
// A board change must spare global subscriptions. A caller can stop either kind.
for (const { path, url, across_boards } of routes) {
  for (const end of across_boards ? ['caller'] : ['turn', 'caller']) {
    test(path + ' can stop after headers on ' + end, async () => {
      const before = globalThis.fetch
      const leave = new AbortController()
      let reading!: () => void
      let close!: () => void
      let cancelled = false
      const started = new Promise<void>((ready) => { reading = ready })
      const body = new ReadableStream<Uint8Array>({
        start(controller) { close = () => controller.close() },
        pull() { reading() },
        cancel() { cancelled = true },
      }, { highWaterMark: 0 })
      const answer = async () => new Response(body)
      globalThis.fetch = Object.assign(answer, { preconnect: before.preconnect })
      held_turn('default')
      try {
        expect(held_path_valid(url)).toBe(true)
        const result = held_fetch(url, { signal: leave.signal })
          .then((response) => response.text())
          .catch((error: Error) => error.name)
        await started
        if (across_boards || end === 'turn') held_turn('other')
        if (across_boards) expect(cancelled).toBe(false)
        if (end === 'caller') leave.abort()
        await settle()
        expect(cancelled).toBe(true)
        expect(await result).toBe('AbortError')
      } finally {
        if (!cancelled) close()
        held_turn(null)
        globalThis.fetch = before
      }
    })
  }
}

test('a late reply cannot enter the same board reopened by the tab', async () => {
  const reads = new HeldReads()
  const late = Promise.withResolvers<Response>()
  reads.turn('default')
  const old = reads.read(chat, {}, () => late.promise)
  reads.turn('next')
  reads.turn('default')
  const current = reads.read(chat, {}, async () => Response.json('new visit'))
  late.resolve(Response.json('old visit'))
  await expect(old).rejects.toMatchObject({ name: 'AbortError' })
  expect(await (await current).json()).toBe('new visit')
})

test('a pinned chat keeps chat and status reads across switches; Home stops unpinned', async () => {
  const reads = new HeldReads()
  const pinned_chat = Promise.withResolvers<Response>()
  const unpinned_take = Promise.withResolvers<Response>()
  reads.turn('A')
  reads.pin('A')
  const chat_read = reads.read(
    '/api/whiteboard/chat?session=A&since=0',
    {},
    () => pinned_chat.promise,
  )
  const take_read = reads.read(
    '/api/whiteboard/take/now?session=A',
    {},
    () => unpinned_take.promise,
  )
  reads.turn('B')
  pinned_chat.resolve(Response.json({ kept: true }))
  unpinned_take.resolve(Response.json({ dropped: true }))
  expect(await (await chat_read).json()).toEqual({ kept: true })
  await expect(take_read).rejects.toMatchObject({ name: 'AbortError' })

  const unpinned_home = Promise.withResolvers<Response>()
  reads.pin(null)
  const home_read = reads.read(
    '/api/whiteboard/chat?session=B&since=0',
    {},
    () => unpinned_home.promise,
  )
  reads.turn(null)
  unpinned_home.resolve(Response.json({ late: true }))
  await expect(home_read).rejects.toMatchObject({ name: 'AbortError' })

  const from_home = Promise.withResolvers<Response>()
  reads.pin('A')
  const leaving_home = reads.read(
    '/api/whiteboard/chat?session=A&since=0',
    {},
    () => from_home.promise,
  )
  reads.pin(null)
  reads.turn('A')
  from_home.resolve(Response.json({ stale: true }))
  await expect(leaving_home).rejects.toMatchObject({ name: 'AbortError' })
})

test('the held connection keeps its backoff through wall steps and machine sleep', async () => {
  const keys = ['window', 'document', 'WebSocket', 'performance', 'fetch'] as const
  const saved: Record<string, PropertyDescriptor | undefined> = Object.fromEntries(
    keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const),
  )
  const wires: Wire[] = []
  const today = Date.now()
  const before_now = Date.now
  const before_perf = performance.now.bind(performance)
  let shift = 11 * 60_000
  let stopped: number | null = null
  let now = 5_000_000_000
  Date.now = () => now
  const stub = function () {
    const wire = new Wire()
    wires.push(wire)
    queueMicrotask(() => wire.open())
    return wire
  } as unknown as typeof WebSocket
  const listen = { addEventListener: () => undefined, removeEventListener: () => undefined }
  const stubs: Record<string, unknown> = {
    window: { ...listen, location: { protocol: 'http:', host: '127.0.0.1:7357' } },
    document: { ...listen, hidden: false },
    performance: { now: () => (stopped ?? before_perf()) + shift },
    WebSocket: stub,
    fetch: async () => Response.json({ plain: true }),
  }
  for (const [key, value] of Object.entries(stubs)) {
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  try {
    const first = held_fetch(chat)
    const old = wires[0]!
    await old.first.promise
    expect(wires).toHaveLength(1)
    const ask = old.said.at(-1)
    if (ask === null || ask === undefined || !('ask' in ask)) throw new Error('the read was asked')
    old.answer(ask.ask, 200, '{}')
    expect((await first).status).toBe(200)
    now += 60_000
    old.end()
    const second = held_fetch(chat)
    expect(wires).toHaveLength(1)
    expect((await second).status).toBe(200)
    for (const step of [2 * 60 * 60_000, -3 * 60 * 60_000]) {
      now += step
      const next = held_fetch(chat)
      expect(wires).toHaveLength(1)
      expect((await next).status).toBe(200)
    }
    stopped = before_perf()
    now = today + 30 * 60_000
    void held_fetch(chat)
    expect(wires).toHaveLength(2)
    const closing = wires[1]!
    await closing.first.promise
    const last_ask = closing.said.at(-1)
    if (last_ask === undefined || !('ask' in last_ask)) throw new Error('the read was asked')
    closing.answer(last_ask.ask, 200, '{}')
    now += 6_000
    closing.end()
  } finally {
    Date.now = before_now
    for (const [key, prior] of Object.entries(saved)) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
