// A way in from outside, asked of the home router (port_words.ts): one UDP port of the
// router's, sent on to a port of this computer, for as long as a device's meeting needs it
// (direct.ts). With it a device is met from a network that gives every connection a different
// address, where the two cannot otherwise find each other. It happens without the person's
// doing, and a way is opened only for a meeting and given back when it ends: at any other time
// the router lets in what it did before.
//
// Which way of asking the router speaks is looked for now and then, never while a device
// waits: a meeting asks only a router already known to answer, once, quickly, and goes on
// without a way when it does not. A way is opened only at the address a server outside saw
// this computer come from: a router that says another, or has none of the internet's own (it
// sits behind another, or behind its provider's shared address), is of no use.
//
// A way remembers how it was asked for, so it is renewed and given back the same way whatever
// is known of the router by then. It is written down (`kept`) before the router is asked for
// it, and stays written until the router has said it is gone: a giving back the router did not
// hear is tried again, now and then and when the computer next starts.

import type { PortStore } from './home_file'
import type { Time, TimerHandle } from '../shared/time'
import { assert, AssertionError } from '../shared/assert'
import {
  address_public,
  pcp_announce_ask,
  pcp_announce_read,
  pcp_map_ask,
  pcp_map_answer,
  pmp_address_ask,
  pmp_address_read,
  pmp_map_ask,
  pmp_map_answer,
  router_port,
  upnp_address_read,
  upnp_control,
  upnp_clean,
  upnp_error_code,
  upnp_fault,
  upnp_found,
  upnp_mapping_read,
  upnp_order,
  upnp_search,
  upnp_services,
  type Mapped,
  type UpnpAction,
} from './port_words'

// For how long a way is asked: renewed at half of what the router gave, while its meeting lives.
// Short, so that one this computer could not give back is not open for long.
export const way_lifetime_s = 120
// The ways asked of the router in a minute, at most: a device that asks to be met over and over
// is met without one past this, and the router is left in peace.
export const asks_per_minute_max = 12
// A router on the home network answers at once, or not at all.
const ask_wait_ms = 400
const search_wait_ms = 1500
const http_wait_ms = 2000
// An order a meeting waits on is given less time than a reading no one waits on.
const order_wait_ms = 1000
// A way the router would not renew is asked for again after this long.
const renew_again_ms = 30_000
// Ways owed back are offered again this often, and for this long: a router that has not taken
// one back by then is not this computer's router any more, or keeps nothing that long.
const settle_rest_ms = 30_000
const owed_keep_ms = 24 * 60 * 60_000
const settle_at_once = 4
// The router is looked for again this often: it may have been changed, or the network.
export const look_rest_ms = 10 * 60_000
// And this soon after one that answered before answered nothing: it may only have been busy.
export const look_again_ms = 60_000
// A router's answers are small: one that is not is no router's.
const answer_bytes_max = 512 * 1024
// As many ways as there are meetings at once (direct.ts), and some left behind.
export const ways_max = 64
// A crash can leave both a full set of open meetings and as many earlier debts.
export const ways_kept_max = 2 * ways_max

export type Route = {
  // The router this computer's traffic leaves by, and this computer's address toward it.
  readonly gateway: string
  readonly local: string
  // The router's address on the wire, where it can be told: at home and elsewhere a router
  // is often at the very same address, and by this the two are told apart.
  readonly mac?: string
}

export type PortMapDeps = {
  readonly route: () => Promise<Route | null>
  // One datagram to the router, and the first answer from there that `read` takes, or null in
  // `wait_ms`: what does not read is passed over, as anything at home may send it.
  readonly udp: <T>(
    host: string,
    port: number,
    bytes: Uint8Array,
    wait_ms: number,
    read: (answer: Uint8Array) => T | null,
  ) => Promise<T | null>
  // A search for the router `gateway`, and what it answered in `wait_ms`.
  readonly search: (gateway: string, bytes: Uint8Array, wait_ms: number) => Promise<string[]>
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>
  readonly nonce: () => Uint8Array
  readonly time: Time
  readonly log: (line: string) => void
  readonly ports?: PortStore
  // The 1.13.0 reader and writer, used to exercise downgrades and simulated disks.
  readonly kept?: { read(): string | null; write(text: string): void }
}

// Where a router that speaks UPnP takes its orders, and as which kind of service.
type Orders = { readonly control: string; readonly service: string }

// How a router is asked. `address`: where it says it is outside, when it says so before a way
// is asked for (PCP says it only with the way).
type Speaks = { readonly route: Route; readonly address: string | null } & (
  | { readonly by: 'pcp' | 'nat-pmp' }
  | ({ readonly by: 'upnp' } & Orders)
)

// What a router made of an asking: a way (none left, for a giving back), a refusal in so many
// words, 'unclear' when it answered without standing by the asking, or null when nothing was
// heard and what it did is not known.
type Answered = Mapped | 'refused' | 'unclear' | null

