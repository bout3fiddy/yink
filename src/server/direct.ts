// A paired device's own way to this computer, with no handshake server in it: the device's page
// asks, through the handshake server, to be met (POST /api/direct, an offer), and this computer
// answers with where it can be found. The two then find each other across the internet and open a
// channel between them, encrypted between the two, which carries everything the page asks from then
// on (direct_line.ts). The handshake server carries the meeting and nothing after it; it is still
// trusted for the meeting itself, and for the app it serves, as it was. Only a paired device is
// answered, only through the handshake server's own listener, and what its line carries is judged
// again at the relay listener, as anything from elsewhere is.

import { history_max, history_ms, type Attempt } from '../shared/line_history'
import { elapsed_monotonic_ms, type Time } from '../shared/time'
import { grant_end, grant_open, grant_timer, type Grant } from './grant'
import { assert } from '../shared/assert'
import { direct_why, found_in, found_read, type Found, type Why } from '../shared/direct_why'
import { lane_label } from '../shared/line_lanes'
import { part_bytes_max, whole_bytes_max } from '../shared/line_parts'
import { candidates_max, LineFrames } from '../shared/line_poll'
import { DirectLine } from './direct_line'

export { candidates_max }
export const direct_path = '/api/direct'
export const direct_more_path = '/api/direct/more'

export const peers_max = 64
// The pages of one device that have a line at once: its tabs, each with its own.
export const peers_per_device_max = 16
// A meeting that has not become a channel by now is given up: both sides try for less long.
export const unopened_ms_max = 20_000
const sweep_ms = 5_000
const sdp_chars_max = 16 * 1024
const candidate_chars_max = 512
// What a second channel may bring before the first has made the line: a connection's opening
// and its first words.
const early_parts_max = 32
const stun_default = ['stun:stun.cloudflare.com:3478']
// A server that says where this computer is seen, and did not answer: it is not asked again
// for this long, since each asking holds a meeting up until the library gives up on it.
const stun_slow_ms = 2000
const stun_rest_ms = 5 * 60_000

// As much of werift as is used: a test may give another.
type Channel = {
  readonly label: string
  readonly readyState: string
  send(data: Buffer): void
  close(): void
  readonly onMessage: { subscribe(heard: (data: string | Buffer) => void): unknown }
  readonly stateChanged: { subscribe(heard: (state: string) => void): unknown }
}

export type CheckResult = { received: boolean; replied: boolean }
type Connection = {
  checks?(): CheckResult | undefined
  readonly whole_frames?: boolean
  readonly localDescription: { type: string; sdp: string } | null
  readonly connectionState: string
  setRemoteDescription(description: { type: 'offer'; sdp: string }): Promise<void>
  createAnswer(): Promise<{ type: string; sdp: string }>
  setLocalDescription(description: { type: string; sdp: string }): Promise<unknown>
  addIceCandidate(candidate: Candidate): Promise<void>
  close(): Promise<void>
  // Closes it, telling the page first: for a computer that stops, and may soon be back.
  leave?(): Promise<void>
  readonly onDataChannel: { subscribe(heard: (channel: Channel) => void): unknown }
  readonly onIceCandidate: { subscribe(heard: (candidate: unknown) => void): unknown }
  readonly connectionStateChange: { subscribe(heard: (state: string) => void): unknown }
}

export type Rtc = { connect(stun: readonly string[]): Connection }

// A way in from outside, as the home router gives one: port_map.ts, or a test's own. It is
// opened to a port of this computer's, at the address a server outside saw the computer at.
export type WayIn = { readonly address: string; readonly port: number; readonly internal: number }
export type Ways<W extends WayIn = WayIn> = {
  look(): Promise<void>
  open(internal: number, seen: string): Promise<W | null>
  renew(way: W): Promise<boolean>
  close(way: W): Promise<void>
}

export type Candidate = { candidate: string; sdpMid?: string; sdpMLineIndex?: number }

export type DirectDeps = {
  readonly time: Time
  readonly log: (line: string) => void
  // Whether a device's token is still paired: a line is closed once it is not.
  readonly paired: (token: string) => boolean
  readonly stun?: readonly string[]
  readonly rtc?: () => Promise<Rtc>
  // How a meeting ended, once for each: its channel opened, or why it did not (direct_tally.ts).
  readonly tallied?: (how: Ended) => void
  // Each line as it opens and closes, and each meeting that became none (direct_log.ts).
  readonly told?: (event: LineEvent) => unknown
  readonly prune?: () => void
  // The home router's ways in (port_map.ts), where it gives any.
  readonly ways?: Ways
}

// A meeting's end as it is counted: where either side was found is never kept, only which.
export type Ended = 'opened' | Why

export type LineEvent = {
  readonly device: string
  // `saw`: what a page saw of its last meeting that did not open, as it said with its next.
  readonly what: 'opened' | 'closed' | 'unopened' | 'saw' | 'exchange' | 'device'
  readonly meeting?: string
  readonly checks?: CheckResult
  readonly attempt?: Attempt
  readonly recovery_ms?: number
  readonly failures?: number
  readonly why?: string
  readonly lasted_ms?: number
  // For a meeting that did not open: where each side said it was, by kind alone (sides_said).
  readonly sides?: string
}

