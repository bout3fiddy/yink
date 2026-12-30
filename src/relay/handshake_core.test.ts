import { expect, test } from 'bun:test'
import { Devices } from '../server/devices'
import { RelayClientCore, type ClientAction } from '../server/relay_client_core'
import { frame, frame_encode, live_message_pieces_max } from '../shared/relay_frames'
import { device_cookie, frame_decode, headers_crossing } from '../shared/relay_frames'
import type { Header } from '../shared/relay_frames'
import { VisitorCore, type VisitorAction } from '../shared/relay_visitor'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { VirtualTime } from '../simulation/virtual_time'
import { data_answer, HandshakeCore, mac_outdated, not_carried } from './handshake_core'
import type { HandshakeAction, Visit } from './handshake_core'

const own = 'https://k7m2x9q4w8e3r5t6y2u4i8o3pa.tldraw-sync.com'
const key = 'a'.repeat(64)
const code = 'c'.repeat(64)
const minute_ms = 60_000
const app = 'e'.repeat(64)
const generation = `n1-${'7'.repeat(32)}`

function handshake_with_mac(said = true): HandshakeCore {
  const handshake = new HandshakeCore(own)
  handshake.restore([], false, null)
  handshake.mac_open()
  if (said) handshake.from_mac(frame_encode({ type: frame.app, id: 0, app, generation }))
  return handshake
}

function visit(path: string, headers: Header[] = [], shown: Partial<Visit> = {}): Visit {
  return {
    method: 'GET',
    path,
    headers,
    websocket: false,
    body: false,
    ip: '192.0.2.1',
    origin: null,
    navigates: false,
    ...shown,
  }
}

const frames_to_mac = (actions: HandshakeAction[]) =>
  actions.flatMap((a) => (a.kind === 'mac' ? [a.bytes] : []))

test('a request the Mac could not take is refused, and the Mac stays connected', () => {
  const handshake = handshake_with_mac()
  const mac = new RelayClientCore()
  const long_header: Header = ['x-long', 'x'.repeat(8000)]

  for (const shown of [
    visit('/?a=\\'),
    visit(`/?${'a'.repeat(9000)}`),
    visit('/', [long_header, long_header, ['x-more', 'y'.repeat(4000)]]),
  ]) {
    const result = handshake.visit(shown)
    expect('refused' in result && result.refused.status).toBe(400)
    expect(handshake.streams_open).toBe(0)
    expect(handshake.mac_here).toBe(true)
  }

  const fine = handshake.visit(visit('/s/0123456789abcdef/draw?x=1'))
  if (!('id' in fine)) throw new Error('a plain request was refused')
  for (const bytes of frames_to_mac(fine.actions)) {
    expect(mac.from_handshake(bytes).some((a) => a.kind === 'leave')).toBe(false)
  }
})

test('a code lives at the handshake server no longer than a code lives on a Mac', () => {
  const handshake = handshake_with_mac()
  const year = frame_encode({
    type: frame.keys,
    id: 0,
    devices: [key],
    codes: [[code, 365 * 24 * 60 * minute_ms]],
  })
  expect(handshake.from_mac(year)).toEqual([])
  const clock = new VirtualTime()
  const devices = Devices.open(new SimulatedDisk(), clock)
  const minted = devices.code()
  clock.advance(9 * minute_ms)
  expect(devices.pair(minted)).not.toBeNull()
  clock.advance(minute_ms)
  expect(devices.pair(minted)).toBeNull()
})

test('a Mac may not clear what browsers keep for tldraw-sync.com', () => {
  const kept = data_answer(200, [
    ['content-type', 'application/json'],
    ['clear-site-data', '"cookies"'],
    ['set-cookie', 'other=1; Domain=tldraw-sync.com'],
  ])
  expect(kept?.map(([name]) => name)).toEqual([
    'content-type',
    'x-content-type-options',
    'content-security-policy',
  ])
})

test('a message too large for the handshake server ends its connection, never the board', () => {
  const mac = new RelayClientCore()
  const open = frame_encode({ type: frame.ws_open, id: 7, path: '/sync', headers: [] })
  const opened = mac.from_handshake(open)
  expect(opened.map((a) => a.kind)).toEqual(['ws_open'])
  expect(mac.ws_opened(7, null).map((a) => a.kind)).toEqual(['handshake'])
  let ended: ClientAction[] = []
  expect(() => (ended = mac.ws_message(7, 'x'.repeat(17 * 1024 * 1024)))).not.toThrow()
  expect(ended.map((a) => a.kind)).toEqual(['handshake', 'ws_close'])
  expect(mac.streams_open).toBe(0)
})

test('a visitor message too large to carry closes the visitor too', () => {
  const handshake = handshake_with_mac()
  const opened = handshake.visit(visit('/sync', [], { websocket: true, origin: own }))
  if (!('id' in opened)) throw new Error('a live connection was refused')
  const id = opened.id
  handshake.from_mac(frame_encode({ type: frame.ws_accept, id, protocol: null }))
  const ended = handshake.visitor_live(id, new Uint8Array(17 * 1024 * 1024))
  expect(ended).toContainEqual({ kind: 'shut', id, code: 1009, reason: 'Too large.' })
  expect(ended.map((a) => a.kind)).toEqual(['mac', 'shut'])
  expect(handshake.streams_open).toBe(0)
})

