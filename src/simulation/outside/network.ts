// Every connection between the computers and devices of a run. A request, an answer and a message
// each take time, and may be lost, cut short or held up, as the run decides. Which program hears
// of it, and when, goes through the clock like everything else.

import { assert } from '../../shared/assert'
import type { Clock, Owner } from './clock'
import { cut, Exchange, silence_ms, url_named, type BodyWay } from './exchange'
import type { Meetings } from './meetings'
import { Pieces } from './pieces'
import type { Prng } from '../prng'
import type { Program } from './program'
import type { PlainListener } from './sockets'

const loopbacks = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const port_any_first = 49152
const port_any_last = 65535
const body_bytes_max = 512 * 1024 * 1024
// Chrome gives up on a live connection nobody takes after 240 s, Node after 300 s.
const connect_ms_max = 240_000
// Bun closes a live connection that does not answer its pings for so long.
const pinged_ms_max = 120_000
// A browser makes no more connections than these to one address without encryption. What its pages
// ask beyond them waits until one is free. Live connections are not among them.
const browser_lines_max = 6
// How long a request has waited for one when that is told to whoever looks on.
const crowded_ms = 20_000
const late_ms = [300, 9000] as const
const bun_waiting_bytes_max = 16 * 1024 * 1024
const of_a_browser = new Set(['browser', 'page'])

export type From = { address: string; port: number; family: string }
type DatagramListener = { program: Program; heard: (bytes: Buffer, from: From) => void }

// up: all arrives. down: nothing leaves, and it is known at once. hung: nothing arrives, and
// neither end is told.
export type Reach = 'up' | 'down' | 'hung'

export class Host {
  reach: Reach = 'up'
  // When it last left its network, came back or was carried to another one.
  moved_ms = -Infinity
  // The network it is on: those of one reach each other. Null for one that stands on the internet
  // itself, where all reach it.
  lan: string | null = 'home'
  readonly listeners = new Map<number, Listener>()
  // Who takes plain connections, by port and by file, and datagrams.
  readonly plain = new Map<number, PlainListener>()
  readonly paths = new Map<string, PlainListener>()
  readonly datagrams = new Map<number, DatagramListener>()
  // The slowest a message to or from here may be, and how many requests in a thousand are lost.
  delay_ms_max = 20
  lost_per_thousand = 0
  // How many of a thousand have to be sent anew on the way, and come seconds after the others.
  late_per_thousand = 0

  constructor(readonly name: string, readonly address: string, readonly names: string[] = []) {
    assert(/^\d+\.\d+\.\d+\.\d+$/.test(address), 'a computer has an address')
  }

  // One with a name such as *.yink.app is found by any name under it that nobody else has.
  named(name: string, any = false): boolean {
    if (!any) return this.names.includes(name)
    return this.names.some((one) => one.startsWith('*.') && name.endsWith(one.slice(1)))
  }
}

export type ServerSocket = {
  data: unknown
  readyState: number
  send(message: string | Uint8Array, compress?: boolean): number
  getBufferedAmount(): number
  close(code?: number, reason?: string): void
  remoteAddress: string
  // As the ws package has it: a sign of life asked for, a goodbye that waits for its answer, and
  // the connection broken off.
  ping(heard: () => void): void
  goodbye(code: number, reason: string, most_ms: number): void
  cut(): void
}

export type ServeOptions = {
  port: number
  hostname?: string
  maxRequestBodySize?: number
  // How long a connection may say nothing until this server closes it. Zero is for ever.
  silent_ms?: () => number
  // It finds out by pings of its own that the other end of a live connection is gone.
  own_pings?: boolean
  fetch(request: Request, server: SimulatedServer): unknown
  websocket?: {
    maxPayloadLength?: number
    backpressureLimit?: number
    open(socket: ServerSocket): void
    message(socket: ServerSocket, message: string | Buffer): void
    close(socket: ServerSocket, code: number, reason: string): void
  }
}

export type SimulatedServer = {
  readonly port: number
  readonly hostname: string
  upgrade(request: Request, options?: { data?: unknown }): boolean
  requestIP(request: Request): { address: string; port: number; family: string } | null
  // Opens the live connection a request asked for, where it asked for one.
  live(request: Request): ((data: unknown) => ServerSocket) | null
  stop(close_active?: boolean): Promise<void>
}