// What a page may say it saw: a few counts, in words of its own (client/direct_meet.ts).
export const saw_chars_max = 120
const saw_shape = /^[a-z0-9 ;=/.-]{1,120}$/

type Peer = {
  release?: (() => void) | null
  readonly id: string
  readonly device: string
  readonly connection: Connection
  readonly made_ms: number
  // Where this computer can be found, as it learns it: the page asks for those it lacks.
  readonly found: Candidate[]
  // Where the page said it can be found, in its offer and after, by kind alone.
  readonly page: Found[]
  // Places the page has sent since the offer, numbered once at admission.
  readonly frames: LineFrames
  // The channels can arrive before the description has finished gathering.
  channels: Channels
  answer:
    | { phase: 'gathering' | 'mapping' | 'closed' }
    | { phase: 'answered'; way: WayIn | null }
}

type Channels =
  | { phase: 'waiting'; live: null }
  | { phase: 'buffering'; live: Channel; early: Uint8Array[]; bytes: number }
  | { phase: 'attached'; live: Channel | null; line: DirectLine }

// `live`: this computer takes a second channel for a line's live connections
// (shared/line_lanes.ts). A page opens one only where it is said.
export type Met = { id: string; answer: { type: 'answer'; sdp: string }; live: true }
// A device with a line open for each page it may have: one more is not met until one closes.
export type Full = { readonly full: true }
const full: Full = { full: true }

// A check that a place is reachable, as it came: its bytes, and the name it gives.
type Check = { readonly bytes: Uint8Array; readonly name: unknown }

// Whether a check is the page's own: it names this meeting, and is sealed with the meeting's
// secret, which only the page was told. The library answers a check whoever sent it, and takes
// its sender for a place the page may be at: with a way in open, that would be anyone on the
// internet, answered ten bytes for each of theirs.
export function check_proved(
  name: string,
  secret: string,
  check: Check,
  sealed: (bytes: Buffer, secret: Buffer) => unknown,
): boolean {
  assert(typeof sealed === 'function', 'a way to tell a seal')
  assert(name.length > 0 && secret.length > 0, 'a meeting has its name and its secret')
  if (typeof check.name !== 'string' || !check.name.startsWith(`${name}:`)) return false
  return sealed(Buffer.from(check.bytes), Buffer.from(secret, 'utf8')) !== undefined
}

// The part of the library that hears checks, as much of it as is held to the rule above.
type Hearing = {
  readonly localUsername: string
  readonly localPassword: string
  handleBindingRequest(
    protocol: unknown,
    check: { getAttributeValue(name: string): unknown },
    from: unknown,
    bytes: Uint8Array,
  ): Promise<void>
}

// From here on, the library hears only the checks that are proved: any other is dropped
// unanswered, before the library has made anything of it. This reaches into the library, which
// has no such rule of its own to switch on: should it change shape, no meeting is made at all
// rather than one that answers strangers, and direct.test.ts says so.
function checks_guard(hearing: Hearing, sealed: (bytes: Buffer, secret: Buffer) => unknown): void {
  const heard = hearing.handleBindingRequest
  assert(typeof heard === 'function', 'the library hears checks where it did')
  assert(typeof hearing.localUsername === 'string', 'and names its meetings as it did')
  hearing.handleBindingRequest = async (protocol, check, from, bytes) => {
    const name = hearing.localUsername
    const secret = hearing.localPassword
    if (typeof secret !== 'string' || name === '' || secret === '') return
    const one = { bytes, name: check.getAttributeValue('USERNAME') }
    if (!check_proved(name, secret, one, sealed)) return
    await heard.call(hearing, protocol, check, from, bytes)
  }
}

async function rtc_werift(): Promise<Rtc> {
  const { RTCPeerConnection, parseMessage } = await import('werift')
  assert(typeof RTCPeerConnection === 'function', 'the library is here')
  assert(typeof parseMessage === 'function', 'and its way to tell a seal')
  return {
    connect: (stun) => {
      // Never a relay of someone else's: only a server that says where this computer is seen,
      // and none but those named, where the library would ask one of its own choosing.
      const made = new RTCPeerConnection({
        iceServers: stun.map((urls) => ({ urls })),
        iceUseDefaultStunServer: false,
        iceUseLinkLocalAddress: false,
      })
      // The library is ready to hear once it has the page's offer, and listens only later,
      // when this computer answers: guarded between the two.
      const offered = made.setRemoteDescription.bind(made)
      made.setRemoteDescription = async (offer) => {
        await offered(offer)
        const hearings = made.iceTransports.map((one) => one.connection as unknown as Hearing)
        assert(hearings.length > 0, 'a meeting offered has where it hears checks')
        for (const hearing of hearings) checks_guard(hearing, parseMessage)
      }
      const connection = made as unknown as Connection
      connection.checks = () => {
        const pairs = made.iceTransports.flatMap((ice) => ice.connection.checkList)
        return {
          received: pairs.some((pair) => pair.requestsReceived > 0),
          replied: pairs.some((pair) => pair.responsesSent > 0),
        }
      }
      return connection
    },
  }
}

