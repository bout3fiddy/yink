import { expect, test } from 'bun:test'
import { HandshakeCore, type HandshakeAction } from '../relay/handshake_core'
import { frame, frame_encode } from '../shared/relay_frames'
import { RelayClientCore } from './relay_client_core'

const own = 'https://k7m2x9q4w8e3r5t6y2u4i8o3pa.yink.app'
const key = 'a'.repeat(64)
const app = { id: 'e'.repeat(64), generation: `n1-${'7'.repeat(32)}` }

const visit = (path: string) => ({
  method: 'GET',
  path,
  headers: [],
  websocket: false,
  body: false,
  ip: '192.0.2.1',
  origin: null,
  navigates: false,
  key_digest: key,
  code_digest: null,
})

const to_mac = (actions: HandshakeAction[]) =>
  actions.flatMap((a) => (a.kind === 'mac' ? [a.bytes] : []))

// A handshake server that sleeps keeps the Mac's socket and its live connections, but not the
// requests it carried, and numbers new streams from one again. The request the Mac is still
// answering gives way to the new one of the same number; the line stays.
test('a request after the handshake server sleeps replaces the one of its number', () => {
  const handshake = new HandshakeCore(own)
  handshake.restore({ devices: [key], codes: [] }, [], false, null)
  handshake.mac_open()
  const named = { type: frame.app, id: 0, app: app.id, generation: app.generation } as const
  handshake.from_mac(frame_encode(named), 0)
  const mac = new RelayClientCore()

  const first = handshake.visit(visit('/api/status?first'), 1)
  if (!('id' in first)) throw new Error('the first request was refused')
  to_mac(first.actions).forEach((bytes) => mac.from_handshake(bytes))
  expect(mac.streams_open).toBe(1)

  const woken = new HandshakeCore(own)
  woken.restore({ devices: [key], codes: [] }, [], true, app)
  const second = woken.visit(visit('/api/status?second'), 2)
  if (!('id' in second)) throw new Error('the second request was refused')
  expect(second.id).toBe(first.id)

  const heard = to_mac(second.actions).flatMap((bytes) => mac.from_handshake(bytes))
  expect(heard.map((a) => a.kind)).toEqual(['cancel', 'fetch', 'fetch_done'])
  expect(mac.streams_open).toBe(1)
})

test('a live connection may replace a request, but not another live connection', () => {
  const mac = new RelayClientCore()
  const request = frame_encode({
    type: frame.request,
    id: 1,
    method: 'GET',
    path: '/',
    headers: [],
  })
  const live = frame_encode({ type: frame.ws_open, id: 1, path: '/', headers: [] })
  mac.from_handshake(request)
  expect(mac.from_handshake(live).map((a) => a.kind)).toEqual(['cancel', 'ws_open'])
  const twice = mac.from_handshake(live)
  expect(twice.at(-1)).toEqual({ kind: 'leave', reason: 'a stream opened twice' })
})