export type Way = {
  // Where a device outside sends to reach the computer's port `internal`.
  readonly address: string
  port: number
  readonly internal: number
  // How it was asked for, and the word PCP wants said again with each asking for it.
  readonly via: Speaks
  readonly nonce: string
  // When to ask again, should the meeting still live.
  renew_at_ms: number
  // Since when it is owed back, as the record has it of a way a stopped computer left.
  readonly since_ms?: number
}

const hex = (bytes: Uint8Array) =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
const unhex = (text: string) =>
  new Uint8Array((text.match(/../g) ?? []).map((two) => parseInt(two, 16)))

// A refresh can run while meetings still use the previous router.
type Discovery =
  | { phase: 'unknown'; via: null }
  | { phase: 'probing'; via: Speaks | null; looked_ms: number; done: Promise<void> }
  | { phase: 'known'; via: Speaks; looked_ms: number }
  | { phase: 'cooldown'; via: null; looked_ms: number }

type Cleanup =
  | { phase: 'ready' | 'draining' | 'closed' }
  | { phase: 'scheduled'; timer: TimerHandle }

// Left: owed from before this start, when the router may have given its port to another since.
type Owed = { phase: 'pending' | 'releasing'; since_ms: number; left?: true; check?: true }

export class PortMap {
  private discovery: Discovery = { phase: 'unknown', via: null }
  // A router has answered a lookup at least once: one that then answers nothing is looked for
  // again soon, and after every such lookup until one answers, rather than after the long rest.
  private answered_before = false
  private readonly open_ways = new Set<Way>()
  // A meeting can end with a renewal already on its way to the router. Its row
  // stays until that request too has had its answer and been given back.
  private readonly renewing = new Map<Way, 'checking' | 'asked'>()
  // Ways the router is being asked for, of which it has not yet said.
  private readonly asking = new Set<Way>()
  // A nonce can be reused by an old router. Only the id identifies the row to release.
  private readonly ids = new WeakMap<Way, number>()
  // Ways to give back that the router has not said are gone, and since when each is owed.
  private readonly owed = new Map<Way, Owed>()
  private settled_ms: number | null = null
  // Givings back the router has not yet answered: a computer that stops waits on them a moment.
  private readonly giving = new Set<Promise<unknown>>()
  private cleanup: Cleanup = { phase: 'ready' }
  // When each of the last ways was asked for (`asks_per_minute_max`).
  private asked_ms: number[] = []

  constructor(private readonly deps: PortMapDeps) {
    assert(typeof deps.udp === 'function' && typeof deps.search === 'function', 'a way to ask')
    assert(way_lifetime_s >= 120, 'a way outlasts the asking for it')
    assert(!deps.kept || !deps.ports, 'there is one owner of the record of mappings')
  }

  // Whether a router is known that may give ways in.
  get known(): boolean {
    assert(this.open_ways.size <= ways_max, 'the ways open are few')
    return this.discovery.via !== null
  }

  private get stopped(): boolean {
    return this.cleanup.phase === 'draining' || this.cleanup.phase === 'closed'
  }

  // Looks for a router that gives ways in, unless it was looked for lately. Asked freely:
  // lookings asked at once are one.
  look(): Promise<void> {
    const now_ms = this.deps.time.elapsed_ms()
    assert(Number.isFinite(now_ms), 'a looking happens at a time')
    if (this.stopped) return Promise.resolve()
    const settled_ms = this.settled_ms
    if (settled_ms === null || now_ms - settled_ms >= settle_rest_ms) {
      void this.waited(this.settle())
    }
    const previous = this.discovery
    if (previous.phase === 'probing') return previous.done
    if (previous.phase !== 'unknown' && now_ms - previous.looked_ms < look_rest_ms) {
      return Promise.resolve()
    }
    const done = this.find()
      .catch((error: Error) => this.deps.log(`way in: ${error.message.slice(0, 160)}`))
      .then(() => {
        const finished = this.discovery
        assert(finished.phase === 'probing', 'a lookup owns the probe until it finishes')
        if (finished.via !== null) this.answered_before = true
        // One that was here and is not found may only have missed the asking: looked for again
        // soon, and after each lookup that finds none while a router once answered, not after
        // the long rest between other lookings.
        if (finished.via === null && this.answered_before) {
          finished.looked_ms = this.deps.time.elapsed_ms() - look_rest_ms + look_again_ms
        }
        const { via, looked_ms } = finished
        this.discovery = via === null
          ? { phase: 'cooldown', via, looked_ms }
          : { phase: 'known', via, looked_ms }
      })
    this.discovery = { phase: 'probing', via: previous.via, looked_ms: now_ms, done }
    return done
  }

  private async find(): Promise<void> {
    const route = await this.deps.route()
    const probe = this.discovery
    assert(probe.phase === 'probing', 'only one lookup asks the router')
    const was = probe.via?.by ?? null
    const found = route === null ? null : await this.find_at(route)
    probe.via = found
    if (found !== null && found.by !== was) {
      this.deps.log(`way in: the router gives one (${found.by})`)
    }
    assert(found === null || found.address === null || address_public(found.address), 'of use')
  }

