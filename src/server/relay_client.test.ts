import { expect, test } from 'bun:test'
import { device_cookie, frame, frame_decode } from '../shared/relay_frames'
import { VirtualTime } from '../simulation/virtual_time'
import { cookie_plain } from './http_gate'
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

// The handshake server serves the app's pages and files from its own copy of the build the Mac
// runs: the Mac says which as soon as it is connected, before any visitor can come.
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
  // Even an open callback already queued when the client stopped cannot republish.
  open()
  expect(sent).toHaveLength(1)
  expect(client.up).toBe(false)
})

// The handshake server closes a Mac that breaks one of its rules and says which: the Mac's log
// keeps it, on one line, whatever the handshake server sent.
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