type Asked = {
  readonly address: string
  upgraded: { data: unknown } | null
  readonly live: ((data: unknown) => ServerSocket) | null
}

export type Listener = {
  readonly host: Host
  readonly port: number
  readonly hostname: string
  readonly owner: Owner
  readonly options: ServeOptions
  readonly server: SimulatedServer
  readonly asked: WeakMap<Request, Asked>
}

// One end of a connection: a program on a computer or device.
export type Place = { readonly host: Host; readonly owner: Owner }

// A connection that stays open, seen from both ends.
class Pipe {
  state: 'open' | 'closing' | 'closed' = 'open'
  // A hung connection carries nothing, and is found out only by silence.
  hung = false
  // What was sent while nothing gets through. It arrives late if the network is back in time.
  held: { way: 'up' | 'down'; bytes: number; arrive: () => void }[] | null = null
  private readonly last_at = { up: 0, down: 0 }
  waiting_bytes = { up: 0, down: 0 }
  // Messages Bun let go of, as too much waited already.
  dropped = 0

  constructor(
    readonly network: Network,
    readonly from: Place,
    readonly to: Place,
  ) {}

  // Carries something to one end, after all that was sent there before it.
  carry(way: 'up' | 'down', bytes: number, arrive: () => void): boolean {
    const target = way === 'up' ? this.to : this.from
    if (this.held !== null) {
      this.waiting_bytes[way] += bytes
      this.held.push({ way, bytes, arrive })
      return false
    }
    if (this.hung || !this.network.reaches(this.from.host, this.to.host)) {
      this.hung = true
      this.waiting_bytes[way] += bytes
      return false
    }
    const { clock } = this.network
    const at = Math.max(this.last_at[way], clock.elapsed_ms() + this.network.delay(this))
    this.last_at[way] = at
    this.waiting_bytes[way] += bytes
    clock.after(at - clock.elapsed_ms(), target.owner, () => {
      this.waiting_bytes[way] -= bytes
      if (!this.hung) arrive()
    })
    return true
  }

  go_on(): void {
    const { held } = this
    this.held = null
    for (const { way, bytes, arrive } of held ?? []) {
      this.waiting_bytes[way] -= bytes
      this.carry(way, bytes, arrive)
    }
  }
}

export class ClientSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSING = 2
  readonly CLOSED = 3
  readyState = 0
  binaryType: 'blob' | 'arraybuffer' | 'nodebuffer' = 'blob'
  readonly protocol = ''
  readonly extensions = ''
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  pipe: Pipe | null = null
  server_end: ServerEnd | null = null

  constructor(readonly url: string) {
    super()
  }

  get bufferedAmount(): number {
    return this.pipe?.waiting_bytes.up ?? 0
  }

  private tell(event: Event): void {
    const handler = this[`on${event.type}` as 'onopen'] as ((event: Event) => void) | null
    handler?.call(this, event)
    this.dispatchEvent(event)
  }

  opened(): void {
    if (this.readyState !== 0) return
    this.readyState = 1
    this.tell(new Event('open'))
  }

  heard(message: string | Uint8Array): void {
    if (this.readyState !== 1) return
    const data = typeof message === 'string' ? message
      : this.binaryType === 'blob' ? new Blob([message as Uint8Array<ArrayBuffer>])
      : this.binaryType === 'nodebuffer' ? Buffer.from(message) : message.slice().buffer
    this.tell(new MessageEvent('message', { data }))
  }

  ended(code: number, reason: string, failed: boolean): void {
    if (this.readyState === 3) return
    this.readyState = 3
    if (failed) this.tell(new Event('error'))
    this.tell(new CloseEvent('close', { code, reason, wasClean: code !== 1006 }))
  }

  send(message: string | ArrayBuffer | ArrayBufferView | Blob): void {
    if (this.readyState === 0) {
      throw new DOMException('Still in CONNECTING state.', 'InvalidStateError')
    }
    if (this.readyState !== 1 || this.pipe === null) return
    assert(!(message instanceof Blob), 'not simulated: a blob sent on a live connection')
    const bytes = typeof message === 'string' ? message
      : message instanceof ArrayBuffer ? new Uint8Array(message.slice(0))
      : new Uint8Array(message.buffer, message.byteOffset, message.byteLength).slice()
    const size = typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes.length
    const end = this.server_end!
    this.pipe.network.on_told?.(this.pipe.from, this.pipe.to, bytes, this.url)
    this.pipe.carry('up', size, () => end.heard(bytes))
  }

  close(code = 1000, reason = ''): void {
    if (code !== 1000 && (code < 3000 || code > 4999)) {
      throw new DOMException(`${code} is not a code a page may close with.`, 'InvalidAccessError')
    }
    if (this.readyState >= 2) return
    const { pipe } = this
    if (pipe === null) {
      this.readyState = 2
      return
    }
    this.readyState = 2
    const end = this.server_end!
    const carried = pipe.carry('up', 0, () => {
      end.ended(code, reason)
      pipe.carry('down', 0, () => this.ended(code, reason, false))
    })
    if (!carried) this.network_silent(pipe)
  }

  // Nobody answers its goodbye, so it stops waiting for one.
  private network_silent({ network, from }: Pipe): void {
    network.clock.after(1000, from.owner, () => this.ended(1006, '', false))
  }
}