  private async find_at(route: Route): Promise<Speaks | null> {
    assert(route.gateway.length > 0 && route.local.length > 0, 'a route names both ends')
    // A router is at home: what this computer leaves by at an address of the internet's is none.
    if (address_public(route.gateway)) return null
    const found = (await this.find_pcp(route)) ?? (await this.find_pmp(route))
    const speaks = found ?? (await this.find_upnp(route))
    if (speaks === null || speaks.address === null || address_public(speaks.address)) return speaks
    assert(speaks.route === route, 'the router found is the one this computer leaves by')
    this.deps.log(`way in: the router has no address of its own outside (${speaks.by})`)
    return null
  }

  private async find_pcp(route: Route): Promise<Speaks | null> {
    assert(route.gateway.length > 0, 'a router to ask')
    const ask = pcp_announce_ask(route.local)
    const read = pcp_announce_read
    const said = await this.deps.udp(route.gateway, router_port, ask, ask_wait_ms, read)
    assert(said === null || said === true, 'PCP is spoken or is not')
    return said === null ? null : { by: 'pcp', route, address: null }
  }

  private async find_pmp(route: Route): Promise<Speaks | null> {
    assert(route.gateway.length > 0, 'a router to ask')
    const ask = pmp_address_ask()
    const read = pmp_address_read
    const address = await this.deps.udp(route.gateway, router_port, ask, ask_wait_ms, read)
    assert(address === null || address.length >= 7, 'an address read is one')
    return address === null ? null : { by: 'nat-pmp', route, address }
  }

  private async find_upnp(route: Route): Promise<Speaks | null> {
    assert(route.gateway.length > 0 && route.local.length > 0, 'a route names both ends')
    for (const service of upnp_services) {
      const answers = await this.deps.search(route.gateway, upnp_search(service), search_wait_ms)
      // Of what was answered, the few places that could be the router's own are read.
      const places = answers.map((answer) => upnp_found(answer, route.gateway)?.href ?? null)
      const read = [...new Set(places.filter((href) => href !== null))].slice(0, 4)
      for (const at of read.map((href) => new URL(href))) {
        const described = await this.read(at.href, { method: 'GET' })
        const body = described !== null && described.status === 200 ? described.text : null
        const control = body === null ? null : upnp_control(body, at)
        if (control === null) continue
        const orders = { route, control: control.url.href, service: control.service }
        const heard = await this.order(orders, 'GetExternalIPAddress', {})
        const said =
          heard === null || heard.text === null || heard.status !== 200 || upnp_fault(heard.text)
            ? null
            : heard.text
        const address = said === null ? null : upnp_address_read(said)
        if (address !== null) return { by: 'upnp', address, ...orders }
        assert(new URL(orders.control).hostname === route.gateway, 'orders went to the router')
        if (said === null) continue
        // A router that takes orders and names no address has none of its own outside.
        this.deps.log('way in: the router says no address of its own outside (upnp)')
        return null
      }
    }
    return null
  }

  // A way in to this computer's port `internal`, at `seen`, the address a server outside saw
  // this computer come from. Null: no router known, it gave none, or it is not at `seen`.
  open(internal: number, seen: string): Promise<Way | null> {
    assert(Number.isInteger(internal) && internal > 0 && internal <= 0xffff, 'a port to reach')
    const via = this.discovery.via
    const none = Promise.resolve(null)
    if (this.stopped || via === null || !address_public(seen)) return none
    if (via.address !== null && via.address !== seen) return none
    const active = this.open_ways.size + this.asking.size
    if (active >= ways_max || active + this.owed.size >= ways_kept_max) return none
    if (!this.budget()) return none
    const nonce = hex(this.deps.nonce())
    const way: Way = { address: seen, port: internal, internal, via, nonce, renew_at_ms: 0 }
    // The old forward can still hold this port until the router confirms its replacement.
    this.asking.add(way)
    if (!this.keep((ports) => {
      const id = ports.port_owe(way, this.deps.time.now_ms())
      assert(Number.isSafeInteger(id) && id > 0, 'a router request has a durable identity')
      this.ids.set(way, id)
    })) {
      this.asking.delete(way)
      return none
    }
    const asked = this.ask(way)
    void this.waited(asked.then(() => undefined))
    return asked
  }

  private async ask(way: Way): Promise<Way | null> {
    assert(this.asking.has(way), 'a way asked for is written down first')
    const { via, nonce, internal } = way
    // The network may have changed since the router was found: a way is asked only of the
    // router this computer leaves by now, for the address it has now.
    const route = await this.deps.route().catch(() => null)
    if (this.stopped || !same(route, via.route)) {
      if (route !== null && !this.stopped) this.forget(via)
      this.asking.delete(way)
      this.release(way)
      return null
    }
    assert(!this.deps.ports || this.ids.has(way), 'the row survives route discovery')
    const got = await this.map(via, nonce, internal, internal, way_lifetime_s).catch(() => null)
    assert(this.asking.has(way), 'shutdown waits for the router answer')
    this.asking.delete(way)
    return this.opened(way, got)
  }

