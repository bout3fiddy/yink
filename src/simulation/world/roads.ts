// The way from any network to the board, in the runs that have it: the handshake server and the
// register of names, the networks a device may be on with the router of each, and the channels
// between a device and the computer. Whatever of a board passes outside those channels is wrong.

import { cookie_read, device_cookie } from '../../shared/relay_frames'
import { pick, prng_fork } from '../outside/chance'
import { Meetings } from '../outside/meetings'
import type { Place } from '../outside/network'
import { HomeRouter, router_kind } from '../outside/router'
import type { Prng } from '../prng'
import { Cloud } from '../yink/cloud'
import type { Browser } from './browser'
import { key_of } from './findings'
import { PageRoad } from './page_road'
import { Person } from './person'
import type { World } from './world'

// Where a device may be besides at home: another house, a café, the mobile network.
export const elsewhere = ['another home', 'a café', 'mobile'] as const
const outside = {
  'home': '81.2.69.142', 'another home': '93.184.216.34', 'a café': '151.101.1.69',
  'mobile': '172.224.226.5',
}
// The longest a page waits before it looks for its computer again, and then meets it. The computer
// itself may wait as long before it sees that the handshake server is gone.
const reached_ms_max = 360_000

// A page's own way to its computer met an error that nothing in it caught.
export function way_fell(world: World, error: unknown): void {
  const { stack = '' } = error instanceof Error ? error : {}
  const where = world.packs.roads.where(stack)
  world.finding('no page falls over', `a page’s way to the board fell over: ${
    key_of(String(error))}`, `A page met an error nobody caught: ${String(error).slice(0, 200)}`,
    `${where.join('\n')}\n${stack.slice(0, 1500)}`)
}

export class Roads {
  readonly meetings: Meetings
  readonly cloud: Cloud
  readonly home: HomeRouter
  // Somebody not known, who came by the address.
  readonly visitor = new Person('a visitor at the address', 'stranger')

  constructor(private readonly world: World, private readonly prng: Prng) {
    const { network, packs } = world
    this.meetings = new Meetings(network, prng_fork(prng, 'meetings'))
    this.home = new HomeRouter(this.meetings, prng_fork(prng, 'router'), 'home', router_kind(prng),
      { address: outside.home, six: prng.chance(0.4) ? '2a00:1450:1' : null, ports: this.manner() })
    this.home.on_taken = (port, by, whose) => {
      world.finding('nobody changes what is not theirs', 'a way in of another device is taken away',
        'Yink had the router take away what another device of the home had asked for.',
        `port ${port} of ${whose}, by ${by}`)
    }
    for (const [at, lan] of elsewhere.entries()) {
      const six = prng.chance(0.4) ? `2a00:1450:${at + 2}` : null
      this.meetings.routers.set(lan, {
        address: outside[lan], six, ports: this.manner(), ways: new Map(),
      })
    }
    this.cloud = new Cloud(network, prng_fork(prng, 'cloud'), packs)
    for (const edge of [this.cloud.names, this.cloud.handshake]) {
      edge.on_error = (error) => this.fell(error)
    }
    const { on_told } = network
    network.on_told = (from, to, bytes, url) => {
      on_told?.(from, to, bytes, url)
      if (!this.cloud.has(to.owner) || from.owner !== world.server) return
      this.passes('the board', bytes, 'said to the handshake server')
    }
    this.named()
  }

  manner(): 'kept' | 'changing' | 'none' {
    const at = this.prng.fraction()
    return at < 0.6 ? 'kept' : at < 0.9 ? 'changing' : 'none'
  }

  // What the install leaves on a computer that was given a name.
  private named(): void {
    const { mac: { files }, place } = this.world
    files.make_file(`${place.data}/https.name`, `${JSON.stringify(this.cloud.claim())}\n`, 0o600)
  }

  page(browser: Browser): PageRoad {
    return new PageRoad({
      meetings: this.meetings, pack: this.world.packs.roads,
      failed: (error) => way_fell(this.world, error),
      asks: (words) => this.page_sends(words),
    }, browser)
  }

  // What a page of Yink's itself sends to its address.
  page_sends(words: string | Uint8Array): void {
    this.passes('a page', words, 'sent to the handshake server')
  }

  // Not the board's: the handshake server, and the router at home.
  others(owner: unknown): boolean {
    return this.cloud.has(owner) || owner === this.home.owner
  }

  // Tokens that somebody not known made up.
  readonly made_up = new Set<string>()

  // Somebody not known, in a café. No page of Yink's is in between: they ask what they like.
  private stranger_browser: Browser | null = null
  stranger(): Browser {
    if (this.stranger_browser !== null) return this.stranger_browser
    const browser = this.stranger_browser = this.world.device(this.visitor, 'phone', 'elsewhere')
    browser.computer.host.lan = 'a café'
    browser.road_make = null
    return browser
  }

