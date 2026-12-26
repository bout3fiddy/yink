// What a browser gives one page: its address, its storage, its clock, its live connections, and
// word of being hidden, shown and closed. A page out of sight is stopped after a moment, as a
// phone or tablet does it, and what it held open is dead when it runs again. At an address on the
// internet it gives the page as well what its own way to the computer is made of.

import type { Job } from '../outside/clock'
import type { Peer } from '../outside/meetings'
import { peer_class } from '../outside/meetings_page'
import type { ClientSocket } from '../outside/network'
import { Gone } from '../outside/program'
import type { Browser } from '../world/browser'
import { fetch_plain, socket_class, type Live, type SocketClass } from '../world/page_road'
import type { World } from '../world/world'

const frame_ms = 16
// How long a page out of sight still runs.
const stop_after_ms = 5000
// What a page asked for is lost when it was stopped for longer.
const asked_kept_ms = 5000
const platforms = { ipad: 'iPad', phone: 'iPhone', mac: 'MacIntel' }

type Timer = { run: () => void; every_ms: number | null; at_ms: number; job: Job | null }

export class Window {
  readonly page = Object.create(globalThis) as Record<string, unknown>
  readonly sockets = new Set<ClientSocket>()
  // What was sent to it and never came, as too much waited for it.
  get dropped(): number {
    return [...this.sockets].reduce((sum, { pipe }) => sum + (pipe?.dropped ?? 0), 0)
  }
  state: 'shown' | 'hidden' | 'stopped' | 'closed' = 'shown'
  // What the page said was wrong.
  readonly said: string[] = []
  // Told of each message the page sends on a live connection.
  on_sent: ((message: string, url: string) => void) | null = null
  // Told after anything of the page ran.
  on_turn: (() => void) | null = null
  private readonly events = new EventTarget()
  private readonly document = Object.assign(new EventTarget(), {
    hidden: false, visibilityState: 'visible', body: {},
    documentElement: { dataset: {} as Record<string, string> },
  })
  private readonly timers = new Map<number, Timer>()
  private readonly frames = new Map<number, () => void>()
  private numbers = 0
  private frame: Job | null = null
  // Its sides of meetings with the computer.
  private readonly peers = new Set<Peer>()
  // What came for it while it was stopped, in order.
  private readonly late: (() => void)[] = []
  private stopped_ms = 0
  private readonly network_told = (event: 'online' | 'offline') => this.network(event)

  constructor(
    private readonly world: World,
    readonly browser: Browser,
    path: string,
    // What this tab keeps while it is open, over reloads too.
    tab: Map<string, string>,
  ) {
    this.program = browser.program
    const address = new URL(path, browser.origin)
    const { document } = this
    if (browser.generation !== null) {
      document.documentElement.dataset.boardGeneration = browser.generation
    }
    const events = {
      addEventListener: this.events.addEventListener.bind(this.events),
      removeEventListener: this.events.removeEventListener.bind(this.events),
      dispatchEvent: this.events.dispatchEvent.bind(this.events),
    }
    const given: Record<string, unknown> = {
      ...this.program.globals(),
      ...events,
      ...this.clock_make(),
      document,
      navigator: {
        userAgent: browser.headers({}, 'GET', 'cors').get('user-agent'), onLine: true,
        platform: platforms[browser.kind], maxTouchPoints: browser.kind === 'mac' ? 0 : 5,
        language: 'en-US', languages: ['en-US'],
      },
      location: {
        href: address.href, origin: address.origin, protocol: address.protocol,
        host: address.host, hostname: address.hostname, pathname: address.pathname,
        search: address.search,
        reload: () => {
          throw this.program.not_simulated('a page that draws loads itself again')
        },
      },
      localStorage: storage(browser.storage),
      sessionStorage: storage(tab),
      matchMedia: (asked: string) => ({
        matches: asked.includes('coarse') && browser.kind !== 'mac',
        addEventListener: () => {}, removeEventListener: () => {},
      }),
      WebSocket: this.socket_make(),
      console: this.console_make(),
      reportError: (error: unknown) => this.failed(error),
      process: undefined, Bun: undefined, BroadcastChannel: undefined, global: undefined,
      fetch: () => {
        throw this.program.not_simulated('a request by a page that draws')
      },
      ...this.road_make(),
      board_render_heard: () => {},
      devicePixelRatio: 2, innerWidth: 1180, innerHeight: 820,
      // Kept apart from what the run itself may have loaded.
      [Symbol.for('com.tldraw.state')]: undefined,
      __TLDRAW_LIBRARY_VERSIONS__: undefined,
    }
    for (const name of Reflect.ownKeys(given)) {
      const value = given[name as string]
      Object.defineProperty(this.page, name, {
        value, writable: true, configurable: true, enumerable: true,
      })
    }
    for (const name of ['window', 'self', 'globalThis']) {
      Object.defineProperty(this.page, name, {
        value: this.page, writable: true, configurable: true, enumerable: true,
      })
    }
    browser.on_network.add(this.network_told)
  }