  // What the router made of the asking for `way`, taken up: the way is held, or is not to be.
  private opened(way: Way, got: Answered): Way | null {
    assert(!this.open_ways.has(way) && !this.owed.has(way), 'a way is taken up once')
    const now_ms = this.deps.time.elapsed_ms()
    if (got === 'refused') {
      // Said no in so many words: there is nothing of this computer's to give back, and the
      // port may be another's.
      this.release(way)
      return null
    }
    if (got === 'unclear') {
      this.owe(way, true)
      return null
    }
    const at = got?.address ?? way.via.address
    if (got === null || got.lifetime_s === 0 || at !== way.address || this.stopped) {
      // No way to be used: whatever the router may have made of the asking is owed back, and
      // the meeting does not wait on that. A router that answered nothing may be another now.
      if (got === null) this.forget(way.via)
      else way.port = got.port || way.port
      this.owe(way)
      return null
    }
    way.port = got.port
    const renew_ms = Math.max(1, Math.min(got.lifetime_s, way_lifetime_s)) * 500
    way.renew_at_ms = now_ms + renew_ms
    assert(way.renew_at_ms > now_ms, 'a new mapping has time before its renewal')
    const replaced = [...this.owed.keys()].filter((old) => shared(old, way))
    this.open_ways.add(way)
    const confirmed = this.keep((ports) => {
      const old_ids = replaced.map((old) => this.id(old))
      ports.port_confirm(this.id(way), way.port, old_ids, this.deps.time.now_ms() + renew_ms)
    }, replaced)
    if (!confirmed) {
      this.open_ways.delete(way)
      this.owe(way)
      return null
    }
    for (const old of replaced) {
      this.owed.delete(old)
      this.ids.delete(old)
    }
    assert(!shared_any(way, [...this.owed.keys()]), 'confirmation retires the previous debts')
    return way
  }

  // Whether the router may be asked for one more way this minute.
  private budget(): boolean {
    const now_ms = this.deps.time.elapsed_ms()
    assert((this.asked_ms.at(-1) ?? 0) <= now_ms, 'router requests are in elapsed order')
    this.asked_ms = this.asked_ms.filter((at_ms) => now_ms - at_ms < 60_000)
    if (this.asked_ms.length >= asks_per_minute_max) return false
    this.asked_ms.push(now_ms)
    assert(this.asked_ms.length <= asks_per_minute_max, 'the router is asked for few ways')
    return true
  }

  // A router that answered nothing may be another now: none is known until the next looking,
  // which comes sooner than it otherwise would.
  private forget(via: Speaks): void {
    assert(via.route.gateway.length > 0, 'a router was known')
    const current = this.discovery
    if (current.via !== via) return
    const looked_ms = this.deps.time.elapsed_ms() - look_rest_ms + look_again_ms
    if (current.phase === 'probing') {
      current.via = null
      current.looked_ms = looked_ms
    } else {
      this.discovery = { phase: 'cooldown', via: null, looked_ms }
    }
    assert(looked_ms <= this.deps.time.elapsed_ms(), 'the last looking is not ahead of now')
  }

  // Asked now and then while the way's meeting lives. False: the way is gone, or is another.
  async renew(way: Way): Promise<boolean> {
    assert(way.port > 0 && way.internal > 0, 'a way has its two ports')
    assert(way.address.length > 0, 'a way is at an address')
    if (!this.open_ways.has(way)) return false
    if (this.renewing.has(way) || this.deps.time.elapsed_ms() < way.renew_at_ms) return true
    this.renewing.set(way, 'checking')
    const renewal = this.renew_one(way)
    void this.waited(renewal.then(() => undefined))
    try {
      return await renewal
    } finally {
      this.renewing.delete(way)
    }
  }

  private async renew_one(way: Way): Promise<boolean> {
    assert(this.renewing.has(way), 'a renewal belongs to one open way')
    // Held off while this asking is out, and for a while after one that fails.
    way.renew_at_ms = this.deps.time.elapsed_ms() + renew_again_ms
    // A computer that has since moved, or been given another address, has a way that leads
    // to where it no longer is: given back rather than kept alive.
    const route = await this.deps.route().catch(() => null)
    if (route === null) return false
    if (!same(route, way.via.route)) {
      await this.close(way)
      return false
    }
    if (!this.open_ways.has(way)) return false
    const life_s = way_lifetime_s
    assert(!this.deps.ports || this.ids.has(way), 'renew only a recorded forward')
    this.renewing.set(way, 'asked')
    const got = await this.map(way.via, way.nonce, way.internal, way.port, life_s).catch(() => null)
    assert(this.renewing.get(way) === 'asked', 'the renewal owns its answer even after close')
    this.renewing.delete(way)
    // A close may have reached the router first. Only a confirmed replacement
    // can retire that debt while this request is in flight.
    if (!this.open_ways.has(way)) {
      if (this.owed.has(way)) this.owe(way)
      return false
    }
    if (got === null || got === 'refused' || got === 'unclear') return false
    if (got.port !== way.port || got.lifetime_s === 0) return false
    if ((got.address ?? way.address) !== way.address) return false
    const renew_ms = Math.max(1, Math.min(got.lifetime_s, life_s)) * 500
    way.renew_at_ms = this.deps.time.elapsed_ms() + renew_ms
    return true
  }

