// The router of a home. Its computers are seen from outside by its one address, and from there it
// lets in answers, and what one of them asked it to let in, for as long as it was asked for. There
// are three ways to ask. A run decides which of them it speaks, and how well.

import { Computer } from './computer'
import type { Meetings, Router, Way } from './meetings'
import { Host, type From } from './network'
import type { Program } from './program'
import { pick, prng_fork } from './chance'
import type { Prng } from '../prng'

export type Asking = 'pcp' | 'nat-pmp' | 'upnp'
export type RouterKind = {
  readonly speaks: readonly Asking[]
  // Gives ports of its own choosing.
  readonly own_ports: boolean
  // Lets in what it was asked by UPnP until it is told to stop, whatever time was named.
  readonly keeps: boolean
  // Says what is wrong with the status of an answer that is right.
  readonly wrong_says: 200 | 500
  // Its address where it stands behind another router, or its provider's: what it lets in comes
  // from there, and nothing from outside. Null for one that has an address of its own.
  readonly behind: string | null
  // By which of its names it offers to let something in by UPnP.
  readonly service: typeof services[number]
  // Writes with all that the form allows: its names with others before them, on lines of their
  // own, and among other services.
  readonly wordy: boolean
  // Something else at home answers whoever looks for a router.
  readonly others_answer: boolean
}

type Kept = Way & { nonce: string }
const file = '/usr/sbin/routerd'
const ports = { ask: 5351, search: 1900, orders: 5000 }
const services = [1, 2].map((one) => `urn:schemas-upnp-org:service:WANIPConnection:${one}`)
  .concat('urn:schemas-upnp-org:service:WANPPPConnection:1')
// The first and the last of the addresses that lead nowhere from outside, by who gives them: homes
// and offices, providers for many homes at once, and a computer to itself when nobody does.
const inner_addresses = [
  '10.0.0.2', '10.255.255.254', '172.16.0.2', '172.31.255.254', '192.168.0.2', '192.168.255.254',
  '100.64.0.2', '100.127.255.254', '169.254.1.2', '192.0.0.2',
]
// Those of the internet that stand right beside them.
const outer_addresses = [
  '9.255.255.7', '11.0.0.7', '172.15.255.7', '172.32.0.7', '192.167.255.7', '192.169.0.7',
  '100.63.255.7', '100.128.0.7', '169.253.255.7', '169.255.0.7', '223.255.255.7', '1.0.0.7',
]
// A new address from the provider: one of a few, or one beside those that are none.
export const address_new = (prng: Prng): string =>
  prng.chance(0.5) ? pick(prng, outer_addresses) : `81.2.69.${prng.between(100, 200)}`
const lifetime_s_max = 3600
// A game or a printer of the home.
const other_address = '192.168.1.77'

export class HomeRouter {
  readonly ways = new Map<number, Kept>()
  readonly computer: Computer
  readonly router: Router & { ways: Map<number, Way> }
  // How many of a thousand askings it does not hear, and how many of its answers are lost.
  deaf_per_thousand = 0
  unheard_per_thousand = 0
  // How many of a thousand of its answers are not what they should be, and how late they are.
  odd_per_thousand = 0
  late_ms_max = 0
  // Told that one computer had it take away what another had asked for: it does so for anybody.
  on_taken: ((port: number, by: string, whose: string) => void) | null = null
  // The ports by which it ever let something in. Free again, they are given to others.
  private readonly given = new Set<number>()
  private program: Program

  constructor(
    meetings: Meetings,
    private readonly prng: Prng,
    lan: string,
    private kind: RouterKind,
    router: Omit<Router, 'ways'>,
  ) {
    const { network } = meetings
    const host = network.host_add(new Host('router', '192.168.1.1', ['router.local']))
    host.lan = lan
    this.router = { ...router, ways: kind.behind === null ? this.ways : new Map() }
    meetings.routers.set(lan, this.router)
    this.computer = new Computer(network.clock, network, host, prng_fork(prng, 'router'), 'root')
    this.computer.install(file, { live: (program) => this.serve(program) })
    this.program = this.computer.start(file, [], { name: 'router' })
  }

  get owner(): Program {
    return this.program
  }

  // Hears all, and answers at once and as it should.
  well(): void {
    this.deaf_per_thousand = this.unheard_per_thousand = 0
    this.odd_per_thousand = this.late_ms_max = 0
  }