  readonly program: Browser['program']

  get there(): boolean {
    return this.state !== 'closed' && !this.program.gone
  }

  // An error nobody caught shows in a browser's console, and the page goes on.
  failed(error: unknown): void {
    if (error instanceof Gone || !this.there) return
    // A drawing whose file was damaged is no longer one a page can show.
    if (this.world.trouble.damaged !== null) return
    const words = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    const stack = error instanceof Error ? error.stack ?? '' : ''
    const where = this.world.packs.pen.where(stack)
    this.world.finding('no page falls over',
      `a page that draws fell over: ${words.replace(/\d+/g, '#').slice(0, 120)}`,
      `A page on ${this.browser.kind} met an error nobody caught: ${words.slice(0, 200)}`,
      `${where.join('\n')}\n${stack.slice(0, 1500)}`)
  }

  // Runs something of the page, unless it is gone or stopped.
  enter(run: () => void): void {
    if (!this.there || this.state === 'stopped') return
    try {
      run()
    } catch (error) {
      this.failed(error)
    }
    this.on_turn?.()
  }

  // Its clock.

  private clock_make() {
    const set = (repeats: boolean) => (run: (...args: unknown[]) => void, ms: unknown,
      ...args: unknown[]) => {
      const id = ++this.numbers
      const wait_ms = Math.max(1, Number(ms) || 0)
      const timer: Timer = {
        run: () => run(...args), every_ms: repeats ? wait_ms : null, job: null,
        at_ms: this.world.clock.elapsed_ms() + wait_ms,
      }
      this.timers.set(id, timer)
      this.timer_start(id, timer)
      return id
    }
    const clear = (id: number) => {
      this.world.clock.cancel(this.timers.get(id)?.job)
      this.timers.delete(id)
    }
    return {
      setTimeout: set(false), setInterval: set(true), clearTimeout: clear, clearInterval: clear,
      requestAnimationFrame: (run: (now_ms: number) => void) => {
        const id = ++this.numbers
        this.frames.set(id, () => run(this.world.clock.elapsed_ms()))
        this.frame_next()
        return id
      },
      cancelAnimationFrame: (id: number) => void this.frames.delete(id),
    }
  }

  private timer_start(id: number, timer: Timer): void {
    if (this.state === 'stopped') return
    const { clock } = this.world
    timer.job = clock.after(timer.at_ms - clock.elapsed_ms(), this.program, () => {
      if (timer.every_ms === null) this.timers.delete(id)
      else {
        timer.at_ms = clock.elapsed_ms() + timer.every_ms
        this.timer_start(id, timer)
      }
      this.enter(timer.run)
    })
  }

  // Nothing is painted out of sight.
  private frame_next(): void {
    if (this.frame !== null || this.state !== 'shown' || this.frames.size === 0) return
    this.frame = this.world.clock.after(frame_ms, this.program, () => {
      this.frame = null
      if (this.state !== 'shown') return
      const due = [...this.frames.values()]
      this.frames.clear()
      for (const run of due) this.enter(run)
      this.frame_next()
    })
  }

  // Its live connections, and its way to the computer.

  private socket_make(): SocketClass {
    const { browser, world } = this
    return socket_class((url) => {
      const socket = browser.connect_plainly(url)
      const send = socket.send.bind(socket)
      socket.send = (message) => {
        if (url.startsWith('wss:') && typeof message === 'string') world.roads?.page_sends(message)
        send(message)
      }
      this.sockets.add(socket)
      socket.addEventListener('close', () => this.sockets.delete(socket))
      return this.guarded(socket)
    })
  }

  // The page puts a `fetch` and a `WebSocket` of its own over these (`src/client/roads.ts`).
  private road_make(): Record<string, unknown> {
    const { browser, program, world: { roads, network: { meetings } } } = this
    if (meetings === null || !browser.origin.startsWith('https:')) return {}
    const plain = fetch_plain(browser, (words) => roads?.page_sends(words))
    return {
      fetch: (...asked: Parameters<typeof plain>) => this.awake(plain(...asked)),
      RTCPeerConnection: peer_class(meetings, program, (run) => this.heard(run),
        (peer) => void this.peers.add(peer)),
    }
  }

  // What the page's own text finds by name. Some of it the page itself replaces on its window, and
  // finds that by name from then on.
  names(): Record<string, unknown> {
    const { page } = this
    return {
      ...page,
      fetch: (...asked: Parameters<typeof fetch>) => (page.fetch as typeof fetch)(...asked),
      WebSocket: socket_class((url, protocols) => {
        const socket = new (page.WebSocket as SocketClass)(url, protocols)
        const send = socket.send.bind(socket) as Live['send']
        socket.send = (message) => {
          if (typeof message === 'string') this.on_sent?.(message, url)
          send(message)
        }
        return socket
      }),
    }
  }