export class DirectPeers {
  private readonly peers = new Map<string, Peer>()
  // A retired peer can no longer speak, but its process still occupies a slot until exit.
  private readonly retiring = new Map<Promise<void>, { device: string; claimed: boolean }>()
  readonly worker: Grant
  private rtc: Promise<Rtc> | null = null
  private get stopped() { return this.worker.signal.aborted }
  // Until when the server that says where this computer is seen is left unasked.
  private stun_rest_until_ms = 0

  constructor(private readonly deps: DirectDeps) {
    assert(typeof deps.paired === 'function', 'a line is only ever a paired device own')
    this.worker = grant_open({ kind: 'worker', id: 'direct', time: deps.time })
    this.worker.own(() => { for (const peer of this.peers.values()) this.close(peer, null) })
    const tick = () => { this.sweep(); grant_timer(this.worker, tick, sweep_ms) }
    grant_timer(this.worker, tick, sweep_ms)
  }

  get size(): number {
    return this.peers.size
  }

  lines(): number {
    const open = [...this.peers.values()].filter((p) => p.channels.phase === 'attached').length
    assert(open <= this.peers.size && open <= peers_max, 'the lines are among the meetings')
    return open
  }

  // How many live connections cross by their lines' second channels.
  live_streams(): number {
    let count = 0
    for (const { channels } of this.peers.values()) {
      if (channels.phase === 'attached') count += channels.line.live_streams
    }
    assert(count >= 0, 'the connections are counted')
    return count
  }

  // Whether this computer can meet a device at all: asked once, before the handshake server is told
  // that it carries nothing of this board. A computer that cannot keeps the handshake server's
  // carrying.
  async able(): Promise<boolean> {
    assert(!this.stopped, 'a stopped computer is not asked')
    try {
      this.rtc ??= (this.deps.rtc ?? rtc_werift)()
      const made = (await this.rtc).connect([])
      assert(typeof made.close === 'function', 'what the library makes can be closed')
      await made.close()
      return !this.stopped
    } catch (error) {
      this.rtc = null
      this.deps.log(`direct: this computer cannot meet devices itself: ${(error as Error).message}`)
      return false
    }
  }

  // A device asks to be met. `local` is the relay listener and `origin` the handshake server's
  // address: what the line carries arrives there as from a page of that address.
  async meet(
    device: string, local: string, origin: string, offer: unknown, grant?: Grant,
  ): Promise<Met | Full | null> {
    assert(/^[0-9a-f]{64}$/.test(device), 'only a device by its token is met')
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(local), 'a line ends at the relay listener')
    assert(origin.startsWith('https://'), 'a device is met from a page of the handshake server')
    assert(!grant || grant.kind === 'device', 'only a device asks to meet')
    const sdp = offer_read(offer)
    const ended = () => this.stopped || !(grant?.live ?? this.deps.paired(device))

    if (sdp === null || ended()) return null

    this.rtc ??= (this.deps.rtc ?? rtc_werift)()
    const rtc = await this.rtc

    // Looked at after the wait, with nothing between the look and the meeting being kept: two
    // askings at once are counted one after the other.
    if (ended()) return null
    if (!this.room_make(device)) return full
    if (!this.slot_free(device)) {
      const prior = this.replacement(device)
      if (!prior) return null
      await prior
      if (ended() || !this.slot_free(device)) return null
    }

    const made_at_ms = elapsed_monotonic_ms(this.deps.time)
    const asks = made_at_ms >= this.stun_rest_until_ms
    void this.deps.ways?.look()
    const connection = this.connect(rtc, asks)
    if (!connection) return null
    const id = crypto.randomUUID()
    const made_ms = elapsed_monotonic_ms(this.deps.time)
    const page = found_in(sdp)
    assert(page.length <= candidates_max, 'an offer names few places')
    const found: Candidate[] = []
    const peer: Peer = {
      id, device, connection, made_ms, found, page, frames: new LineFrames(candidates_max),
      answer: { phase: 'gathering' },
      channels: { phase: 'waiting', live: null },
    }
    this.peers.set(id, peer)
    peer.release = grant?.own(() => this.close(peer, 'unpaired'))
    if (peer.release === null) return null
    assert(this.peers.size <= peers_max, 'the devices met at once are few')