  // Switched off and on: it lets in nothing it was asked to before, and may have a new address. Or
  // it is another one, that was put in its place.
  restart(address = this.router.address, kind = this.kind): void {
    this.program.finish({ code: 0, signal: null, error: null })
    this.ways.clear()
    this.kind = kind
    this.router.address = address
    this.router.ways = kind.behind === null ? this.ways : new Map()
    this.program = this.computer.start(file, [], { name: 'router' })
    this.computer.network.changed()
  }

  // What it still lets in, for a computer of the home.
  let_in(address: string): Kept[] {
    const now_ms = this.computer.clock.elapsed_ms()
    for (const [port, way] of this.ways) if (way.until_ms <= now_ms) this.ways.delete(port)
    return [...this.ways.values()].filter((way) => way.address === address)
  }

  // Another device of the home asks for a port that was somebody’s before. Null when there is none.
  other_asks(prng: Prng): number | null {
    this.let_in(other_address)
    const free = [...this.given].filter((port) => !this.ways.has(port))
    if (free.length === 0) return null
    const port = pick(prng, free)
    this.way_set(port, other_address, prng.between(1024, 65535), Infinity, 'other')
    return port
  }

  // What it takes for its address outside: one of the other router's, when it is behind one.
  private get told(): string {
    return this.kind.behind ?? this.router.address
  }

  private odd(): boolean {
    return this.prng.below(1000) < this.odd_per_thousand
  }

  private late_ms(): number {
    return this.late_ms_max === 0 ? 0 : this.prng.below(this.late_ms_max)
  }

  private hears(): boolean {
    return this.prng.below(1000) >= this.deaf_per_thousand
  }

  private serve(program: Program): void {
    const { network, host } = this.computer
    const listen = (port: number, answers: (bytes: Buffer, from: From) => Uint8Array | null) =>
      host.datagrams.set(port, {
        program,
        heard: (bytes, from) => {
          const answer = this.hears() ? answers(bytes, from) : null
          if (answer === null || this.prng.below(1000) < this.unheard_per_thousand) return
          const said = this.odd() ? spoilt(this.prng, Buffer.from(answer)) : Buffer.from(answer)
          network.clock.after(this.late_ms(), program, () =>
            network.datagram(program.place, from.address, from.port, said,
              { address: host.address, port, family: 'IPv4' }))
        },
      })
    listen(ports.ask, (bytes, from) => this.asked(bytes, from.address))
    listen(ports.search, (bytes, from) => {
      if (this.kind.others_answer) this.other_answers(program, from)
      return this.searched(bytes.toString())
    })
    if (!this.kind.speaks.includes('upnp')) return
    network.serve(program.place, {
      port: ports.orders,
      fetch: async (request, server) => {
        // One that does not hear, or is not heard, keeps whoever asked waiting.
        const silent = new Promise<Response>(() => {})
        if (!this.hears()) return silent
        const from = server.requestIP(request)?.address ?? ''
        const answer = this.ordered(request.method, await request.text(), from)
        if (this.prng.below(1000) < this.unheard_per_thousand) return silent
        await new Promise<void>((done) => void network.clock.after(this.late_ms(), program, done))
        if (!this.odd()) return answer
        const said = spoilt(this.prng, Buffer.from(await answer.arrayBuffer()))
        const status = pick(this.prng, [200, 200, 404, 500, 204])
        return new Response(status === 204 ? null : said, { status })
      },
    })
  }

  // Lets something in, for longer, or no more. Null: it will not.
  private give(address: string, port: number, asked: number, life_s: number, nonce: string):
    { port: number; life_s: number } | null {
    this.let_in(address)
    const held = [...this.ways].find(([, way]) => way.address === address && way.port === port)
    if (held !== undefined && held[1].nonce !== nonce) return null
    if (life_s === 0) {
      if (held !== undefined) this.ways.delete(held[0])
      this.computer.network.changed()
      return { port: 0, life_s: 0 }
    }
    const free = (one: number) => one > 1023 && !this.ways.has(one)
    let outside = held?.[0] ?? (this.kind.own_ports || !free(asked) ? 0 : asked)
    while (!free(outside) && outside !== held?.[0]) outside = this.prng.between(1024, 65535)
    const given_s = Math.min(life_s, lifetime_s_max)
    this.way_set(outside, address, port, given_s * 1000, nonce)
    return { port: outside, life_s: given_s }
  }