function live_receivers(): {
  core: RelayClientCore | VisitorCore | HandshakeCore
  hear: (bytes: Uint8Array) => (ClientAction | VisitorAction | HandshakeAction)[]
  give: 'ws_send' | 'live'
  end: 'leave' | 'drop_mac'
}[] {
  const mac = new RelayClientCore()
  const page = new VisitorCore()
  const handshake = new HandshakeCore(own)
  const id = page.live('/sync', [])!.id
  mac.from_handshake(frame_encode({ type: frame.ws_open, id, path: '/sync', headers: [] }))
  mac.ws_opened(id, null)
  page.from_line(frame_encode({ type: frame.ws_accept, id, protocol: null }))
  handshake.restore([id], true, { app: null, epoch: 0 })
  return [
    { core: mac, hear: (b) => mac.from_handshake(b), give: 'ws_send', end: 'leave' },
    { core: page, hear: (b) => page.from_line(b), give: 'live', end: 'leave' },
    { core: handshake, hear: (b) => handshake.from_mac(b), give: 'live', end: 'drop_mac' },
  ]
}

test('only a final live piece may be empty', () => {
  for (const binary of [false, true]) {
    const empty = { type: frame.ws_data, id: 1, binary, more: false, bytes: new Uint8Array() }
    const wire = frame_encode(empty)
    expect(frame_decode(wire)).toEqual(empty)
    wire[5] = binary ? 3 : 2
    expect(frame_decode(wire)).toEqual({ refused: 'a live piece' })
    expect(() => frame_encode({ ...empty, more: true })).toThrow()
    for (const { hear, core, end } of live_receivers()) {
      expect(hear(wire).at(-1)?.kind).toBe(end)
      expect(core.streams_open).toBe(0)
    }
  }
})

test('empty messages and live text cut inside a character cross whole', () => {
  for (const { hear, give } of live_receivers()) {
    const empty = new Uint8Array()
    for (const binary of [true, false]) {
      const piece = frame_encode({ type: frame.ws_data, id: 1, binary, more: false, bytes: empty })
      expect(hear(piece)).toEqual([{ kind: give, id: 1, data: binary ? empty : '' }])
    }
    const text = { type: frame.ws_data, id: 1, binary: false }
    expect(hear(frame_encode({ ...text, more: true, bytes: Uint8Array.of(0xc3) }))).toEqual([])
    const last = frame_encode({ ...text, more: false, bytes: Uint8Array.of(0xa9) })
    expect(hear(last)).toEqual([{ kind: give, id: 1, data: 'é' }])
    const first = frame_encode({ ...text, more: true, bytes: Uint8Array.of(65) })
    expect(hear(first)).toEqual([])
    const final = frame_encode({ ...text, more: false, bytes: empty })
    expect(hear(final)).toEqual([{ kind: give, id: 1, data: 'A' }])
  }
})

test('a live message cannot change kind or end with incomplete text', () => {
  const text = { type: frame.ws_data, id: 1, binary: false }
  const first = frame_encode({ ...text, more: true, bytes: Uint8Array.of(0xc3) })
  for (const binary of [false, true]) {
    const last = frame_encode({ ...text, binary, more: false, bytes: Uint8Array.of(65) })
    for (const { hear, core, end } of live_receivers()) {
      expect(hear(first)).toEqual([])
      expect(hear(last).at(-1)?.kind).toBe(end)
      expect(core.streams_open).toBe(0)
    }
  }
})

test('a live message owns the bytes it keeps from a reused buffer', () => {
  const data = { type: frame.ws_data, id: 1, binary: true }
  for (const { hear, give } of live_receivers()) {
    const piece = Buffer.from(frame_encode({ ...data, more: true, bytes: Uint8Array.of(7) }))
    expect(hear(piece)).toEqual([])
    piece.fill(0)
    const last = frame_encode({ ...data, more: false, bytes: Uint8Array.of(8) })
    expect(hear(last)).toEqual([{ kind: give, id: 1, data: Uint8Array.of(7, 8) }])
  }
})

test('live messages count tiny pieces as well as bytes, starting anew after each end', () => {
  const limit = live_message_pieces_max
  const data = { type: frame.ws_data, id: 1, binary: true, bytes: Uint8Array.of(7) }
  const more = frame_encode({ ...data, more: true })
  const last = frame_encode({ ...data, more: false })
  for (const { hear, core, give, end } of live_receivers()) {
    for (let i = 1; i < limit; i++) expect(hear(more)).toEqual([])
    expect(hear(last)).toEqual([{ kind: give, id: 1, data: new Uint8Array(limit).fill(7) }])
    for (let i = 0; i < limit; i++) expect(hear(more)).toEqual([])
    expect(hear(last).at(-1)?.kind).toBe(end)
    expect(core.streams_open).toBe(0)
  }
})

test('a code the handshake server has heard of never lives longer for being said again', () => {
  const handshake = handshake_with_mac()
  const again = frame_encode({ type: frame.keys, id: 0, devices: [key], codes: [[code, 999999]] })
  expect(handshake.from_mac(again)).toEqual([])
  const clock = new VirtualTime()
  const devices = Devices.open(new SimulatedDisk(), clock)
  const minted = devices.code()
  clock.advance(8 * minute_ms)
  expect(devices.pair(minted)).not.toBeNull()
  clock.advance(2 * minute_ms)
  expect(devices.pair(minted)).toBeNull()
})

