// The page's side of a meeting, on a connection the test holds: when the second channel opens,
// when it does not, and what its closing does to the line.

import { expect, test } from 'bun:test'
import type { Attempt } from '../shared/line_history'
import {
  first_more_ms,
  line_meet,
  line_meet_soon,
  more_asks_max,
  saw_chars_max,
  way_seen,
  type MeetDeps,
} from './direct_meet'

class Channel {
  readyState: 'connecting' | 'open' | 'closed' = 'connecting'
  binaryType = ''
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  readonly sent: Uint8Array[] = []
  constructor(readonly label: string) {}
  send(part: Uint8Array): void {
    this.sent.push(part)
  }
  open(): void {
    this.readyState = 'open'
    this.onopen?.()
  }
  close(): void {
    if (this.readyState === 'closed') return
    this.readyState = 'closed'
    this.onclose?.()
  }
}

class Peer {
  connectionState = 'connected'
  localDescription: { type: string; sdp: string } | null = null
  onicecandidate: unknown = null
  onconnectionstatechange: (() => void) | null = null
  readonly channels: Channel[] = []
  closed = false
  createDataChannel(label: string): Channel {
    const channel = new Channel(label)
    this.channels.push(channel)
    return channel
  }
  async createOffer() {
    return { type: 'offer', sdp: 'v=0' }
  }
  async setLocalDescription(description: { type: string; sdp: string }) {
    this.localDescription = description
  }
  async setRemoteDescription() {}
  async addIceCandidate() {}
  close(): void {
    this.closed = true
    for (const channel of this.channels) channel.close()
  }
}

// A meeting whose clock the test moves: `wait` ends only when its time has been passed.
function meeting(live: boolean, attempt?: Attempt) {
  const peer = new Peer()
  let now_ms = 0
  const waits: { at_ms: number; done: () => void }[] = []
  const deps: MeetDeps = {
    fetch: async () => Response.json({ id: 'm', answer: { type: 'answer', sdp: 'v=0' }, live }),
    connect: () => peer as unknown as RTCPeerConnection,
    now_ms: () => now_ms,
    wait: (ms) => new Promise((done) => waits.push({ at_ms: now_ms + ms, done })),
    timeout: () => new AbortController().signal,
    ...(attempt && { attempt }),
  }
  const pass = async (ms: number) => {
    // What is about to wait has begun to.
    await settle()
    now_ms += ms
    for (const wait of waits.splice(0)) {
      if (wait.at_ms <= now_ms) wait.done()
      else waits.push(wait)
    }
    await settle()
  }
  let ended = 0
  const met = line_meet(deps, () => (ended += 1))
  return { peer, pass, met, ended: () => ended }
}

// Whatever was waiting on what just happened has gone on: an answer read is several turns.
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((turn) => setTimeout(turn, 0))
}

// A fixed pause before the offer was a quarter of a phone's wait at home (2026-12-24).
test('a page asks at once, and says where it is a moment later, if it knows', async () => {
  for (const knows of [true, false]) {
    const peer = new Peer()
    const asked: { path: string; at_ms: number; body: { candidates?: unknown[] } }[] = []
    let now_ms = 0
    const waits: { at_ms: number; done: () => void }[] = []
    const deps: MeetDeps = {
      fetch: async (input, init) => {
        asked.push({ path: String(input), at_ms: now_ms, body: JSON.parse(String(init?.body)) })
        if (String(input) !== '/api/direct') return Response.json({ candidates: [] })
        return Response.json({ id: 'm', answer: { type: 'answer', sdp: 'v=0' }, live: false })
      },
      connect: () => peer as unknown as RTCPeerConnection,
      now_ms: () => now_ms,
      wait: (ms) => new Promise((done) => waits.push({ at_ms: now_ms + ms, done })),
      timeout: () => new AbortController().signal,
    }
    const met = line_meet(deps, () => undefined)
    await settle()
    expect(asked.map((one) => [one.path, one.at_ms])).toEqual([['/api/direct', 0]])

    if (knows) {
      const candidate = { candidate: 'candidate:1 1 udp 1 192.0.2.1 5000 typ host' }
      const heard = peer.onicecandidate as unknown as (event: unknown) => void
      heard({ candidate: { ...candidate, toJSON: () => candidate } })
    }
    for (const to_ms of [first_more_ms, first_more_ms + 1200]) {
      now_ms = to_ms
      for (const wait of waits.splice(0)) {
        if (wait.at_ms <= now_ms) wait.done()
        else waits.push(wait)
      }
      await settle()
    }
    const more = asked.slice(1).map((one) => [one.at_ms, one.body.candidates?.length])
    const later = [first_more_ms + 1200, 0]
    expect(more).toEqual(knows ? [[first_more_ms, 1], later] : [later])
    peer.close()
    void met
  }
})