class ServerEnd implements ServerSocket {
  readyState = 1

  constructor(
    public data: unknown,
    private readonly client: ClientSocket,
    readonly pipe: Pipe,
    private readonly listener: Listener,
    readonly remoteAddress: string,
    asked: Sent,
  ) {
    this.about = {
      to: listener.owner, method: 'SOCKET', url: client.url, status: null, headers: null, asked,
    }
  }

  private readonly about: Sent

  send(message: string | Uint8Array): number {
    if (this.readyState !== 1 || this.listener.owner.gone) return 0
    const { own_pings, websocket } = this.listener.options
    // Bun drops what is more than its limit, and goes on. The ws package keeps all of it.
    const limit = own_pings ? Infinity : websocket?.backpressureLimit ?? bun_waiting_bytes_max
    if (this.pipe.waiting_bytes.down > limit) {
      this.pipe.dropped += 1
      return 0
    }
    this.pipe.network.on_sent?.(this.pipe.from, this.about, message)
    const copy = typeof message === 'string' ? message : new Uint8Array(message)
    const size = typeof copy === 'string' ? Buffer.byteLength(copy) : copy.length
    const carried = this.pipe.carry('down', size, () => this.client.heard(copy))
    return carried ? size : -1
  }

  getBufferedAmount(): number {
    return this.pipe.waiting_bytes.down
  }

  heard(message: string | Uint8Array): void {
    if (this.readyState !== 1 && !this.waits_for_goodbye) return
    const { websocket } = this.listener.options
    const size = typeof message === 'string' ? Buffer.byteLength(message) : message.length
    if (size > (websocket!.maxPayloadLength ?? Infinity)) return this.close(1009, '')
    websocket!.message(this, typeof message === 'string' ? message : Buffer.from(message))
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState !== 1) return
    this.readyState = 2
    this.pipe.carry('down', 0, () => this.client.ended(code, reason, false))
    this.pipe.network.clock.after(0, this.listener.owner, () => this.ended(code, reason))
  }

  ping(heard: () => void): void {
    this.pipe.carry('down', 0, () => {
      if (this.client.readyState === 1) this.pipe.carry('up', 0, heard)
    })
  }

  // Until the other end has answered, what it sent before is still heard.
  private waits_for_goodbye = false

  goodbye(code: number, reason: string, most_ms: number): void {
    if (this.readyState !== 1) return
    this.readyState = 2
    this.waits_for_goodbye = true
    const { clock } = this.pipe.network
    const waited = clock.after(most_ms, this.listener.owner, () => this.ended(1006, ''))
    this.pipe.carry('down', 0, () => {
      this.client.ended(code, reason, false)
      this.pipe.carry('up', 0, () => {
        clock.cancel(waited)
        this.ended(code, reason)
      })
    })
  }

  cut(): void {
    if (this.readyState === 3) return
    this.readyState = 2
    this.waits_for_goodbye = false
    this.pipe.carry('down', 0, () => this.client.ended(1006, '', true))
    this.pipe.network.clock.after(0, this.listener.owner, () => this.ended(1006, ''))
  }

  get finds_out_itself(): boolean {
    return this.listener.options.own_pings === true
  }

  ended(code: number, reason: string): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.waits_for_goodbye = false
    this.pipe.state = 'closed'
    this.listener.options.websocket!.close(this, code, reason)
  }
}