  private fell(error: unknown): void {
    const { stack = '' } = error instanceof Error ? error : {}
    const { handshake, names } = this.world.packs
    const where = [...handshake.where(stack), ...names.where(stack)]
    this.world.finding('no error of the server’s own',
      `the handshake server fell over: ${key_of(String(error))}`,
      `The handshake server met an error nobody caught: ${String(error).slice(0, 200)}`,
      `${where.join('\n')}\n${stack.slice(0, 1500)}`)
  }

  // For whom the board asks itself something: what a device asked over its channel ends so. Null
  // when it is no such request.
  carried_for(from: Place, url: string, cookies: string | null): Person | null {
    const { server, browsers } = this.world
    if (from.owner !== server || !url.startsWith('http://127.0.0.1:')) return null
    const token = cookie_read(cookies, device_cookie)
    if (token === null) return this.visitor
    const device = browsers.find((one) => [...one.cookies.values()].includes(token))
    return device?.person ?? this.visitor
  }

  // Something that goes to Cloudflare: whoever runs it may read it.
  passes(who: string, bytes: string | Uint8Array, how: string): void {
    const text = typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('latin1')
    for (const mark of this.world.marks.in(text)) {
      this.world.finding('nobody sees what is not theirs', `${how} by ${who}`,
        `Words of a ${mark.kind} were ${how} by ${who}.`, text.slice(0, 1500))
    }
  }

  // Trouble, and its end.

  carry(browser: Browser, lan: string): void {
    this.world.network.lan_set(browser.computer.host, lan)
    this.world.note(`${browser.computer.host.name} is at ${lan}`)
  }

  // The device tells its pages that it has a network again, or none. Not every one does so.
  tell(browser: Browser, event: 'online' | 'offline' = 'online'): void {
    if (this.prng.chance(0.3)) return
    if (event === 'online') browser.road?.tell('online')
    for (const told of [...browser.on_network]) told(event)
  }

  heal(): void {
    const { network, browsers } = this.world
    for (const lan of [...network.cut_off]) network.cut_off_set(lan, false)
    this.meetings.outside_told = true
    this.home.well()
    for (const host of this.cloud.hosts) if (host.reach !== 'up') network.reach_set(host, 'up')
    for (const browser of browsers) {
      if (browser.computer.host.lan === 'home' || browser === this.stranger_browser) continue
      this.carry(browser, 'home')
      this.tell(browser)
    }
  }

  // The board has its address on the internet again, which it sees to by itself, and answers there:
  // somebody not known is told to pair their device first.
  async linked(): Promise<boolean> {
    const { stage, trouble } = this.world
    // Releases of the first kind knew another way.
    if (this.world.release().startsWith('1.')) return false
    const visitor = this.stranger()
    const had = await this.soon(async () => {
      const link = (await stage.ask('/api/settings')).json?.link as string | null | undefined
      if (typeof link !== 'string') return false
      visitor.origin = link
      visitor.cookies.clear()
      return (await visitor.open(`/?device=${'0'.repeat(32)}`)).status === 403
    })
    if (had || trouble.damaged !== null) return had
    const said = this.world.server?.printed.err ?? ''
    const last = said.split('\n').filter((line) => line.startsWith('handshake: ')).at(-1)
    this.world.finding('the rest keeps working',
      `the board has no address on the internet: ${key_of(last ?? 'nothing is said')}`,
      'The board has no address on the internet minutes after all trouble ended.',
      said.slice(-1500))
    return false
  }

  // Every paired device at home finds its way back by itself once all trouble is over. Between
  // other networks and the computer there may be no way.
  async reached(): Promise<void> {
    if (!(await this.linked())) return
    for (const device of this.devices()) {
      if (device.computer.host.lan !== 'home') continue
      let last = { status: 0, text: '' }
      const there = await this.soon(async () => {
        const { status, text, json } = await device.ask('/api/status')
        last = { status, text }
        // One without any board says so.
        return status === 200 || json?.code === 'no_boards'
      })
      if (there) continue
      const line = device.road?.line ?? 'no page'
      this.world.finding('the rest keeps working',
        `a paired device does not reach the board: ${line}, ${last.status}`,
        'A paired device does not reach the board minutes after all trouble ended.',
        `its page says: ${line}, and is answered ${last.status} ${last.text.slice(0, 300)}`)
    }
  }

  // Asks again and again whether something holds, for as long as it may take.
  private async soon(held: () => Promise<boolean>): Promise<boolean> {
    const { clock } = this.world
    const until_ms = clock.elapsed_ms() + reached_ms_max
    for (;;) {
      if (await held()) return true
      if (clock.elapsed_ms() > until_ms) return false
      await new Promise<void>((done) => void clock.after(1000, null, done))
    }
  }

  // Which devices have an address that is on the internet.
  devices(): Browser[] {
    return [...this.world.paired].filter(({ origin, program }) =>
      origin.startsWith('https:') && !program.gone)
  }

  device_pick(prng: Prng, there: (browser: Browser) => boolean): Browser | null {
    const all = this.devices().filter(there)
    return all.length === 0 ? null : pick(prng, all)
  }
}