test('a computer that takes no second channel is given none', async () => {
  const { peer, pass, met } = meeting(false)
  await pass(150)
  expect(peer.channels.map((one) => one.label)).toEqual(['board'])
  peer.channels[0]!.open()
  const line = await met
  expect('line' in line).toBe(true)
  expect(peer.channels.length).toBe(1)
})

test('the second channel is opened after the answer, and the line waits for it', async () => {
  const { peer, pass, met } = meeting(true)
  await pass(150)
  peer.channels[0]!.open()
  await settle()
  expect(peer.channels.map((one) => one.label)).toEqual(['board', 'live'])
  let made = false
  void met.then(() => (made = true))
  await settle()
  expect(made).toBe(false)

  peer.channels[1]!.open()
  const line = await met
  if (!('line' in line)) throw new Error('no line')
  // A live connection it opens goes by the second channel; a ping by the first.
  line.line.socket('https://a.example/sync')
  expect(peer.channels[1]!.sent.length).toBe(1)
  expect(line.line.live_streams).toBe(1)
  line.line.ping()
  expect(peer.channels[0]!.sent.length).toBe(1)
  line.close()
})

// The steps counted from the start of the attempt, the whole from a moment later: now and then a
// line had opened a millisecond before its last step (2026-12-27).
test('a meeting took as long as its last step', async () => {
  const attempt = { start: -1 } as Attempt
  const { peer, pass, met } = meeting(true, attempt)
  await pass(150)
  peer.channels[0]!.open()
  await settle()
  peer.channels[1]!.open()
  const line = await met
  if (!('line' in line)) throw new Error('no line')
  expect([line.took_ms, attempt.steps!.live]).toEqual([151, 151])
  line.close()
})

test('a second channel that does not open in time is let go, and the line goes on', async () => {
  const { peer, pass, met, ended } = meeting(true)
  await pass(150)
  peer.channels[0]!.open()
  await settle()
  await pass(2000)
  const line = await met
  if (!('line' in line)) throw new Error('no line')
  expect(peer.channels[1]!.readyState).toBe('closed')
  line.line.socket('https://a.example/sync')
  expect(line.line.live_streams).toBe(0)
  expect(peer.channels[0]!.sent.length).toBe(1)
  expect(ended()).toBe(0)
  line.close()
})

test('a connection lost while the second channel is waited on makes no line', async () => {
  for (const lost of ['channel', 'peer'] as const) {
    const { peer, pass, met } = meeting(true)
    await pass(150)
    peer.channels[0]!.open()
    await settle()
    if (lost === 'peer') peer.connectionState = 'failed'
    else peer.channels[0]!.readyState = 'closed'
    await pass(2000)
    expect(await met).toEqual({ unmet: 'now' })
    expect(peer.closed).toBe(true)
  }
})

test('the second channel closing ends the line only while it carries a connection', async () => {
  const idle = meeting(true)
  await idle.pass(150)
  idle.peer.channels[0]!.open()
  await settle()
  idle.peer.channels[1]!.open()
  const quiet = await idle.met
  if (!('line' in quiet)) throw new Error('no line')
  idle.peer.channels[1]!.close()
  expect(quiet.line.ended).toBe(false)
  expect(idle.ended()).toBe(0)
  // What it opens next goes by the first.
  quiet.line.socket('https://a.example/sync')
  expect(idle.peer.channels[0]!.sent.length).toBe(1)
  quiet.close()

  const busy = meeting(true)
  await busy.pass(150)
  busy.peer.channels[0]!.open()
  await settle()
  busy.peer.channels[1]!.open()
  const carrying = await busy.met
  if (!('line' in carrying)) throw new Error('no line')
  const socket = carrying.line.socket('https://a.example/sync')
  const closed: number[] = []
  socket.onclose = (event) => closed.push((event as CloseEvent).code)
  busy.peer.channels[1]!.close()
  expect(carrying.line.ended).toBe(true)
  expect(busy.ended()).toBe(1)
  expect(busy.peer.closed).toBe(true)
  await settle()
  expect(closed).toEqual([1006])
})