  // Given back, as it was asked for: the router lets in what it did before. Owed until the
  // router says it is gone; one that does not hear is asked again, and lets the way lapse by
  // itself in its lifetime meanwhile.
  async close(way: Way): Promise<void> {
    assert(way.port > 0 && way.internal > 0, 'a way has its two ports')
    assert(way.address.length > 0, 'a way is at an address')
    if (!this.open_ways.delete(way)) return
    await this.owe(way)
  }

  // `way` is owed back from now, and offered back at once.
  private owe(way: Way, check = false): Promise<void> {
    assert(!this.open_ways.has(way) && !this.asking.has(way), 'what is owed is no longer held')
    assert(!this.deps.ports || this.ids.has(way), 'closing keeps the same durable row')
    const owed: Owed = { phase: 'pending', since_ms: this.deps.time.elapsed_ms() }
    if (check) owed.check = true
    this.owed.set(way, owed)
    this.keep((ports) => ports.port_touch(this.id(way), way.port, this.deps.time.now_ms()))
    const route = this.deps.route().catch(() => null)
    const given = this.waited(route.then((now) => this.give_back(way, now)))
    void given.then(() => this.settle_later())
    return given
  }

  // A giving back under way, which a computer that stops waits on a moment.
  private waited(giving: Promise<void>): Promise<void> {
    assert(this.giving.size <= 8 * ways_max, 'the givings back under way are few')
    const given = giving.catch(() => undefined)
    this.giving.add(given)
    void given.then(() => this.giving.delete(given))
    return given
  }

  // One way owed is offered back to the router that gave it, when this computer still leaves
  // by that router: on another network the same address is someone else's, and is not asked
  // (a router is known by its address on the wire as well, where that can be told).
  // Nor is it offered while a newer way is at the same port, which the router would take.
  private async give_back(way: Way, route: Route | null): Promise<void> {
    assert(way.internal > 0 && way.port > 0, 'a way has its two ports')
    if (route === null || !router_same(route, way.via.route)) return
    const owed = this.owed.get(way)
    if (owed?.phase !== 'pending') return
    if (shared_any(way, [...this.open_ways, ...this.asking])) return
    owed.phase = 'releasing'
    const look_first = owed.left === true || owed.check === true
    const asked = this.map(way.via, way.nonce, way.internal, way.port, 0, look_first)
    const got = await asked.catch(() => null)
    // A renewal that completed after close can have made this way anew.
    if (this.owed.get(way) !== owed) return
    const renewing = this.renewing.get(way) === 'asked'
    const told = got !== null && got !== 'refused' && got !== 'unclear'
    if (!told || got.lifetime_s !== 0 || renewing) {
      owed.phase = 'pending'
      return
    }
    assert(this.owed.size <= ways_kept_max, 'the ways owed are few')
    if (this.owed.delete(way)) this.release(way)
  }

  // The ways still owed are offered back again, a few at a time, those longest untried first;
  // one owed too long is let go. PCP and NAT-PMP let a way lapse by themselves: only UPnP,
  // which may keep one for good, is asked for a day.
  private async settle(): Promise<void> {
    const now_ms = this.deps.time.elapsed_ms()
    this.settled_ms = now_ms
    assert(this.owed.size <= ways_kept_max, 'the ways owed are few')
    for (const [way, { since_ms }] of [...this.owed]) {
      assert(since_ms <= now_ms, 'cleanup starts no earlier than the debt')
      const keep_ms = way.via.by === 'upnp' ? owed_keep_ms : 2 * way_lifetime_s * 1000
      if (now_ms - since_ms >= keep_ms && !this.renewing.has(way)) {
        this.owed.delete(way)
        this.release(way)
      }
    }
    const some = [...this.owed].slice(0, settle_at_once)
    if (some.length > 0) {
      const route = await this.deps.route().catch(() => null)
      await Promise.all(some.map(([way]) => this.give_back(way, route)))
    }
    // Those tried and still owed go to the back of the line.
    for (const [way, owed] of some) {
      if (this.owed.get(way) !== owed) continue
      this.owed.delete(way)
      this.owed.set(way, owed)
    }
    this.settle_later()
  }

