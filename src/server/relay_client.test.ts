import { expect, test } from 'bun:test'
import { device_cookie, frame, frame_decode, frame_encode } from '../shared/relay_frames'
import { VirtualTime } from '../simulation/virtual_time'
import { cookie_plain } from './http_gate'
import { RelayCarrier } from './relay_carrier'
import { closed_why, headers_local, RelayClient } from './relay_client'

const token = 'ab'.repeat(32)
const other = 'cd'.repeat(32)

test('only the handshake server device cookie reaches the board from the handshake server', () => {
  const sent = `${cookie_plain}=${other}; ${device_cookie}=${token}; theme=dark`
  const kept = headers_local([['cookie', sent], ['accept', '*/*']], null)

  expect(kept).toEqual([['cookie', `${device_cookie}=${token}`], ['accept', '*/*']])
  expect(headers_local([['cookie', `${cookie_plain}=${other}`]], null)).toEqual([])
})

test('the length goes by its own name, whatever the handshake server sent', () => {
  const sent: [string, string][] = [['content-length', '9'], ['x-relay-length', '1']]

  expect(headers_local(sent, 13)).toEqual([['x-relay-length', '13']])
})

test('a Mac names the build it runs as soon as it reaches its handshake server', () => {
  const sent: Uint8Array[] = []
  const socket = {
    readyState: 0,
    binaryType: 'blob',
    send: (bytes: Uint8Array) => sent.push(bytes),
    close: () => undefined,
    onopen: null as null | (() => void),
  }
  const app = { id: 'e'.repeat(64), generation: `n1-${'f'.repeat(32)}` }
  const client = new RelayClient({
    handshake_url: 'wss://handshake.example/.relay/mac',
    secret: 'a'.repeat(64),
    local: 'http://127.0.0.1:1',
    time: new VirtualTime(),
    app,
    log: () => undefined,
    connect: () => socket as unknown as WebSocket,
  })
  expect(client.up).toBe(false)
  const open = socket.onopen!
  socket.readyState = WebSocket.OPEN
  open()
  expect(client.up).toBe(true)
  expect(sent).toHaveLength(1)
  const first = frame_decode(sent[0])
  expect(first).toEqual({ type: frame.app, id: 0, app: app.id, generation: app.generation })
  client.stop()
  open()
  expect(sent).toHaveLength(1)
  expect(client.up).toBe(false)
})

test('a Mac logs why its handshake server closed the call', () => {
  const logged: string[] = []
  const socket = {
    readyState: 0,
    binaryType: 'blob',
    send: () => undefined,
    close: () => undefined,
    onopen: null as null | (() => void),
    onclose: null as null | ((event: { code: number; reason: string }) => void),
  }
  const client = new RelayClient({
    handshake_url: 'wss://handshake.example/.relay/mac',
    secret: 'a'.repeat(64),
    local: 'http://127.0.0.1:1',
    time: new VirtualTime(),
    app: { id: 'e'.repeat(64), generation: null },
    log: (line) => logged.push(line),
    connect: () => socket as unknown as WebSocket,
  })
  socket.readyState = WebSocket.OPEN
  socket.onopen!()
  socket.onclose!({ code: 1008, reason: 'a second build\nforged line' })
  client.stop()

  expect(logged.at(-1)).toBe('handshake: closed (1008: a second build forged line), calling again')
  expect(closed_why({ code: 1006, reason: '' })).toBe('1006')
})

test('a Mac reconnects after a 1012 service restart and names its build again', () => {
  type Stub = {
    readyState: number
    binaryType: string
    sent: Uint8Array[]
    send(bytes: Uint8Array): void
    close(): void
    onopen: null | (() => void)
    onclose: null | ((event: { code: number; reason: string }) => void)
  }
  const sockets: Stub[] = []
  const clock = new VirtualTime()
  const app = { id: 'e'.repeat(64), generation: `n1-${'f'.repeat(32)}` }
  const client = new RelayClient({
    handshake_url: 'wss://handshake.example/.relay/mac',
    secret: 'a'.repeat(64),
    local: 'http://127.0.0.1:1',
    time: clock,
    app,
    log: () => undefined,
    connect: () => {
      const ws: Stub = {
        readyState: 0,
        binaryType: 'blob',
        sent: [],
        send: (bytes) => ws.sent.push(bytes),
        close: () => undefined,
        onopen: null,
        onclose: null,
      }
      sockets.push(ws)
      return ws as unknown as WebSocket
    },
  })
  try {
    expect(sockets).toHaveLength(1)
    sockets[0]!.readyState = WebSocket.OPEN
    sockets[0]!.onopen!()
    expect(client.up).toBe(true)

    sockets[0]!.onclose!({ code: 1012, reason: 'Handshake server updated.' })
    expect(client.up).toBe(false)
    expect(sockets).toHaveLength(1)

    clock.advance(1500)
    expect(sockets).toHaveLength(2)
    sockets[1]!.readyState = WebSocket.OPEN
    sockets[1]!.onopen!()
    expect(client.up).toBe(true)
    expect(sockets[1]!.sent).toHaveLength(1)
    expect(frame_decode(sockets[1]!.sent[0])).toEqual({
      type: frame.app,
      id: 0,
      app: app.id,
      generation: app.generation,
    })
  } finally {
    client.stop()
  }
})