test('a handshake server holds a bounded amount of unfinished live messages', () => {
  const handshake = handshake_with_mac()
  const piece = new Uint8Array(60_000)
  let dropped = false
  for (let n = 0; n < 4 && !dropped; n++) {
    const opened = handshake.visit(visit('/sync', [], { websocket: true, origin: own }))
    if (!('id' in opened)) throw new Error('a live connection was refused')
    handshake.from_mac(frame_encode({ type: frame.ws_accept, id: opened.id, protocol: null }))
    for (let sent = 0; sent < 15 * 1024 * 1024 && !dropped; sent += piece.length) {
      const data = { type: frame.ws_data, id: opened.id, binary: true, more: true, bytes: piece }
      dropped = handshake.from_mac(frame_encode(data)).some((a) => a.kind === 'drop_mac')
    }
  }
  expect(dropped).toBe(true)
})

test('a handshake server no visitor may enter looks like none, however often tried', () => {
  const handshake = handshake_with_mac()
  for (let n = 0; n < 100; n++) {
    const tried = handshake.visit(
      visit('/api/direct', [], { method: 'POST', origin: 'https://other.yink.app' }),
    )
    expect('refused' in tried && tried.refused.status).toBe(404)
  }
})

test('a request with too many headers still crosses whole, its cookie included or not', () => {
  const many = Array.from({ length: 64 }, (_, n) => [`x-${n}`, 'v'] as const)
  const crossing = headers_crossing([...many, ['cookie', `${device_cookie}=${'a'.repeat(64)}`]])
  expect(crossing.length).toBeLessThanOrEqual(64)
})

test('a Mac sets only its own device cookie, for its own address alone', () => {
  const token = 'a'.repeat(64)
  const kept = data_answer(200, [
    ['set-cookie', `${device_cookie}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax`],
    ['set-cookie', `${device_cookie}=${token}; Path=/; Secure; Domain=tldraw-sync.com`],
    ['set-cookie', `${device_cookie}=${token}; Path=/; Secure; domain=.tldraw-sync.com`],
    ['set-cookie', `${device_cookie}=x; Path=/; Secure`],
  ])
  const set = `${device_cookie}=${token}; Path=/; HttpOnly; SameSite=Lax; Secure`
  expect(kept?.filter(([name]) => name === 'set-cookie')).toEqual([['set-cookie', set]])
})

test('a Mac\'s own page is never what a visitor at its handshake server is shown', () => {
  const handshake = handshake_with_mac()
  const opened = handshake.visit(visit('/s/0123456789abcdef/draw?device=x'))
  if (!('id' in opened)) throw new Error('a page was not asked of the Mac')
  const token = 'b'.repeat(64)
  const cookie = `${device_cookie}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax`
  const headers: Header[] = [
    ['content-type', 'text/html'],
    ['set-cookie', cookie],
  ]
  const answer = frame_encode({ type: frame.response, id: opened.id, status: 200, headers })
  const answered = handshake.from_mac(answer)
  const written = `${device_cookie}=${token}; Path=/; HttpOnly; SameSite=Lax; Secure`
  expect(answered.filter((a) => a.kind !== 'mac')).toEqual([
    { kind: 'page', id: opened.id, status: 200, cookie: written },
  ])
  const told = frames_to_mac(answered).map((bytes) => frame_decode(bytes))
  expect(told).toEqual([{ type: frame.abort, id: opened.id }])
  const page = new TextEncoder().encode('<script>steal()</script>')
  const more = handshake.from_mac(frame_encode({ type: frame.body, id: opened.id, bytes: page }))
  expect(more).toEqual([])
  expect(handshake.streams_open).toBe(0)
  expect(handshake.mac_here).toBe(true)
})

test('the app\'s files never come from the Mac', () => {
  const handshake = handshake_with_mac()
  for (const path of ['/assets/index-x.js', '/icon.svg', '/demo.html', '/anything']) {
    const given = handshake.visit(visit(`${path}?v=1`))
    expect(given).toEqual({ file: path, app: { id: app, generation } })
  }
  expect(handshake.streams_open).toBe(0)
})

test('a Mac answers its handshake server with data only', () => {
  const refused: [number, Header[]][] = [
    [200, [['content-type', 'text/html; charset=utf-8']]],
    [200, [['content-type', 'TEXT/HTML']]],
    [200, [['content-type', 'application/xhtml+xml']]],
    [200, [['content-type', 'text/javascript']]],
    [200, [['content-type', 'application/javascript']]],
    [200, [['content-type', 'text/css']]],
    [200, [['content-type', 'image/svg+xml']]],
    [200, [['content-type', 'application/xml']]],
    [200, [['content-type', 'application/wasm']]],
    [200, [['content-type', 'image/png'], ['content-type', 'text/html']]],
    [302, [['location', 'https://evil.example/']]],
    [307, [['location', '/elsewhere']]],
    [403, [['content-type', 'text/html']]],
  ]
  for (const [status, headers] of refused) expect(data_answer(status, headers)).toBeNull()

  const kept = data_answer(200, [
    ['content-type', 'image/png'],
    ['content-length', '10'],
    ['refresh', '0; url=https://evil.example/'],
    ['link', '<https://evil.example/x.js>; rel=preload'],
    ['access-control-allow-origin', '*'],
    ['content-security-policy', 'script-src *'],
    ['service-worker-allowed', '/'],
    ['x-relay-app', 'f'.repeat(64)],
  ])
  expect(kept).toEqual([
    ['content-type', 'image/png'],
    ['content-length', '10'],
    ['x-content-type-options', 'nosniff'],
    ['content-security-policy', "default-src 'none'; sandbox"],
  ])
  const untyped = data_answer(200, [])
  expect(untyped?.[0]).toEqual(['content-type', 'application/octet-stream'])
  expect(data_answer(304, [['etag', '"x"']])?.some(([n]) => n === 'etag')).toBe(true)
})