  // While anything is owed it is offered back now and then, whether or not a device asks to
  // be met meanwhile.
  private settle_later(): void {
    assert(this.owed.size <= ways_kept_max, 'the ways owed are few')
    if (this.owed.size === 0 || this.cleanup.phase !== 'ready') return
    const timer = this.deps.time.timeout_set(() => {
      if (this.cleanup.phase !== 'scheduled' || this.cleanup.timer !== timer) return
      this.cleanup = { phase: 'ready' }
      void this.waited(this.settle())
    }, settle_rest_ms, true)
    this.cleanup = { phase: 'scheduled', timer }
  }

  // Every way open is given back, and every asking and giving back under way is heard out:
  // asked when the computer stops, which waits on it a moment. No way is opened after.
  async close_all(): Promise<void> {
    assert(this.open_ways.size <= ways_max, 'the ways open are few')
    if (this.cleanup.phase === 'closed') return
    if (this.cleanup.phase === 'scheduled') this.deps.time.timeout_clear(this.cleanup.timer)
    this.cleanup = { phase: 'draining' }
    for (const way of [...this.open_ways]) void this.close(way)
    while (this.giving.size > 0) await Promise.all([...this.giving])
    this.cleanup = { phase: 'closed' }
    assert(this.open_ways.size === 0 && this.asking.size === 0, 'no way is left open')
    assert(this.renewing.size === 0, 'no outstanding renewal can reopen a port')
  }

  // The ways a computer that stopped or fell left on the router are owed back: asked when it
  // starts, before anything else is asked of the router.
  async recover(): Promise<void> {
    assert(this.open_ways.size === 0 && !this.asking.size, 'recover before asking for a way')
    assert(this.owed.size === 0, 'no live debt can be duplicated by recovery')
    const now_ms = this.deps.time.now_ms()
    let left: Way[]
    if (this.deps.ports) {
      left = this.deps.ports.ports_list().map(({ id, way, since_ms }) => {
        // An active meeting may have renewed for hours. Start its cleanup window
        // now, and keep that date across further restarts.
        if (way.renew_at_ms > 0) {
          this.keep((ports) => ports.port_touch(id, way.port, now_ms))
          since_ms = now_ms
        }
        const saved = { ...way, since_ms }
        this.ids.set(saved, id)
        return saved
      })
    } else {
      const text = this.deps.kept?.read() ?? null
      left = text === null ? [] : ways_read(text)
    }
    const elapsed = this.deps.time.elapsed_ms()
    if (left.length > 0) this.deps.log(`way in: ${left.length} left open are given back`)
    // Owed since it was first owed, as far as that was written and is not ahead of now.
    for (const way of left) {
      const since_ms = way.since_ms
      const written = typeof since_ms === 'number' && since_ms <= now_ms
      const age = written ? now_ms - since_ms : 0
      this.owed.set(way, { phase: 'pending', since_ms: elapsed - age, left: true })
    }
    assert(this.owed.size === left.length, 'recovery keeps even debts that share a port')
    if (!this.deps.ports) this.keep()
    await this.settle()
    if (this.owed.size > 0) this.deps.log(`way in: ${this.owed.size} not yet given back`)
  }

  private id(way: Way): number {
    const id = this.ids.get(way)
    assert(id !== undefined && id > 0, 'each mapping has its own row before the asking')
    return id
  }

  private release(way: Way): void {
    assert(!this.open_ways.has(way) && !this.asking.has(way), 'a held mapping stays recorded')
    assert(this.renewing.get(way) !== 'asked', 'an unheard renewal still owns its row')
    this.keep((ports) => {
      ports.port_release(this.id(way))
      this.ids.delete(way)
    })
  }

  private keep(change?: (store: PortStore) => void, replaced: Way[] = []): boolean {
    assert(this.open_ways.size + this.asking.size + this.owed.size <= ways_kept_max, 'few')
    try {
      if (this.deps.ports) {
        assert(change !== undefined, 'the home file changes by row')
        change(this.deps.ports)
        return true
      }
      if (!this.deps.kept) return true
      // A new process can recover dates, never this process's elapsed origin.
      const offset = this.deps.time.now_ms() - this.deps.time.elapsed_ms()
      const current = [...this.open_ways, ...this.asking].map((way) => ({
        ...way, renew_at_ms: way.renew_at_ms === 0 ? 0 : offset + way.renew_at_ms,
      }))
      const left = [...this.owed].filter(([way]) => !replaced.includes(way))
      const owed = left.map(([way, { since_ms }]) => ({
        ...way, renew_at_ms: 0, since_ms: offset + since_ms,
      }))
      this.deps.kept.write(JSON.stringify([...current, ...owed]))
      return true
    } catch (error) {
      if (error instanceof AssertionError) throw error
      const why = (error as Error).message.slice(0, 120)
      this.deps.log(`way in: the ways open were not written: ${why}`)
      return false
    }
  }

