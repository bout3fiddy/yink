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
export const peers_per_device_max = 16
export const unopened_ms_max = 20_000
const sweep_ms = 5_000
const sdp_chars_max = 16 * 1024
const candidate_chars_max = 512
const early_parts_max = 32
const stun_default = ['stun:stun.cloudflare.com:3478']
const stun_slow_ms = 2000
const stun_rest_ms = 5 * 60_000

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
  leave?(): Promise<void>
  readonly onDataChannel: { subscribe(heard: (channel: Channel) => void): unknown }
  readonly onIceCandidate: { subscribe(heard: (candidate: unknown) => void): unknown }
  readonly connectionStateChange: { subscribe(heard: (state: string) => void): unknown }
}

export type Rtc = { connect(stun: readonly string[]): Connection }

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
  readonly paired: (token: string) => boolean
  readonly stun?: readonly string[]
  readonly rtc?: () => Promise<Rtc>
  readonly tallied?: (how: Ended) => void
  readonly told?: (event: LineEvent) => unknown
  readonly prune?: () => void
  readonly ways?: Ways
}

export type Ended = 'opened' | Why

export type LineEvent = {
  readonly device: string
  readonly what: 'opened' | 'closed' | 'unopened' | 'saw' | 'exchange' | 'device'
  readonly meeting?: string
  readonly checks?: CheckResult
  readonly attempt?: Attempt
  readonly recovery_ms?: number
  readonly failures?: number
  readonly why?: string
  readonly lasted_ms?: number
  readonly sides?: string
}

export const saw_chars_max = 120
const saw_shape = /^[a-z0-9 ;=/.-]{1,120}$/

type Peer = {
  release?: (() => void) | null
  readonly id: string
  readonly device: string
  readonly connection: Connection
  readonly made_ms: number
  readonly found: Candidate[]
  readonly page: Found[]
  readonly frames: LineFrames
  channels: Channels
  answer:
    | { phase: 'gathering' | 'mapping' | 'closed' }
    | { phase: 'answered'; way: WayIn | null }
}

type Channels =
  | { phase: 'waiting'; live: null }
  | { phase: 'buffering'; live: Channel; early: Uint8Array[]; bytes: number }
  | { phase: 'attached'; live: Channel | null; line: DirectLine }

export type Met = { id: string; answer: { type: 'answer'; sdp: string }; live: true }
export type Full = { readonly full: true }
const full: Full = { full: true }

