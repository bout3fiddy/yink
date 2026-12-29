import type { Meetings, Peer } from '../outside/meetings'
import { peer_class } from '../outside/meetings_page'
import type { ClientSocket } from '../outside/network'
import type { Program } from '../outside/program'
import type { Pack } from '../yink/pack'
import type { Browser } from './browser'

type Roads = { roads_install(): void }
type Fetch = (input: string | Request, init?: RequestInit) => Promise<Response>
export type SocketClass = new (url: string, protocols?: string | string[]) => Live
export type Live = Pick<ClientSocket, 'send' | 'close' | 'readyState' | 'addEventListener' |
  'onopen' | 'onmessage' | 'onclose'>

export type RoadGiven = {
  readonly meetings: Meetings
  readonly pack: Pack
  readonly failed: (error: unknown) => void
  readonly asks: (words: string) => void
}

export function fetch_plain(browser: Browser, asks: (words: string) => void): Fetch {
  return (input, init) => {
    if (typeof input !== 'string') {
      asks(`${input.method} ${input.url}`)
      return browser.fetch_plainly(input, init)
    }
    asks(`${init?.method ?? 'GET'} ${input}\n${String(init?.body ?? '')}`)
    return browser.fetch_plainly(new URL(input, browser.origin).href, init)
  }
}

export function socket_class(make: (url: string, protocols?: string | string[]) => Live) {
  function PageSocket(url: string, protocols?: string | string[]) {
    return make(url, protocols)
  }
  const states = { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 }
  return Object.assign(PageSocket, states) as unknown as SocketClass
}

export class PageRoad {
  readonly program: Program
  private readonly events = new EventTarget()
  private readonly window: Record<string, unknown>
  private readonly document = Object.assign(new EventTarget(), {
    visibilityState: 'visible', documentElement: { dataset: {} as Record<string, string> },
  })
  private readonly peers = new Set<Peer>()
  private state: 'open' | 'closed' = 'open'

  constructor(private readonly given: RoadGiven, browser: Browser) {
    const program = this.program = browser.program
    const globals = program.globals()
    const { events, document } = this
    const { meetings, pack } = given
    const address = new URL(browser.origin)
    const enter = (run: () => void) => this.enter(run)
    const timer = (name: 'setTimeout' | 'setInterval') =>
      (run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
        (globals[name] as typeof setTimeout)(() => enter(() => run(...args)), ms)
    const timers = {
      setTimeout: timer('setTimeout'), setInterval: timer('setInterval'),
      clearTimeout: globals.clearTimeout, clearInterval: globals.clearInterval,
    }
    const native = socket_class((url) => browser.connect_plainly(url))
    this.window = {
      ...timers, document, fetch: fetch_plain(browser, given.asks), WebSocket: native,
      location: { protocol: address.protocol, origin: address.origin, reload: () => {} },
      localStorage: kept(browser.storage), sessionStorage: kept(new Map()),
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      dispatchEvent: events.dispatchEvent.bind(events),
    }
    const { window } = this
    const page = pack.start(program, 'https://page', {
      ...timers, window, document, localStorage: window.localStorage,
      sessionStorage: window.sessionStorage, WebSocket: native,
      globalThis: Object.assign(Object.create(globalThis) as object, window),
      navigator: { userAgent: browser.agent, maxTouchPoints: 5, onLine: true },
      RTCPeerConnection: peer_class(meetings, program, enter, (peer) => void this.peers.add(peer)),
    }) as Roads
    page.roads_install()
  }

  get open(): boolean {
    return this.state === 'open' && !this.program.gone
  }

  get line(): string {
    const { boardLine = 'none', boardLineWhy } = this.document.documentElement.dataset
    return boardLineWhy === undefined ? boardLine : `${boardLine}, ${boardLineWhy}`
  }

  private enter(run: () => void): void {
    if (!this.open) return
    this.program.enter(() => {
      try {
        run()
      } catch (error) {
        this.given.failed(error)
      }
    })
  }

  fetch(path: string, init: RequestInit): Promise<Response> {
    return (this.window.fetch as Fetch)(path, init)
  }

  socket(url: string): Live {
    return new (this.window.WebSocket as SocketClass)(url)
  }

  tell(event: 'online' | 'shown'): void {
    this.enter(() => event === 'online' ? void this.events.dispatchEvent(new Event('online'))
      : void this.document.dispatchEvent(new Event('visibilitychange')))
  }

  close(): void {
    if (!this.open) return
    this.enter(() => void this.events.dispatchEvent(new Event('pagehide')))
    this.state = 'closed'
    for (const peer of this.peers) this.given.meetings.leave(peer)
  }
}

export function kept(map: Map<string, string>) {
  return {
    getItem: (name: string) => map.get(name) ?? null,
    setItem: (name: string, value: string) => void map.set(name, String(value)),
    removeItem: (name: string) => void map.delete(name),
    key: (at: number) => [...map.keys()][at] ?? null,
    clear: () => map.clear(),
    get length() { return map.size },
  }
}