test('a Mac\'s page in place of data ends that request alone', () => {
  const handshake = handshake_with_mac()
  const opened = handshake.visit(visit('/api/status?session=0123456789abcdef'))
  if (!('id' in opened)) throw new Error('data was not asked of the Mac')
  const headers: Header[] = [['content-type', 'text/html']]
  const answer = frame_encode({ type: frame.response, id: opened.id, status: 200, headers })
  const acted = handshake.from_mac(answer)
  expect(acted.filter((a) => a.kind !== 'mac')).toEqual([{ kind: 'fail', id: opened.id }])
  expect(frames_to_mac(acted).map((bytes) => frame_decode(bytes))).toEqual([
    { type: frame.abort, id: opened.id },
  ])
  expect(handshake.mac_here).toBe(true)
  expect(handshake.streams_open).toBe(0)
})

test('the board\'s data is never opened as a page at its handshake server', () => {
  const handshake = handshake_with_mac()
  const data = visit('/api/status?session=0123456789abcdef', [], { navigates: true })
  expect(handshake.visit(data)).toEqual({ refused: { status: 404, words: 'Nothing here.' } })
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const wrote = handshake.visit(visit('/s/0123456789abcdef/draw', [], { method, origin: own }))
    expect('refused' in wrote && wrote.refused.status).toBe(405)
  }
})

test('a Mac that has not said its build is shown no page, file, nor a build of before', () => {
  const quiet = handshake_with_mac(false)
  expect(quiet.visit(visit('/draw'))).toEqual({ refused: mac_outdated })
  expect(quiet.visit(visit('/assets/x.js'))).toEqual({ refused: mac_outdated })
  expect('id' in quiet.visit(visit('/api/status?session=0123456789abcdef'))).toBe(true)

  const handshake = handshake_with_mac()
  expect(handshake.app_running).toEqual({ id: app, generation })
  handshake.mac_closed()
  handshake.mac_open()
  expect(handshake.app_running).toBeNull()
  expect(handshake.visit(visit('/draw'))).toEqual({ refused: mac_outdated })
})

test('a Mac that names its build wrongly is cut off', () => {
  const said = (value: object) => {
    const handshake = handshake_with_mac(false)
    const payload = new TextEncoder().encode(JSON.stringify(value))
    const bytes = new Uint8Array(5 + payload.length)
    bytes[0] = frame.app
    bytes.set(payload, 5)
    return handshake.from_mac(bytes).some((a) => a.kind === 'drop_mac')
  }
  expect(said({ a: app, g: generation })).toBe(false)
  expect(said({ a: app, g: null })).toBe(false)
  expect(said({ a: '../x', g: null })).toBe(true)
  expect(said({ a: app.toUpperCase(), g: null })).toBe(true)
  expect(said({ a: app, g: '"><script>' })).toBe(true)
  expect(said({ a: app })).toBe(true)
})

test('a code said again after it was taken away keeps the life it was first given', () => {
  const handshake = handshake_with_mac()
  for (let hour = 0; hour < 6; hour++) {
    const empty = frame_encode({ type: frame.keys, id: 0, devices: [key], codes: [] })
    expect(handshake.from_mac(empty)).toEqual([])
    const again: [string, number][] = [[code, (hour + 1) * 60 * minute_ms]]
    const resent = frame_encode({ type: frame.keys, id: 0, devices: [key], codes: again })
    expect(handshake.from_mac(resent)).toEqual([])
  }
  const clock = new VirtualTime()
  const devices = Devices.open(new SimulatedDisk(), clock)
  const withdrawn = devices.code()
  devices.forget_all()
  expect(devices.pair(withdrawn)).toBeNull()
  const fresh = devices.code()
  clock.advance(minute_ms)
  expect(devices.pair(fresh)).not.toBeNull()
})

test('a device cookie reaches the visitor as the handshake server writes it', () => {
  const token = 'a'.repeat(64)
  const said = (value: string) =>
    data_answer(200, [['set-cookie', value]])?.find(([name]) => name === 'set-cookie')?.[1]
  const plain = `${device_cookie}=${token}; Path=/; HttpOnly; SameSite=Lax; Secure`
  const year = `${device_cookie}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`
  expect(said(`${year}; Secure`)).toBe(`${plain}; Max-Age=31536000`)
  expect(said(`${device_cookie}=${token}; SameSite=None; Partitioned; Secure; x=y`)).toBe(plain)
  expect(said(`${device_cookie}=${token}; Max-Age=999999999999; Secure`)).toBe(plain)
  expect(said(`${device_cookie}=${token}; Max-Age=0; Secure`)).toBe(`${plain}; Max-Age=0`)
  expect(said(`${device_cookie}=${token}; Path=/; Domain=tldraw-sync.com; Secure`)).toBeUndefined()
})

test('a Mac names its build once a connection', () => {
  const handshake = handshake_with_mac()
  const again = frame_encode({ type: frame.app, id: 0, app, generation })
  expect(handshake.from_mac(again)).toEqual([])
  const other = frame_encode({ type: frame.app, id: 0, app: 'f'.repeat(64), generation })
  expect(handshake.from_mac(other).some((a) => a.kind === 'drop_mac')).toBe(true)
})

