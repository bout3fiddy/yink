// What a page does with the board's gzipped messages: hands each on whole and in the order it
// came, refuses one that will not inflate or inflates past its bound, and never holds more than
// the bound while it finds out.

import { expect, test } from 'bun:test'
import { gzipSync } from 'node:zlib'
import { gzip_inflate, type GzipBounds } from './sync_inbox'
import { gzip_message_bytes_max } from '../shared/sync_gzip_bounds'
import {
  gzip_adapter,
  gzip_asked,
  gzip_refused_code,
  GzipSocket,
  quiet_close_adapter,
  type RawSocket,
} from './gzip_socket'

const zipped = (text: string) => new Uint8Array(gzipSync(Buffer.from(text, 'utf8')))
const buffer = (bytes: Uint8Array) => bytes.slice().buffer as ArrayBuffer

test('a gzipped message inflates to its text, and one past its bound is refused', async () => {
  const text = JSON.stringify({ type: 'connect', words: 'Field notes, é ✓ 🌱 '.repeat(4000) })
  expect(await gzip_inflate(zipped(text), text.length * 4)).toEqual({
    text,
    bytes: Buffer.byteLength(text),
  })
  expect(await gzip_inflate(zipped(text), Buffer.byteLength(text))).toHaveProperty('text', text)
  expect(await gzip_inflate(zipped(text), Buffer.byteLength(text) - 1)).toHaveProperty('refused')
})

test('a small message that would inflate to gigabytes is refused before it does', async () => {
  // 64 MiB of one byte is 64 KiB gzipped. Stop well before its end.
  const bomb = new Uint8Array(gzipSync(Buffer.alloc(2 * gzip_message_bytes_max), { level: 9 }))
  expect(bomb.byteLength).toBeLessThan(128 * 1024)
  const before = process.memoryUsage().rss
  const inflated = await gzip_inflate(bomb, gzip_message_bytes_max)
  expect(inflated).toEqual({ refused: 'a message larger than its bound' })
  expect(process.memoryUsage().rss - before).toBeLessThan(2 * gzip_message_bytes_max)
})

test('a message cut short, damaged, not gzip or not UTF-8 is refused', async () => {
  const whole = zipped('{"type":"pong"}'.repeat(100))
  const damaged = whole.slice()
  damaged[whole.byteLength - 6]! ^= 0xff
  const junk = new Uint8Array([...whole, 1, 2, 3])
  const latin = new Uint8Array(gzipSync(Buffer.from([0x7b, 0xe9, 0x7d])))
  const cases = [whole.subarray(0, whole.byteLength - 4), damaged, junk, whole.subarray(10), latin]
  for (const bytes of cases) {
    expect(await gzip_inflate(bytes.slice(), 1024 * 1024)).toHaveProperty('refused')
  }
})

type Event = { kind: string; data?: unknown; code?: number }

// Small, so a test reaches them quickly.
const bounds: GzipBounds = {
  message_bytes_max: 64_000,
  connection_bytes_max: 200_000,
  waiting_max: 8,
}

// A browser's socket, played by hand.
function raw_made() {
  return {
    readyState: 0,
    binaryType: 'blob' as BinaryType,
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    closed: null as number | null,
    send: () => {},
    close(code?: number) {
      this.readyState = 2
      this.closed = code ?? 1000
    },
  }
}

// A socket, and the sync library's handlers on the GzipSocket that reads it.
function socket_made() {
  const raw = raw_made()
  const socket = new GzipSocket(raw as RawSocket, bounds)
  const told: Event[] = []
  socket.onopen = () => told.push({ kind: 'open' })
  socket.onmessage = (event) => told.push({ kind: 'message', data: (event as Event).data })
  socket.onclose = (event) => told.push({ kind: 'close', code: (event as Event).code })
  type Handler = (event: object) => void | Promise<void>
  const fire = raw as unknown as Record<string, Handler>
  const say = (data: unknown) => fire.onmessage!({ data })
  return { raw, socket, told, fire, say }
}

// The first binary message starts a drain. Await that exact operation, including
// cancellation. Under load it can finish after a fixed delay has already elapsed.
test('every message is told in the order it came, a text one at once', async () => {
  const { raw, told, fire, say } = socket_made()
  expect(raw.binaryType).toBe('arraybuffer')
  fire.onopen!({})
  say('{"type":"pong"}')
  expect(told).toEqual([{ kind: 'open' }, { kind: 'message', data: '{"type":"pong"}' }])

  const opening = JSON.stringify({ type: 'connect', notes: 'One morning. '.repeat(4000) })
  const draining = say(buffer(zipped(opening)))
  say('{"type":"data","n":1}')
  fire.onclose!({ code: 1001 })
  expect(told).toHaveLength(2)

  await draining
  expect(told.slice(2)).toEqual([
    { kind: 'message', data: opening },
    { kind: 'message', data: '{"type":"data","n":1}' },
    { kind: 'close', code: 1001 },
  ])
})

test('a refused message ends the connection, and nothing after it is told', async () => {
  const { raw, told, fire, say } = socket_made()
  fire.onopen!({})
  const too_big = gzipSync(Buffer.alloc(bounds.message_bytes_max + 1))
  const draining = say(buffer(new Uint8Array(too_big)))
  say('{"type":"data"}')
  await draining
  expect(raw.closed).toBe(gzip_refused_code)
  expect(told).toEqual([{ kind: 'open' }, { kind: 'close', code: gzip_refused_code }])
  say('{"type":"data"}')
  fire.onclose!({ code: 1006 })
  expect(told).toHaveLength(2)
})