test('queued message and close callbacks from a closed socket ignore a reused stream', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket')
  const sockets: LocalSocket[] = []
  class LocalSocket {
    onopen: null | (() => void) = null
    onmessage: null | ((event: { data: string }) => void) = null
    onclose: null | ((event: { code: number; reason: string }) => void) = null
    binaryType = 'blob'
    protocol = ''
    constructor() { sockets.push(this) }
    send() {}
    close() {}
  }
  Object.defineProperty(globalThis, 'WebSocket', {
    configurable: true, writable: true, value: LocalSocket,
  })
  try {
    const sent: Uint8Array[] = []
    const carrier = new RelayCarrier({
      local: 'http://127.0.0.1:1',
      send: (bytes) => sent.push(bytes),
      left: (reason) => { throw new Error(reason) },
    })
    const open = (board: string) => ({
      type: frame.ws_open, id: 7, path: `/sync?session=${board}`, headers: [],
    })
    carrier.heard(frame_encode(open('board-a')))
    const first = sockets[0]!
    first.onopen!()
    const [stale_message, stale_close] = [first.onmessage!, first.onclose!]

    carrier.closed()
    carrier.heard(frame_encode(open('board-b')))
    const second = sockets[1]!
    second.onopen!()
    sent.length = 0

    stale_message({ data: 'from disconnected board-a' })
    stale_close({ code: 1006, reason: 'stale close' })
    expect(sent).toEqual([])

    second.onmessage!({ data: 'from live board-b' })
    expect(
      sent.map(frame_decode).filter((f) => 'type' in f && f.type === frame.ws_data),
    ).toHaveLength(1)
    carrier.closed()
  } finally {
    if (original) Object.defineProperty(globalThis, 'WebSocket', original)
    else Reflect.deleteProperty(globalThis, 'WebSocket')
  }
})

test('a forward wall-clock correction does not drop a heard handshake', async () => {
  const { elapsed_monotonic_ms, time_real } = await import('../shared/time')
  const date_now = Date.now
  let wall_ms = date_now()
  Date.now = () => wall_ms
  const logged: string[] = []
  const socket = {
    readyState: 0,
    binaryType: 'blob',
    sent: [] as unknown[],
    send(bytes: unknown) { this.sent.push(bytes) },
    close() {},
    onopen: null as null | (() => void),
    onmessage: null as null | ((event: { data: unknown }) => void),
    onclose: null as null | ((event: { code: number; reason: string }) => void),
  }
  const client = new RelayClient({
    handshake_url: 'wss://handshake.example/.relay/mac',
    secret: 'a'.repeat(64),
    local: 'http://127.0.0.1:1',
    time: time_real,
    app: { id: 'e'.repeat(64), generation: null },
    log: (line) => logged.push(line),
    connect: () => socket as unknown as WebSocket,
  })
  try {
    socket.readyState = WebSocket.OPEN
    socket.onopen!()
    expect(client.up).toBe(true)
    const heard_at = time_real.elapsed_ms()
    const steady_ms = elapsed_monotonic_ms(time_real)

    wall_ms += 71_000

    expect(time_real.elapsed_ms() - heard_at).toBeGreaterThan(70_000)
    expect(elapsed_monotonic_ms(time_real) - steady_ms).toBeLessThan(70_000)
    const ping = (client as unknown as { ping(): void }).ping.bind(client)
    ping()
    expect(logged).not.toContain('handshake: silent, calling again')
    expect(client.up).toBe(true)
  } finally {
    client.stop()
    Date.now = date_now
  }
})