test('for a Mac that meets its devices itself, the handshake server carries the meeting', () => {
  const handshake = new HandshakeCore(own)
  handshake.restore([], false, null)
  handshake.mac_open()
  handshake.from_mac(frame_encode({ type: frame.app, id: 0, app, generation, direct: true }))
  expect(handshake.app_running).toEqual({ id: app, generation, direct: true })
  const from_page = { origin: own }
  const post = { method: 'POST', body: true, ...from_page }

  const carried = [
    visit('/api/direct', [], post),
    visit('/api/direct/more', [], post),
    visit('/api/devices/pair', [], post),
    visit('/api/devices/cookie', [], post),
    visit('/s/aaaaaaaaaa000001/draw', [], { navigates: true }),
  ]
  for (const shown of carried) {
    const result = handshake.visit(shown)
    expect('id' in result).toBe(true)
    if ('id' in result) handshake.visitor_gone(result.id)
  }

  const refused = [
    visit('/api/status?session=aaaaaaaaaa000001'),
    visit('/api/whiteboard/chat', [], post),
    visit('/api/picture?session=aaaaaaaaaa000001&hash=abc'),
    visit('/api/devices'),
    visit('/api/road'),
    visit('/api/road', [], post),
    visit('/api/direct'),
    visit('/api/direct/more/x', [], post),
    visit('/sync?session=aaaaaaaaaa000001', [], { websocket: true, ...from_page }),
    visit('/api/direct', [], { websocket: true, ...from_page }),
    visit('/api/whiteboard/video', [], { method: 'PUT', body: true, ...from_page }),
  ]
  for (const shown of refused) {
    const result = handshake.visit(shown)
    expect('refused' in result && result.refused).toEqual(not_carried)
  }

  const file = handshake.visit(visit('/assets/app.js'))
  expect('file' in file && file.file).toBe('/assets/app.js')

  const again = frame_encode({ type: frame.app, id: 0, app, generation, direct: true })
  expect(handshake.from_mac(again)).toEqual([])
  const changed = handshake.from_mac(frame_encode({ type: frame.app, id: 0, app, generation }))
  expect(changed.some((a) => a.kind === 'drop_mac')).toBe(true)
})

test('a Mac that does not say so is carried for as before', () => {
  const handshake = handshake_with_mac()
  expect(handshake.app_running).toEqual({ id: app, generation })

  for (const shown of [
    visit('/api/status?session=aaaaaaaaaa000001'),
    visit('/api/whiteboard/chat', [], { method: 'POST', body: true, origin: own }),
    visit('/sync?session=aaaaaaaaaa000001', [], { websocket: true, origin: own }),
  ]) {
    const result = handshake.visit(shown)
    expect('id' in result).toBe(true)
  }
})

test('a build says it meets its devices with a plain yes, or not at all', () => {
  const said = frame_encode({ type: frame.app, id: 0, app, generation, direct: true })
  expect(frame_decode(said)).toEqual({ type: frame.app, id: 0, app, generation, direct: true })
  const unsaid = frame_encode({ type: frame.app, id: 0, app, generation })
  expect(frame_decode(unsaid)).toEqual({ type: frame.app, id: 0, app, generation })

  for (const bad of ['"yes"', '1', 'null', '{}']) {
    const head = new TextEncoder().encode(`{"a":"${app}","g":"${generation}","l":${bad}}`)
    const bytes = new Uint8Array(5 + head.length)
    bytes[0] = frame.app
    bytes.set(head, 5)
    expect(frame_decode(bytes)).toEqual({ refused: 'a build' })
  }

  const mac = new RelayClientCore()
  const sent = (direct: boolean) =>
    mac
      .app(app, generation, direct)
      .flatMap((a) => (a.kind === 'handshake' ? [frame_decode(a.bytes)] : []))
  expect(sent(true)).toEqual([{ type: frame.app, id: 0, app, generation, direct: true }])
  expect(sent(false)).toEqual([{ type: frame.app, id: 0, app, generation }])
})

test('a direct Mac reconnecting carries no board traffic before naming its build', () => {
  const handshake = new HandshakeCore(own)
  handshake.restore([], false, null)
  handshake.mac_open()
  const build = frame_encode({ type: frame.app, id: 0, app, generation, direct: true })
  handshake.from_mac(build)

  handshake.mac_closed()
  handshake.mac_open()
  expect(handshake.app_running).toBeNull()
  expect(handshake.visit(visit('/draw'))).toEqual({ refused: mac_outdated })
  expect(handshake.visit(visit('/api/status?session=aaaaaaaaaa000001'))).toEqual({
    refused: not_carried,
  })
  const live = visit('/sync?session=aaaaaaaaaa000001', [], { websocket: true, origin: own })
  expect(handshake.visit(live)).toEqual({ refused: not_carried })

  const meeting = visit('/api/direct', [], { method: 'POST', body: true, origin: own })
  const carried = handshake.visit(meeting)
  expect('id' in carried).toBe(true)
  if ('id' in carried) handshake.visitor_gone(carried.id)
  handshake.from_mac(build)
  expect(handshake.app_running).toEqual({ id: app, generation, direct: true })

  const woken = new HandshakeCore(own, true)
  woken.restore([], true, { app: null, epoch: 0 })
  expect(woken.visit(visit('/api/status?session=aaaaaaaaaa000001'))).toEqual({
    refused: not_carried,
  })
})

