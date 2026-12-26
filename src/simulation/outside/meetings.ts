// Channels straight between two computers, as browsers make them (WebRTC). Each side says where it
// can be found and hears where the other is. Where one way lets both through, channels open that
// keep their messages whole and in order. Nobody else carries anything: a server outside only
// tells a side how it is seen from there.

import { assert } from '../../shared/assert'
import type { Prng } from '../prng'
import type { Job } from './clock'
import type { Host, Network, Place } from './network'

// What the router of a network does with datagrams.
export type Router = {
  // Its address on the internet, and the beginning of those its computers have there of their own.
  address: string
  readonly six: string | null
  // `kept`: what leaves one port of a computer leaves by one port here, whoever it is for.
  // `changing`: by another for each it is for, so nobody can say where answers are let in.
  // `none`: nothing but web pages gets out.
  ports: 'kept' | 'changing' | 'none'
  // Ports that lead to one of a computer behind it, as it was asked for.
  readonly ways: Map<number, Way>
}
export type Way = { readonly address: string; readonly port: number; until_ms: number }

export type Message = string | Uint8Array
type PeerState = 'connected' | 'disconnected' | 'failed' | 'closed'

// How long one side goes on trying before it says the other is gone.
const lost_soon_ms = 5000
const lost_ms = [20_000, 32_000] as const
const waiting_bytes_max = 64 * 1024 * 1024

// One end of a channel.
export class Lane {
  state: 'connecting' | 'open' | 'closing' | 'closed' = 'connecting'
  other: Lane | null = null
  waiting_bytes = 0
  on_open: () => void = () => {}
  on_message: (message: Message) => void = () => {}
  on_close: () => void = () => {}
  // Sent from here and not arrived yet, in order, with when it may.
  readonly sent: { message: Message; size: number; at_ms: number }[] = []
  job: Job | null = null

  constructor(readonly peer: Peer, readonly label: string) {}

  send(message: Message): void {
    assert(this.state === 'open', 'only an open channel carries')
    this.peer.meetings.carry(this, message)
  }

  close(): void {
    this.peer.meetings.lane_close(this)
  }

  ended(): void {
    if (this.state === 'closed') return
    this.state = 'closed'
    this.on_close()
  }
}

// One side of a meeting.
export class Peer {
  // Where it can be found, as lines to be told to the other.
  readonly places: string[] = []
  // Where it was told the other is: address and port.
  readonly known = new Set<string>()
  readonly lanes = new Map<string, Lane>()
  other: Peer | null = null
  state: 'new' | 'trying' | 'open' | 'over' = 'new'
  // Stopped for a while, as a page out of sight is.
  held = false
  on_place: (place: string | null) => void = () => {}
  on_state: (state: PeerState) => void = () => {}
  on_lane: (lane: Lane) => void = () => {}
  // When it says the other is gone, unless a way is found again.
  lost: Job[] = []

  constructor(
    readonly meetings: Meetings,
    readonly name: string,
    readonly place: Place,
    // Its port on its computer, and the one it leaves the router by.
    readonly port: number,
    readonly outside_port: number,
    // Shows a name in place of its address at home, as browsers do.
    readonly alias: string | null,
  ) {}

  get host(): Host {
    return this.place.host
  }

  lane(label: string): Lane {
    const lane = new Lane(this, label)
    this.lanes.set(label, lane)
    if (this.state === 'open') this.meetings.lane_open(lane)
    return lane
  }
}

const six_of = (prefix: string, host: Host) => `${prefix}::${host.address.split('.').at(-1)}`

export class Meetings {
  readonly routers = new Map<string, Router>()
  // Whether the server that says how one is seen from outside answers.
  outside_told = true
  private readonly peers = new Map<string, Peer>()

  constructor(readonly network: Network, private readonly prng: Prng) {
    network.meetings = this
    network.outside_address = (host) => this.router(host)?.address ?? null
    network.on_change.add(() => {
      for (const peer of this.peers.values()) this.look(peer)
    })
  }

  private get clock() {
    return this.network.clock
  }

  private router(host: Host): Router | null {
    return host.lan === null ? null : this.routers.get(host.lan) ?? null
  }

  private letters(count: number): string {
    const all = 'abcdefghijklmnopqrstuvwxyz0123456789'
    return Array.from({ length: count }, () => all[this.prng.below(all.length)]).join('')
  }