    this.listen(peer, local, origin)
    try {
      await connection.setRemoteDescription({ type: 'offer', sdp })
      if (!this.current(peer)) return null
      const offered = await connection.createAnswer()
      if (!this.current(peer)) return null
      await connection.setLocalDescription(offered)
      if (!this.current(peer)) return null
      if (asks) this.stun_judge(peer, elapsed_monotonic_ms(this.deps.time) - made_at_ms)
      const answer = connection.localDescription
      assert(answer !== null && answer.type === 'answer', 'an offer taken is answered')
      const said = await this.way_open(peer, answer.sdp)
      if (!this.current(peer)) return null
      if (peer.answer.phase !== 'answered') peer.answer = { phase: 'answered', way: null }
      return { id, answer: { type: 'answer', sdp: said }, live: true }
    } catch (error) {
      // An offer this computer cannot answer is the page's mistake: the meeting is off.
      this.close(peer, `an offer not answered: ${(error as Error).message.slice(0, 120)}`)
      return null
    }
  }

  private listen(peer: Peer, local: string, origin: string): void {
    assert(this.peers.get(peer.id) === peer, 'the meeting owns the connection')
    assert(peer.answer.phase === 'gathering', 'listen before accepting the offer')
    const { connection } = peer
    connection.onIceCandidate.subscribe((found) => {
      const candidate = candidate_read(found)
      if (candidate !== null && peer.found.length < candidates_max) peer.found.push(candidate)
    })
    connection.onDataChannel.subscribe((channel) => this.channel_take(peer, channel, local, origin))
    connection.connectionStateChange.subscribe((state) => {
      if (state === 'failed' || state === 'closed') this.close(peer, null)
    })
  }

  // A server outside saw this computer come from an address, by a port the router chose for
  // that one asking. A way in to the same port of the computer's is asked of the router, and
  // the answer then says the computer can be found at that address by the router's port too:
  // one place more, and nothing it said before is touched. With no router that gives ways, or
  // none at that address, the answer is as it was. The way is the meeting's, and is given
  // back when the meeting ends.
  private async way_open(peer: Peer, sdp: string): Promise<string> {
    const ways = this.deps.ways
    assert(peer.answer.phase !== 'answered', 'a meeting is given a way once')
    assert(typeof sdp === 'string' && sdp.length > 0, 'an answer is a description')
    // A meeting already over, as one whose connection failed while it was answered, asks none.
    if (peer.answer.phase === 'closed') return sdp
    const lines = sdp.split('\r\n')
    // Seen from outside at an address of the kind a home router has ways in at.
    const at = lines.findIndex((line) => {
      const place = place_read(line.replace(/^a=/, ''))
      return place?.base_port != null && /^\d+(\.\d+){3}$/.test(place.address)
    })
    if (ways === undefined || at < 0) return sdp
    const seen = place_read(lines[at]!.replace(/^a=/, ''))!
    assert(seen.base_port !== null, 'a place seen from outside has the port it was seen by')
    peer.answer = { phase: 'mapping' }
    const way = await ways.open(seen.base_port, seen.address).catch(() => null)
    if (way === null) return sdp
    if (this.peers.get(peer.id) !== peer) {
      void ways.close(way).catch(() => undefined)
      return sdp
    }
    peer.answer = { phase: 'answered', way }
    // The router gave the very port the server outside saw: the answer says it already.
    if (way.port === seen.port || way.address !== seen.address) return sdp
    const line = place_moved(lines[at]!, way.port)
    const mid = peer.found[0]
    if (peer.found.length < candidates_max) {
      peer.found.push({ ...mid, candidate: line.replace(/^a=/, '') })
    }
    lines.splice(at + 1, 0, line)
    assert(lines.length === sdp.split('\r\n').length + 1, 'one place more is said')
    return lines.join('\r\n')
  }

  // A meeting held up with nothing learned from outside: the server asked did not answer. The
  // next meetings go without it for a while, by the addresses this computer has of its own.
  private stun_judge(peer: Peer, took_ms: number): void {
    assert(took_ms >= 0 && Number.isFinite(took_ms), 'a meeting took some time')
    const seen = peer.found.some((one) => / typ (srflx|prflx) /.test(`${one.candidate} `))
    if (seen || took_ms < stun_slow_ms) return
    this.stun_rest_until_ms = elapsed_monotonic_ms(this.deps.time) + stun_rest_ms
    this.deps.log('direct: no answer from outside on where this computer is; not asked for a while')
  }

  // The library or the home router can finish after this device was forgotten.
  // Stop once, even when the answer, another candidate and shutdown cross.
  private current(peer: Peer): boolean {
    if (this.peers.get(peer.id) !== peer) return false
    assert(peer.answer.phase !== 'closed', 'only live meetings remain in the map')
    // A grant removes the peer synchronously. An independent caller supplies only paired.
    if (peer.release || this.deps.paired(peer.device)) return true
    this.close(peer, 'unpaired')
    return false
  }

  // More of where the page can be found, and what this computer has found since `from`. Null
  // for a meeting that is not this device's, or is over.
  async more(
    device: string,
    id: string,
    theirs: unknown,
    from: unknown,
  ): Promise<Candidate[] | null> {
    assert(/^[0-9a-f]{64}$/.test(device), 'only a device by its token adds to a meeting')
    assert(typeof id === 'string', 'a meeting is named by its id')
    const peer = this.peers.get(id)

    if (peer === undefined || peer.device !== device || !this.current(peer)) return null
    if (!Array.isArray(theirs) || typeof from !== 'number') return null
    if (!Number.isInteger(from) || from < 0) return null
    const batch: Candidate[] = []
    for (const one of theirs) {
      const candidate = candidate_read(one)
      if (candidate === null || !place_allowed(candidate.candidate)) return null
      batch.push(candidate)
    }
    // Reserve frame ids at admission, before RTC work: retries and concurrent polls count once.
    const fresh = peer.frames.reserve(batch)
    if (fresh === null) return null
    assert(peer.frames.size <= candidates_max, 'a page says few places it can be found at')

    for (const { value: candidate } of fresh) {
      const read = found_read(candidate.candidate)
      if (read !== null) peer.page.push(read)
      assert(peer.page.length <= 2 * candidates_max, 'what the page said stays bounded')
      // One the library cannot read is passed over: the others may still lead here.
      await peer.connection.addIceCandidate(candidate).catch(() => undefined)
      if (!this.current(peer)) return null
    }

    assert(peer.found.length <= candidates_max, 'what was found is bounded')
    return peer.found.slice(from)
  }

  private connect(rtc: Rtc, asks: boolean): Connection | null {
    assert(!this.stopped, 'only a running board starts a peer')
    assert(this.peers.size + this.retiring.size < peers_max, 'the child has a free slot')
    try {
      return rtc.connect(asks ? (this.deps.stun ?? stun_default) : [])
    } catch {
      this.deps.log('direct: could not start a peer')
      return null
    }
  }

  // At most one replacement may wait on a given retirement. It must check both limits
  // again after the wait, as another meeting can get there first.
  private replacement(device: string): Promise<void> | null {
    assert(this.retiring.size <= peers_max, 'every retiring peer was admitted')
    for (const [done, prior] of this.retiring) {
      if (prior.device !== device || prior.claimed) continue
      prior.claimed = true
      return done
    }
    return null
  }

  private slot_free(device: string): boolean {
    const total = this.peers.size + this.retiring.size
    assert(total <= peers_max, 'the table and the retiring children share one limit')
    if (total === peers_max) return false
    let held = 0
    for (const owner of this.retiring.values()) if (owner.device === device) held++
    for (const peer of this.peers.values()) if (peer.device === device) held++
    assert(held <= peers_per_device_max, 'all the device’s resources are counted')
    return held < peers_per_device_max
  }

  // Whether a device has room for one more meeting. A meeting of its own that never opened
  // makes way for a newer; a line that is open is never closed for another, or the page that
  // lost it would ask again and close the next, without end.
  private room_make(device: string): boolean {
    assert(peers_per_device_max >= 1 && peers_per_device_max < peers_max, 'room for others')
    const mine = [...this.peers.values()].filter((peer) => peer.device === device)
    const unopened = mine.filter((peer) => peer.channels.phase !== 'attached')
    // The map already visits meetings in admission order, including ties on the clock.
    let held = mine.length
    while (held >= peers_per_device_max && unopened.length > 0) {
      this.close(unopened.shift()!, 'a newer meeting')
      held -= 1
    }
    assert(held >= 0 && held <= mine.length, 'only its own meetings made way')
    return held < peers_per_device_max
  }

  private channel_take(peer: Peer, channel: Channel, local: string, origin: string): void {
    assert(/^[0-9a-f]{64}$/.test(peer.device), 'a channel is its device own')
    assert(local.startsWith('http://127.0.0.1:'), 'a line ends at the relay listener')
    if (!this.current(peer)) return channel.close()
    if (channel.label === lane_label.live) return this.live_take(peer, channel)
    // One channel makes the line: another, or one by another name, is not ours.
    const before = peer.channels
    if (before.phase === 'attached' || channel.label !== lane_label.board) return channel.close()

    const line = new DirectLine({
      local,
      origin,
      device: peer.device,
      whole_frames: peer.connection.whole_frames === true,
      send: (part, lane) => {
        // A channel may refuse what it is given, as one whose far side said it takes only
        // small messages: the line ends, and nothing of it reaches whoever was sending.
        // It ends once the sender has gone on: never from inside its own sending.
        if (!this.current(peer)) return
        const by = lane === 'live' ? peer.channels.live : channel
        try {
          if (by?.readyState === 'open') by.send(Buffer.from(part))
        } catch {
          queueMicrotask(() => this.close(peer, 'the channel took no more'))
        }
      },
      drop: (reason) => this.close(peer, reason),
      now_ms: () => elapsed_monotonic_ms(this.deps.time),
    })
    peer.channels = { phase: 'attached', live: before.live, line }
    this.deps.log(`direct: a device is here by its own line (${this.lines()} now)`)
    this.deps.tallied?.('opened')
    this.deps.told?.({
      device: peer.device, what: 'opened', meeting: peer.id.slice(0, 8),
      checks: peer.connection.checks?.(),
      lasted_ms: elapsed_monotonic_ms(this.deps.time) - peer.made_ms,
    })
    if (before.phase === 'buffering') {
      for (const part of before.early) {
        this.live_heard(peer, part)
        if (peer.answer.phase === 'closed') return
      }
    }
    channel.onMessage.subscribe((data) => {
      if (!this.current(peer)) return
      if (typeof data === 'string') return this.close(peer, 'text on the line')
      // The library lets nothing thrown here be seen: a line that broke a rule of this
      // computer's own is closed and said, never left half-heard.
      try {
        line.heard(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
      } catch (error) {
        this.deps.log(`direct: a line broke: ${(error as Error).message.slice(0, 200)}`)
        this.close(peer, 'it broke')
      }
    })
    channel.stateChanged.subscribe((state) => {
      if (state === 'closed') this.close(peer, null)
    })
  }

  // The second channel of a line, which the page opens once its line is made: what comes by
  // it is the line's, as what comes by the first. A second such is not ours. It may be here
  // before the first, which alone makes the line: the little it brings by then is kept for
  // the line, and a meeting that never gets its line is swept as any unopened one. It closes
  // with the line, and the line with it while it carries any live connection; one that closes
  // carrying none is simply gone.
  private live_take(peer: Peer, channel: Channel): void {
    assert(channel.label === lane_label.live, 'the second channel is named as one')
    const before = peer.channels
    if (before.live !== null) return channel.close()
    if (before.phase === 'attached') before.live = channel
    else peer.channels = { phase: 'buffering', live: channel, early: [], bytes: 0 }
    assert(peer.channels.live === channel, 'one second channel owns the live traffic')
    channel.onMessage.subscribe((data) => {
      const current = peer.channels
      if (current.live !== channel || !this.current(peer)) return
      if (typeof data === 'string') return this.close(peer, 'text on the line')
      const part = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      if (current.phase === 'attached') return this.live_heard(peer, part)
      // A host codec counts original parts before joining. Bound our own queue independently.
      const limit = peer.connection.whole_frames ? whole_bytes_max : part_bytes_max
      current.bytes += part.length
      if (part.length > limit || current.early.length >= early_parts_max ||
          current.bytes > early_parts_max * part_bytes_max) {
        return this.close(peer, 'much said before the line')
      }
      current.early.push(part.slice())
    })
    channel.stateChanged.subscribe((state) => {
      const current = peer.channels
      if (state !== 'closed' || current.live !== channel) return
      if (current.phase === 'buffering') {
        peer.channels = { phase: 'waiting', live: null }
        return
      }
      current.live = null
      if (current.line.live_streams > 0) this.close(peer, 'its second channel closed')
    })
  }

  private live_heard(peer: Peer, part: Uint8Array): void {
    assert(peer.channels.phase === 'attached', 'the second channel speaks to the line')
    assert(part instanceof Uint8Array, 'a message is bytes')
    // As on the first channel: nothing thrown here would be seen.
    try {
      peer.channels.line.heard(part, 'live')
    } catch (error) {
      this.deps.log(`direct: a line broke: ${(error as Error).message.slice(0, 200)}`)
      this.close(peer, 'it broke')
    }
  }

  private close(peer: Peer, reason: string | null): void {
    assert(reason === null || reason.length > 0, 'a reason given says something')
    if (this.peers.get(peer.id) !== peer) return
    this.peers.delete(peer.id)
    peer.release?.()
    assert(!this.peers.has(peer.id), 'a closed meeting is gone')
    const { answer, channels } = peer
    peer.answer = { phase: 'closed' }
    const had = channels.phase === 'attached'
    // Whatever ending the line finds, the connection under it is still closed.
    try {
      if (had) channels.line.end()
    } catch (error) {
      this.deps.log(`direct: a line did not end cleanly: ${(error as Error).message.slice(0, 200)}`)
    }
    const why = reason === null ? '' : ` (${reason})`
    if (had || reason !== null) this.deps.log(`direct: a line closed${why}`)
    if (had) {
      const lasted_ms = elapsed_monotonic_ms(this.deps.time) - peer.made_ms
      const said = reason ?? (this.stopped ? 'the board stopped' : 'the device went')
      this.deps.told?.({
        device: peer.device, what: 'closed', why: said, lasted_ms, meeting: peer.id.slice(0, 8),
      })
    }
    if (answer.phase === 'answered' && answer.way !== null) {
      void this.deps.ways?.close(answer.way).catch(() => undefined)
    }
    // Given up with no reason of this computer's own, and not by its stopping: the two were
    // introduced and did not find each other.
    if (!had && reason === null && !this.stopped) this.unopened(peer)
    else if (!had) this.report_unopened(peer, this.stopped ? 'stopped' : 'retired')
    // A computer stopping says so to the pages it has. One whose device was turned away is cut
    // off at once.
    const { connection } = peer
    const leaves = this.stopped && had && connection.leave !== undefined
    const done = (leaves ? connection.leave!() : connection.close()).catch(() => undefined)
    this.retiring.set(done, { device: peer.device, claimed: false })
    void done.then(() => this.retiring.delete(done))
    assert(this.peers.size + this.retiring.size <= peers_max, 'retirement retains one slot')
  }

  // Why, as the page tells its person (shared/direct_why.ts), from what this computer heard of
  // the page. The page may know more of itself than it said here: it tells the rest only once.
  private unopened(peer: Peer): void {
    assert(peer.channels.phase !== 'attached', 'only an unopened meeting is asked why')
    assert(peer.page.length <= 2 * candidates_max, 'what the page said is bounded')
    const read = peer.found.map((one) => found_read(one.candidate))
    const computer = read.filter((one) => one !== null)
    const why = direct_why(peer.page, computer)
    const sides = sides_said(peer.page, computer, peer.frames.size)
    this.deps.log(`direct: a meeting did not open (${why}; ${sides})`)
    this.deps.tallied?.(why)
    this.report_unopened(peer, why, sides)
  }

  private report_unopened(peer: Peer, why: string, sides?: string): void {
    assert(peer.channels.phase !== 'attached', 'opened lines are reported separately')
    this.deps.told?.({
      device: peer.device, what: 'unopened', why, sides, meeting: peer.id.slice(0, 8),
      checks: peer.connection.checks?.(),
      lasted_ms: elapsed_monotonic_ms(this.deps.time) - peer.made_ms,
    })
  }

  exchange(device: string, met: Met | Full | null): void {
    assert(/^[0-9a-f]{64}$/.test(device), 'an exchange belongs to a paired device')
    const meeting = met && 'id' in met ? met.id.slice(0, 8) : undefined
    assert(!meeting || meeting.length === 8, 'only a short meeting mark goes on disk')
    const why = !met ? 'unavailable' : 'full' in met ? 'full' : 'answered'
    this.deps.told?.({ device, what: 'exchange', meeting, why })
  }

  history(device: string, failures: Attempt[], recovered: Attempt): boolean {
    assert(failures.length <= history_max, 'a bounded outage report')
    assert(recovered.stage === 'open', 'only a working line delivers its history')
    assert(/^[0-9a-f]{64}$/.test(device), 'the paired device owns its report')
    const tell = this.deps.told
    if (this.stopped || !tell) return false
    for (const attempt of failures) {
      if (tell({ device, what: 'device', attempt }) === false) return false
    }
    const opened = { device, what: 'device', attempt: recovered } as const
    if (failures.length === 0) return tell(opened) !== false
    const first = Math.min(...failures.map((a) => a.start))
    const recovery_ms = Math.max(0, recovered.start + recovered.ms - first)
    assert(recovery_ms <= history_ms + 60_000, 'recovery spans only retained history')
    return tell({ ...opened, recovery_ms, failures: failures.length }) !== false
  }

  // A page says what it saw of its last meeting that did not open: kept beside it in the log,
  // when it is a few counts and nothing else.
  saw(device: string, said: unknown): void {
    assert(/^[0-9a-f]{64}$/.test(device), 'only a device by its token says what it saw')
    if (typeof said !== 'string' || !saw_shape.test(said)) return
    // Counts, not an address.
    if (/\d+\.\d+\.\d+/.test(said)) return
    assert(said.length <= saw_chars_max, 'what a page saw is a few words')
    // Told after the lines stopped, of a meeting no longer here: as `meet`, it is not taken.
    if (this.stopped) return
    this.deps.told?.({ device, what: 'saw', why: said })
  }

  // Now and then: a meeting that never opened, a page gone silent, a device no longer paired.
  sweep(): void {
    this.deps.prune?.()
    const now_ms = elapsed_monotonic_ms(this.deps.time)
    assert(Number.isFinite(now_ms), 'the sweep happens at a time')

    for (const peer of [...this.peers.values()]) {
      if (!peer.release && !this.deps.paired(peer.device)) {
        this.close(peer, 'its device is no longer paired')
      } else if (peer.channels.phase === 'attached') {
        if (peer.channels.line.silent()) this.close(peer, 'silent')
      } else if (now_ms - peer.made_ms > unopened_ms_max) this.close(peer, null)
    }

    // A way in is kept for as long as its meeting: asked for again before the router lets it
    // go. Only for the meetings this look left alive: one just ended has given its way back.
    for (const peer of this.peers.values()) {
      const { answer } = peer
      if (answer.phase === 'answered' && answer.way !== null) {
        void this.deps.ways?.renew(answer.way).catch(() => false)
      }
    }
    assert(this.peers.size <= peers_max, 'the devices met stay few')
  }

  async stop(): Promise<void> {
    assert(this.peers.size <= peers_max, 'the devices met were few')
    grant_end(this.worker)
    assert(this.peers.size === 0, 'a stopped computer meets no one')
    await Promise.all(this.retiring.keys())
  }
}