  private way_set(outside: number, address: string, port: number, for_ms: number, nonce: string) {
    const until_ms = this.computer.clock.elapsed_ms() + for_ms
    this.ways.set(outside, { address, port, until_ms, nonce })
    this.given.add(outside)
    this.computer.network.changed()
  }

  // PCP and NAT-PMP, told apart by the first byte.
  private asked(bytes: Buffer, from: string): Uint8Array | null {
    const { speaks } = this.kind
    if (bytes[0] === 2) return speaks.includes('pcp') ? this.asked_pcp(bytes, from) : null
    if (bytes[0] !== 0 || !speaks.includes('nat-pmp')) return null
    const address = this.told.split('.').map(Number)
    if (bytes[1] === 0) return new Uint8Array([0, 128, 0, 0, 0, 0, 0, 1, ...address])
    if (bytes.length < 12) return null
    const port = bytes.readUInt16BE(4)
    const given = this.give(from, port, bytes.readUInt16BE(6), bytes.readUInt32BE(8), '')
    const answer = Buffer.alloc(16)
    answer[1] = 129
    // Not allowed, as when a way was asked for by another of the three.
    if (given === null) answer.writeUInt16BE(2, 2)
    answer.writeUInt16BE(port, 8)
    answer.writeUInt16BE(given?.port ?? 0, 10)
    answer.writeUInt32BE(given?.life_s ?? 0, 12)
    return answer
  }

  private asked_pcp(bytes: Buffer, from: string): Uint8Array | null {
    const answer = Buffer.from(bytes)
    answer[1] = bytes[1]! | 128
    if (bytes[1] === 0) return answer
    if (bytes.length < 60) return null
    const nonce = bytes.subarray(24, 36).toString('hex')
    const given = this.give(from, bytes.readUInt16BE(40), bytes.readUInt16BE(42),
      bytes.readUInt32BE(4), nonce)
    if (given === null) answer[3] = 2
    answer.writeUInt32BE(given?.life_s ?? 0, 4)
    answer.writeUInt16BE(given?.port ?? 0, 42)
    answer.set([0xff, 0xff, ...this.told.split('.').map(Number)], 54)
    return answer
  }

  // UPnP: it says where it takes orders, and takes them there.
  private searched(asked: string): Uint8Array | null {
    const { speaks, service, wordy } = this.kind
    if (!speaks.includes('upnp') || !asked.includes(`ST: ${service}`)) return null
    const at = `http://${this.computer.host.address}:${ports.orders}/root.xml`
    return Buffer.from(wordy
      ? `HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=120\r\nST: ${service}\r\nEXT:\r\n` +
        `USN: uuid:0::${service}\r\nSERVER: Linux/4.4 UPnP/1.1\r\nLocation:${at}\r\n\r\n`
      : `HTTP/1.1 200 OK\r\nLOCATION: ${at}\r\nST: ${service}\r\n\r\n`)
  }

  // A television or a printer that answers everybody, with where it describes itself.
  private other_answers(program: Program, to: From): void {
    const { network } = this.computer
    const at = `http://${other_address}:8200/device.xml`
    const said = Buffer.from(`HTTP/1.1 200 OK\r\nLOCATION: ${at}\r\nST: upnp:rootdevice\r\n\r\n`)
    network.clock.after(1, program, () => network.datagram(program.place, to.address, to.port, said,
      { address: other_address, port: ports.search, family: 'IPv4' }))
  }

  // An answer to an order: what it names, each with its value.
  private said(action: string, values: Readonly<Record<string, string | number>> = {}): Response {
    const { wordy, service } = this.kind
    const fields = Object.entries(values)
    if (!wordy) {
      return new Response(fields.map(([name, value]) => `<${name}>${value}</${name}>`).join('') ||
        `<u:${action}Response/>`)
    }
    const lines = fields.map(([name, value]) => `<${name}>\n  ${value}\n</${name}>`)
    return new Response(enveloped(`<u:${action}Response xmlns:u="${service}">\n` +
      `${lines.join('\n')}\n</u:${action}Response>`))
  }

