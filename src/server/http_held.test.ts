// A page's held questions on its one live connection (http_held.ts): answered as the requests
// would be, held as they would be, given up with the page, and judged one by one. Method: a real
// listener on loopback, and for a visitor from elsewhere, a proxy's header, as Tailscale's front
// sends one: the board then takes the connection as from elsewhere.

import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import { path_follow } from '../shared/follow_state'
import { held_answer_bytes_max, held_asks_max, path_held } from '../shared/held'
import { time_real } from '../shared/time'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { Devices } from './devices'
import { server_start } from './http'
import { agents_serve } from './http_agents'
import { HeldPeer, held_backlog_bytes_max, held_device_sockets_max } from './http_held'
import { pairing_create } from './pairing'

type Listener = { origin: string; devices: Devices; session: string; close: () => void }
let open: Listener | null = null
const machine_key = '01'.repeat(32)
const mac = { authorization: `Bearer ${machine_key}`, 'content-type': 'application/json' }
const handshake = 'https://mac-one.tldraw-sync.com'

afterEach(() => {
  open?.close()
  open = null
})

async function listener(relay_origin?: string): Promise<Listener> {
  const devices = Devices.open(new SimulatedDisk())
  // This module-level list survives the listener. Keep installed agents out of later chats.
  agents_serve(devices, undefined, () => [])
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const linked = registry.link('test-owner')
  if (linked.kind !== 'created') throw new Error('Could not create the disposable board.')
  const page = new Uint8Array(fs.readFileSync(`${import.meta.dir}/../../index.html`))
  const server = await server_start({
    registry,
    hostname: '127.0.0.1',
    port: 0,
    pairing: pairing_create('mac.local', 50041),
    machine_key,
    ...(relay_origin ? { relay_origin } : {}),
    static_files: new Map([['/index.html', { bytes: page, type: 'text/html' }]]),
    on_fatal: (error) => {
      throw error
    },
  })
  const origin = `http://127.0.0.1:${server.port}`
  const close = () => {
    server.stop(true)
    registry.destroy()
  }
  open = { origin, devices, session: linked.session.id, close }
  return open
}

type Heard = { head: Record<string, unknown>; body: string }

// The page's end of the connection, as a test holds it: what the board says, in order.
async function connect(origin: string, headers: Record<string, string> = { origin }) {
  const href = `${origin.replace('http', 'ws')}${path_held}`
  type Options = { headers: Record<string, string> }
  const Socket = WebSocket as unknown as new (href: string, options: Options) => WebSocket
  const socket = new Socket(href, { headers })
  const heard: Heard[] = []
  const waiting: (() => void)[] = []
  socket.onmessage = ({ data }) => {
    const text = String(data)
    const at = text.indexOf('\n')
    const head = JSON.parse(at < 0 ? text : text.slice(0, at))
    heard.push({ head, body: at < 0 ? '' : text.slice(at + 1) })
    waiting.splice(0).forEach((wake) => wake())
  }
  const closed = new Promise<number>((done) => (socket.onclose = ({ code }) => done(code)))
  const opened = await Promise.race([
    new Promise<boolean>((done) => (socket.onopen = () => done(true))),
    closed.then(() => false),
  ])
  const next = async (ms = 2000): Promise<Heard | null> => {
    if (heard.length === 0) {
      await Promise.race([
        new Promise<void>((done) => waiting.push(done)),
        new Promise<void>((done) => setTimeout(done, ms)),
      ])
    }
    return heard.shift() ?? null
  }
  const say = (said: object) => socket.send(JSON.stringify(said))
  return { socket, opened, closed, next, say }
}