test('a connection inflates no more than its bound over its life', async () => {
  const { raw, told, fire, say } = socket_made()
  fire.onopen!({})
  // Each just under a message's bound: the connection's bound is reached partway.
  const each = Buffer.alloc(bounds.message_bytes_max - 64, 0x20)
  const message = buffer(new Uint8Array(gzipSync(each)))
  const fits = Math.floor(bounds.connection_bytes_max / each.byteLength)
  const draining = say(message)
  for (let i = 1; i <= fits; i++) say(message)
  await draining
  expect(raw.closed).toBe(gzip_refused_code)
  expect(told.filter((event) => event.kind === 'message')).toHaveLength(fits)
  expect(told.at(-1)).toEqual({ kind: 'close', code: gzip_refused_code })
})

test('a socket the library lets go of tells nothing more, even what was inflating', async () => {
  const { socket, told, fire, say } = socket_made()
  fire.onopen!({})
  const draining = say(buffer(zipped('{"type":"connect"}'.repeat(2000))))
  socket.close()
  await draining
  expect(told).toEqual([{ kind: 'open' }])
})

test('messages held behind one inflating are bounded', async () => {
  const { raw, told, fire, say } = socket_made()
  fire.onopen!({})
  const draining = say(buffer(zipped('{"type":"connect"}'.repeat(2000))))
  for (let i = 0; i < bounds.waiting_max; i++) say('{"type":"pong"}')
  expect(raw.closed).toBe(null)
  say('{"type":"pong"}')
  expect(raw.closed).toBe(gzip_refused_code)
  await draining
  expect(told).toEqual([{ kind: 'open' }, { kind: 'close', code: gzip_refused_code }])
})

test('a page that wants gzip asks, and the library reads each socket through one', () => {
  const asked = (wanted: boolean) => gzip_asked(new URL('wss://mac.example/sync'), wanted)
  expect(asked(true).searchParams.get('gzip')).toBe('1')
  expect(asked(false).searchParams.has('gzip')).toBe(false)
  const set: unknown[] = []
  class Library {
    constructor(readonly uri: () => Promise<string>) {}
    _setNewSocket(socket: WebSocket) {
      set.push(socket)
    }
  }
  expect(gzip_adapter(Library, false)).toBe(Library)
  const Adapter = gzip_adapter(Library, true)
  const adapter = new Adapter(async () => 'ws://mac.local/sync')
  expect(adapter).toBeInstanceOf(Library)
  adapter._setNewSocket(raw_made() as unknown as WebSocket)
  expect(set[0]).toBeInstanceOf(GzipSocket)
})

test('pending text and binary input cannot fill the queue beyond its byte budget', async () => {
  const { say, raw } = socket_made()
  const input = zipped('one')
  const draining = say(buffer(input))
  say('x'.repeat(Math.floor((bounds.message_bytes_max - input.length) / 2)))
  expect(raw.closed).toBeNull()
  say(buffer(zipped('two')))
  expect(raw.closed).toBe(gzip_refused_code)

  const other = socket_made()
  other.say(new ArrayBuffer(bounds.message_bytes_max + 1))
  expect(other.raw.closed).toBe(gzip_refused_code)
  await draining
})

test('leaving a board interrupts a pending inflate', async () => {
  const left = new AbortController()
  const pending = gzip_inflate(zipped('Left board'.repeat(100)), 10_000, left.signal)
  left.abort()
  expect(await pending).toHaveProperty('refused')
})

// A direct line and a native socket must expose the same bytes to the one decoder.
// Tiny budgets exercise the actual adapter, without a 512 MiB test.
test('a direct line cannot consume the connection budget ahead of the decoder', async () => {
  const { line_fixture, tick } = await import('./direct_line_fixture')
  const { line, lives, say, close_live } = line_fixture()
  const raw = line.socket('wss://paired.example/sync?gzip=1')
  const socket = new GzipSocket(raw as unknown as RawSocket, {
    message_bytes_max: 64, connection_bytes_max: 100, waiting_max: 8,
  })
  const received: string[] = []
  socket.onmessage = (event) => received.push((event as MessageEvent).data)
  const closed = new Promise<number>((resolve) => {
    socket.onclose = (event) => resolve((event as CloseEvent).code)
  })
  await tick()
  const { id } = lives[0]!
  say(id, zipped('a'.repeat(60)))
  say(id, zipped('b'.repeat(60)))
  close_live(id, 1000)
  expect(await closed).toBe(gzip_refused_code)
  expect(received).toEqual(['a'.repeat(60)])
  line.end()
})

test('closing a quiet-close adapter detaches open and message before closing the socket', () => {
  const raw = raw_made()
  let opened = 0
  let heard = 0
  class Library {
    ws: WebSocket | null = null
    constructor(readonly uri: () => Promise<string>) {}
    _setNewSocket(socket: WebSocket) {
      this.ws = socket
      socket.onopen = () => {
        if (this.ws !== socket) throw new Error('orphaned open')
        opened += 1
      }
      socket.onmessage = () => {
        if (this.ws !== socket) throw new Error('orphaned message')
        heard += 1
      }
    }
    close() {
      const ws = this.ws
      this.ws = null
      ws?.close()
    }
  }
  const Adapter = quiet_close_adapter(Library)
  const adapter = new Adapter(async () => 'ws://127.0.0.1/sync')
  adapter._setNewSocket(raw as unknown as WebSocket)
  adapter.close()
  expect(raw.closed).toBe(1000)
  expect(raw.onopen).toBeNull()
  expect(raw.onmessage).toBeNull()
  expect(opened).toBe(0)
  expect(heard).toBe(0)
})