  private async map(
    via: Speaks,
    nonce: string,
    internal: number,
    external: number,
    life_s: number,
    left = false,
  ): Promise<Answered> {
    assert(life_s === 0 || life_s >= 120, 'a way is asked for a while, or given back')
    assert(internal > 0 && internal <= 0xffff && external >= 0, 'ports are ports')
    if (via.by === 'upnp') return this.upnp(via, internal, external, life_s, left)
    if (via.by === 'pcp') return this.pcp(via.route, unhex(nonce), internal, external, life_s)
    return this.pmp(via.route, internal, external, life_s)
  }

  // PCP knows a way by the word it was first asked with: said again to renew it or give it back.
  private async pcp(
    route: Route,
    nonce: Uint8Array,
    internal: number,
    external: number,
    life_s: number,
  ): Promise<Answered> {
    assert(nonce.length === 12, 'a nonce is twelve bytes')
    assert(life_s >= 0, 'a lifetime is not negative')
    const ask = pcp_map_ask(route.local, nonce, internal, external, life_s)
    let refused = false
    const read = (answer: Uint8Array) => {
      const got = pcp_map_answer(answer, nonce, internal)
      if (got === 'refused') {
        refused = true
        return null
      }
      return got
    }
    const got = await this.deps.udp(route.gateway, router_port, ask, ask_wait_ms, read)
    return got ?? (refused ? 'refused' : null)
  }

  private async pmp(
    route: Route,
    internal: number,
    external: number,
    life_s: number,
  ): Promise<Answered> {
    assert(route.gateway.length > 0, 'a router to ask')
    assert(life_s >= 0, 'a lifetime is not negative')
    // To give a way back, NAT-PMP is asked for the computer's port with no port of the router's.
    const ask = pmp_map_ask(internal, life_s === 0 ? 0 : external, life_s)
    let refused = false
    const read = (answer: Uint8Array) => {
      const got = pmp_map_answer(answer, internal)
      if (got === 'refused') {
        refused = true
        return null
      }
      return got
    }
    const got = await this.deps.udp(route.gateway, router_port, ask, ask_wait_ms, read)
    return got ?? (refused ? 'refused' : null)
  }

  // UPnP gives the port asked for or refuses. A port it says it has no way at is given back,
  // and so is one left from before that now leads elsewhere: that way is another's (#141).
  // One left from before is taken back only when the router says it is still this computer's.
  private async upnp(
    via: Orders & { route: Route },
    internal: number,
    external: number,
    life_s: number,
    left: boolean,
  ): Promise<Answered> {
    assert(via.control.startsWith('http://'), 'a router takes its orders over plain http, at home')
    assert(external > 0 && external <= 0xffff, 'UPnP is asked for a port by its number')
    const port = { NewRemoteHost: '', NewExternalPort: external, NewProtocol: 'UDP' }
    if (life_s === 0 && left) {
      const held = await this.order(via, 'GetSpecificPortMappingEntry', port)
      if (held === null || held.text === null) return null
      // A fault may come with 200: only "no such way" or another's name lets the debt go (#154).
      const said = held.status === 200 && upnp_clean(held.text)
      const whose = said ? upnp_mapping_read(held.text, via.route.local, internal) : null
      if (upnp_error_code(held.text) === 714 || whose === false) {
        return { port: 0, lifetime_s: 0, address: null }
      }
      if (whose !== true) return 'refused'
    }
    if (life_s === 0) {
      const gone = await this.order(via, 'DeletePortMapping', port)
      if (gone === null || gone.text === null) return null
      // A fault may come with 200: only a clean 200 or "no such way" lets the debt go (#163).
      const none =
        (gone.status === 200 && upnp_clean(gone.text)) || upnp_error_code(gone.text) === 714
      return none ? { port: 0, lifetime_s: 0, address: null } : 'refused'
    }
    const made = await this.order(via, 'AddPortMapping', {
      ...port,
      NewInternalPort: internal,
      NewInternalClient: via.route.local,
      NewEnabled: 1,
      NewPortMappingDescription: 'Yink',
      NewLeaseDuration: life_s,
    })
    if (made === null) return null
    if (made.text !== null && upnp_fault(made.text)) return 'refused'
    if (made.status === 200 && made.text !== null && upnp_clean(made.text)) {
      return { port: external, lifetime_s: life_s, address: null }
    }
    return 'unclear'
  }

  private order(
    via: Orders & { route: Route },
    action: UpnpAction,
    values: Readonly<Record<string, string | number>>,
  ): Promise<Said | null> {
    assert(new URL(via.control).hostname === via.route.gateway, 'orders go to the router alone')
    const { headers, body } = upnp_order(via.service, action, values)
    return this.read(via.control, { method: 'POST', headers, body }, order_wait_ms)
  }