test('the first channel can open before the remote description resolves', async () => {
  const { peer, pass, met } = meeting(false)
  peer.setRemoteDescription = async () => peer.channels[0]!.open()
  await pass(150)
  await pass(30_000)
  const result = await met
  expect('line' in result).toBe(true)
  if ('line' in result) result.close()
  expect(peer.closed).toBe(true)
})

// Meetings whose clock the test moves, each on a connection of its own.
function meetings() {
  const peers: Peer[] = []
  let now_ms = 0
  const waits: { at_ms: number; done: () => void }[] = []
  const deps: MeetDeps = {
    fetch: async () => Response.json({ id: 'm', answer: { type: 'answer', sdp: 'v=0' } }),
    connect: () => {
      const peer = new Peer()
      peers.push(peer)
      return peer as unknown as RTCPeerConnection
    },
    now_ms: () => now_ms,
    wait: (ms) => new Promise((done) => waits.push({ at_ms: now_ms + ms, done })),
    timeout: () => new AbortController().signal,
  }
  const pass = async (ms: number) => {
    for (let gone_ms = 0; gone_ms < ms; gone_ms += 50) {
      await settle()
      now_ms += 50
      for (const wait of waits.splice(0)) {
        if (wait.at_ms <= now_ms) wait.done()
        else waits.push(wait)
      }
    }
    await settle()
  }
  const gone = new AbortController()
  let ended = 0
  const met = line_meet_soon(deps, () => (ended += 1), gone.signal)
  return { peers, pass, met, gone, ended: () => ended }
}

// Found on an iPhone: a meeting begun before its Wi-Fi was up was waited out whole.
test('a slow meeting has a second beside it, and the first to open is the line', async () => {
  const { peers, pass, met, ended } = meetings()
  await pass(2400)
  expect(peers).toHaveLength(1)
  await pass(400)
  expect(peers).toHaveLength(2)
  peers[1]!.channels[0]!.open()
  const line = await met
  if (!('line' in line)) throw new Error('no line')

  // The first opens after all: it is closed, and the line goes on.
  peers[0]!.channels[0]!.open()
  await settle()
  expect(peers[0]!.closed).toBe(true)
  expect(line.line.ended).toBe(false)
  expect(ended()).toBe(0)
  peers[1]!.channels[0]!.close()
  expect(ended()).toBe(1)
})

test('a meeting that goes well has no second, and neither has one let go', async () => {
  const well = meetings()
  await well.pass(300)
  well.peers[0]!.channels[0]!.open()
  const line = await well.met
  await well.pass(5000)
  expect(well.peers).toHaveLength(1)
  if ('line' in line) line.close()
  expect(well.ended()).toBe(1)

  const left = meetings()
  await left.pass(300)
  left.gone.abort()
  await left.pass(5000)
  expect(left.peers).toHaveLength(1)
})

test('a network in the way is told as soon as the first meeting says so', async () => {
  const { peers, pass, met } = meetings()
  let said: unknown = null
  void met.then((one) => (said = one))
  await pass(11_900)
  expect(said).toBeNull()
  await pass(600)
  expect(said).toEqual({ why: 'computer_unseen' })
  await pass(3000)
  expect(peers.every((peer) => peer.closed)).toBe(true)
})