  // One way, for the two of a meeting.
  private trip_ms(peer: Peer): number {
    const { host, other } = peer
    const far = other === null || other.host.lan !== host.lan
    const most = Math.max(host.delay_ms_max, other?.host.delay_ms_max ?? 0)
    return 1 + this.prng.below(far ? 2 * most + 20 : most)
  }

  private later(peer: Peer, ms: number, run: () => void): Job {
    return this.clock.after(ms, peer.place.owner, run)
  }

  peer(place: Place, hides: boolean): Peer {
    const hex = Array.from({ length: 32 }, () => this.prng.below(16).toString(16)).join('')
    const alias = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${
      hex.slice(17, 20)}-${hex.slice(20)}.local`
    const peer = new Peer(this, this.letters(8), place, this.prng.between(49152, 65535),
      this.prng.between(1024, 65535), hides ? alias : null)
    this.peers.set(peer.name, peer)
    return peer
  }

  // The ports of a computer at which it meets somebody now.
  ports_met(host: Host): Set<number> {
    const there = [...this.peers.values()].filter((peer) => peer.host === host)
    return new Set(there.map(({ port }) => port))
  }

  // Finds out where a side is, and says so as it does: null when that is all.
  gather(peer: Peer, asks_outside: boolean): void {
    const { host, port, alias } = peer
    const router = this.router(host)
    const found = (line: string) => {
      peer.places.push(line)
      peer.on_place(line)
      if (peer.other !== null) this.look(peer)
    }
    const said = `${1 + this.prng.below(2 ** 31)} 1 udp`
    if (host.reach !== 'up') {
      this.later(peer, 1 + this.prng.below(50), () => peer.on_place(null))
      return
    }
    this.later(peer, this.prng.below(6), () => {
      found(`candidate:${said} 2113937151 ${alias ?? host.address} ${port} typ host`)
      if (router !== null && router.six !== null && router.ports !== 'none') {
        const six = alias === null ? six_of(router.six, host) : null
        // A browser says its own only as seen from outside.
        if (six !== null) found(`candidate:${said} 2113939711 ${six} ${port} typ host`)
      }
      const laid = alias === null ? this.network.overlay?.(host) ?? null : null
      if (laid !== null) found(`candidate:${said} 2113937151 ${laid} ${port} typ host`)
      const asked = asks_outside && router !== null && router.ports !== 'none' &&
        this.outside_told && !this.network.cut_off.has(host.lan!)
      if (!asked) return void (asks_outside || peer.on_place(null))
      this.later(peer, this.prng.between(8, 150), () => {
        if (peer.state === 'over') return
        const base = alias === null ? `${host.address} rport ${port}` : '0.0.0.0 rport 0'
        const seen = `${router.address} ${peer.outside_port} typ srflx raddr ${base}`
        found(`candidate:${said.replace(/^\d/, '7')} 1677729535 ${seen}`)
        if (alias !== null && router.six !== null) {
          const six = `${six_of(router.six, host)} ${port} typ srflx raddr :: rport 0`
          found(`candidate:${said.replace(/^\d/, '8')} 1677732095 ${six}`)
        }
        peer.on_place(null)
      })
    })
  }

  // The words one side gives the other, with all the places it knows of itself by now.
  words(peer: Peer, setup: 'actpass' | 'active'): string {
    return [
      'v=0', `o=- ${this.prng.below(2 ** 40)} 2 IN IP4 127.0.0.1`, 's=-', 't=0 0',
      'a=group:BUNDLE 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
      ...peer.places.map((line) => `a=${line}`), `a=ice-ufrag:${peer.name}`,
      `a=ice-pwd:${this.letters(24)}`, 'a=ice-options:trickle', `a=setup:${setup}`, 'a=mid:0',
      'a=sctp-port:5000', 'a=max-message-size:262144', '',
    ].join('\r\n')
  }

  // One side is given the other's words. Nobody is met by those of a side that is not there.
  hears(peer: Peer, words: string): void {
    assert(peer.other === null, 'a side meets one other')
    const name = /^a=ice-ufrag:(\S+)/m.exec(words)?.[1] ?? ''
    peer.other = this.peers.get(name) ?? null
    if (peer.state === 'new') peer.state = 'trying'
    for (const line of words.split(/\r?\n/)) {
      if (line.startsWith('a=candidate:')) this.place_known(peer, line.slice(2))
    }
    if (peer.other === null) this.lost_begin(peer)
    this.look(peer)
  }

  place_known(peer: Peer, line: string): void {
    const [, , kind, , address, port] = line.split(' ')
    if (kind?.toLowerCase() !== 'udp' || address === undefined) return
    peer.known.add(`${address} ${port}`)
    this.look(peer)
  }

  // Whether what one sends reaches the other over the internet, with the answers let back.
  private lets_in(from: Peer, to: Peer): boolean {
    const [out, into] = [this.router(from.host), this.router(to.host)]
    if (out === null || into === null || out.ports === 'none' || into.ports === 'none') return false
    const { cut_off } = this.network
    if (cut_off.has(from.host.lan!) || cut_off.has(to.host.lan!)) return false
    if (out.six !== null && into.six !== null &&
      from.known.has(`${six_of(into.six, to.host)} ${to.port}`) &&
      to.known.has(`${six_of(out.six, from.host)} ${from.port}`)) return true
    const now_ms = this.clock.elapsed_ms()
    for (const [port, way] of into.ways) {
      if (way.address === to.host.address && way.port === to.port && way.until_ms > now_ms &&
        from.known.has(`${into.address} ${port}`)) return true
    }
    // Both wrote to where the other is seen, so each router takes the other's for answers.
    return out.ports === 'kept' && into.ports === 'kept' &&
      from.known.has(`${into.address} ${to.outside_port}`) &&
      to.known.has(`${out.address} ${from.outside_port}`)
  }

  // Whether both are in a network laid over all others, and one knows where the other is in it.
  private over_all(one: Peer, two: Peer): boolean {
    const { overlay } = this.network
    const [here, there] = [overlay?.(one.host) ?? null, overlay?.(two.host) ?? null]
    return here !== null && there !== null &&
      (one.known.has(`${there} ${two.port}`) || two.known.has(`${here} ${one.port}`))
  }

  // Whether a way lets both through now.
  through(one: Peer, two: Peer | null): boolean {
    if (two === null || two.other !== one || one.other !== two) return false
    const away = (peer: Peer) => peer.state === 'over' || peer.held || peer.place.owner.gone ||
      peer.host.reach !== 'up'
    if (away(one) || away(two)) return false
    if (this.over_all(one, two)) return true
    if (one.host.lan !== two.host.lan) return this.lets_in(one, two) || this.lets_in(two, one)
    return one.known.has(`${two.host.address} ${two.port}`) ||
      two.known.has(`${one.host.address} ${one.port}`)
  }

  // Looks again after anything changed for one of the two.
  look(peer: Peer): void {
    const { other } = peer
    if (peer.place.owner.gone && peer.state !== 'over') return this.over(peer, null)
    if (peer.state === 'over' || peer.state === 'new' || other === null) return
    const through = this.through(peer, other)
    for (const side of [peer, other]) {
      if (side.state === 'over') continue
      if (!through) this.lost_begin(side)
      else if (side.state === 'open') this.found_again(side)
    }
    if (through && peer.state === 'trying' && other.state === 'trying') this.open_soon(peer, other)
  }

  private readonly opening = new Set<Peer>()

  private open_soon(one: Peer, two: Peer): void {
    if (this.opening.has(one)) return
    this.opening.add(one).add(two)
    const ms = 3 * (this.trip_ms(one) + this.trip_ms(two)) + this.prng.below(60)
    this.clock.after(ms, null, () => {
      this.opening.delete(one)
      this.opening.delete(two)
      if (!this.through(one, two)) return this.look(one)
      for (const side of [one, two]) {
        side.state = 'open'
        this.found_again(side)
        this.later(side, this.trip_ms(side), () => {
          if (side.state === 'open') side.on_state('connected')
        })
      }
      for (const side of [one, two]) for (const lane of side.lanes.values()) this.lane_open(lane)
    })
  }

  private found_again(peer: Peer): void {
    const had = peer.lost.length > 0
    for (const job of peer.lost.splice(0)) this.clock.cancel(job)
    if (had && peer.state === 'open') {
      this.later(peer, this.trip_ms(peer), () => {
        if (peer.state === 'open' && peer.lost.length === 0) peer.on_state('connected')
      })
    }
    for (const lane of peer.lanes.values()) this.lane_run(lane)
  }

  private lost_begin(peer: Peer): void {
    if (peer.lost.length > 0 || peer.place.owner.gone) return
    const soon = peer.state === 'open' ? [this.later(peer, lost_soon_ms, () => {
      if (peer.state === 'open') peer.on_state('disconnected')
    })] : []
    peer.lost.push(...soon, this.later(peer, this.prng.between(...lost_ms), () => {
      if (peer.state !== 'over') this.over(peer, 'failed')
    }))
  }

  private over(peer: Peer, state: PeerState | null): void {
    peer.state = 'over'
    for (const job of peer.lost.splice(0)) this.clock.cancel(job)
    for (const lane of peer.lanes.values()) {
      this.clock.cancel(lane.job)
      lane.sent.length = 0
      if (state === null) lane.state = 'closed'
      else lane.ended()
    }
    this.peers.delete(peer.name)
    if (state !== null) peer.on_state(state)
    if (peer.other !== null) this.look(peer.other)
  }

  // Its page is closed: the other side is told now and then, and finds out by itself otherwise.
  leave(peer: Peer): void {
    this.close(peer, this.prng.chance(0.5))
  }

  // One side leaves. It tells the other, or, as when its program is killed, it does not.
  close(peer: Peer, tells = true): void {
    if (peer.state === 'over') return
    const { other } = peer
    const told = tells && this.through(peer, other)
    this.over(peer, null)
    if (!told || other === null) return
    this.later(other, this.trip_ms(other), () => {
      if (other.state !== 'over') this.over(other, 'closed')
    })
  }

  // Channels.

  lane_open(lane: Lane): void {
    const { peer, label } = lane
    const { other } = peer
    if (other === null || lane.other !== null || lane.state !== 'connecting') return
    const twin = new Lane(other, label)
    lane.other = twin
    twin.other = lane
    this.later(other, this.trip_ms(other), () => {
      if (other.state !== 'open') return
      twin.state = 'open'
      other.lanes.set(label, twin)
      other.on_lane(twin)
    })
    this.later(peer, 2 * this.trip_ms(peer) + 20, () => {
      if (peer.state !== 'open' || lane.state !== 'connecting') return
      lane.state = 'open'
      lane.on_open()
    })
  }

  carry(lane: Lane, message: Message): void {
    const size = typeof message === 'string' ? message.length : message.length
    assert(lane.waiting_bytes + size <= waiting_bytes_max, 'what waits on a channel is bounded')
    lane.waiting_bytes += size
    const last_ms = lane.sent.at(-1)?.at_ms ?? 0
    const at_ms = Math.max(last_ms, this.clock.elapsed_ms() + this.trip_ms(lane.peer))
    lane.sent.push({ message, size, at_ms })
    this.lane_run(lane)
  }

  // Brings what was sent to the other end, one after another, while there is a way.
  private lane_run(lane: Lane): void {
    const { peer, other: twin } = lane
    const [first] = lane.sent
    if (first === undefined || twin === null || lane.job?.state === 'waiting') return
    const ms = Math.max(0, first.at_ms - this.clock.elapsed_ms())
    lane.job = this.clock.after(ms, twin.peer.place.owner, () => {
      lane.job = null
      if (!this.through(peer, twin.peer) || twin.state === 'connecting') {
        // It is found out when a way is there again, or looked at a little later.
        if (twin.state === 'connecting') this.clock.after(20, null, () => this.lane_run(lane))
        return
      }
      lane.sent.shift()
      lane.waiting_bytes -= first.size
      this.lane_run(lane)
      if (twin.state === 'open') twin.on_message(first.message)
    })
  }

  lane_close(lane: Lane): void {
    if (lane.state === 'closed' || lane.state === 'closing') return
    lane.state = 'closing'
    const { peer, other: twin } = lane
    // What was sent before arrives first.
    const last_ms = Math.max(0, (lane.sent.at(-1)?.at_ms ?? 0) - this.clock.elapsed_ms())
    const at_ms = last_ms + this.trip_ms(peer)
    if (twin !== null) this.later(twin.peer, at_ms, () => twin.ended())
    this.later(peer, at_ms + this.trip_ms(peer), () => lane.ended())
  }
}