  // What comes for a page while it is stopped waits until it runs again.
  private heard(run: () => void): void {
    if (this.state === 'stopped') this.late.push(run)
    else this.enter(run)
  }

  private async awake<T>(asked: Promise<T>): Promise<T> {
    const answer = await Promise.allSettled([asked])
    if (this.state === 'stopped') {
      const since_ms = this.stopped_ms
      await new Promise<void>((done) => void this.late.push(done))
      if (this.world.clock.elapsed_ms() - since_ms > asked_kept_ms) {
        throw new TypeError('Load failed')
      }
    }
    if (answer[0].status === 'rejected') throw answer[0].reason
    return answer[0].value
  }

  private peers_hold(held: boolean): void {
    for (const peer of this.peers) {
      if (peer.state === 'over') this.peers.delete(peer)
      else {
        peer.held = held
        peer.meetings.look(peer)
      }
    }
  }

  // What the page does on hearing something is the page's, and so is what it throws.
  private guarded(socket: ClientSocket): ClientSocket {
    return new Proxy(socket, {
      get: (own, name) => {
        const value: unknown = Reflect.get(own, name, own)
        return typeof value === 'function' ? value.bind(own) as unknown : value
      },
      set: (own, name, value: unknown) => {
        const heard = typeof value === 'function' && String(name).startsWith('on')
          ? (event: unknown) => this.enter(() => void value.call(socket, event)) : value
        return Reflect.set(own, name, heard, own)
      },
    })
  }

  private sockets_dead(): ClientSocket[] {
    const { clock } = this.world
    const dead = [...this.sockets]
    for (const socket of dead) {
      const { pipe, server_end } = socket
      if (pipe === null || server_end === null) continue
      pipe.hung = true
      clock.after(50, pipe.to.owner, () => server_end.ended(1006, ''))
    }
    this.sockets.clear()
    return dead
  }

  // Out of sight, back, and closed.

  private seen_set(hidden: boolean): void {
    Object.assign(this.document, { hidden, visibilityState: hidden ? 'hidden' : 'visible' })
    this.enter(() => this.document.dispatchEvent(new Event('visibilitychange')))
  }

  hide(): void {
    if (this.state !== 'shown' || !this.there) return
    this.seen_set(true)
    this.state = 'hidden'
    this.world.clock.after(stop_after_ms, this.program, () => {
      if (this.state === 'hidden') this.stop()
    })
  }

  private lost: ClientSocket[] = []

  private stop(): void {
    this.state = 'stopped'
    this.stopped_ms = this.world.clock.elapsed_ms()
    for (const { job } of this.timers.values()) this.world.clock.cancel(job)
    this.lost = this.sockets_dead()
    this.peers_hold(true)
  }

  show(): void {
    if (!this.there || this.state === 'shown') return
    const stopped = this.state === 'stopped'
    this.state = 'shown'
    if (stopped) {
      const now_ms = this.world.clock.elapsed_ms()
      for (const [id, timer] of this.timers) {
        timer.at_ms = Math.max(timer.at_ms, now_ms)
        this.timer_start(id, timer)
      }
      for (const socket of this.lost.splice(0)) socket.ended(1006, '', true)
      for (const run of this.late.splice(0)) this.enter(run)
      this.peers_hold(false)
    }
    this.seen_set(false)
    this.frame_next()
  }

  // The network is known to be gone, or back.
  network(event: 'online' | 'offline'): void {
    this.enter(() => this.events.dispatchEvent(new Event(event)))
  }

  // Left as a person leaves a page, which is told of it, or ended by the system, which is not.
  close(told: boolean): void {
    if (!this.there) return
    if (told && this.state !== 'stopped') {
      this.enter(() => {
        this.events.dispatchEvent(new Event('beforeunload'))
        this.events.dispatchEvent(new Event('pagehide'))
      })
      this.seen_set(true)
    }
    for (const { job } of this.timers.values()) this.world.clock.cancel(job)
    this.timers.clear()
    this.frames.clear()
    this.state = 'closed'
    this.browser.on_network.delete(this.network_told)
    this.sockets_dead()
    for (const peer of this.peers) peer.meetings.leave(peer)
  }

  private console_make() {
    const say = (...args: unknown[]) => {
      this.said.push(args.map(String).join(' ').slice(0, 300))
      if (this.said.length > 20) this.said.shift()
    }
    const none = () => {}
    return { log: none, info: none, debug: none, trace: none, warn: say, error: say }
  }
}

function storage(kept: Map<string, string>) {
  return {
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => void kept.set(name, String(value)),
    removeItem: (name: string) => void kept.delete(name),
    key: (at: number) => [...kept.keys()][at] ?? null,
    clear: () => kept.clear(),
    get length() { return kept.size },
  }
}