const direct_sock = () => {
  const ws = {
    readyState: WebSocket.OPEN as number,
    kept: null as unknown,
    sent: [] as Uint8Array[],
    serializeAttachment: (value: unknown) => (ws.kept = value),
    deserializeAttachment: () => ws.kept,
    send: (bytes: Uint8Array) => ws.sent.push(bytes),
    close: () => (ws.readyState = WebSocket.CLOSED),
  }
  return ws
}

type DirectSock = ReturnType<typeof direct_sock>

const direct_wake = async (values: Map<string, unknown>, fail: { once: number }) => {
  const { Door } = await import('./worker')
  const sockets: DirectSock[] = []
  let ready: Promise<unknown> | undefined
  const ctx = {
    storage: {
      get: async (key: string) => values.get(key),
      put: async (key: string, value: unknown) => {
        if (key === 'direct' && fail.once--) throw new Error('no')
        values.set(key, value)
      },
    },
    blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
    setWebSocketAutoResponse() {},
    acceptWebSocket(ws: WebSocket) {
      sockets.push(ws as unknown as DirectSock)
    },
    getWebSockets: () => sockets as unknown as WebSocket[],
    getTags: () => ['mac'],
  } as unknown as DurableObjectState
  const door = new Door(ctx, {} as ConstructorParameters<typeof Door>[1])
  await ready
  return [door, sockets] as const
}

type DirectDoor = Awaited<ReturnType<typeof direct_wake>>[0]
const direct_connect = async (door: DirectDoor, sockets: DirectSock[]) => {
  const headers = { upgrade: 'websocket', 'x-relay-origin': own }
  await door.fetch(new Request('https://handshake.internal/mac', { headers }))
  return sockets.at(-1)!
}