type Check = { readonly bytes: Uint8Array; readonly name: unknown }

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
      const made = new RTCPeerConnection({
        iceServers: stun.map((urls) => ({ urls })),
        iceUseDefaultStunServer: false,
        iceUseLinkLocalAddress: false,
      })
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
  private readonly retiring = new Map<Promise<void>, { device: string; claimed: boolean }>()
  readonly worker: Grant
  private rtc: Promise<Rtc> | null = null
  private get stopped() { return this.worker.signal.aborted }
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

  live_streams(): number {
    let count = 0
    for (const { channels } of this.peers.values()) {
      if (channels.phase === 'attached') count += channels.line.live_streams
    }
    assert(count >= 0, 'the connections are counted')
    return count
  }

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

  private async way_open(peer: Peer, sdp: string): Promise<string> {
    const ways = this.deps.ways
    assert(peer.answer.phase !== 'answered', 'a meeting is given a way once')
    assert(typeof sdp === 'string' && sdp.length > 0, 'an answer is a description')
    if (peer.answer.phase === 'closed') return sdp
    const lines = sdp.split('\r\n')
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

  private stun_judge(peer: Peer, took_ms: number): void {
    assert(took_ms >= 0 && Number.isFinite(took_ms), 'a meeting took some time')
    const seen = peer.found.some((one) => / typ (srflx|prflx) /.test(`${one.candidate} `))
    if (seen || took_ms < stun_slow_ms) return
    this.stun_rest_until_ms = elapsed_monotonic_ms(this.deps.time) + stun_rest_ms
    this.deps.log('direct: no answer from outside on where this computer is; not asked for a while')
  }

  private current(peer: Peer): boolean {
    if (this.peers.get(peer.id) !== peer) return false
    assert(peer.answer.phase !== 'closed', 'only live meetings remain in the map')
    if (peer.release || this.deps.paired(peer.device)) return true
    this.close(peer, 'unpaired')
    return false
  }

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
    const fresh = peer.frames.reserve(batch)
    if (fresh === null) return null
    assert(peer.frames.size <= candidates_max, 'a page says few places it can be found at')

    for (const { value: candidate } of fresh) {
      const read = found_read(candidate.candidate)
      if (read !== null) peer.page.push(read)
      assert(peer.page.length <= 2 * candidates_max, 'what the page said stays bounded')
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

  private room_make(device: string): boolean {
    assert(peers_per_device_max >= 1 && peers_per_device_max < peers_max, 'room for others')
    const mine = [...this.peers.values()].filter((peer) => peer.device === device)
    const unopened = mine.filter((peer) => peer.channels.phase !== 'attached')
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
    const before = peer.channels
    if (before.phase === 'attached' || channel.label !== lane_label.board) return channel.close()

    const line = new DirectLine({
      local,
      origin,
      device: peer.device,
      whole_frames: peer.connection.whole_frames === true,
      send: (part, lane) => {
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
    if (!had && reason === null && !this.stopped) this.unopened(peer)
    else if (!had) this.report_unopened(peer, this.stopped ? 'stopped' : 'retired')
    const { connection } = peer
    const leaves = this.stopped && had && connection.leave !== undefined
    const done = (leaves ? connection.leave!() : connection.close()).catch(() => undefined)
    this.retiring.set(done, { device: peer.device, claimed: false })
    void done.then(() => this.retiring.delete(done))
    assert(this.peers.size + this.retiring.size <= peers_max, 'retirement retains one slot')
  }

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

  saw(device: string, said: unknown): void {
    assert(/^[0-9a-f]{64}$/.test(device), 'only a device by its token says what it saw')
    if (typeof said !== 'string' || !saw_shape.test(said)) return
    if (/\d+\.\d+\.\d+/.test(said)) return
    assert(said.length <= saw_chars_max, 'what a page saw is a few words')
    if (this.stopped) return
    this.deps.told?.({ device, what: 'saw', why: said })
  }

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
  if (sdp.split(/\r?\n/).filter((line) => line.startsWith('m=')).length !== 1) return null
  const places = sdp.split(/\r?\n/).filter((line) => line.startsWith('a=candidate:'))
  if (places.length > candidates_max) return null
  if (!places.every((line) => place_allowed(line.slice(2)))) return null
  assert(sdp.length <= sdp_chars_max, 'an offer is bounded')
  return sdp
}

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

function place_moved(candidate: string, port: number): string {
  assert(Number.isInteger(port) && port > 0 && port <= 0xffff, 'a port to be found at')
  const words = candidate.split(' ')
  assert(place_read(candidate.replace(/^a=/, '')) !== null, 'only a place is moved')
  words[0] = `${words[0]}w`
  words[5] = String(port)
  return words.join(' ')
}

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
  const words = candidate.split(' ')
  if (words.length < 6) return false
  const address = words[4]!.toLowerCase()
  const port = Number(words[5])
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return false

  if (address.includes(':')) {
    const parts = ipv6_parts(address)
    if (parts === null) return false
    const [first, , , , fifth, sixth] = parts as [number, ...number[]]
    const zeros = (count: number) => parts.slice(0, count).every((part) => part === 0)
    const ipv4 = (zeros(5) && (sixth === 0 || sixth === 0xffff)) || (zeros(4) && fifth === 0xffff)
    const nat64 = parts[0] === 0x64 && parts[1] === 0xff9b &&
      (parts[2] === 0 || parts[2] === 1) && parts.slice(3, 6).every((part) => part === 0)
    const carried = parts[1]! >> 8
    const six_to_four = first === 0x2002 && (carried === 0 || carried === 127 ||
      carried >= 224 || (carried === 169 && (parts[1]! & 0xff) === 254))
    return !ipv4 && !nat64 && !six_to_four &&
      (first & 0xffc0) !== 0xfe80 && first >> 8 !== 0xff
  }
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
