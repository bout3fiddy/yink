// A Durable Object can still see the socket it closed when the Mac reconnected.
// Reproduce a paired page request with both ends in the runtime's list.
import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { device_cookie, frame, frame_decode, frame_encode } from '../shared/relay_frames'
import { Door } from './worker'

const origin = 'https://example.tldraw-sync.com'
const token = 'a'.repeat(64)
const devices = [createHash('sha256').update(token).digest('hex')]

async function wake(sockets: WebSocket[], tags: (ws: WebSocket) => string[] = () => ['mac']) {
  const values = new Map<string, unknown>([['origin', origin], ['keys', { devices, codes: [] }]])
  let ready: Promise<unknown> | undefined
  const ctx = {
    storage: {
      get: async (key: string) => values.get(key),
      put: async (key: string, value: unknown) => void values.set(key, value),
    },
    blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
    setWebSocketAutoResponse() {},
    acceptWebSocket() {},
    getWebSockets: (tag?: string) => sockets.filter((ws) => !tag || tags(ws).includes(tag)),
    getTags: tags,
  } as unknown as DurableObjectState
  const old = globalThis.WebSocketRequestResponsePair
  globalThis.WebSocketRequestResponsePair = class {
    constructor(readonly request: string, readonly response: string) {}
  }
  try {
    const door = new Door(ctx, {} as ConstructorParameters<typeof Door>[1])
    await ready
    return { door, values }
  } finally {
    globalThis.WebSocketRequestResponsePair = old
  }
}

function page(door: Door) {
  const headers = { 'x-relay-origin': origin, cookie: device_cookie + '=' + token }
  return door.fetch(new Request(origin + '/draw', { headers }))
}

test('a closing Mac cannot break a paired visit or keep a disconnected Mac online', async () => {
  const stale = {
    readyState: WebSocket.CLOSING,
    deserializeAttachment: () => ({ id: 'b'.repeat(64), generation: null }),
    serializeAttachment() {},
    close() {},
    send() { throw new TypeError("Can't call WebSocket send() after close().") },
  } as unknown as WebSocket
  const sent: number[] = []
  const current = {
    readyState: WebSocket.OPEN,
    deserializeAttachment: stale.deserializeAttachment,
    serializeAttachment() {},
    close() {},
    send(bytes: Uint8Array) {
      const f = frame_decode(bytes)
      if ('refused' in f) throw Error(f.refused)
      sent.push(f.type)
      if (f.type !== frame.request) return
      const answer = frame_encode({ type: frame.response, id: f.id, status: 403, headers: [] })
      void door.webSocketMessage(current, answer.buffer as ArrayBuffer)
    },
  } as unknown as WebSocket
  const { door } = await wake([stale, current])
  await door.webSocketClose(stale, 1006, '')
  expect(await (await page(door)).text()).toContain('Pair this device')
  expect(sent).toEqual([frame.request, frame.end, frame.abort])
  Object.assign(current, { readyState: WebSocket.CLOSED })
  await door.webSocketClose(current, 1006, '')
  expect((await page(door)).status).toBe(503)
  expect((await page((await wake([stale])).door)).status).toBe(503)
})

test('a visitor that left while the handshake server slept is told to the Mac', async () => {
  const sent: number[] = []
  const mac = {
    readyState: WebSocket.OPEN,
    deserializeAttachment: () => ({ id: 'b'.repeat(64), generation: null }),
    serializeAttachment() {},
    close() {},
    send: (bytes: Uint8Array) => void sent.push((frame_decode(bytes) as { type: number }).type),
  } as unknown as WebSocket
  const visitor = { readyState: WebSocket.CLOSED, deserializeAttachment: () => ({ id: 1 }) }
  const left = visitor as unknown as WebSocket
  const { door } = await wake([mac, left], (ws) => ws === mac ? ['mac'] : ['v:1'])
  await door.webSocketClose(left, 1006, '')
  expect(sent).toEqual([frame.ws_close])
})

test('a Mac reconnecting under yink.app updates the stored Durable Object origin', async () => {
  const { door, values } = await wake([])
  const migrated = 'https://example.yink.app'
  const old_pair = (globalThis as { WebSocketPair?: unknown }).WebSocketPair
  ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
    0 = {}
    1 = {}
  }
  try {
    const response = await door.fetch(
      new Request('https://handshake.internal/mac', {
        headers: { upgrade: 'websocket', 'x-relay-origin': migrated },
      }),
    )
    expect(response.status).toBe(101)
    expect(values.get('origin')).toBe(migrated)
  } finally {
    ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = old_pair
  }
})