// What an answer or a message belongs to. The status comes with the first bytes of an answer.
export type Sent = {
  // Whoever is asked.
  readonly to: Owner
  readonly method: string
  readonly url: string
  status: number | null
  headers: Headers | null
  // What the program threw instead of answering.
  failed?: unknown
  // For a live connection, the request it came of.
  readonly asked?: Sent
}

// What the browser of one computer asks of one address now, and what waits for a connection.
type Lines = { readonly open: Set<Exchange>; readonly waiting: Set<Exchange> }

export class Network {
  readonly hosts: Host[] = []
  private readonly lines = new Map<string, Lines>()
  private readonly sockets = new Set<{ client: ClientSocket; end: ServerEnd; pipe: Pipe }>()
  // Requests that have not all of their answer yet.
  readonly askings = new Set<Exchange>()
  // How much longer than usual a request takes to go, where somebody holds it up.
  held_up: ((from: Place, request: Request) => number) | null = null
  // Everything a listener was asked, and everything it sent and to whom, as it was sent: for
  // whoever looks on. A request and its answer come with the same `about`.
  on_request: ((from: Place, request: Request, about: Sent) => void) | null = null
  on_sent: ((to: Place, about: Sent, bytes: string | Uint8Array) => void) | null = null
  // The HTTP body ended normally, including an empty reply. A broken stream never gets here.
  on_sent_end: ((about: Sent) => void) | null = null
  // What is said on a live connection by whoever opened it.
  on_told: ((from: Place, to: Place, bytes: string | Uint8Array, url: string) => void) | null =
    null
  // A server closed a connection on which it had said nothing for too long.
  on_silent: ((exchange: Exchange) => void) | null = null
  // A browser has no connection left for a request: each is kept by an answer that goes on for as
  // long as its page is open.
  on_crowded: ((waits: Exchange, kept: readonly Exchange[]) => void) | null = null
  // Whether the connection of a request ends once all was done for it, just before its answer
  // comes: on one computer as well as between two.
  loses_answer: ((from: Place, request: Request) => boolean) | null = null
  // Whoever looks on may hold a request at the door of the one asked, and lets it in at a moment
  // of their own. Whether they do.
  at_door: ((request: Request, lets_in: () => void) => boolean) | null = null
  // Whoever asks may send it more than once, and goes by one of the answers. Null leaves it.
  asks_again: ((asked: { from: Place; request: Request; body: Uint8Array | null },
    send: () => Promise<Response>) => Promise<Response> | null) | null = null
  // How bytes come from one program to another.
  readonly pieces = new Pieces()
  requests_count = 0
  // Requests whose body does not come at once. One that is not here has it whole.
  readonly body_ways = new WeakMap<Request, BodyWay>()
  // Channels straight between two computers, where a run has them.
  meetings: Meetings | null = null

  constructor(readonly clock: Clock, readonly prng: Prng) {}

  host_add(host: Host): Host {
    assert(this.hosts.every((one) => one.address !== host.address), 'an address is one computer')
    this.hosts.push(host)
    return host
  }

  reaches(from: Host, to: Host): boolean {
    return from === to || (from.reach === 'up' && to.reach === 'up' && this.near(from, to))
  }

  // A network laid over all others: the address there of each computer that is in it now.
  overlay: ((host: Host) => string | null) | null = null
  // Networks that reach nothing beyond them now.
  readonly cut_off = new Set<string>()

  // Whether one may find the other by its address: on the same network, or on the internet.
  private near(from: Host, to: Host): boolean {
    if (to.lan === from.lan) return true
    if (this.overlay?.(from) && this.overlay(to)) return true
    return to.lan === null && !this.cut_off.has(from.lan ?? '')
  }

  cut_off_set(lan: string, off: boolean): void {
    if (off) this.cut_off.add(lan)
    else this.cut_off.delete(lan)
    this.changed()
    if (!off) return
    for (const host of this.hosts) {
      if (host.lan === lan) this.open_lost(host, silence_ms, { beyond: true, returns: true })
    }
  }

  delay(pipe: { from: Place; to: Place }): number {
    return this.delay_between(pipe.from.host, pipe.to.host)
  }

