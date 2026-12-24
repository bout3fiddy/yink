// A device's own line to its computer, as its page would make it and as an attacker would try
// it: a real listener for the handshake server's side, a real meeting asked through it, and a real
// channel between two peers on this machine, with the page's end of the line
// (client/direct_line.ts) on one side and the computer's on the other. A paired device must get,
// over its line, what it gets through the handshake server, and nothing more; nobody else may be
// met; and a line must end with its device.

import dgram from 'node:dgram'
import fs from 'node:fs'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createTLSchema } from '@tldraw/tlschema'
import { RTCPeerConnection, type RTCDataChannel } from 'werift'
import { PageLine } from '../client/direct_line'
import { line_ping, line_pong, parts_cut, whole_bytes_max } from '../shared/line_parts'
import { frame, frame_encode } from '../shared/relay_frames'
import { time_real } from '../shared/time'
import { png_noise } from '../simulation/png_noise'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { Devices } from './devices'
import {
  DirectPeers,
  type Met,
  type Place,
  type Rtc,
  type Ways,
  place_read,
  candidates_max,
  peers_max,
  peers_per_device_max,
  place_allowed,
} from './direct'
import { DirectLine, line_head } from './direct_line'
import { device_sockets_close, server_start } from './http'
import { agents_serve } from './http_agents'
import { direct_peers, direct_peers_forget, direct_route } from './http_direct'
import { pairing_create } from './pairing'

const handshake = 'https://a2b3c4d5e6f7g8h9j2k3m4n5p6.tldraw-sync.com'
const entry_page = new Uint8Array(fs.readFileSync(`${import.meta.dir}/../../index.html`))
const machine_key = '01'.repeat(32)
let devices = Devices.open(new SimulatedDisk())
const closing: (() => void)[] = []

beforeEach(() => {
  devices = Devices.open(new SimulatedDisk())
  // The agents a board offers are one module's state: this file's boards offer none, and
  // leave none for another file's.
  agents_serve(devices, undefined, () => [])
  direct_peers_forget()
  // No one else's server is asked where this machine is: the two ends are on it.
  direct_peers({ stun: [] })
})

afterEach(() => {
  for (const close of closing.splice(0)) close()
  direct_peers_forget()
})

async function computer() {
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const linked = registry.link('test-owner')

  if (linked.kind !== 'created') throw new Error('Could not create the disposable board.')

  const shared = {
    registry,
    hostname: '127.0.0.1',
    tailnet_address: async () => null,
    port: 0,
    pairing: pairing_create('mac.local', 50041),
    machine_key,
    canvas_license: 'tldraw-2026-test/WyJrZXkiXQ.c2ln',
    handshake_origin: () => handshake,
    static_files: new Map([['/index.html', { bytes: entry_page, type: 'text/html' }]]),
    on_fatal: (error: Error) => {
      throw error
    },
  }
  const by_handshake = await server_start({ ...shared, relay_origin: handshake })
  const plainly = await server_start(shared)
  const call =
    (at: string) =>
    (route: string, init: RequestInit = {}) =>
      fetch(`${at}${route}`, init)
  closing.push(() => {
    by_handshake.stop(true)
    plainly.stop(true)
    registry.destroy()
  })
  return {
    id: linked.session.id,
    generation: registry.generation,
    handshake: call(`http://127.0.0.1:${by_handshake.port}`),
    plain: call(`http://127.0.0.1:${plainly.port}`),
  }
}

type Board = Awaited<ReturnType<typeof computer>>

function paired(): string {
  const token = devices.pair(devices.code())
  if (token === null) throw new Error('Could not pair.')
  return token
}

const asking = (token: string | null, origin: string | null = handshake) => ({
  'content-type': 'application/json',
  ...(token === null ? {} : { cookie: `__Host-tldraw-sync-device=${token}` }),
  ...(origin === null ? {} : { origin }),
})

const meeting = (board: Board, headers: Record<string, string>, body: unknown) =>
  board.handshake('/api/direct', { method: 'POST', headers, body: JSON.stringify(body) })

// A page's side of a meeting: an offer, with a channel named as the board's is.
async function offering(label = 'board') {
  const peer = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false })
  closing.push(() => void peer.close())
  const channel = peer.createDataChannel(label)
  await peer.setLocalDescription(await peer.createOffer())
  return { peer, channel, offer: { type: 'offer', sdp: peer.localDescription!.sdp } }
}

function opened(channel: RTCDataChannel): Promise<boolean> {
  return new Promise((resolve) => {
    if (channel.readyState === 'open') return resolve(true)
    const timer = setTimeout(() => resolve(false), 5000)
    channel.stateChanged.subscribe((state) => {
      if (state !== 'open' && state !== 'closed') return
      clearTimeout(timer)
      resolve(state === 'open')
    })
  })
}

// A paired device's page with its line open, as the browser's own makes one.
// With `second`, the line has its second channel, as the browser's own opens one where the
// computer says it takes it: `crossed` counts what went by each, either way.
async function lined(board: Board, token: string, second = false) {
  const { peer, channel, offer } = await offering()
  const answer = await meeting(board, asking(token), { offer })
  expect(answer.status).toBe(200)
  expect(answer.headers.get('cache-control')).toBe('no-store')
  const met = (await answer.json()) as Met
  expect(met.live).toBe(true)
  await peer.setRemoteDescription(met.answer)
  expect(await opened(channel)).toBe(true)
  const live = second ? peer.createDataChannel('live') : null
  if (live !== null) expect(await opened(live)).toBe(true)

  const dropped: string[] = []
  const crossed = { board: { sent: 0, heard: 0 }, live: { sent: 0, heard: 0 } }
  const line = new PageLine({
    send: (part, lane) => {
      const by = lane === 'live' ? live : channel
      if (part.length > 1) crossed[lane].sent += 1
      if (by?.readyState === 'open') by.send(Buffer.from(part))
    },
    live: () => live?.readyState === 'open',
    drop: (reason) => dropped.push(reason),
    now_ms: () => Date.now(),
  })
  const hear = (by: RTCDataChannel, lane: 'board' | 'live') =>
    by.onMessage.subscribe((data) => {
      if ((data as Buffer).length > 1) crossed[lane].heard += 1
      line.heard(new Uint8Array(data as Buffer), lane)
    })
  hear(channel, 'board')
  if (live !== null) hear(live, 'live')
  channel.stateChanged.subscribe((state) => {
    if (state === 'closed') line.end()
  })
  live?.stateChanged.subscribe((state) => {
    if (state === 'closed' && line.live_streams > 0) line.end('its second channel closed')
  })
  closing.push(() => line.end())
  const ask = (route: string, init: RequestInit = {}) =>
    line.fetch(new Request(`${handshake}${route}`, init))
  return { line, ask, channel, live, peer, id: met.id, dropped, crossed }
}