// Where each side said it was, by kind and family alone: `page h2 s1 v6 1 late 1; mac h12 s0`.
export function sides_said(
  page: readonly Found[],
  computer: readonly Found[],
  late: number,
): string {
  assert(Number.isInteger(late) && late >= 0, 'what came late is counted')
  assert(page.length <= 2 * candidates_max, 'what the page said is bounded')
  const counted = (side: readonly Found[]) => {
    const of = (kind: Found['kind']) => side.filter((one) => one.kind === kind).length
    const v6 = side.filter((one) => one.v6).length
    return `h${of('host')} s${of('outside')} o${of('other')} v6 ${v6}`
  }
  return `page ${counted(page)} late ${late}; mac ${counted(computer)}`
}

function offer_read(value: unknown): string | null {
  if (value === null || typeof value !== 'object') return null
  const { type, sdp } = value as { type?: unknown; sdp?: unknown }
  if (type !== 'offer' || typeof sdp !== 'string') return null
  if (!sdp.startsWith('v=0') || sdp.length > sdp_chars_max) return null
  // A line is one connection: an offer of several would have this computer listen, and ask
  // where it is seen, once for each.
  if (sdp.split(/\r?\n/).filter((line) => line.startsWith('m=')).length !== 1) return null
  // A page is found at a few places: one that names many is sending this computer looking.
  const places = sdp.split(/\r?\n/).filter((line) => line.startsWith('a=candidate:'))
  if (places.length > candidates_max) return null
  if (!places.every((line) => place_allowed(line.slice(2)))) return null
  assert(sdp.length <= sdp_chars_max, 'an offer is bounded')
  return sdp
}