// Found on an iPhone back from another app: what either side learned after the first word was
// said once, at a moment its Wi-Fi had not yet woken, and the meeting went on without it.
// A computer not heard for a moment has not let the meeting go: the page asks again.
test('a waiting meeting asks again after an asking that went unheard', async () => {
  const peer = new Peer()
  const asked: Record<string, unknown>[] = []
  let now_ms = 0
  const waits: { at_ms: number; done: () => void }[] = []
  const deps: MeetDeps = {
    fetch: async (input, init) => {
      if (String(input) === '/api/direct') {
        return Response.json({ id: 'm', answer: { type: 'answer', sdp: 'v=0' }, live: false })
      }
      asked.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      if (asked.length === 1) return new Response('busy', { status: 503 })
      return Response.json({ candidates: [] })
    },
    connect: () => peer as unknown as RTCPeerConnection,
    now_ms: () => now_ms,
    wait: (ms) => new Promise((done) => waits.push({ at_ms: now_ms + ms, done })),
    timeout: () => new AbortController().signal,
  }
  const met = line_meet(deps, () => undefined)
  for (let i = 0; i < 4; i++) {
    await settle()
    now_ms += 1200
    for (const wait of waits.splice(0)) {
      if (wait.at_ms <= now_ms) wait.done()
      else waits.push(wait)
    }
    await settle()
  }
  expect(asked.length).toBeGreaterThan(1)
  expect(asked.map((one) => one.from)).toEqual(asked.map(() => 0))
  peer.close()
  void met
})

// A place the page finds while an asking is on its way is told at the next asking.
test('a place found while an asking is out is told at the next', async () => {
  const peer = new Peer()
  const asked: Record<string, unknown>[] = []
  let now_ms = 0
  const waits: { at_ms: number; done: () => void }[] = []
  const found = (n: number) => {
    const candidate = { candidate: `candidate:${n} 1 udp 1 192.0.2.${n} 5000 typ host` }
    const handler = peer.onicecandidate as (event: unknown) => void
    handler({ candidate: { ...candidate, toJSON: () => candidate } })
  }
  const deps: MeetDeps = {
    fetch: async (input, init) => {
      if (String(input) === '/api/direct') {
        return Response.json({ id: 'm', answer: { type: 'answer', sdp: 'v=0' }, live: false })
      }
      asked.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      if (asked.length === 1) found(2)
      return Response.json({ candidates: [] })
    },
    connect: () => peer as unknown as RTCPeerConnection,
    now_ms: () => now_ms,
    wait: (ms) => new Promise((done) => waits.push({ at_ms: now_ms + ms, done })),
    timeout: () => new AbortController().signal,
  }
  const met = line_meet(deps, () => undefined)
  for (let i = 0; i < 3; i++) {
    await settle()
    now_ms += 1200
    for (const wait of waits.splice(0)) {
      if (wait.at_ms <= now_ms) wait.done()
      else waits.push(wait)
    }
    await settle()
  }
  const told = asked.flatMap((one) => one.candidates as { candidate: string }[])
  expect(told.map((one) => one.candidate.split(' ')[0])).toEqual(['candidate:2'])
  peer.close()
  void met
})

test('a waiting meeting keeps saying where it is, and tells the next what it saw', async () => {
  const peer = new Peer()
  const stats = [
    { type: 'local-candidate', candidateType: 'host', address: 'a1b2c3d4-0000.local' },
    { type: 'local-candidate', candidateType: 'srflx', address: '2001:db8::7' },
    { type: 'remote-candidate' },
    { type: 'candidate-pair', state: 'failed', requestsSent: 9, responsesReceived: 0 },
  ]
  Object.assign(peer, { getStats: async () => new Map(stats.map((one, at) => [String(at), one])) })
  const asked: { path: string; body: Record<string, unknown> }[] = []
  let theirs = 0
  let now_ms = 0
  const waits: { at_ms: number; done: () => void }[] = []
  const saw: { said: string | null } = { said: null }
  const deps: MeetDeps = {
    fetch: async (input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      asked.push({ path: String(input), body })
      if (String(input) === '/api/direct') {
        return Response.json({ id: 'm', answer: { type: 'answer', sdp: 'v=0' }, live: false })
      }
      // The computer finds one place more on each asking, and says those since `from`.
      theirs += 1
      const found = Array.from({ length: theirs }, (_, at) => ({
        candidate: `candidate:${at} 1 udp 1 192.0.2.${at + 1} 5000 typ host`,
      }))
      return Response.json({ candidates: found.slice(Number(body.from)) })
    },
    connect: () => peer as unknown as RTCPeerConnection,
    now_ms: () => now_ms,
    wait: (ms) => new Promise((done) => waits.push({ at_ms: now_ms + ms, done })),
    timeout: () => new AbortController().signal,
    saw,
  }
  const pass = async (ms: number) => {
    await settle()
    now_ms += ms
    for (const wait of waits.splice(0)) {
      if (wait.at_ms <= now_ms) wait.done()
      else waits.push(wait)
    }
    await settle()
  }

  const met = line_meet(deps, () => undefined)
  for (let i = 0; i < 12; i++) await pass(1200)
  await pass(1000)
  expect(await met).toEqual({ why: 'web_only' })
  const more = asked.filter((one) => one.path === '/api/direct/more')
  expect(more.length).toBeGreaterThan(3)
  expect(more.length).toBeLessThanOrEqual(more_asks_max)
  // Each asks only for what it has not heard.
  expect(more.map((one) => one.body.from)).toEqual(more.map((_, at) => at))
  const counts = 'mine hnm=1 sv6=1; theirs 1; pairs 1 fail; sent 9 got 0 heard 0; online 1'
  expect(saw.said).toBe(counts)
  expect(saw.said!.length).toBeLessThanOrEqual(saw_chars_max)

  // The next meeting tells it, once.
  const next = new Peer()
  const connect = () => next as unknown as RTCPeerConnection
  const again = line_meet({ ...deps, connect }, () => undefined)
  await pass(200)
  const offers = asked.filter((one) => one.path === '/api/direct')
  expect(offers[0]!.body.saw).toBeUndefined()
  expect(offers[1]!.body.saw).toBe(counts)
  expect(saw.said).toBeNull()
  next.channels[0]!.open()
  await pass(10)
  expect('line' in (await again)).toBe(true)
})