  delay_between(from: Host, to: Host): number {
    if (from === to) return this.prng.below(2)
    const late = Math.max(from.late_per_thousand, to.late_per_thousand)
    const more_ms = late > 0 && this.prng.below(1000) < late ? this.prng.between(...late_ms) : 0
    return 1 + more_ms + this.prng.below(Math.max(from.delay_ms_max, to.delay_ms_max))
  }

  resolve(name: string, from: Host): Host | null {
    if (loopbacks.has(name)) return from
    const there = this.hosts.filter((one) => this.near(from, one))
    const over = name.endsWith('.ts.net') || name.startsWith('100.')
    if (over && !this.overlay?.(from)) return null
    return there.find((one) => one.address === name || one.named(name) ||
      (over && this.overlay?.(one) === name)) ??
      there.find((one) => one.named(name, true)) ?? null
  }

  listener(from: Host, url: URL): Listener | null {
    const host = this.resolve(url.hostname, from)
    const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port)
    const listener = host?.listeners.get(port) ?? null
    if (listener === null || listener.owner.gone) return null
    const local = loopbacks.has(listener.hostname)
    return local && !loopbacks.has(url.hostname) ? null : listener
  }

  port_taken(host: Host, port: number): boolean {
    const listener = host.listeners.get(port)
    return host.plain.has(port) || (listener !== undefined && !listener.owner.gone)
  }

  // Which program answers there, if any.
  port_owner(host: Host, port: number): Owner | null {
    const { owner = null } = host.listeners.get(port) ?? {}
    return owner === null || owner.gone ? null : owner
  }

  port_free_any(host: Host): number {
    for (;;) {
      const port = this.prng.between(port_any_first, port_any_last)
      if (!this.port_taken(host, port)) return port
    }
  }

  // Sent, and heard only by one who listens there. Nobody is told when it is lost.
  datagram(from: Place, to: string, port: number, bytes: Buffer, sender: From): void {
    const one = this.resolve(to, from.host)
    // Some addresses are everybody's on one network.
    const all = /^(22[4-9]|23\d)\./.test(to)
      ? this.hosts.filter((host) => host !== from.host && host.lan === from.host.lan)
      : one === null ? [] : [one]
    for (const host of all) {
      if (!this.reaches(from.host, host)) continue
      const lost = Math.max(from.host.lost_per_thousand, host.lost_per_thousand)
      if (this.prng.below(1000) < lost) continue
      const there = host.datagrams.get(port)
      if (there === undefined || there.program.gone) continue
      this.clock.after(this.delay_between(from.host, host), there.program, () =>
        there.heard(bytes, sender))
    }
  }

  // How the computers of a home are seen from outside: all by the one address of their router.
  outside_address: ((host: Host) => string | null) | null = null
  address_seen(from: Host, by: Host): string {
    if (from === by) return '127.0.0.1'
    if (from.lan !== by.lan && by.lan !== null) return this.overlay?.(from) ?? from.address
    return (by.lan === null ? this.outside_address?.(from) : null) ?? from.address
  }

  serve(place: Place, options: ServeOptions): SimulatedServer {
    const { host, owner } = place
    const port = options.port === 0 ? this.port_free_any(host) : options.port
    if (this.port_taken(host, port)) {
      throw Object.assign(new Error(`Failed to start server. Is port ${port} in use?`), {
        code: 'EADDRINUSE', errno: 0, syscall: 'listen',
      })
    }
    const asked: Listener['asked'] = new WeakMap()
    const hostname = options.hostname ?? '0.0.0.0'
    const server: SimulatedServer = {
      port,
      hostname,
      upgrade: (request, given) => {
        const one = asked.get(request)
        if (one === undefined || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
          return false
        }
        assert(one.upgraded === null, 'a request becomes one live connection')
        one.upgraded = { data: given?.data }
        return true
      },
      requestIP: (request) => {
        const one = asked.get(request)
        return one === undefined ? null : { address: one.address, port: 50000, family: 'IPv4' }
      },
      live: (request) => asked.get(request)?.live ?? null,
      stop: async (close_active) => {
        if (host.listeners.get(port) === listener) host.listeners.delete(port)
        if (close_active) this.owner_gone(owner, listener)
      },
    }
    const listener: Listener = { host, port, hostname, owner, options, server, asked }
    host.listeners.set(port, listener)
    return server
  }

  // A request from a program or page, and its answer.
  async ask(from: Place, request: Request, url_shown = request.url): Promise<Response> {
    const { signal } = request
    if (signal.aborted) throw signal.reason
    const body = request.body === null ? null : new Uint8Array(await request.arrayBuffer())
    if (signal.aborted) throw signal.reason
    assert((body?.length ?? 0) <= body_bytes_max, 'a body is bounded')
    const wait_ms = this.held_up?.(from, request) ?? 0
    if (wait_ms > 0) await this.wait(from, signal, wait_ms)
    const send = () => {
      this.requests_count += 1
      const exchange = new Exchange(this, from, request, body, url_shown)
      exchange.begin()
      return exchange.answer
    }
    return this.asks_again?.({ from, request, body }, send) ?? send()
  }

  private wait({ owner }: Place, signal: AbortSignal, wait_ms: number): Promise<void> {
    return new Promise((done, fail) => {
      const job = this.clock.after(wait_ms, owner, done)
      signal.addEventListener('abort', () => {
        this.clock.cancel(job)
        fail(signal.reason)
      }, { once: true })
    })
  }

  private lines_of({ from, request }: Exchange): Lines | null {
    const { protocol, origin } = new URL(request.url)
    const { name = '' } = from.owner as Partial<Program>
    if (protocol !== 'http:' || !of_a_browser.has(name)) return null
    const key = `${from.host.name} ${origin}`
    const lines = this.lines.get(key) ?? { open: new Set<Exchange>(), waiting: new Set<Exchange>() }
    this.lines.set(key, lines)
    return lines
  }

  // It goes at once, or as soon as there is a connection for it.
  line_take(asking: Exchange): void {
    const lines = this.lines_of(asking)
    if (lines !== null && lines.open.size >= browser_lines_max) {
      lines.waiting.add(asking)
      return void this.clock.after(crowded_ms, null, () => {
        const kept = [...lines.open]
        const for_ever = lines.waiting.has(asking) && kept.every(({ goes_on }) => goes_on)
        if (for_ever) this.on_crowded?.(asking, kept)
      })
    }
    lines?.open.add(asking)
    asking.goes()
  }

  asking_over(asking: Exchange): void {
    this.askings.delete(asking)
    const lines = this.lines_of(asking)
    lines?.waiting.delete(asking)
    if (!lines?.open.delete(asking)) return
    const [next] = lines.waiting
    if (next === undefined) return
    lines.waiting.delete(next)
    lines.open.add(next)
    this.clock.after(0, next.from.owner, () => next.goes())
  }

  // Opens a live connection, asked for by a program or page.
  connect(from: Place, address: string, headers: Record<string, string> = {}): ClientSocket {
    const url = new URL(address)
    const client = new ClientSocket(address)
    const { clock } = this
    const fail = (delay_ms: number) =>
      clock.after(delay_ms, from.owner, () => client.ended(1006, '', true))
    const web = new URL(address.replace(/^ws/, 'http'))
    const target = this.resolve(url.hostname, from.host)
    const listener = this.listener(from.host, web)
    if (target !== null && target !== from.host && !this.reaches(from.host, target)) {
      fail(from.host.reach === 'down' ? 1 : silence_ms)
      return client
    }
    if (listener === null || target === null) {
      fail(this.prng.between(1, 20))
      return client
    }
    const request = new Request(url_named(web, headers?.host ?? url.host), {
      headers: {
        host: url.host, connection: 'Upgrade', upgrade: 'websocket',
        'sec-websocket-version': '13', 'sec-websocket-key': 'c2ltdWxhdGVkIHNvY2tldA==', ...headers,
      },
    })
    clock.after(this.delay_between(from.host, target), listener.owner, () => {
      const remote = this.address_seen(from.host, target)
      const about: Sent = {
        to: listener.owner, method: 'GET', url: request.url, status: null, headers: null,
      }
      let open = false
      const live = (data: unknown) => {
        open = true
        return this.socket_open(from, listener, client, data, remote, about)
      }
      const asked: Asked = { address: remote, upgraded: null, live }
      listener.asked.set(request, asked)
      this.on_request?.(from, request, about)
      const settled = (answer: unknown) => {
        if (open) return
        if (listener.owner.gone) return void fail(1)
        if (asked.upgraded === null || answer !== undefined) {
          if (answer instanceof Response) {
            about.status = answer.status
            about.headers = answer.headers
            this.on_sent?.(from, about, '')
          }
          return void fail(this.delay_between(from.host, target))
        }
        live(asked.upgraded.data)
      }
      const answer = listener.options.fetch(request, listener.server)
      if (answer instanceof Promise) void answer.then(settled, () => fail(1))
      else settled(answer)
    })
    return client
  }

  private socket_open(
    from: Place,
    listener: Listener,
    client: ClientSocket,
    data: unknown,
    remote: string,
    asked: Sent,
  ): ServerEnd {
    const pipe = new Pipe(this, from, { host: listener.host, owner: listener.owner })
    const end = new ServerEnd(data, client, pipe, listener, remote, asked)
    const socket = { client, end, pipe }
    this.sockets.add(socket)
    client.pipe = pipe
    client.server_end = end
    const carried = pipe.carry('down', 0, () => {
      if (client.readyState === 2) {
        pipe.carry('up', 0, () => end.ended(1006, ''))
        return client.ended(1006, '', false)
      }
      client.opened()
    })
    // The network went while it was being made: nobody waits for it longer than some minutes.
    if (!carried) this.socket_lost(socket, connect_ms_max)
    listener.options.websocket!.open(end)
    // Who asked for it ended while it was being made: the system closes it, as any of theirs.
    if (from.owner.gone) {
      this.sockets.delete(socket)
      pipe.carry('up', 0, () => end.ended(1006, ''))
    }
    return end
  }

  // Requests still without their whole answer that nothing on the way holds up.
  askings_old(ms: number): { from: Place; to: Place; url: string; since_ms: number }[] {
    return [...this.askings].filter(({ from, to, since_ms, goes_on }) =>
      since_ms <= ms && !goes_on &&
      // What was under way as one of them lost its network may be lost.
      Math.max(from.host.moved_ms, to.host.moved_ms) < since_ms &&
      !from.owner.gone && !to.owner.gone && this.reaches(from.host, to.host))
  }

  // The most bytes that are held for one end of a connection, which has not taken them.
  bytes_held(): { bytes: number; to: Place; url: string } | null {
    const all = [
      ...[...this.sockets].map(({ pipe, client }) =>
        ({ bytes: pipe.waiting_bytes.down, to: pipe.from, url: client.url })),
      ...[...this.askings].map((one) => ({ bytes: one.bytes_held, to: one.from, url: one.url })),
    ]
    return all.reduce<typeof all[number] | null>((most, one) =>
      most === null || one.bytes > most.bytes ? one : most, null)
  }

  // How many live connections of some kind are open now.
  sockets_count(fits: (from: Owner, url: string) => boolean): number {
    return [...this.sockets].filter(({ client, end, pipe }) =>
      end.readyState === 1 && fits(pipe.from.owner, client.url)).length
  }

  asking_count(): number {
    return this.askings.size
  }

  sockets_open(owner?: Owner): number {
    let count = 0
    for (const { pipe, end } of this.sockets) {
      if (pipe.state === 'closed') continue
      if (owner === undefined || pipe.from.owner === owner || pipe.to.owner === owner) {
        if (end.readyState < 3) count += 1
      }
    }
    return count
  }

  // A device leaves or rejoins the network. What was open on it is dead, and each end finds out
  // in its own time.
  reach_set(host: Host, reach: Reach): void {
    if (host.reach !== reach) host.moved_ms = this.clock.elapsed_ms()
    host.reach = reach
    this.changed()
    if (reach === 'down') this.open_lost(host, 200)
    if (reach === 'hung') this.open_lost(host, silence_ms, { returns: true })
  }

  // A device is carried from one network to another.
  lan_set(host: Host, lan: string): void {
    if (host.lan === lan) return
    host.lan = lan
    host.moved_ms = this.clock.elapsed_ms()
    this.changed()
    this.open_lost(host, 200)
  }

  // Told when something about who reaches whom has changed.
  readonly on_change = new Set<() => void>()
  changed(): void {
    for (const { pipe } of this.sockets) {
      if (pipe.held !== null && this.reaches(pipe.from.host, pipe.to.host)) pipe.go_on()
    }
    for (const heard of this.on_change) heard()
  }

  // `beyond`: only what leads out of its own network. `returns`: it may be back before anybody
  // gave up, and then some connections go on.
  private open_lost(
    host: Host,
    within_ms: number,
    { beyond = false, returns = false }: { beyond?: boolean; returns?: boolean } = {},
  ): void {
    // Those within one network go on when only what is beyond it is lost.
    const inside = (to: Host) => to === host || (beyond && to.lan === host.lan)
    for (const socket of [...this.sockets]) {
      const { pipe } = socket
      if (inside(pipe.from.host) && inside(pipe.to.host)) continue
      if (pipe.from.host !== host && pipe.to.host !== host) continue
      if (pipe.state === 'closed' || pipe.hung) continue
      if (!returns || (pipe.held === null && this.prng.chance(0.4))) {
        pipe.held = null
        pipe.hung = true
        this.socket_lost(socket, within_ms)
      } else if (pipe.held === null) this.hold(socket, within_ms)
    }
    for (const asking of [...this.askings]) {
      if (asking.from.host !== host || inside(asking.to.host)) continue
      const lost_ms = this.prng.between(1, within_ms)
      this.clock.after(lost_ms, asking.from.owner, () => asking.fail(cut()))
    }
  }

  private hold(socket: { client: ClientSocket; end: ServerEnd; pipe: Pipe }, most_ms: number) {
    const { pipe } = socket
    const held = pipe.held = [] as NonNullable<Pipe['held']>
    this.clock.after(this.prng.between(Math.ceil(most_ms / 4), most_ms), null, () => {
      if (pipe.held !== held) return
      pipe.held = null
      pipe.hung = true
      this.socket_lost(socket, 1000)
    })
  }

  private socket_lost(
    { client, end, pipe }: { client: ClientSocket; end: ServerEnd; pipe: Pipe },
    within_ms: number,
  ): void {
    const { clock, prng } = this
    clock.after(prng.between(1, within_ms), pipe.from.owner, () => client.ended(1006, '', true))
    if (end.finds_out_itself) return
    clock.after(prng.between(1, pinged_ms_max), pipe.to.owner, () => end.ended(1006, ''))
  }

  // One live connection dies, as a phone's does when it changes networks.
  socket_cut(prng: Prng): boolean {
    const open = [...this.sockets].filter(({ pipe }) => pipe.state === 'open' && !pipe.hung)
    if (open.length === 0) return false
    const chosen = open[prng.below(open.length)]!
    chosen.pipe.hung = true
    this.socket_lost(chosen, 5000)
    return true
  }

  // Everything one program has open is lost, as when the system stopped it for long.
  owner_cut(owner: Owner): void {
    for (const socket of [...this.sockets]) {
      const { pipe } = socket
      if (pipe.from.owner !== owner || pipe.state === 'closed' || pipe.hung) continue
      pipe.hung = true
      this.socket_lost(socket, 200)
    }
    for (const asking of [...this.askings]) {
      if (asking.from.owner !== owner) continue
      // It hears of it only when it goes on, and until then waits for nothing.
      this.askings.delete(asking)
      this.clock.after(this.prng.between(1, 200), owner, () => asking.fail(cut()))
    }
  }

  // A program stopped: everything it had open closes, as the system closes it.
  owner_gone(owner: Owner, only?: Listener): void {
    for (const host of this.hosts) {
      for (const [port, listener] of host.listeners) {
        if (listener.owner === owner && only === undefined) host.listeners.delete(port)
      }
    }
    for (const socket of [...this.sockets]) {
      const { client, end, pipe } = socket
      if (pipe.state === 'closed') {
        this.sockets.delete(socket)
        continue
      }
      if (pipe.to.owner === owner) {
        this.sockets.delete(socket)
        pipe.state = 'closed'
        pipe.carry('down', 0, () => client.ended(1006, '', true))
      } else if (pipe.from.owner === owner && only === undefined) {
        this.sockets.delete(socket)
        pipe.carry('up', 0, () => end.ended(1006, ''))
      }
    }
    for (const asking of [...this.askings]) {
      if (asking.to.owner === owner) {
        asking.fail(cut())
        if (only !== undefined) asking.cut()
      } else if (asking.from.owner === owner && only === undefined) asking.stop()
    }
    if (only === undefined) this.changed()
  }
}