const place = (origin: string, board: string) =>
  fetch(`${origin}${path_follow}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ kind: 'place', board, place: null, writer: 'tab_11111111aaaaaaaa' }),
  })

test('a held question is answered as its request, held until it changes, or given up', async () => {
  const { origin, session } = await listener()
  const page = await connect(origin)
  expect(page.opened).toBe(true)

  // Answered as the request is answered by itself.
  const now = `/api/whiteboard/take/now?session=${session}&rev=-1&wait=1`
  page.say({ ask: 1, path: now })
  const first = (await page.next())!
  expect(first.head).toEqual({ answer: 1, status: 200, type: expect.stringContaining('json') })
  expect(JSON.parse(first.body)).toEqual(await (await fetch(origin + now)).json())

  // Held while nothing changes, and answered the moment something does.
  const { version } = (await (await fetch(origin + path_follow)).json()) as { version: number }
  page.say({ ask: 3, path: `${path_follow}?since=${version}` })
  expect(await page.next(150)).toBeNull()
  expect((await place(origin, session)).ok).toBe(true)
  const changed = (await page.next())!
  expect(changed.head.answer).toBe(3)
  expect(JSON.parse(changed.body).version).toBeGreaterThan(version)

  // Given up: never answered, and the connection goes on.
  const later = JSON.parse(changed.body).version as number
  page.say({ ask: 4, path: `${path_follow}?since=${later}` })
  page.say({ gone: 4 })
  expect((await place(origin, session)).ok).toBe(true)
  expect(await page.next(300)).toBeNull()
  page.say({ ping: true })
  expect((await page.next())!.head).toEqual({ pong: true })
  page.socket.close()
})

test('only a page of the board, or a device paired with it, keeps a held connection', async () => {
  const { origin, devices, session } = await listener()
  const elsewhere = { 'x-forwarded-for': '192.168.1.30', origin }

  // Another site's page in the Mac's browser, and a stranger on the network.
  expect((await connect(origin, { origin: 'https://example.com' })).opened).toBe(false)
  expect((await connect(origin, elsewhere)).opened).toBe(false)

  // A paired device opens one; each question is judged again as it comes. Forgotten, the
  // device is refused what it asks, as its requests would be.
  const token = devices.pair(devices.code(Date.now()), Date.now())!
  const cookie = `tldraw-sync-device=${token}`
  const device = await connect(origin, { ...elsewhere, cookie })
  expect(device.opened).toBe(true)
  const now = `/api/whiteboard/take/now?session=${session}&rev=-1&wait=1`
  device.say({ ask: 1, path: now })
  expect((await device.next())!.head.status).toBe(200)
  expect(devices.forget_one(devices.id_of(token))).toBe(true)
  device.say({ ask: 2, path: now })
  expect((await device.next())!.head.status).toBe(403)
  device.socket.close()
})

test('a page that says what no page of ours says is cut off', async () => {
  const { origin, session } = await listener()
  const path = `/api/whiteboard/take/now?session=${session}&rev=-1`
  const { version } = await (await fetch(origin + path_follow)).json()
  const held = `${path_follow}?since=${version}`
  const said: object[][] = [
    [{ ask: 1, path: '/api/status?server=1' }],
    // A read that would be answered at once is no held question: it goes as a plain request.
    [{ ask: 1, path: path_follow }],
    [{ ask: 1, path: `/api/whiteboard/chat?session=${session}` }],
    [{ ask: 1, path: `/api/whiteboard/take/view?session=${session}&take=t&rev=-1` }],
    [{ ask: 1, path: `//example.com${path_follow}` }],
    [{ ask: 0, path }],
    [
      { ask: 1, path: held },
      { ask: 1, path: held },
    ],
  ]

  for (const words of said) {
    const page = await connect(origin)
    words.forEach((one) => page.say(one))
    expect(await page.closed).toBe(1008)
  }
})

test('a closed connection, or a question given up, ends what the board held for it', () => {
  const signals: AbortSignal[] = []
  const held = new Promise<Response>(() => undefined)
  const peer = new HeldPeer(
    new Request('http://127.0.0.1:1/api/held', { headers: { upgrade: 'websocket' } }),
    async (asked) => {
      signals.push(asked.signal)
      return held
    },
    (error) => {
      throw error
    },
  )
  const closes: number[] = []
  const socket = {
    send: () => 1,
    close: (code?: number) => void closes.push(code ?? 0),
    getBufferedAmount: () => 0,
  }
  const ask = (id: number) => JSON.stringify({ ask: id, path: `${path_follow}?since=1` })

  peer.next(socket, ask(1))
  peer.next(socket, ask(2))
  peer.next(socket, JSON.stringify({ gone: 1 }))
  expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
  // Unpairing aborts held reads before the transport calls close again.
  signals[1]!.addEventListener('abort', () => peer.next(socket, ask(3)))
  peer.close()
  peer.next(socket, ask(4))
  peer.close()
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true])
  expect(peer.asked).toBe(0)

  // A page holds a few at a time: one more than the bound is no page of ours.
  const many = new HeldPeer(
    new Request('http://127.0.0.1:1/api/held'),
    () => held,
    () => undefined,
  )
  for (let id = 1; id <= held_asks_max; id += 1) many.next(socket, ask(id))
  expect(closes).toEqual([])
  many.next(socket, ask(held_asks_max + 1))
  expect(closes).toEqual([1008])
})

const paired = (devices: Devices) => devices.pair(devices.code(Date.now()), Date.now())!
const elsewhere = (origin: string, token: string) => ({
  'x-forwarded-for': '192.168.1.30',
  origin,
  cookie: `tldraw-sync-device=${token}`,
})

test('a forgotten device has its held connections closed, its questions with them', async () => {
  const { origin, devices, session } = await listener()
  const [one, two] = [paired(devices), paired(devices)]
  const { version } = (await (await fetch(origin + path_follow)).json()) as { version: number }
  const waiting = `${path_follow}?since=${version}`
  const pages = [
    await connect(origin, elsewhere(origin, one)),
    await connect(origin, elsewhere(origin, two)),
  ]
  for (const page of pages) {
    expect(page.opened).toBe(true)
    page.say({ ask: 1, path: waiting })
  }
  expect(await pages[0]!.next(150)).toBeNull()

  // The Mac forgets one: its page is closed at once, as its drawing would be, and the other's
  // question is still held, and answered.
  const forget = { method: 'POST', headers: mac, body: JSON.stringify({ id: devices.id_of(one) }) }
  expect((await fetch(`${origin}/api/devices/forget-one`, forget)).status).toBe(200)
  expect(await pages[0]!.closed).toBe(4001)
  expect((await place(origin, session)).ok).toBe(true)
  expect((await pages[1]!.next())!.head.answer).toBe(1)
  expect(await pages[0]!.next(150)).toBeNull()

  // Every device forgotten: the rest go too.
  pages[1]!.say({ ask: 2, path: `${path_follow}?since=${version + 1}` })
  const all = { method: 'POST', headers: mac }
  expect((await fetch(`${origin}/api/devices/forget`, all)).status).toBe(200)
  expect(await pages[1]!.closed).toBe(4001)
})

