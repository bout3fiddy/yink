import { expect, test } from 'bun:test'
import { HandshakeCore, type HandshakeAction } from '../relay/handshake_core'
import { frame, frame_encode } from '../shared/relay_frames'
import { RelayClientCore } from './relay_client_core'

const own = 'https://k7m2x9q4w8e3r5t6y2u4i8o3pa.yink.app'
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
})

const to_mac = (actions: HandshakeAction[]) =>
  actions.flatMap((a) => (a.kind === 'mac' ? [a.bytes] : []))

test('a request after the handshake server sleeps replaces the one of its number', () => {
  const mac = new RelayClientCore()
  const first_req = frame_encode({
    type: frame.request, id: 1, method: 'GET', path: '/api/status?first', headers: [],
  })
  const end = frame_encode({ type: frame.end, id: 1 })
  mac.from_handshake(first_req)
  mac.from_handshake(end)
  expect(mac.streams_open).toBe(1)

  const second_req = frame_encode({
    type: frame.request, id: 1, method: 'GET', path: '/api/status?second', headers: [],
  })
  const heard = [...mac.from_handshake(second_req), ...mac.from_handshake(end)]
  expect(heard.map((a) => a.kind)).toEqual(['cancel', 'fetch', 'fetch_done'])
  expect(mac.streams_open).toBe(1)

  const handshake = new HandshakeCore(own)
  handshake.restore([], false, null)
  handshake.mac_open()
  const named = { type: frame.app, id: 0, app: app.id, generation: app.generation } as const
  handshake.from_mac(frame_encode(named))
  const first = handshake.visit(visit('/api/status?first'))
  if (!('id' in first)) throw new Error('the first request was refused')
  const woken = new HandshakeCore(own)
  woken.restore([], true, { app, epoch: 0 })
  const second = woken.visit(visit('/api/status?second'))
  if (!('id' in second)) throw new Error('the second request was refused')
  expect(second.id).not.toBe(first.id)
  expect(second.id >>> 16).toBeGreaterThan(first.id >>> 16)
  const disjoint = new RelayClientCore()
  to_mac(first.actions).forEach((bytes) => disjoint.from_handshake(bytes))
  const after = to_mac(second.actions).flatMap((bytes) => disjoint.from_handshake(bytes))
  expect(after.map((a) => a.kind)).toEqual(['fetch', 'fetch_done'])
  expect(disjoint.streams_open).toBe(2)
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

test('a direct line holds a bounded total of unfinished live messages', async () => {
  const { live_message_bytes_max, piece_bytes_max, streams_max } = await import(
    '../shared/relay_frames'
  )
  const core = new RelayClientCore(2 * streams_max)
  const step = piece_bytes_max - 1
  const piece = new Uint8Array(step).fill(7)
  const open = (id: number) => {
    core.from_handshake(frame_encode({ type: frame.ws_open, id, path: '/sync', headers: [] }))
    core.ws_opened(id, null)
  }
  const fill = (id: number) => {
    for (let sent = 0; sent < live_message_bytes_max; sent += step) {
      const size = Math.min(step, live_message_bytes_max - sent)
      const bytes = piece.subarray(0, size)
      core.from_handshake(
        frame_encode({ type: frame.ws_data, id, binary: true, more: true, bytes }),
      )
    }
  }
  open(1)
  open(2)
  fill(1)
  fill(2)
  open(3)
  expect(core.streams_open).toBe(3)
  const overflow = core.from_handshake(
    frame_encode({
      type: frame.ws_data, id: 3, binary: true, more: true, bytes: new Uint8Array(1),
    }),
  )
  expect(overflow.some((a) => a.kind === 'leave')).toBe(true)
  expect(core.streams_open).toBe(0)
})

test('an upload credit in flight does not abort a request taking its stream', () => {
  const handshake = new HandshakeCore(own)
  handshake.restore([], false, null)
  handshake.mac_open()
  const named = { type: frame.app, id: 0, app: app.id, generation: app.generation } as const
  handshake.from_mac(frame_encode(named))
  const mac = new RelayClientCore()

  for (let n = 0; n < 64; n++) {
    const upload = {
      ...visit(`/api/status?session=0123456789abcdef&n=${n}`),
      method: 'POST',
      body: true,
      origin: own,
    }
    const at = handshake.visit(upload)
    if (!('id' in at)) throw new Error('an upload was refused')
    to_mac(at.actions).forEach((bytes) => mac.from_handshake(bytes))
  }
  const piece = handshake.visitor_piece(1, new Uint8Array(10))
  to_mac(piece).forEach((bytes) => mac.from_handshake(bytes))
  const credit = mac.local_took(1).flatMap((a) => (a.kind === 'handshake' ? [a.bytes] : []))
  expect(credit.length).toBe(1)

  const held = handshake.visit(visit('/api/status?session=0123456789abcdef'))
  if (!('id' in held)) throw new Error('the request was refused')
  expect(held.id).toBe(1)

  const stale = [
    credit[0]!,
    frame_encode({ type: frame.body, id: 1, bytes: new Uint8Array(3) }),
    frame_encode({ type: frame.end, id: 1 }),
  ]
  for (const bytes of stale) expect(handshake.from_mac(bytes)).toEqual([])

  to_mac(held.actions).forEach((bytes) => mac.from_handshake(bytes))
  const said = mac.local_head(held.id, 200, [['content-type', 'application/json']])
  const reply = said.find((a) => a.kind === 'handshake')
  if (reply?.kind !== 'handshake') throw new Error('the Mac did not answer')
  const answered = handshake.from_mac(reply.bytes)
  expect(answered.some((a) => a.kind === 'head' && a.id === held.id)).toBe(true)
})
