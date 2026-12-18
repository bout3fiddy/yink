// Roads.tla, from the page's line_meet to DirectPeers.meet and DirectPeers.more.
// Only the clock, the two RTC implementations and the delivery of HTTP replies are ours.
import { afterEach, expect, test } from 'bun:test'
import { candidates_max, DirectPeers, type Candidate, type Rtc } from '../server/direct'
import { PartsJoiner } from '../shared/line_parts'
import { frame, frame_decode, type Frame } from '../shared/relay_frames'
import { VirtualTime } from '../simulation/virtual_time'
import { tick } from './direct_line_fixture'
import { line_meet, more_asks_max, open_timeout_ms, type MeetDeps, type Met } from './direct_meet'

const device = 'ab'.repeat(32)
const origin = 'https://handshake.example'
const local = 'http://127.0.0.1:1'
const offer = { type: 'offer', sdp: 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n' }
const answer = { type: 'answer', sdp: 'v=0' }
const place = (n: number): Candidate => ({
  candidate: `candidate:${n} 1 udp 100 192.0.2.${n} ${40000 + n} typ host`,
  sdpMid: '0',
})
const places = Array.from({ length: candidates_max }, (_, i) => place(i + 1))
type Poll = { id: string; candidates: Candidate[]; from: number }

class Channel {
  readyState = 'connecting'
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  readonly frames: Frame[] = []
  private readonly parts = new PartsJoiner()
  constructor(readonly label: string) {}
  open() {
    this.readyState = 'open'
    this.onopen?.()
  }
  close() {
    this.readyState = 'closed'
    this.onclose?.()
  }
  send(bytes: Uint8Array) {
    const whole = this.parts.take(bytes)
    if (whole === null) return
    const decoded = frame_decode(whole)
    if ('refused' in decoded) throw new Error(decoded.refused)
    this.frames.push(decoded)
  }
}

class Meeting {
  private readonly time = new VirtualTime()
  private readonly waits: { at: number; done: () => void }[] = []
  readonly board = new Channel('board')
  readonly live = new Channel('live')
  readonly page: Candidate[] = []
  readonly mac: Candidate[] = []
  readonly polls: Poll[] = []
  readonly times: number[] = []
  ended = 0
  id = ''
  mac_found: (one: Candidate) => void = () => {}
  apply: (one: Candidate) => Promise<void> = async () => {}
  readonly peer = {
    localDescription: offer,
    createOffer: async () => offer,
    setLocalDescription: async () => {},
    setRemoteDescription: async () => {},
    createDataChannel: (label: string) => {
      if (label === 'board') return this.board
      this.live.open()
      return this.live
    },
    onicecandidate: null as null | ((event: unknown) => void),
    addIceCandidate: async (one: Candidate) => { this.page.push(one) },
    close: () => this.board.close(),
  }

  private rtc(): Rtc {
    const events = { subscribe: () => {} }
    return {
      connect: () => ({
        localDescription: answer,
        connectionState: 'new',
        createAnswer: async () => answer,
        setLocalDescription: async () => {},
        setRemoteDescription: async () => {},
        onIceCandidate: { subscribe: (heard) => { this.mac_found = heard } },
        onDataChannel: events,
        connectionStateChange: events,
        addIceCandidate: async (one) => {
          this.mac.push(one)
          await this.apply(one)
        },
        close: async () => {},
      }),
    }
  }

  readonly peers = new DirectPeers({
    time: this.time,
    paired: () => true, log: () => {}, stun: [],
    rtc: async () => this.rtc(),
  })

  more = async (poll: Poll): Promise<Response> => {
    const found = await this.peers.more(device, poll.id, poll.candidates, poll.from)
    return found === null
      ? Response.json({ code: 'meeting_over' }, { status: 404 })
      : Response.json({ candidates: found })
  }
  deliver = this.more

  private readonly deps: MeetDeps = {
    now_ms: () => this.time.elapsed_ms(),
    wait: (ms) => new Promise((done) => this.waits.push({ at: this.time.elapsed_ms() + ms, done })),
    timeout: () => new AbortController().signal,
    connect: () => this.peer as unknown as RTCPeerConnection,
    fetch: async (path, init) => {
      const body = JSON.parse(String(init?.body))
      if (path === '/api/direct') {
        const met = await this.peers.meet(device, local, origin, body.offer)
        if (!met || 'full' in met) throw new Error('meeting refused')
        this.id = met.id
        return Response.json(met)
      }
      if (path !== '/api/direct/more' || init?.method !== 'POST') throw new Error('bad poll')
      this.polls.push(body)
      this.times.push(this.time.elapsed_ms())
      return this.deliver(body)
    },
  }
  readonly met: Promise<Met> = line_meet(this.deps, () => { this.ended++ })

  find(...all: Candidate[]) {
    for (const one of all) this.peer.onicecandidate?.({ candidate: { ...one, toJSON: () => one } })
  }

  // Move to the next requested wake, so a change of retry delay cannot mask a lost frame.
  async next() {
    await tick()
    const next_ms = Math.min(...this.waits.map((one) => one.at))
    expect(Number.isFinite(next_ms)).toBe(true)
    this.time.advance(next_ms - this.time.elapsed_ms())
    for (const wait of this.waits.splice(0)) {
      if (wait.at === this.time.elapsed_ms()) wait.done()
      else this.waits.push(wait)
    }
    await tick()
    return this.time.elapsed_ms()
  }

  async stop() {
    this.board.close()
    const result = await this.met
    if ('line' in result) result.close()
    await this.peers.stop()
  }
}

let meeting: Meeting
async function start() {
  meeting = new Meeting()
  expect(await meeting.next()).toBe(150)
  expect(meeting.peers.size).toBe(1)
  return meeting
}
afterEach(async () => meeting.stop())

test('an unheard poll retries on the same meeting with places found since', async () => {
  const m = await start()
  m.deliver = async () => new Response(null, { status: 503 })
  await m.next()
  m.find(place(1))
  m.deliver = m.more
  await m.next()
  expect(m.polls).toEqual([
    { id: m.id, candidates: [], from: 0 },
    { id: m.id, candidates: [place(1)], from: 0 },
  ])
  expect(m.mac).toEqual([place(1)])
  expect(m.ended).toBe(0)
})

test('misses back off, then a reply restores the ordinary poll interval', async () => {
  const m = await start()
  m.deliver = async () => { throw new Error('offline') }
  await m.next()
  m.deliver = async () => new Response(null, { status: 503 })
  await m.next()
  m.deliver = m.more
  await m.next()
  await m.next()
  expect(m.times).toEqual([1350, 3750, 8550, 9750])
  expect(m.peers.size).toBe(1)
  expect(m.board.readyState).toBe('connecting')
})

test('only the snapshot in a successful poll is acknowledged', async () => {
  const m = await start()
  const reply = Promise.withResolvers<Response>()
  m.find(place(1))
  m.mac_found(place(3))
  m.deliver = () => reply.promise
  await m.next()
  expect(m.polls).toHaveLength(1)
  m.find(place(2))
  reply.resolve(await m.more(m.polls[0]!))
  m.deliver = m.more
  await m.next()
  expect(m.polls).toEqual([
    { id: m.id, candidates: [place(1)], from: 0 },
    { id: m.id, candidates: [place(2)], from: 1 },
  ])
  expect(m.mac).toEqual([place(1), place(2)])
  expect(m.page).toEqual([place(3)])
})

test('a lost answer leaves both cursors intact and the retry spends only the tail', async () => {
  const m = await start()
  m.find(...places.slice(0, 17))
  m.mac_found(place(40))
  m.deliver = async (poll) => {
    await m.more(poll)
    throw new Error('reply lost')
  }
  await m.next()
  expect(m.mac).toEqual(places.slice(0, 17))
  m.find(...places.slice(17))
  m.mac_found(place(41))
  m.deliver = m.more
  await m.next()
  await m.next()
  expect(m.polls).toEqual([
    { id: m.id, candidates: places.slice(0, 17), from: 0 },
    { id: m.id, candidates: places, from: 0 },
    { id: m.id, candidates: [], from: 2 },
  ])
  expect(m.mac).toEqual(places)
  expect(m.page).toEqual([place(40), place(41)])
  expect(await m.peers.more(device, m.id, [place(33)], 2)).toBeNull()
})

test('an original and a retry together may fill the last two places', async () => {
  const m = await start()
  const send = (batch: Candidate[]) => m.peers.more(device, m.id, batch, 0)
  const first = places.slice(0, -2)
  expect(await send(first)).toEqual([])
  const release = Promise.withResolvers<void>()
  m.apply = () => release.promise
  const original = send(places.slice(-2, -1))
  await tick()
  expect(m.mac).toEqual(places.slice(0, -1))
  const retry = send(places.slice(-2))
  release.resolve()
  expect(await Promise.all([original, retry])).toEqual([[], []])
  expect(m.mac).toEqual(places)
  expect(await send([place(33)])).toBeNull()
})

test('a later poll may replay a whole frame after another was accepted', async () => {
  const m = await start()
  const send = (batch: Candidate[]) => m.peers.more(device, m.id, batch, 0)
  const first = places.slice(0, 17)
  expect(await send(first)).toEqual([])
  expect(await send(places.slice(17))).toEqual([])
  expect(await send(structuredClone(first))).toEqual([])
  expect(m.mac).toEqual(places)
})

test('a line opened during a poll carries live and board frames in one id space', async () => {
  const m = await start()
  const reply = Promise.withResolvers<Response>()
  m.deliver = () => reply.promise
  await m.next()
  m.board.open()
  const met = await m.met
  if (!('line' in met)) throw new Error('no line')
  reply.reject(new Error('offline'))
  await m.next()
  expect(m.polls).toHaveLength(1)
  expect(m.ended).toBe(0)
  expect(met.line.ended).toBe(false)
  const read = met.line.fetch(new Request(origin + '/api/status')).catch(() => null)
  met.line.socket(origin + '/sync')
  const [request, end] = m.board.frames
  const [opening] = m.live.frames
  expect(request?.type).toBe(frame.request)
  expect(end).toEqual({ type: frame.end, id: request!.id })
  expect(opening?.type).toBe(frame.ws_open)
  expect(request!.id).toBeGreaterThan(0)
  expect(opening!.id).toBeGreaterThan(0)
  expect(opening!.id).not.toBe(request!.id)
  met.close()
  expect(await read).toBeNull()
  expect(m.ended).toBe(1)
})

test('the opening deadline still owns a meeting with no replies', async () => {
  const m = await start()
  m.deliver = async () => { throw new Error('offline') }
  let now = 0
  for (let n = 0; n <= more_asks_max && m.board.readyState === 'connecting'; n++) {
    now = await m.next()
  }
  expect(now).toBe(150 + open_timeout_ms)
  expect(m.board.readyState).toBe('closed')
  expect(await m.met).toEqual({ why: 'computer_unseen' })
  expect(m.times.length).toBeGreaterThan(1)
  expect(m.times.at(-1)!).toBeLessThanOrEqual(150 + open_timeout_ms)
  expect(m.ended).toBe(0)
})