test('a device keeps a few held connections, and one more asks plainly', async () => {
  const { origin, devices, session } = await listener()
  const token = paired(devices)
  const headers = elsewhere(origin, token)
  const kept = []
  for (let count = 0; count < held_device_sockets_max; count += 1) {
    const page = await connect(origin, headers)
    page.say({ ping: true })
    expect((await page.next())!.head).toEqual({ pong: true })
    kept.push(page)
  }

  // One more is let go as it opens: the page asks its questions as plain requests, which the
  // board answers as ever.
  const more = await connect(origin, headers)
  expect(await more.closed).toBe(1013)
  const chat = `/api/whiteboard/chat?session=${session}`
  expect((await fetch(origin + chat, { headers })).status).toBe(200)

  // A connection closed gives its place to another.
  kept[0]!.socket.close()
  await kept[0]!.closed
  const again = await connect(origin, headers)
  again.say({ ping: true })
  expect((await again.next())!.head).toEqual({ pong: true })

  // The Mac itself keeps one for each of its many windows.
  for (let count = 0; count <= held_device_sockets_max; count += 1) {
    const page = await connect(origin)
    page.say({ ping: true })
    expect((await page.next())!.head).toEqual({ pong: true })
  }
})

test('through the handshake server, held questions go as plain requests', async () => {
  const { origin, devices, session } = await listener(handshake)
  const token = paired(devices)
  const headers = { origin: handshake, cookie: `__Host-tldraw-sync-device=${token}` }
  expect((await connect(origin, headers)).opened).toBe(false)
  const chat = `/api/whiteboard/chat?session=${session}`
  expect((await fetch(origin + chat, { headers })).status).toBe(200)
})

// The page's end of a held connection, as the board's server holds it, with what it was sent.
function peer_fake(buffered = 0, sent = 1) {
  const said: { text: string; compress: boolean }[] = []
  const closes: number[] = []
  let heard: () => void = () => {}
  let ended: () => void = () => {}
  const spoke = () => new Promise<void>((done) => (heard = done))
  const closed = () => new Promise<void>((done) => (ended = done))
  const peer = {
    send: (text: string, compress = false) => {
      said.push({ text, compress })
      heard()
      return sent
    },
    close: (code?: number) => {
      closes.push(code ?? 0)
      heard()
      ended()
    },
    getBufferedAmount: () => buffered,
  }
  return { peer, said, closes, spoke, closed }
}

const held_by = (answer: () => Promise<Response>) =>
  new HeldPeer(new Request('http://127.0.0.1:1/api/held'), answer, (error) => {
    throw error
  })
const follow_ask = (id: number) => JSON.stringify({ ask: id, path: `${path_follow}?since=1` })

test('an answer is read within its bound, sent unpacked, to a page that reads', async () => {
  // Larger than a held read gives: not read past its bound, and answered as a failure.
  let pulled = 0
  const piece = new Uint8Array(1024 * 1024)
  const endless = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      if (pulled > held_answer_bytes_max + 4 * piece.length) return controller.close()
      pulled += piece.length
      controller.enqueue(piece)
    },
  })
  const large = peer_fake()
  const spoke = large.spoke()
  held_by(async () => new Response(endless)).next(large.peer, follow_ask(1))
  await spoke
  expect(JSON.parse(large.said[0]!.text.split('\n')[0]!)).toMatchObject({ status: 502 })
  expect(pulled).toBeLessThanOrEqual(held_answer_bytes_max + 2 * piece.length)

  // An answer goes as it is: the board does not spend its time packing it.
  const body = JSON.stringify({ words: 'x'.repeat(256 * 1024) })
  const plain = peer_fake()
  const sent = plain.spoke()
  held_by(async () => Response.json(JSON.parse(body))).next(plain.peer, follow_ask(1))
  await sent
  expect(plain.said.map((one) => one.compress)).toEqual([false])

  // A page that does not read what it is sent is let go: once its backlog stands past its
  // bound, and once an answer is dropped.
  for (const behind of [peer_fake(held_backlog_bytes_max + 1), peer_fake(0, 0)]) {
    const closed = behind.closed()
    held_by(async () => Response.json({ version: 2 })).next(behind.peer, follow_ask(1))
    await closed
    expect(behind.closes).toEqual([1013])
  }
})