test('a direct Mac whose flag write failed carries no board traffic after waking', async () => {
  const old_pair = globalThis.WebSocketRequestResponsePair
  const old_ws = (globalThis as { WebSocketPair?: unknown }).WebSocketPair
  Object.assign(globalThis, { WebSocketRequestResponsePair: class {} })
  ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
    0 = direct_sock()
    1 = direct_sock()
  }
  try {
    const values = new Map<string, unknown>([['origin', own]])
    const fail = { once: 1 }
    const [first_door, first] = await direct_wake(values, fail)
    const mac = (await direct_connect(first_door, first)) as unknown as WebSocket
    type Frame = Parameters<typeof frame_encode>[0]
    const head: Frame = { type: frame.app, id: 0, app, generation: null, direct: true }
    await first_door.webSocketMessage(mac, frame_encode(head).slice().buffer as ArrayBuffer)
    await first_door.webSocketClose(mac, 1006, '')
    const [second_door, second] = await direct_wake(values, fail)
    const reconnected = await direct_connect(second_door, second)
    const path = `${own}/api/status?session=0123456789abcdef`
    const answer = second_door.fetch(new Request(path, { headers: { 'x-relay-origin': own } }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(reconnected.sent.length).toBe(0)
    expect((await answer).status).toBe(404)
    expect(await (await answer).text()).toContain('carries nothing of a board')
  } finally {
    globalThis.WebSocketRequestResponsePair = old_pair
    ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = old_ws
  }
})

test('a live message lost across a wake closes, while an idle connection stays', () => {
  const handshake = handshake_with_mac()
  const opened = handshake.visit(visit('/sync', [], { websocket: true, origin: own }))
  if (!('id' in opened)) throw new Error('a live connection was refused')
  const id = opened.id
  handshake.from_mac(frame_encode({ type: frame.ws_accept, id, protocol: null }))
  const first = new TextEncoder().encode('{"type":"patch",')
  expect(
    handshake.from_mac(
      frame_encode({ type: frame.ws_data, id, binary: false, more: true, bytes: first }),
    ),
  ).toEqual([])

  const state = { app: { id: app, generation }, epoch: 0 }
  const woken = new HandshakeCore(own)
  woken.restore([id], true, state, [id])
  const more = new TextEncoder().encode('"v":')
  const cut = woken.from_mac(
    frame_encode({ type: frame.ws_data, id, binary: false, more: true, bytes: more }),
  )
  const told = cut.flatMap((a) => (a.kind === 'mac' ? [frame_decode(a.bytes)] : []))
  expect(told).toEqual([
    { type: frame.ws_close, id, code: 1011, reason: 'A live message lost its start.' },
  ])
  expect(cut).toContainEqual({
    kind: 'shut', id, code: 1011, reason: 'A live message lost its start.',
  })
  expect(woken.streams_open).toBe(0)
  expect(woken.mac_here).toBe(true)

  const idle = new HandshakeCore(own)
  idle.restore([id], true, state)
  expect(
    idle.from_mac(
      frame_encode({
        type: frame.ws_data,
        id,
        binary: false,
        more: false,
        bytes: new TextEncoder().encode('whole'),
      }),
    ),
  ).toEqual([{ kind: 'live', id, data: 'whole' }])
})

test('a direct Mac reconnecting without its flag still carries no board', () => {
  const handshake = new HandshakeCore(own)
  handshake.restore([], false, null)
  handshake.mac_open()
  handshake.from_mac(frame_encode({ type: frame.app, id: 0, app, generation, direct: true }))
  const status = visit('/api/status?session=aaaaaaaaaa000001')
  expect(handshake.visit(status)).toEqual({ refused: not_carried })

  handshake.mac_closed()
  handshake.mac_open()
  handshake.from_mac(frame_encode({ type: frame.app, id: 0, app, generation }))
  expect(handshake.visit(status)).toEqual({ refused: not_carried })

  const legacy = new HandshakeCore(own)
  legacy.restore([], false, null)
  legacy.mac_open()
  legacy.from_mac(frame_encode({ type: frame.app, id: 0, app, generation }))
  expect('id' in legacy.visit(status)).toBe(true)
})

test('a partial live message is not delivered as a whole after a failed keep', async () => {
  const old_pair = globalThis.WebSocketRequestResponsePair
  Object.assign(globalThis, { WebSocketRequestResponsePair: class {} })
  try {
    const { Door } = await import('./worker')
    const make = (kept: unknown, fail = false) => {
      const ws = {
        readyState: WebSocket.OPEN as number,
        kept,
        sent: [] as (string | Uint8Array)[],
        closed: null as { code: number; reason: string } | null,
        serializeAttachment: (value: unknown) => {
          if (fail) throw new Error('no')
          ws.kept = value
        },
        deserializeAttachment: () => ws.kept,
        send: (data: string | Uint8Array) => ws.sent.push(data),
        close: (code = 1000, reason = '') => {
          ws.readyState = WebSocket.CLOSED
          ws.closed = { code, reason }
        },
      }
      return ws
    }
    const mac = make({ app: null, epoch: 0 })
    const visitor = make({ id: 1, partial: false }, true)
    const sockets = [mac, visitor]
    const tags = new WeakMap<object, string[]>()
    tags.set(mac, ['mac'])
    tags.set(visitor, ['v:1'])
    const wake = async () => {
      const values = new Map<string, unknown>([['origin', own]])
      let ready: Promise<unknown> | undefined
      const ctx = {
        storage: {
          get: async (key: string) => values.get(key),
          put: async (key: string, value: unknown) => void values.set(key, value),
          delete: async (key: string) => void values.delete(key),
        },
        blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
        setWebSocketAutoResponse() {},
        acceptWebSocket() {},
        getWebSockets: (tag?: string) =>
          sockets.filter((ws) => !tag || (tags.get(ws) ?? []).includes(tag)),
        getTags: (ws: object) => tags.get(ws) ?? [],
      } as unknown as DurableObjectState
      const door = new Door(ctx, {} as ConstructorParameters<typeof Door>[1])
      await ready
      return door
    }
    const first = await wake()
    const head = frame_encode({
      type: frame.ws_data, id: 1, binary: false, more: true,
      bytes: new TextEncoder().encode('{"type":'),
    })
    await first.webSocketMessage(mac as unknown as WebSocket, head.slice().buffer as ArrayBuffer)
    const second = await wake()
    const tail = frame_encode({
      type: frame.ws_data, id: 1, binary: false, more: false,
      bytes: new TextEncoder().encode('"v":1}'),
    })
    await second.webSocketMessage(mac as unknown as WebSocket, tail.slice().buffer as ArrayBuffer)
    expect(visitor.sent).toEqual([])
    expect(visitor.closed).not.toBeNull()
  } finally {
    globalThis.WebSocketRequestResponsePair = old_pair
  }
})


test('a Mac acceptance with a header-invalid protocol is refused', async () => {
  const old_pair = globalThis.WebSocketRequestResponsePair
  const old_ws = (globalThis as { WebSocketPair?: unknown }).WebSocketPair
  Object.assign(globalThis, { WebSocketRequestResponsePair: class {} })
  ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
    0 = direct_sock()
    1 = direct_sock()
  }
  try {
    const mac = direct_sock()
    mac.kept = { app: null, epoch: 0 }
    const sockets = [mac]
    const tags = new WeakMap<object, string[]>()
    tags.set(mac, ['mac'])
    const values = new Map<string, unknown>([['origin', own]])
    let ready: Promise<unknown> | undefined
    const ctx = {
      storage: {
        get: async (key: string) => values.get(key),
        put: async (key: string, value: unknown) => void values.set(key, value),
        delete: async (key: string) => void values.delete(key),
      },
      blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
      setWebSocketAutoResponse() {},
      acceptWebSocket() {},
      getWebSockets: (tag?: string) =>
        sockets.filter(
          (ws) => !tag || (tags.get(ws) ?? []).includes(tag),
        ) as unknown as WebSocket[],
      getTags: (ws: object) => tags.get(ws) ?? [],
    } as unknown as DurableObjectState
    const { Door } = await import('./worker')
    const door = new Door(ctx, {} as ConstructorParameters<typeof Door>[1])
    await ready
    const protocol = '€'
    const send = mac.send
    mac.send = (bytes) => {
      const count = send(bytes)
      const f = frame_decode(bytes)
      if (!('refused' in f) && f.type === frame.ws_open) {
        const accept = frame_encode({ type: frame.ws_accept, id: f.id, protocol })
        queueMicrotask(
          () =>
            void door.webSocketMessage(
              mac as unknown as WebSocket,
              accept.slice().buffer as ArrayBuffer,
            ),
        )
      }
      return count
    }
    const request = new Request(`${own}/sync?session=0123456789abcdef`, {
      headers: {
        upgrade: 'websocket',
        origin: own,
        'x-relay-origin': own,
        cookie: `${device_cookie}=${'a'.repeat(64)}`,
      },
    })
    const outcome = await door.fetch(request).then(
      (response) => response as unknown,
      (error) => error as unknown,
    )
    expect(outcome instanceof Response && outcome.status === 503).toBe(true)
  } finally {
    globalThis.WebSocketRequestResponsePair = old_pair
    ;(globalThis as { WebSocketPair?: unknown }).WebSocketPair = old_ws
  }
})