// Whether a page may say it is found at this place. Each place named is one this computer
// sends a probe to, so none is taken that no page is ever at: this computer itself, a link's
// own addresses, an address for many, or none at all. A home network's addresses stay: a
// device at home is found there.
// Where a candidate line says its side can be found: `candidate:<foundation> 1 udp <priority>
// <address> <port> typ <type> …`. `base_port`: for a place a server outside saw (`typ srflx`),
// the port of this side's own it was seen by (`rport`). Null for a line that is no such, or
// not over UDP.
export type Place = { address: string; port: number; base_port: number | null }

export function place_read(candidate: string): Place | null {
  assert(typeof candidate === 'string', 'a candidate is a line of text')
  const words = candidate.trim().split(/\s+/)
  if (!words[0]?.startsWith('candidate:') || words[2]?.toLowerCase() !== 'udp') return null
  const port = Number(words[5])
  const whole = (n: number) => Number.isInteger(n) && n > 0 && n <= 0xffff
  if (words[6] !== 'typ' || !whole(port)) return null
  const rport = words[7] === 'srflx' ? Number(words[words.indexOf('rport') + 1]) : null
  const seen = rport !== null && words.includes('rport') && whole(rport)
  return { address: words[4]!, port, base_port: seen ? rport : null }
}

// The same place, by another port: told apart from the first by its name.
function place_moved(candidate: string, port: number): string {
  assert(Number.isInteger(port) && port > 0 && port <= 0xffff, 'a port to be found at')
  const words = candidate.split(' ')
  assert(place_read(candidate.replace(/^a=/, '')) !== null, 'only a place is moved')
  words[0] = `${words[0]}w`
  words[5] = String(port)
  return words.join(' ')
}