  // What the router says at an address of its own, or null when nothing was heard of it. An
  // answer is read a piece at a time, no more than the bound, however it was packed or however
  // long it goes on: a body that may not be read leaves it with its status and no text.
  private async read(url: string, init: RequestInit, wait_ms = http_wait_ms): Promise<Said | null> {
    assert(url.startsWith('http://'), 'a router is read over plain http, at home')
    assert(init.method === 'GET' || init.method === 'POST', 'read, or given an order')
    const abort = new AbortController()
    const timer = this.deps.time.timeout_set(() => abort.abort(), wait_ms)
    let answered: Said | null = null
    try {
      const headers = { ...(init.headers as Record<string, string>), 'accept-encoding': 'identity' }
      const plain = { ...init, headers, signal: abort.signal, redirect: 'error' as const }
      const answer = await this.deps.fetch(url, { ...plain, decompress: false } as RequestInit)
      answered = { status: answer.status, text: null }
      const body = answer.body
      const said = body === null || answer.headers.has('content-encoding')
        ? null
        : await text_bounded(body, answer_bytes_max)
      return { status: answer.status, text: said }
    } catch {
      return answered
    } finally {
      this.deps.time.timeout_clear(timer)
      abort.abort()
    }
  }
}

// What a router said over http, and whether it said so gladly.
type Said = { readonly status: number; readonly text: string | null }

// Whether the router this computer leaves by now is the one it left by then.
const router_same = (now: Route, then: Route) =>
  now.gateway === then.gateway && (then.mac === undefined || now.mac === then.mac)
const same = (now: Route | null, then: Route) =>
  now !== null && router_same(now, then) && now.local === then.local

// Whether two ways are at the same port of the same router's, or lead to the same port of the
// computer's: the router knows them as one, and giving one back takes the other.
const shared = (one: Way, other: Way) =>
  one !== other &&
  one.via.route.gateway === other.via.route.gateway &&
  (!one.via.route.mac || !other.via.route.mac || one.via.route.mac === other.via.route.mac) &&
  (one.port === other.port || one.internal === other.internal)
const shared_any = (way: Way, others: readonly Way[]) => others.some((other) => shared(way, other))

async function text_bounded(body: ReadableStream<Uint8Array>, max: number): Promise<string | null> {
  assert(Number.isInteger(max) && max > 0, 'a bound on what is read')
  assert(body instanceof ReadableStream, 'an answer is read as it comes')
  const reader = body.getReader()
  const pieces: Uint8Array[] = []
  let bytes = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.length
    if (bytes > max) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    pieces.push(value)
  }
  assert(bytes <= max, 'what was read is within the bound')
  return new TextDecoder().decode(Buffer.concat(pieces))
}

// The ways written down by a computer that has since stopped: its own words, but read as
// anyone's, since the file may be cut short or another's. One that does not read is passed over.
export function ways_read(text: string, limit = ways_max): Way[] {
  assert(limit === ways_max || limit === ways_kept_max, 'a bounded router history')
  assert(typeof text === 'string', 'what was kept is text')
  let list: unknown
  try {
    list = JSON.parse(text)
  } catch {
    return []
  }
  if (!Array.isArray(list)) return []
  const ways = list.slice(0, limit).filter(way_ok)
  assert(ways.every((way) => way.port > 0 && way.internal > 0), 'each read has its two ports')
  assert(ways.length <= limit, 'the ways read are few')
  return ways
}

const ipv4 = (value: unknown) =>
  typeof value === 'string' &&
  /^\d{1,3}(\.\d{1,3}){3}$/.test(value) &&
  value.split('.').every((part) => Number(part) <= 255)
const port_ok = (value: unknown) =>
  Number.isInteger(value) && (value as number) > 0 && (value as number) <= 0xffff

export function way_ok(value: unknown): value is Way {
  if (value === null || typeof value !== 'object') return false
  const way = value as Record<string, unknown>
  assert(typeof way === 'object', 'what is looked into is an object')
  const via = way.via as Record<string, unknown> | null
  if (via === null || typeof via !== 'object') return false
  const route = via.route as Record<string, unknown> | null
  if (route === null || typeof route !== 'object') return false
  if (!ipv4(route.gateway) || !ipv4(route.local) || !ipv4(way.address)) return false
  if (via.address != null && !ipv4(via.address)) return false
  const mac = route.mac
  if (mac !== undefined && (typeof mac !== 'string' || !/^[0-9a-f:]{17}$/.test(mac))) return false
  // A router is at home: one written down at an address of the internet's is not asked.
  if (address_public(route.gateway as string)) return false
  if (!port_ok(way.port) || !port_ok(way.internal)) return false
  if (typeof way.nonce !== 'string' || !/^[0-9a-f]{24}$/.test(way.nonce)) return false
  if (via.by === 'pcp' || via.by === 'nat-pmp') return true
  if (via.by !== 'upnp' || typeof via.control !== 'string') return false
  if (!URL.canParse(via.control)) return false
  const control = new URL(via.control)
  // As this computer wrote it, and no other way of writing the same.
  if (control.href !== via.control || via.control.length > 2048) return false
  const service = upnp_services.some((one) => one === via.service)
  return service && control.protocol === 'http:' && control.hostname === route.gateway
}