async function until(what: () => boolean, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms
  while (!what() && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
  return what()
}

async function refused(response: Response, status: number, code: string) {
  expect(response.status).toBe(status)
  expect(JSON.parse(await response.text()).code).toBe(code)
}

test('a paired device is met, and its line answers as the handshake server does', async () => {
  const board = await computer()
  const token = paired()
  const { ask, line } = await lined(board, token)
  const status = `/api/status?session=${board.id}`

  const through = await board.handshake(status, { headers: asking(token) })
  const direct = await ask(status)
  expect(direct.status).toBe(200)
  expect(direct.headers.get('content-type')).toBe(through.headers.get('content-type'))
  expect(await direct.json()).toEqual(await through.json())

  // A write goes in as the handshake server's page's own: not turned away at the gate.
  const written = await ask(`/api/whiteboard/event/v2?session=${board.id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  expect(written.status).not.toBe(403)
  expect(written.status).toBe(
    (
      await board.handshake(`/api/whiteboard/event/v2?session=${board.id}`, {
        method: 'POST',
        headers: asking(token),
        body: '{}',
      })
    ).status,
  )

  // What the board refuses through the handshake server it refuses here, in the same words.
  const unknown = await ask('/api/status?session=ffffffffffffffff')
  const unknown_handshake = await board.handshake('/api/status?session=ffffffffffffffff', {
    headers: asking(token),
  })
  expect(unknown.status).toBe(unknown_handshake.status)
  expect(await unknown.text()).toBe(await unknown_handshake.text())
  expect(line.streams_open).toBe(0)
  expect(direct_peers().lines()).toBe(1)
})

test('a live connection opens on the line and hears the board', async () => {
  const board = await computer()
  const { line } = await lined(board, paired())
  const generation = board.generation === null ? '' : `&generation=${board.generation}`
  const sync = `/sync?session=${board.id}&role=draw&sessionId=abc${generation}`
  const socket = line.socket(`${handshake}${sync}`)
  const heard: unknown[] = []
  const closed: number[] = []
  socket.onmessage = (event) => heard.push((event as MessageEvent).data)
  socket.onclose = (event) => closed.push((event as CloseEvent).code)

  expect(await until(() => socket.readyState === socket.OPEN)).toBe(true)
  // The board answers a client's opening with the whole board: far more than one part.
  socket.send(
    JSON.stringify({
      type: 'connect',
      connectRequestId: 'line',
      lastServerClock: 0,
      protocolVersion: 8,
      schema: createTLSchema().serialize(),
    }),
  )
  expect(await until(() => heard.length > 0)).toBe(true)
  expect(typeof heard[0]).toBe('string')
  const first = JSON.parse(heard[0] as string)
  expect(first).toMatchObject({ type: 'connect', connectRequestId: 'line' })
  expect(closed).toEqual([])

  socket.close(1000, 'done')
  expect(await until(() => closed.length === 1)).toBe(true)
  expect(socket.readyState).toBe(socket.CLOSED)
  expect(await until(() => line.streams_open === 0)).toBe(true)
})

// A board's live connection, opened on a line and answered: what the board first says is long.
async function synced(board: Board, line: PageLine) {
  const generation = board.generation === null ? '' : `&generation=${board.generation}`
  const sync = `/sync?session=${board.id}&role=draw&sessionId=abc${generation}`
  const socket = line.socket(`${handshake}${sync}`)
  const heard: unknown[] = []
  socket.onmessage = (event) => heard.push((event as MessageEvent).data)
  expect(await until(() => socket.readyState === socket.OPEN)).toBe(true)
  socket.send(
    JSON.stringify({
      type: 'connect',
      connectRequestId: 'line',
      lastServerClock: 0,
      protocolVersion: 8,
      schema: createTLSchema().serialize(),
    }),
  )
  expect(await until(() => heard.length > 0)).toBe(true)
  expect(JSON.parse(heard[0] as string)).toMatchObject({ type: 'connect' })
  return socket
}

test('a live connection crosses by the second channel; requests by the first', async () => {
  const board = await computer()
  const { line, ask, crossed } = await lined(board, paired(), true)
  const status = `/api/status?session=${board.id}`

  // Read to its end, so nothing of it is still crossing when the count is taken.
  expect((await (await ask(status)).text()).length).toBeGreaterThan(0)
  expect(await until(() => line.streams_open === 0)).toBe(true)
  expect(crossed.live).toEqual({ sent: 0, heard: 0 })
  const before = { ...crossed.board }
  expect(before.sent).toBeGreaterThan(0)
  expect(before.heard).toBeGreaterThan(0)

  const socket = await synced(board, line)
  expect(line.live_streams).toBe(1)
  // Its opening, its first words and the board's long answer: none of it by the first channel.
  expect(crossed.live.sent).toBeGreaterThanOrEqual(2)
  expect(crossed.live.heard).toBeGreaterThanOrEqual(2)
  expect(crossed.board).toEqual(before)

  // A request made while the connection is open keeps to the first channel, and is answered.
  expect((await ask(status)).status).toBe(200)
  expect(crossed.board.sent).toBeGreaterThan(before.sent)

  const closed: number[] = []
  socket.onclose = (event) => closed.push((event as CloseEvent).code)
  socket.close(1000, 'done')
  expect(await until(() => closed.length === 1)).toBe(true)
  expect(await until(() => line.streams_open === 0)).toBe(true)
  expect(line.live_streams).toBe(0)
  expect(line.ended).toBe(false)
})

test('a second channel closing ends the line only while it carries a connection', async () => {
  const board = await computer()
  const token = paired()
  const status = `/api/status?session=${board.id}`

  // Carrying nothing, it goes alone: the line and what it opens next go by the first.
  const idle = await lined(board, token, true)
  idle.live!.close()
  expect(await until(() => idle.live!.readyState === 'closed')).toBe(true)
  expect((await idle.ask(status)).status).toBe(200)
  const socket = await synced(board, idle.line)
  expect(idle.line.live_streams).toBe(0)
  expect(idle.crossed.live).toEqual({ sent: 0, heard: 0 })
  socket.close(1000, 'done')
  expect(idle.line.ended).toBe(false)

  // Carrying a connection, it ends the line at both ends: no stroke is left half-carried.
  const busy = await lined(board, token, true)
  const held = await synced(board, busy.line)
  const closed: number[] = []
  held.onclose = (event) => closed.push((event as CloseEvent).code)
  const lines = direct_peers().lines()
  busy.live!.close()
  expect(await until(() => busy.line.ended)).toBe(true)
  expect(closed).toEqual([1006])
  expect(await until(() => direct_peers().lines() === lines - 1)).toBe(true)
})

test('a line has one second channel, by its name', async () => {
  const board = await computer()
  const { line, ask, peer, live } = await lined(board, paired(), true)
  const status = `/api/status?session=${board.id}`

  // One more of the same name, and one of another, are closed: neither is heard.
  for (const label of ['live', 'other']) {
    const extra = peer.createDataChannel(label)
    expect(await opened(extra)).toBe(true)
    expect(await until(() => extra.readyState === 'closed')).toBe(true)
  }
  expect(live!.readyState).toBe('open')
  expect((await ask(status)).status).toBe(200)
  expect(line.ended).toBe(false)

}, 20_000)

// Left open by a review: the two channels are not in step, so the second's opening, and what
// it first brings, may reach the computer before the first's has made the line.
test('a second channel that is here before the first is kept for the line', async () => {
  const board = await computer()
  const page = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false })
  closing.push(() => void page.close())
  // Made in this order, their openings arrive in it.
  const live = page.createDataChannel('live')
  const channel = page.createDataChannel('board')
  await page.setLocalDescription(await page.createOffer())
  const offer = { type: 'offer', sdp: page.localDescription!.sdp }
  const answer = await meeting(board, asking(paired()), { offer })
  await page.setRemoteDescription(((await answer.json()) as Met).answer)
  expect(await opened(live)).toBe(true)
  expect(await opened(channel)).toBe(true)

  const line = new PageLine({
    send: (part, lane) => (lane === 'live' ? live : channel).send(Buffer.from(part)),
    live: () => true,
    drop: () => undefined,
    now_ms: () => Date.now(),
  })
  closing.push(() => line.end())
  live.onMessage.subscribe((data) => line.heard(new Uint8Array(data as Buffer), 'live'))
  channel.onMessage.subscribe((data) => line.heard(new Uint8Array(data as Buffer), 'board'))

  const socket = await synced(board, line)
  expect(line.live_streams).toBe(1)
  expect(live.readyState).toBe('open')
  socket.close(1000, 'done')
})

test('a second channel says little before there is a line, or the meeting ends', async () => {
  const board = await computer()
  const page = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false })
  closing.push(() => void page.close())
  // No first channel is ever made: the line never comes, and what is said waits for it.
  const live = page.createDataChannel('live')
  await page.setLocalDescription(await page.createOffer())
  const offer = { type: 'offer', sdp: page.localDescription!.sdp }
  const answer = await meeting(board, asking(paired()), { offer })
  await page.setRemoteDescription(((await answer.json()) as Met).answer)
  expect(await opened(live)).toBe(true)
  expect(direct_peers().size).toBe(1)

  const part = Buffer.alloc(16 * 1024, 1)
  for (let i = 0; i < 40 && live.readyState === 'open'; i++) live.send(part)
  expect(await until(() => direct_peers().size === 0)).toBe(true)
  expect(direct_peers().lines()).toBe(0)
})

// A server outside that says where it saw a side come from, as STUN has it: here, on this
// machine, so each side is seen at 127.0.0.1 by the port it asked from.
async function seeing(): Promise<string> {
  const socket = dgram.createSocket('udp4')
  socket.on('message', (ask, from) => {
    if (ask.length < 20 || ask.readUInt16BE(0) !== 0x0001) return
    const answer = Buffer.alloc(32)
    answer.writeUInt16BE(0x0101, 0)
    answer.writeUInt16BE(12, 2)
    ask.copy(answer, 4, 4, 20)
    answer.writeUInt16BE(0x0020, 20)
    answer.writeUInt16BE(8, 22)
    answer[25] = 1
    answer.writeUInt16BE(from.port ^ 0x2112, 26)
    from.address.split('.').forEach((part, at) => {
      answer[28 + at] = Number(part) ^ [0x21, 0x12, 0xa4, 0x42][at]!
    })
    socket.send(answer, from.port, from.address)
  })
  closing.push(() => socket.close())
  await new Promise<void>((bound) => socket.bind(0, '127.0.0.1', bound))
  return `stun:127.0.0.1:${socket.address().port}`
}

// The home router's ways in, as a test holds them: what was opened, and what given back.
function another_port(port: number) {
  return port < 65535 ? port + 1 : port - 1
}

function router(reply: 'same' | 'different' | 'none' = 'same') {
  const opened: { internal: number; seen: string }[] = []
  const closed: number[] = []
  const renewed: number[] = []
  const ways: Ways = {
    look: async () => undefined,
    open: async (internal, seen) => {
      opened.push({ internal, seen })
      if (reply === 'none') return null
      const port = reply === 'different' ? another_port(internal) : internal
      return { address: seen, port, internal }
    },
    renew: async (way) => {
      renewed.push(way.port)
      return true
    },
    close: async (way) => {
      closed.push(way.port)
    },
  }
  return { ways, opened, closed, renewed }
}

const places = (sdp: string) =>
  sdp
    .split('\r\n')
    .filter((line) => line.startsWith('a=candidate:'))
    .map((line) => place_read(line.slice(2))!)

// Replay the gathered answer with a known set of interfaces. Two real
// meetings can discover different addresses even a few milliseconds apart.
function gathered(sdp: string): Rtc {
  const localDescription = { type: 'answer', sdp }
  const events = { subscribe: () => undefined }
  return {
    connect: () => ({
      localDescription,
      connectionState: 'new',
      createAnswer: async () => localDescription,
      setRemoteDescription: async () => {},
      setLocalDescription: async () => {},
      addIceCandidate: async () => {},
      close: async () => {},
      onIceCandidate: events,
      onDataChannel: events,
      connectionStateChange: events,
    }),
  }
}

async function met_with(ways: Ways | undefined, stun: string[], sdp?: string) {
  const peers = new DirectPeers({
    time: time_real,
    log: () => undefined,
    paired: () => true,
    stun,
    ...(sdp === undefined ? {} : { rtc: async () => gathered(sdp) }),
    ...(ways === undefined ? {} : { ways }),
  })
  closing.push(() => peers.stop())
  const offer = sdp === undefined ? (await offering()).offer : { type: 'offer', sdp: start_sdp }
  const met = await peers.meet('ab'.repeat(32), 'http://127.0.0.1:1', handshake, offer)
  if (met === null || 'full' in met) throw new Error('not met')
  return { peers, met }
}

test('a meeting is given a way in by the router, says it, and gives it back', async () => {
  const stun = [await seeing()]
  const home = router('different')
  const { peers, met } = await met_with(home.ways, stun)

  // Asked once, for the port the server outside saw the computer by, at the address it saw.
  expect(home.opened.length).toBe(1)
  const { internal, seen } = home.opened[0]!
  // This machine, by whichever of its addresses it asked from.
  expect(seen).toMatch(/^\d+(\.\d+){3}$/)
  const said = places(met.answer.sdp)
  const outside = said.filter((place) => place.base_port !== null)
  // What the server saw is still said, and one place more: the same address, the router's port.
  expect(outside.some((place) => place.base_port === internal && place.address === seen)).toBe(true)
  const moved = (place: Place) =>
    place.base_port === internal && place.port === another_port(internal)
  const added = outside.filter(moved)
  expect(added).toEqual([{ address: seen, port: another_port(internal), base_port: internal }])
  // What the page may ask for after says the same.
  const more = await peers.more('ab'.repeat(32), met.id, [], 0)
  const later = more!.map((one) => place_read(one.candidate)!)
  expect(later.filter(moved).length).toBe(1)

  // Kept while the meeting lives, and given back with it.
  peers.sweep()
  expect(home.renewed).toEqual([another_port(internal)])
  expect(home.closed).toEqual([])
  peers.stop()
  expect(home.closed).toEqual([another_port(internal)])
})

const start_sdp = 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
const extra = 'a=candidate:2 1 udp 100 192.0.2.2 44003 typ host\r\n'
const local = 'a=candidate:1 1 udp 110 192.0.2.1 44001 typ host\r\n'
const seen = 'a=candidate:3 1 udp 90 192.0.2.1 44001 typ srflx raddr 192.0.2.1 rport 44001\r\n'

test('the simulated router gives valid ports over the full ephemeral range', async () => {
  const home = router('different')
  for (const port of [49152, 65528, 65529, 65535]) {
    const way = await home.ways.open(port, '192.0.2.1')
    expect(way!.port).toBeGreaterThan(0)
    expect(way!.port).toBeLessThanOrEqual(65535)
    expect(way!.port).not.toBe(port)
  }
})

test('a way in only ever adds a place, however many interfaces were found', async () => {
  const moved = 'a=candidate:3w 1 udp 90 192.0.2.1 44002 typ srflx raddr 192.0.2.1 rport 44001\r\n'
  const end = 'a=end-of-candidates\r\n'
  // Preserve every byte of this meeting's answer, including what followed the
  // outside address. A second meeting cannot be a baseline for the first.
  for (const found of [local + seen, extra + local + seen, local + seen + extra]) {
    const original = start_sdp + found + end
    const plain = await met_with(undefined, [], original)
    expect(plain.met.answer.sdp).toBe(original)
    plain.peers.stop()
    for (const reply of ['none', 'same', 'different'] as const) {
      const home = router(reply)
      const { peers, met } = await met_with(home.ways, [], original)
      expect(home.opened).toEqual([{ internal: 44001, seen: '192.0.2.1' }])
      const changed = reply === 'different'
      expect(met.answer.sdp).toBe(changed ? original.replace(seen, seen + moved) : original)
      peers.stop()
      expect(home.closed).toEqual(reply === 'none' ? [] : [changed ? 44002 : 44001])
    }
  }
})

test('with no server outside to say where the computer is, no way is asked for', async () => {
  const home = router('different')
  const { met } = await met_with(home.ways, [])
  expect(home.opened).toEqual([])
  expect(places(met.answer.sdp).every((place) => place.base_port === null)).toBe(true)
})

test('a way given for a meeting already over is given back at once', async () => {
  const stun = [await seeing()]
  let peers: DirectPeers | null = null
  const closed: number[] = []
  const ways: Ways = {
    look: async () => undefined,
    // The meeting ends while the router is being asked.
    open: async (internal, seen) => {
      peers!.stop()
      return { address: seen, port: another_port(internal), internal }
    },
    renew: async () => true,
    close: async (way) => {
      closed.push(way.port)
    },
  }
  peers = new DirectPeers({
    time: time_real, log: () => undefined, paired: () => true, stun, ways,
  })
  const { offer } = await offering()
  expect(await peers.meet('ab'.repeat(32), 'http://127.0.0.1:1', handshake, offer)).toBeNull()
  expect(closed.length).toBe(1)
  expect(peers.size).toBe(0)
})

// A router between the two, as far as a meeting can tell: what reaches its port goes on to the
// computer's, from an address of the router's own, and what the computer answers goes back.
async function forwarding(to: () => { port: number; address: string }) {
  const outer = dgram.createSocket('udp4')
  const routes = new Map<string, dgram.Socket>()
  let carried = 0
  outer.on('message', (message, from) => {
    // A peer may try several local interfaces at once. Each source needs
    // its own return path even when another check arrives before the reply.
    const key = from.address + ':' + from.port
    let inner = routes.get(key)
    if (!inner) {
      if (routes.size >= candidates_max) throw new Error('Too many router paths')
      inner = dgram.createSocket('udp4')
      routes.set(key, inner)
      inner.on('message', (reply) => outer.send(reply, from.port, from.address))
    }
    carried += 1
    const target = to()
    inner.send(message, target.port, target.address)
  })
  closing.push(() => {
    outer.close()
    for (const inner of routes.values()) inner.close()
  })
  await new Promise<void>((ready) => outer.bind(0, ready))
  return { port: outer.address().port, carried: () => carried }
}

test('a late reply goes to the address that asked even after another address asks', async () => {
  const socket = async () => {
    const udp = dgram.createSocket('udp4')
    closing.push(() => udp.close())
    await new Promise<void>((ready) => udp.bind(0, '127.0.0.1', ready))
    return udp
  }
  const [board, first, second] = await Promise.all([socket(), socket(), socket()])
  const router = await forwarding(() => board.address())
  const read = (udp: dgram.Socket) =>
    new Promise<dgram.RemoteInfo>((done) => udp.once('message', (_, from) => done(from)))
  const ask = async (udp: dgram.Socket) => {
    const arrival = read(board)
    udp.send(Buffer.from('ask'), router.port, '127.0.0.1')
    return arrival
  }
  const before = await ask(first)
  await ask(second)
  const reply = Promise.race([read(first).then(() => 'first'), read(second).then(() => 'second')])
  board.send(Buffer.from('reply'), before.port, before.address)
  expect(await reply).toBe('first')
  expect(router.carried()).toBe(2)
})

test('with nothing else between them, the two meet by the way in alone', async () => {
  let inside = { port: 0, address: '' }
  const router_side = await forwarding(() => inside)
  const ways: Ways = {
    look: async () => undefined,
    open: async (port, seen) => {
      inside = { port, address: seen }
      return { address: seen, port: router_side.port, internal: port }
    },
    renew: async () => true,
    close: async () => undefined,
  }
  const stun = [await seeing()]
  const peers = new DirectPeers({
    time: time_real, log: () => undefined, paired: () => true, stun, ways,
  })
  closing.push(() => peers.stop())

  // A page that says nowhere it can be found: the computer cannot come to it.
  const { peer, channel, offer } = await offering()
  const unfound = offer.sdp.split('\r\n').filter((line) => !line.startsWith('a=candidate:'))
  const asked = { type: 'offer', sdp: unfound.join('\r\n') }
  const met = await peers.meet('ab'.repeat(32), 'http://127.0.0.1:1', handshake, asked)
  if (met === null || 'full' in met) throw new Error('not met')

  // And a computer the page is told of only at the router's port.
  const lines = met.answer.sdp.split('\r\n').filter((line) => {
    const place = line.startsWith('a=candidate:') ? place_read(line.slice(2)) : null
    return place === null || place.port === router_side.port
  })
  const only = places(lines.join('\r\n'))
  expect(only.map((place) => place.port)).toEqual([router_side.port])
  await peer.setRemoteDescription({ type: 'answer', sdp: lines.join('\r\n') })
  expect(await opened(channel)).toBe(true)
  expect(router_side.carried()).toBeGreaterThan(0)
  expect(await until(() => peers.lines() === 1)).toBe(true)
}, 20_000)

// A check as a stranger would send one: named as it pleases, with whatever else, and no seal.
function check_unsealed(name: string, more: number[] = []): Buffer {
  const said = Buffer.from(name)
  const pad = Buffer.alloc((4 - (said.length % 4)) % 4)
  const priority = [0, 0x24, 0, 4, 0x6e, 0, 0x1e, 0xff]
  const named = Buffer.from([0, 6, 0, said.length])
  const body = Buffer.concat([named, said, pad, Buffer.from(priority)])
  const rest = Buffer.from(more)
  const head = Buffer.alloc(20)
  head.writeUInt16BE(1, 0)
  head.writeUInt16BE(body.length + rest.length, 2)
  head.writeUInt32BE(0x2112a442, 4)
  crypto.getRandomValues(head.subarray(8, 20))
  return Buffer.concat([head, body, rest])
}

test('a stranger who finds the port a way in leads to is told nothing', async () => {
  const home = router()
  const stun = [await seeing()]
  const peers = new DirectPeers({
    time: time_real, log: () => undefined, paired: () => true, stun, ways: home.ways,
  })
  closing.push(() => peers.stop())
  const { peer, channel, offer } = await offering()
  const met = await peers.meet('ab'.repeat(32), 'http://127.0.0.1:1', handshake, offer)
  if (met === null || 'full' in met) throw new Error('not met')
  const { internal: port, seen } = home.opened[0]!
  const name = /a=ice-ufrag:(\S+)/.exec(met.answer.sdp)![1]!

  const stranger = dgram.createSocket('udp4')
  closing.push(() => stranger.close())
  let heard = 0
  stranger.on('message', () => (heard += 1))
  await new Promise<void>((bound) => stranger.bind(0, bound))
  // No name, a name of its own, the meeting's name guessed right, a seal made up, and a claim
  // to the page's part or the computer's: none has the meeting's secret.
  const seal = [0, 8, 0, 20, ...new Array<number>(20).fill(7)]
  const part = (kind: number) => [0x80, kind, 0, 8, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]
  const tries = [
    check_unsealed('nobody:nothing'),
    check_unsealed(`${name}:guess`),
    check_unsealed(`${name}:guess`, seal),
    check_unsealed(`${name}:guess`, part(0x29)),
    check_unsealed(`${name}:guess`, part(0x2a)),
  ]
  const knock = () => tries.forEach((one) => stranger.send(one, port, seen))
  knock()
  await new Promise((waited) => setTimeout(waited, 300))
  expect(heard).toBe(0)

  // The page, which has the secret, is met all the same, and the stranger is no more heard
  // once the line is open.
  await peer.setRemoteDescription(met.answer)
  expect(await opened(channel)).toBe(true)
  knock()
  await new Promise((waited) => setTimeout(waited, 300))
  expect(heard).toBe(0)
  expect(peers.lines()).toBe(1)
}, 20_000)

test('a line opened by a way in gives it back when its device goes', async () => {
  const board = await computer()
  direct_peers_forget()
  const home = router('different')
  direct_peers({ stun: [await seeing()], ways: home.ways })
  const token = paired()
  const { ask, peer } = await lined(board, token)
  expect((await ask(`/api/status?session=${board.id}`)).status).toBe(200)
  expect(home.opened.length).toBe(1)
  expect(home.closed).toEqual([])
  await peer.close()
  expect(await until(() => home.closed.length === 1)).toBe(true)
  expect(home.closed).toEqual([another_port(home.opened[0]!.internal)])
})

test('no one but a paired device, asking from the handshake server own page, is met', async () => {
  const board = await computer()
  const token = paired()
  const { offer } = await offering()

  await refused(await meeting(board, asking(null), { offer }), 403, 'unpaired')
  await refused(await meeting(board, asking('0'.repeat(64)), { offer }), 403, 'unpaired')

  // Another site's page, with this device's cookie sent along by the browser.
  const elsewhere = await meeting(board, asking(token, 'https://evil.example'), { offer })
  expect(elsewhere.status).toBe(403)
  const unsaid = await meeting(board, asking(token, null), { offer })
  expect(unsaid.status).toBe(403)

  // At the computer's own address there is no one to meet, paired or not.
  const here = await board.plain('/api/direct', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `tldraw-sync-device=${token}` },
    body: JSON.stringify({ offer }),
  })
  expect([403, 404]).toContain(here.status)

  const read = await board.handshake('/api/direct', { headers: asking(token) })
  expect(read.status).toBe(405)

  const bad_offers = [
    {},
    { offer: null },
    { offer: { type: 'answer', sdp: 'v=0' } },
    { offer: { type: 'offer', sdp: `v=0${'x'.repeat(20_000)}` } },
    { offer: { type: 'offer', sdp: 'not sdp' } },
  ]

  for (const bad of bad_offers) {
    await refused(await meeting(board, asking(token), bad), 503, 'not_met')
  }

  expect(direct_peers().size).toBe(0)
})

test('a line says nothing of who its page is: the computer does', async () => {
  const board = await computer()
  const mine = paired()
  const other = paired()
  const { ask } = await lined(board, mine)
  const listed = async (answer: Response) =>
    ((await answer.json()) as { devices: { id: string; this: boolean }[] }).devices
  const through = await listed(await board.handshake('/api/devices', { headers: asking(mine) }))
  const me = through.find((device) => device.this)!.id

  // A cookie of another device, a forged origin, the Mac's own key: all left out.
  const claimed = await ask('/api/devices', {
    headers: {
      cookie: `__Host-tldraw-sync-device=${other}`,
      'x-board-device': other,
      authorization: `Bearer ${machine_key}`,
      origin: 'https://evil.example',
    },
  })
  expect(claimed.status).toBe(200)
  expect((await listed(claimed)).find((device) => device.this)!.id).toBe(me)

  // The Mac's key opens the Mac's own powers only on the Mac: never down a line.
  const forgetting = await ask('/api/devices/forget', {
    method: 'POST',
    headers: { authorization: `Bearer ${machine_key}`, 'content-type': 'application/json' },
    body: '{}',
  })
  const forgetting_handshake = await board.handshake('/api/devices/forget', {
    method: 'POST',
    headers: asking(mine),
    body: '{}',
  })
  expect(forgetting.status).toBe(forgetting_handshake.status)
  expect(forgetting.status).toBeGreaterThanOrEqual(400)
  expect(devices.seen(other)).toBe(true)
})

test('a line ends with its device, and what it carried with it', async () => {
  const board = await computer()
  const token = paired()
  const { ask, line, channel } = await lined(board, token)
  const status = `/api/status?session=${board.id}`
  expect((await ask(status)).status).toBe(200)

  const generation = board.generation === null ? '' : `&generation=${board.generation}`
  const sync = `/sync?session=${board.id}&role=draw&sessionId=abc${generation}`
  const socket = line.socket(`${handshake}${sync}`)
  expect(await until(() => socket.readyState === socket.OPEN)).toBe(true)

  devices.forget_all()
  device_sockets_close()
  expect(direct_peers().size).toBe(0)
  expect(await until(() => channel.readyState === 'closed')).toBe(true)
  expect(await until(() => line.ended)).toBe(true)
  expect(socket.readyState).toBe(socket.CLOSED)
  await expect(ask(status)).rejects.toThrow()

  // And no new meeting for a device no longer paired.
  const { offer } = await offering()
  await refused(await meeting(board, asking(token), { offer }), 403, 'unpaired')
})

// Found in review: a device's newest meeting used to close its oldest line. A third page of
// one device then closed the first's, which asked again and closed the second's, without end.
test('a device has a line for each of its pages; an open one is never closed', async () => {
  const board = await computer()
  const mine = paired()
  const other = paired()
  const theirs = await lined(board, other)
  const lines = await Promise.all(
    Array.from({ length: peers_per_device_max }, () => lined(board, mine)),
  )
  const status = `/api/status?session=${board.id}`

  // One page more is told there is no room, and nobody's line is touched for it.
  for (let i = 0; i < 3; i++) {
    const { offer } = await offering()
    await refused(await meeting(board, asking(mine), { offer }), 429, 'pages_full')
  }
  expect(direct_peers().size).toBe(peers_per_device_max + 1)
  for (const line of [...lines, theirs]) {
    expect(line.channel.readyState).toBe('open')
    expect((await line.ask(status)).status).toBe(200)
  }

  // A page closes: its place is free. A meeting that never opened makes way for a newer one.
  await lines[0]!.peer.close()
  expect(await until(() => direct_peers().size === peers_per_device_max)).toBe(true)
  const unopened = await offering()
  expect((await meeting(board, asking(mine), { offer: unopened.offer })).status).toBe(200)
  const newer = await lined(board, mine)
  expect((await newer.ask(status)).status).toBe(200)
  expect(direct_peers().lines()).toBe(peers_per_device_max + 1)

  // A meeting is its own device's: another may add nothing to it, nor ask what it found.
  const more = (token: string, id: string) =>
    board.handshake('/api/direct/more', {
      method: 'POST',
      headers: asking(token),
      body: JSON.stringify({ id, candidates: [], from: 0 }),
    })
  await refused(await more(mine, theirs.id), 404, 'meeting_over')
  await refused(await more(mine, lines[0]!.id), 404, 'meeting_over')
  expect((await more(other, theirs.id)).status).toBe(200)
  expect(peers_max).toBeGreaterThan(peers_per_device_max)
})

// Found in review: the bounds were looked at before a wait and the meeting kept after it.
test('meetings asked for at once are counted in turn, and stay within bounds', async () => {
  const board = await computer()
  const one = paired()
  const offers = await Promise.all(Array.from({ length: peers_per_device_max + 3 }, offering))
  const answers = await Promise.all(
    offers.map(({ offer }) => meeting(board, asking(one), { offer })),
  )
  // None opened, so a newer took an older's place: never more than a device may hold.
  expect(answers.every((answer) => answer.status === 200 || answer.status === 503)).toBe(true)
  expect(answers.some((answer) => answer.status === 200)).toBe(true)
  expect(direct_peers().size).toBeGreaterThan(0)
  expect(direct_peers().size).toBeLessThanOrEqual(peers_per_device_max)

  direct_peers_forget()
  direct_peers({ stun: [] })
  const pool = Array.from({ length: 8 }, paired)
  const others = Array.from({ length: peers_max + 3 }, (_, i) => pool[i % pool.length]!)
  const asked = await Promise.all(
    others.map(async (token) => meeting(board, asking(token), { offer: (await offering()).offer })),
  )
  expect(asked.filter((answer) => answer.status === 200).length).toBe(peers_max)
  expect(asked.filter((answer) => answer.status === 503).length).toBe(3)
  expect(direct_peers().size).toBe(peers_max)
  direct_peers().sweep()
  expect(direct_peers().size).toBe(peers_max)
}, 30_000)

test('a page that breaks the rules of the line loses it, and only it', async () => {
  const board = await computer()
  const good = await lined(board, paired())

  for (const bad of [[9, 9, 9], [0, 1, 2, 3, 4, 5, 6], [3]].map((b) => new Uint8Array(b))) {
    const page = await lined(board, paired())
    page.channel.send(Buffer.from(bad))
    expect(await until(() => page.channel.readyState === 'closed')).toBe(true)
  }

  // Text is no part of a line.
  const texting = await lined(board, paired())
  texting.channel.send('hello')
  expect(await until(() => texting.channel.readyState === 'closed')).toBe(true)

  // A channel by another name carries nothing.
  const named = await offering('other')
  const answer = await meeting(board, asking(paired()), { offer: named.offer })
  const met = (await answer.json()) as { answer: { type: 'answer'; sdp: string } }
  await named.peer.setRemoteDescription(met.answer)
  await opened(named.channel)
  expect(await until(() => named.channel.readyState === 'closed')).toBe(true)

  good.channel.send(Buffer.from(line_ping))
  expect((await good.ask(`/api/status?session=${board.id}`)).status).toBe(200)
  expect(good.dropped).toEqual([])
})

test('a body and an answer of every size cross the line whole', async () => {
  const board = await computer()
  const { ask, line } = await lined(board, paired())
  const picture = `/api/picture?session=${board.id}`

  for (const [width, height] of [[1, 1], [40, 40], [147, 148], [300, 300], [900, 700]] as const) {
    const png = png_noise(width, height)
    const kept = await ask(picture, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ png: Buffer.from(png).toString('base64') }),
    })
    expect(kept.status).toBe(200)
    const { hash } = (await kept.json()) as { hash: string }
    const back = await ask(`${picture}&hash=${hash}`)
    expect(back.status).toBe(200)
    expect(Buffer.from(await back.arrayBuffer()).equals(Buffer.from(png))).toBe(true)
  }

  // The largest was well over a megabyte each way, in pieces, with room asked for between.
  expect(png_noise(900, 700).length).toBeGreaterThan(1_500_000)
  // A write the board has no place for comes back refused, whole, its body let go.
  const nowhere = await ask(`/api/nowhere?session=${board.id}`, {
    method: 'POST',
    body: new Uint8Array(700_000),
  })
  expect(nowhere.status).toBeGreaterThanOrEqual(400)
  await nowhere.arrayBuffer()
  expect(await until(() => line.streams_open === 0)).toBe(true)
  expect((await ask(`/api/status?session=${board.id}`)).status).toBe(200)
}, 30_000)

// Found in review: a channel throws when it is given more than its far side said it takes, and
// the far side says so in its offer. The computer sent its answer unguarded, so a paired device
// (or a cookie stolen from one) could stop the whole board with one request.
test('a page whose channel takes almost nothing loses its line, not the board', async () => {
  const board = await computer()
  const token = paired()
  const { peer, channel, offer } = await offering()
  const narrow = offer.sdp.includes('a=max-message-size:')
    ? offer.sdp.replace(/a=max-message-size:\d+/, 'a=max-message-size:1')
    : `${offer.sdp}a=max-message-size:1\r\n`
  expect(narrow).toContain('a=max-message-size:1\r\n')
  const answer = await meeting(board, asking(token), { offer: { type: 'offer', sdp: narrow } })
  expect(answer.status).toBe(200)
  await peer.setRemoteDescription(((await answer.json()) as { answer: any }).answer)
  expect(await opened(channel)).toBe(true)
  expect(direct_peers().lines()).toBe(1)

  const line = new PageLine({
    send: (part) => {
      if (channel.readyState === 'open') channel.send(Buffer.from(part))
    },
    drop: () => undefined,
    now_ms: () => Date.now(),
  })
  channel.stateChanged.subscribe((state) => {
    if (state === 'closed') line.end()
  })
  closing.push(() => line.end())
  const status = `/api/status?session=${board.id}`
  const asked = line.fetch(new Request(`${handshake}${status}`)).then(
    () => 'answered',
    () => 'failed',
  )

  // The line is closed by the computer, which is still there for everyone else.
  expect(await until(() => direct_peers().size === 0)).toBe(true)
  expect(await asked).toBe('failed')
  expect((await board.handshake(status, { headers: asking(token) })).status).toBe(200)
  const { ask } = await lined(board, token)
  expect((await ask(status)).status).toBe(200)
})

// Found in review: each place a page names is one this computer sends a probe to.
test('a page names few places it can be found at, in its offer and after', async () => {
  const board = await computer()
  const token = paired()
  const place = (n: number) =>
    `candidate:${n} 1 udp 2122260223 192.0.2.${n % 250} ${40_000 + n} typ host`
  const { offer } = await offering()
  const many = Array.from({ length: candidates_max + 1 }, (_, n) => `a=${place(n)}\r\n`).join('')
  const crowded = { type: 'offer', sdp: offer.sdp + many }
  await refused(await meeting(board, asking(token), { offer: crowded }), 503, 'not_met')

  const met = (await (await meeting(board, asking(token), { offer })).json()) as { id: string }
  let next = 0
  const more = (count: number) => {
    const candidates = Array.from({ length: count }, () => ({
      candidate: place(next++), sdpMid: '0',
    }))
    return board.handshake('/api/direct/more', {
      method: 'POST',
      headers: asking(token),
      body: JSON.stringify({ id: met.id, from: 0, candidates }),
    })
  }
  expect((await more(candidates_max - 2)).status).toBe(200)
  expect((await more(2)).status).toBe(200)
  // The room is spent, however the rest is spread over askings.
  expect((await more(1)).status).not.toBe(200)
  expect((await more(0)).status).toBe(200)
})

// A page whose answer was lost asks again, saying the same places first: those count once.
test('places said again after a lost answer are counted once', async () => {
  const board = await computer()
  const token = paired()
  const place = (n: number) =>
    `candidate:${n} 1 udp 2122260223 192.0.2.${n % 250} ${40_000 + n} typ host`
  const { offer } = await offering()
  const met = (await (await meeting(board, asking(token), { offer })).json()) as { id: string }
  const more = (from_place: number, count: number) =>
    board.handshake('/api/direct/more', {
      method: 'POST',
      headers: asking(token),
      body: JSON.stringify({
        id: met.id,
        from: 0,
        candidates: Array.from({ length: count }, (_, n) => ({
          candidate: place(from_place + n), sdpMid: '0',
        })),
      }),
    })
  expect((await more(0, 17)).status).toBe(200)
  // The same seventeen and one found since: one more is counted, not eighteen.
  expect((await more(0, 18)).status).toBe(200)
  expect((await more(18, candidates_max - 18)).status).toBe(200)
  expect((await more(candidates_max, 1)).status).not.toBe(200)
})

test('a line passes on nothing that only the relay says to its own listener', () => {
  const device = 'ab'.repeat(32)
  const head = line_head(
    [
      ['accept', 'a/b'],
      ['x-relay-length', '5'],
      ['x-relay-anything', '1'],
      ['sec-fetch-site', 'same-origin'],
      ['cookie', 'mine=1'],
    ],
    device,
    handshake,
  )
  expect(head).toEqual([
    ['accept', 'a/b'],
    ['cookie', `__Host-tldraw-sync-device=${device}`],
    ['origin', handshake],
  ])
})

// Found in review: with a channel that takes almost nothing, a request that fails before it is
// answered has the computer's first word on the line be the failure itself. The line ended
// from inside that sending, with the request still held, and an assertion stopped the board.
test('a narrow channel and a request that fails end the line, not the board', async () => {
  const board = await computer()
  const token = paired()
  const { peer, channel, offer } = await offering()
  const narrow = offer.sdp.replace(/a=max-message-size:\d+/, 'a=max-message-size:1')
  expect(narrow).toContain('a=max-message-size:1\r\n')
  const answer = await meeting(board, asking(token), { offer: { type: 'offer', sdp: narrow } })
  await peer.setRemoteDescription(((await answer.json()) as { answer: any }).answer)
  expect(await opened(channel)).toBe(true)

  const thrown: unknown[] = []
  const caught = (error: unknown) => thrown.push(error)
  process.on('unhandledRejection', caught)
  process.on('uncaughtException', caught)
  const send = (f: Parameters<typeof frame_encode>[0]) => {
    for (const part of parts_cut(frame_encode(f))) channel.send(Buffer.from(part))
  }
  // A write that says five bytes and ends with none: the board's listener fails it.
  const headers: [string, string][] = [['content-length', '5']]
  const path = `/api/picture?session=${board.id}`
  send({ type: frame.request, id: 1, method: 'POST', path, headers })
  send({ type: frame.end, id: 1 })

  expect(await until(() => direct_peers().size === 0)).toBe(true)
  await new Promise((done) => setTimeout(done, 200))
  process.off('unhandledRejection', caught)
  process.off('uncaughtException', caught)
  expect(thrown).toEqual([])
  const status = `/api/status?session=${board.id}`
  expect((await board.handshake(status, { headers: asking(token) })).status).toBe(200)
})

// Found in review: a clock put back (a correction, a machine waking) made a line "heard in the
// future", and an assertion in the sweep stopped the board.
test('a clock put back neither stops the sweep nor makes a line silent', () => {
  let now = 1_000_000
  const line = new DirectLine({
    local: 'http://127.0.0.1:1',
    origin: handshake,
    device: 'ab'.repeat(32),
    send: () => undefined,
    drop: () => undefined,
    now_ms: () => now,
  })
  line.heard(line_ping)
  now -= 3_600_000
  expect(line.silent()).toBe(false)
  now += 3_600_000 + 34_000
  expect(line.silent()).toBe(false)
  now += 2000
  expect(line.silent()).toBe(true)
  line.end()
})

// Left open by a review: places said at once were each counted against what had been said
// before, so a page could say many times its share; and an offer of several connections had
// this computer listen for each.
test('a page says few places however it says them, and offers one connection', async () => {
  const peers = new DirectPeers({
    time: time_real, log: () => undefined, paired: () => true, stun: [],
  })
  closing.push(() => peers.stop())
  const device = 'ab'.repeat(32)
  const { offer } = await offering()
  const met = await peers.meet(device, 'http://127.0.0.1:1', handshake, offer)
  if (met === null || 'full' in met) throw new Error('not met')
  const half = candidates_max / 2
  const batch = (group: number) =>
    Array.from({ length: half }, (_, at) => {
      const n = group * half + at
      return {
        candidate: `candidate:${n} 1 udp 2122260223 10.0.0.5 ${40_000 + n} typ host`,
        sdpMid: '0',
      }
    })
  const said = await Promise.all(
    [0, 1, 2, 3].map((group) => peers.more(device, met.id, batch(group), 0)),
  )
  expect(said.filter((answer) => answer !== null).length).toBe(2)

  const section = offer.sdp.slice(offer.sdp.indexOf('m='))
  const twice = { type: 'offer', sdp: `${offer.sdp}${section}` }
  expect(await peers.meet(device, 'http://127.0.0.1:1', handshake, twice)).toBeNull()
})

// Left open by a review: each place a page names is one this computer sends a probe to, and
// any address was taken. Those no page is ever at are refused; a home network's stay.
test('a page may not say it is found at this computer itself, nor at no place', async () => {
  const at = (address: string, port = 40_000) =>
    `candidate:1 1 udp 2122260223 ${address} ${port} typ host`
  const allowed = ['192.168.1.20', '10.0.0.5', '203.0.113.9', '2a02:8109::1', 'fd00::5']
  for (const address of [...allowed, 'a1b2c3d4-0000.local']) {
    expect(place_allowed(at(address))).toBe(true)
  }
  const refused = ['127.0.0.1', '127.9.9.9', '0.0.0.0', '169.254.10.1', '224.0.0.251']
  for (const address of [...refused, '255.255.255.255', '::1', '::', 'fe80::1', 'ff02::fb']) {
    expect(place_allowed(at(address))).toBe(false)
  }
  for (const port of [0, 65_536, -1, 1.5]) expect(place_allowed(at('10.0.0.5', port))).toBe(false)
  // No name but a browser's own for itself, and no other way of writing this computer.
  const written = ['localhost', 'evil.example', '::1%lo0', '127.1', '2130706433', '0x7f000001']
  for (const address of [...written, '::ffff:127.0.0.1', '::ffff:7f00:1', '10.0.0.999']) {
    expect(place_allowed(at(address))).toBe(false)
  }
  expect(place_allowed('candidate:1 1 udp 1 10.0.0.5')).toBe(false)

  const board = await computer()
  const token = paired()
  const { offer } = await offering()
  const here = { type: 'offer', sdp: `${offer.sdp}a=${at('127.0.0.1', 22)}\r\n` }
  await refused_as(await meeting(board, asking(token), { offer: here }))
  const met = (await (await meeting(board, asking(token), { offer })).json()) as { id: string }
  const more = (address: string) =>
    board.handshake('/api/direct/more', {
      method: 'POST',
      headers: asking(token),
      body: JSON.stringify({ id: met.id, from: 0, candidates: [{ candidate: at(address) }] }),
    })
  expect((await more('127.0.0.1')).status).toBe(404)
  expect((await more('fe80::1')).status).toBe(404)
  expect((await more('192.168.1.20')).status).toBe(200)
})

test('this computer is refused however its IPv6 address is written', () => {
  const at = (address: string) => `candidate:1 1 udp 2122260223 ${address} 40000 typ host`
  const here = ['0:0:0:0:0:ffff:7f00:1', '0::ffff:7f00:1', '::0:ffff:7f00:1', '::ffff:0:7f00:1']
  for (const address of [...here, '::7f00:1', '0:0:0:0:0:0:0:1', '0::0', 'FE80::1', 'febf::1']) {
    expect(place_allowed(at(address))).toBe(false)
  }
  for (const address of ['1::2::3', '1:2:3:4:5:6:7', '1:2:3:4:5:6:7:8:9', '::12345', ':::1']) {
    expect(place_allowed(at(address))).toBe(false)
  }
  const home = ['2a02:8109::1', 'fd00::5', '2001:db8:0:0:0:ffff:7f00:1', '1:2:3:4:5:6:7:8']
  for (const address of home) expect(place_allowed(at(address))).toBe(true)
})

test('an IPv4 address carried by NAT64 is refused as the address it carries', () => {
  const at = (address: string) => `candidate:1 1 udp 2122260223 ${address} 40000 typ host`
  for (const address of ['64:ff9b::7f00:1', '64:ff9b::127.0.0.1', '64:ff9b:0:0:0:0:a00:5']) {
    expect(place_allowed(at(address))).toBe(false)
  }
  expect(place_allowed(at('64:ff9c::7f00:1'))).toBe(true)
})

test('a place is read field by field as the probe reads it', () => {
  const shifted = 'candidate:1\t1\tudp 2122260223 10.0.0.5 40000 127.0.0.1 40000 typ host'
  expect(place_allowed(shifted)).toBe(false)
  expect(place_allowed('candidate:1 1 udp 2122260223 10.0.0.5 40000 typ host')).toBe(true)
})

const refused_as = (answer: Response) => refused(answer, 503, 'not_met')

// Left open by a review: a server that should say where this computer is seen, and does not
// answer, held every meeting up for the five seconds the library waits on it.
test('a lookup server that does not answer holds up one meeting, not the next', async () => {
  const peers = new DirectPeers({
    time: time_real,
    log: () => undefined,
    paired: () => true,
    // An address set aside for examples: nothing answers there.
    stun: ['stun:192.0.2.1:3478'],
  })
  closing.push(() => peers.stop())
  const device = 'ab'.repeat(32)
  const timed = async () => {
    const { offer } = await offering()
    const began = performance.now()
    const met = await peers.meet(device, 'http://127.0.0.1:1', handshake, offer)
    expect(met !== null && 'answer' in met).toBe(true)
    return performance.now() - began
  }
  expect(await timed()).toBeGreaterThan(2000)
  expect(await timed()).toBeLessThan(1500)
  expect(await timed()).toBeLessThan(1500)
}, 30_000)

for (const stage of ['load', 'offer', 'answer', 'local', 'candidate']) {
  test('unpairing during ' + stage + ' ends the meeting before any reply', async () => {
    let current = true
    let created = false
    const retire = (at: string) => {
      if (stage === at) current = false
    }
    const peers = new DirectPeers({
      time: time_real, log: () => undefined, paired: () => current, stun: [],
      rtc: async () => {
        retire('load')
        return {
          connect: () => {
            created = true
            const peer = gathered(start_sdp).connect([])
            return {
              ...peer,
              setRemoteDescription: async () => retire('offer'),
              createAnswer: async () => {
                retire('answer')
                return peer.createAnswer()
              },
              setLocalDescription: async () => retire('local'),
              addIceCandidate: async () => retire('candidate'),
            }
          },
        }
      },
    })
    closing.push(() => peers.stop())
    const token = 'ab'.repeat(32)
    const offer = { type: 'offer', sdp: start_sdp }
    const met = await peers.meet(token, 'http://127.0.0.1:1', handshake, offer)
    if (stage === 'candidate') {
      if (!met || 'full' in met) throw new Error('test meeting missing')
      const candidate = 'candidate:123 1 udp 100 192.168.10.8 45678 typ host'
      expect(await peers.more(token, met.id, [{ candidate }], 0)).toBeNull()
    } else {
      expect(met).toBeNull()
    }
    expect(current).toBe(false)
    expect(created).toBe(stage !== 'load')
    expect(peers.size).toBe(0)
  })
}

test('both host codecs reject an empty live continuation', () => {
  for (const whole_frames of [false, true]) {
    const errors: string[] = []
    const line = new DirectLine({
      local: 'http://127.0.0.1:1', device: 'ab'.repeat(32), origin: handshake, whole_frames,
      send: () => { throw new Error('an invalid frame gets no reply') },
      drop: (message) => errors.push(message),
      now_ms: () => 10,
    })
    const bytes = Uint8Array.of(frame.ws_data, 0, 0, 0, 1, 2)
    for (const part of whole_frames ? [bytes] : parts_cut(bytes)) line.heard(part)
    expect(line.ended).toBe(true)
    expect(errors).toEqual(['a live piece'])
  }
})

test('both host codecs deliver the same relay frames, keepalives and terminal errors', () => {
  for (const whole_frames of [false, true]) {
    const heard: Uint8Array[] = []
    const errors: string[] = []
    const line = new DirectLine({
      local: 'http://127.0.0.1:1', device: 'ab'.repeat(32), origin: handshake, whole_frames,
      send: (part) => heard.push(part),
      drop: (message) => errors.push(message),
      now_ms: () => 10,
    })
    for (const size of [1, 16_378, 16_379, whole_bytes_max - 5]) {
      // Stray pieces of a stream that is over are ignored, even when its bytes look like a ping.
      const bytes = frame_encode({ type: frame.body, id: 1, bytes: new Uint8Array(size).fill(2) })
      for (const part of whole_frames ? [bytes] : parts_cut(bytes)) line.heard(part)
      expect(line.ended).toBe(false)
    }
    line.heard(line_ping)
    expect(heard).toEqual([line_pong])
    line.heard(new Uint8Array(whole_bytes_max + 1))
    expect(line.ended).toBe(true)
    line.heard(line_ping)
    expect(heard).toHaveLength(1)
    expect(errors).toHaveLength(1)
  }
})

test('retiring peers still count until their close settles', async () => {
  const done = Promise.withResolvers<void>()
  let running = 0
  let peak = 0
  const peers = new DirectPeers({
    time: time_real, paired: () => true, log: () => {}, stun: [],
    rtc: async () => ({
      connect: () => {
        peak = Math.max(peak, ++running)
        return {
          ...gathered(start_sdp).connect([]),
          close: async () => { await done.promise; running-- },
        }
      },
    }),
  })
  closing.push(() => peers.stop())
  const meet = (i: number) => peers.meet(
    i.toString(16).padStart(64, '0'), 'http://127.0.0.1:1', handshake,
    { type: 'offer', sdp: start_sdp },
  )
  const first = Array.from({ length: peers_per_device_max }, () => meet(0))
  await Promise.all(first)
  const waiting = meet(0)
  try {
    const extra = Array.from({ length: 2 * peers_per_device_max }, () => meet(0))
    expect((await Promise.all(extra)).every((result) => result === null)).toBe(true)
    expect(peak).toBe(peers_per_device_max)
    await Promise.all(Array.from({ length: peers_max }, (_, i) => meet(i + 1)))
    expect(peak).toBe(peers_max)
  } finally {
    done.resolve()
  }
  expect(await waiting).toHaveProperty('answer')
  expect(peak).toBe(peers_max)
})

test('a computer that stops says so to each page; a device turned away is cut off', async () => {
  for (const stops of [true, false]) {
    const ends: string[] = []
    let taken: ((channel: never) => void) | undefined
    let allowed = true
    const events = { subscribe: () => undefined }
    const peers = new DirectPeers({
      time: time_real, paired: () => allowed, log: () => {}, stun: [],
      rtc: async () => ({
        connect: () => ({
          ...gathered(start_sdp).connect([]),
          onDataChannel: { subscribe: (heard: never) => (taken = heard) },
          close: async () => void ends.push('close'),
          leave: async () => void ends.push('leave'),
        }),
      }),
    })
    closing.push(() => peers.stop())
    const offer = { type: 'offer', sdp: start_sdp }
    await peers.meet('ab'.repeat(32), 'http://127.0.0.1:1', handshake, offer)
    taken!({
      label: 'board', readyState: 'open', send: () => {}, close: () => {},
      onMessage: events, stateChanged: events,
    } as never)
    expect(peers.lines()).toBe(1)
    allowed = stops
    if (stops) await peers.stop()
    else peers.sweep()
    expect(ends).toEqual([stops ? 'leave' : 'close'])
  }
})

test('a process launch error refuses a meeting without stopping the board', async () => {
  const peers = new DirectPeers({
    time: time_real, paired: () => true, log: () => {},
    rtc: async () => ({ connect: () => { throw Error('cannot launch') } }),
  })
  closing.push(() => peers.stop())
  const offer = { type: 'offer', sdp: start_sdp }
  expect(await peers.meet('ab'.repeat(32), 'http://127.0.0.1:1', handshake, offer)).toBeNull()
  expect(peers.size).toBe(0)
})

test('a late meeting body belongs only to the manager that admitted it', async () => {
  const url = new URL(handshake + '/api/direct')
  const body = JSON.stringify({ offer: { type: 'offer', sdp: start_sdp } })
  const headers = { ...asking(paired()), 'content-length': String(body.length) }
  const req = new Request(url, { method: 'POST', headers, body })
  const pending = direct_route(req, url, handshake, 1)
  direct_peers_forget()
  const next = direct_peers({ rtc: async () => gathered(start_sdp) })
  expect((await pending).status).toBe(503)
  expect(next.size).toBe(0)
})