test('the way a line went is said by kind, and never by address', async () => {
  const seen = (stats: Record<string, object>) =>
    way_seen({ getStats: async () => new Map(Object.entries(stats)) as unknown as RTCStatsReport })
  const pair = {
    type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.0042,
    localCandidateId: 'l', remoteCandidateId: 'r',
  }
  const ends = {
    l: { type: 'local-candidate', candidateType: 'prflx' },
    r: { type: 'remote-candidate', candidateType: 'host', address: '2001:db8::7' },
  }
  expect(await seen({ ...ends, p: pair })).toEqual({ way: 'ph', trip_ms: 4 })
  // The pair the browser names is the one it uses, whichever others also answered.
  const other = { ...pair, localCandidateId: 'x' }
  const transport = { type: 'transport', selectedCandidatePairId: 'q' }
  const two = { ...ends, p: other, q: pair, t: transport }
  expect(await seen(two)).toEqual({ way: 'ph', trip_ms: 4 })
  expect(await seen(ends)).toBeNull()
  const refuses = { getStats: () => Promise.reject(new Error('closed')) }
  expect(await way_seen(refuses)).toBeNull()
})

test('a clock put back while the meeting is on still says where the page is', async () => {
  const peer = new Peer()
  const more: { candidates?: { candidate: string }[] }[] = []
  let now_ms = 1000
  const waits: { at_ms: number; done: () => void }[] = []
  const deps: MeetDeps = {
    fetch: async (input, init) => {
      if (String(input) === '/api/direct') {
        const candidate = { candidate: 'candidate:1 1 udp 1 192.0.2.1 5000 typ host' }
        const heard = peer.onicecandidate as (event: unknown) => void
        heard({ candidate: { ...candidate, toJSON: () => candidate } })
        now_ms = -1000
        return Response.json({ id: 'm', answer: { type: 'answer', sdp: 'v=0' }, live: false })
      }
      more.push(JSON.parse(String(init?.body)) as { candidates?: { candidate: string }[] })
      return Response.json({ candidates: [] })
    },
    connect: () => peer as unknown as RTCPeerConnection,
    now_ms: () => now_ms,
    wait: (ms) => new Promise((done) => waits.push({ at_ms: now_ms + ms, done })),
    timeout: () => new AbortController().signal,
  }
  const met = line_meet(deps, () => undefined)
  await settle()
  now_ms += first_more_ms
  for (const wait of waits.splice(0)) {
    if (wait.at_ms <= now_ms) wait.done()
    else waits.push(wait)
  }
  await settle()
  expect(more).toHaveLength(1)
  expect(more[0]?.candidates?.length).toBe(1)
  peer.close()
  void met
})