// The eight parts of an IPv6 address written out in hexadecimal, or null for anything else.
function ipv6_parts(address: string): number[] | null {
  assert(address.includes(':'), 'an IPv6 address has colons')
  const halves = address.split('::')
  if (halves.length > 2) return null
  const [left, right] = halves.map((half) => (half === '' ? [] : half.split(':')))
  const written = [...left!, ...(right ?? [])]
  if (!written.every((part) => /^[0-9a-f]{1,4}$/.test(part))) return null
  const missing = 8 - written.length
  if (right === undefined ? missing !== 0 : missing < 1) return null
  const parts = [...left!, ...Array<string>(missing).fill('0'), ...(right ?? [])]
  assert(parts.length === 8, 'an IPv6 address has eight parts')
  return parts.map((part) => parseInt(part, 16))
}

export function place_allowed(candidate: string): boolean {
  assert(typeof candidate === 'string', 'a candidate is a line of text')
  // Read as the WebRTC library reads it, a field to each space: read another way, a candidate
  // could name one place here and have another probed.
  const words = candidate.split(' ')
  if (words.length < 6) return false
  const address = words[4]!.toLowerCase()
  const port = Number(words[5])
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return false

  if (address.includes(':')) {
    // Judged by its eight parts, so no other way of writing one of those below gets past: none,
    // this computer, or an IPv4 address inside IPv6 (::/96, ::ffff:0:0/96, ::ffff:0:0:0/96,
    // and 64:ff9b::/96, by which NAT64 carries one).
    const parts = ipv6_parts(address)
    if (parts === null) return false
    const [first, , , , fifth, sixth] = parts as [number, ...number[]]
    const zeros = (count: number) => parts.slice(0, count).every((part) => part === 0)
    const ipv4 = (zeros(5) && (sixth === 0 || sixth === 0xffff)) || (zeros(4) && fifth === 0xffff)
    const nat64 = [0x64, 0xff9b, 0, 0, 0, 0].every((part, at) => parts[at] === part)
    return !ipv4 && !nat64 && (first & 0xffc0) !== 0xfe80 && first >> 8 !== 0xff
  }
  // A name a browser gives in place of an address it keeps to itself, and no other name: this
  // computer looks no name up for a page.
  if (/^[0-9a-f-]{8,64}\.local$/.test(address)) return true
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return false
  const [a, b, c, d] = address.split('.').map(Number) as [number, number, number, number]
  if (Math.max(a, b, c, d) > 255) return false
  return a !== 0 && a !== 127 && !(a === 169 && b === 254) && a < 224
}

export function candidate_read(value: unknown): Candidate | null {
  if (value === null || typeof value !== 'object') return null
  const { candidate, sdpMid, sdpMLineIndex } = value as Record<string, unknown>
  if (typeof candidate !== 'string' || candidate.length > candidate_chars_max) return null
  if (candidate === '' || /[\r\n]/.test(candidate)) return null
  const mid = typeof sdpMid === 'string' && sdpMid.length <= 16
  if (sdpMid !== undefined && sdpMid !== null && !mid) return null
  const index = typeof sdpMLineIndex === 'number' && Number.isInteger(sdpMLineIndex)
  if (sdpMLineIndex !== undefined && sdpMLineIndex !== null && !index) return null
  const read: Candidate = { candidate }
  if (mid) read.sdpMid = sdpMid as string
  if (index) read.sdpMLineIndex = sdpMLineIndex as number
  assert(read.candidate.length <= candidate_chars_max, 'a candidate is one short line')
  assert(!/[\r\n]/.test(read.candidate), 'a candidate is one line')
  return read
}