  private wrong(code: number): Response {
    const plain = '<s:Fault><detail><UPnPError>' +
      `<errorCode>${code}</errorCode></UPnPError></detail></s:Fault>`
    const { wordy, wrong_says: status } = this.kind
    return new Response(wordy ? enveloped(plain.replace(/(<\/?)(UPnPError|errorCode)/g, '$1e:$2'))
      : plain, { status })
  }

  private described(): string {
    const { wordy, service } = this.kind
    const one = (type: string, at: string) =>
      `<service><serviceType>${type}</serviceType><controlURL>${at}</controlURL></service>`
    if (!wordy) return `<root>${one(service, '/ctl')}</root>`
    const at = `http://${this.computer.host.address}:${ports.orders}/ctl`
    return `<?xml version="1.0"?>\n<root xmlns="urn:schemas-upnp-org:device-1-0">\n${[
      one('urn:schemas-upnp-org:service:Layer3Forwarding:1', '/l3'),
      one('urn:schemas-upnp-org:service:WANCommonInterfaceConfig:1', '/common'),
      one(service, at),
    ].join('\n')}\n</root>\n`
  }

  private ordered(method: string, body: string, from: string): Response {
    if (method === 'GET') return new Response(this.described())
    const field = (name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(body)?.[1] ?? ''
    if (body.includes('GetExternalIPAddress')) {
      return this.said('GetExternalIPAddress', { NewExternalIPAddress: this.told })
    }
    const outside = Number(field('NewExternalPort'))
    this.let_in(from)
    const held = this.ways.get(outside)
    if (body.includes('GetSpecificPortMappingEntry')) {
      if (held === undefined) return this.wrong(714)
      return this.said('GetSpecificPortMappingEntry',
        { NewInternalPort: held.port, NewInternalClient: held.address })
    }
    if (body.includes('DeletePortMapping')) {
      if (held !== undefined && held.address !== from) {
        this.on_taken?.(outside, from, held.address)
      }
      if (!this.ways.delete(outside)) return this.wrong(714)
      this.computer.network.changed()
      return this.said('DeletePortMapping')
    }
    const client = field('NewInternalClient')
    if (held !== undefined && held.address !== client) return this.wrong(718)
    const life_s = this.kind.keeps ? Infinity : Number(field('NewLeaseDuration')) || Infinity
    this.way_set(outside, client, Number(field('NewInternalPort')), life_s * 1000, '')
    return this.said('AddPortMapping')
  }
}

export function router_kind(prng: Prng): RouterKind {
  const speaks = pick(prng, [['pcp', 'nat-pmp', 'upnp'], ['nat-pmp'], ['upnp'], ['pcp'], []] as
    const satisfies readonly (readonly Asking[])[])
  return {
    speaks, own_ports: prng.chance(0.3), keeps: prng.chance(0.4),
    wrong_says: prng.chance(0.3) ? 200 : 500,
    behind: prng.chance(0.15) ? pick(prng, inner_addresses) : null,
    service: pick(prng, services), wordy: prng.chance(0.5), others_answer: prng.chance(0.3),
  }
}

const enveloped = (inside: string): string => '<?xml version="1.0"?>\n<s:Envelope ' +
  'xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">\n<s:Body>\n' +
  `${inside}\n</s:Body>\n</s:Envelope>\n`

// An answer as a router with faults gives it: cut short, with something else in it, said twice, a
// number other than was asked for, or an address on another computer.
function spoilt(prng: Prng, answer: Buffer): Buffer<ArrayBuffer> {
  const next = Buffer.from(answer)
  if (next.length === 0) return next
  const at = prng.below(next.length)
  return pick<() => Buffer<ArrayBuffer>>(prng, [
    () => next.subarray(0, at),
    () => { next[at] = prng.below(256); return next },
    () => { next[Math.min(3, next.length - 1)] = prng.between(1, 13); return next },
    () => { next.fill(0, at); return next },
    () => Buffer.concat([next, next]),
    () => Buffer.from(next.toString('latin1').replace(/\d+/, () =>
      String(prng.below(2 ** 32))), 'latin1'),
    () => Buffer.from(next.toString('latin1').replaceAll('192.168.1.1:', '192.168.1.2:')
      .replaceAll('/ctl', '//a.example/ctl'), 'latin1'),
    () => Buffer.concat([next, Buffer.alloc(prng.between(1000, 100_000), 'x')]),
  ])()
}