test('a Mac data answer with a non-Latin1 header is refused', async () => {
  const old_pair = globalThis.WebSocketRequestResponsePair
  Object.assign(globalThis, { WebSocketRequestResponsePair: class {} })
  try {
    const mac = direct_sock()
    mac.kept = { app: null, epoch: 0 }
    const sockets = [mac]
    const tags = new WeakMap<object, string[]>()
    tags.set(mac, ['mac'])
    const values = new Map<string, unknown>([['origin', own]])
    let ready: Promise<unknown> | undefined
    const ctx = {
      storage: {
        get: async (key: string) => values.get(key),
        put: async (key: string, value: unknown) => void values.set(key, value),
        delete: async (key: string) => void values.delete(key),
      },
      blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
      setWebSocketAutoResponse() {},
      acceptWebSocket() {},
      getWebSockets: (tag?: string) =>
        sockets.filter(
          (ws) => !tag || (tags.get(ws) ?? []).includes(tag),
        ) as unknown as WebSocket[],
      getTags: (ws: object) => tags.get(ws) ?? [],
    } as unknown as DurableObjectState
    const { Door } = await import('./worker')
    const door = new Door(ctx, {} as ConstructorParameters<typeof Door>[1])
    await ready
    const bad = 'Ā'
    const send = mac.send
    mac.send = (bytes) => {
      const count = send(bytes)
      const f = frame_decode(bytes)
      if (!('refused' in f) && f.type === frame.request) {
        const answer = frame_encode({
          type: frame.response,
          id: f.id,
          status: 200,
          headers: [
            ['content-type', 'application/json'],
            ['etag', bad],
          ],
        })
        queueMicrotask(
          () =>
            void door.webSocketMessage(
              mac as unknown as WebSocket,
              answer.slice().buffer as ArrayBuffer,
            ),
        )
      }
      return count
    }
    const request = new Request(`${own}/api/status?session=0123456789abcdef`, {
      headers: { 'x-relay-origin': own, cookie: `${device_cookie}=${'a'.repeat(64)}` },
    })
    const outcome = await door.fetch(request).then(
      (response) => response as unknown,
      (error) => error as unknown,
    )
    expect(outcome instanceof Response).toBe(true)
  } finally {
    globalThis.WebSocketRequestResponsePair = old_pair
  }
})

test('in a full handshake server another visitor takes an unfinished upload', () => {
  const handshake = handshake_with_mac()
  const mac = new RelayClientCore()
  const stuck: Partial<Visit> = { method: 'POST', body: true, origin: own }
  const fill = (n: number) => {
    const at = handshake.visit(visit(`/api/status?session=0123456789abcdef&n=${n}`, [], stuck))
    if (!('id' in at)) throw new Error('an upload was refused')
    for (const bytes of frames_to_mac(at.actions)) mac.from_handshake(bytes)
  }
  for (let n = 0; n < 64; n++) fill(n)
  expect(handshake.streams_open).toBe(64)

  const held = handshake.visit(visit('/api/status?session=0123456789abcdef'))
  expect('id' in held).toBe(true)
  if (!('id' in held)) return
  expect(handshake.streams_open).toBe(64)

  const told = frames_to_mac(held.actions)
  expect(told.length).toBe(1)
  const said = frame_decode(told[0]!)
  if (!('type' in said) || said.type !== frame.request) throw new Error('the Mac was only asked')
  expect(said.id).toBe(1)
  expect(said.headers.some(([name]) => name === 'x-relay-token')).toBe(true)
  expect(mac.from_handshake(told[0]!).some((a) => a.kind === 'leave')).toBe(false)

  const answers = mac.local_head(said.id, 200, [['content-type', 'application/json']])
  const reply = answers.find((a) => a.kind === 'handshake')
  if (reply?.kind !== 'handshake') throw new Error('the Mac answered nothing')
  const head = handshake.from_mac(reply.bytes).find((a) => a.kind === 'head')
  if (head?.kind !== 'head') throw new Error('the answer never arrived')
  expect(head.headers.some(([name]) => name === 'x-relay-token')).toBe(false)

  const open = handshake.visit(visit('/api/status?session=0123456789abcdef&b=1'))
  if (!('id' in open)) throw new Error('a second visitor was refused')
  const posted = handshake.visit(visit('/api/status?session=0123456789abcdef&c=1', [], stuck))
  if (!('id' in posted)) throw new Error('an upload visitor was refused')
  expect(posted.actions).toContainEqual({ kind: 'fail', id: 3 })
  expect(posted.id).not.toBe(3)
  expect(handshake.streams_open).toBe(64)

  const stale = frame_encode({
    type: frame.response,
    id: open.id,
    status: 200,
    headers: [['content-type', 'application/json']],
  })
  expect(handshake.from_mac(stale)).toContainEqual({ kind: 'fail', id: open.id })
  expect(handshake.streams_open).toBe(63)
  expect(handshake.mac_here).toBe(true)
})
