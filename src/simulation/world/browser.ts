// A page in a browser on one of the run's devices, as far as the network can tell: its address, its
// cookies, and the headers a browser adds and no page can leave out.

import { generation_header } from '../../shared/generation'
import type { Computer } from '../outside/computer'
import type { BodyWay } from '../outside/exchange'
import type { ClientSocket } from '../outside/network'
import type { Program } from '../outside/program'
import type { Live, PageRoad } from './page_road'
import type { Person } from './person'

export type Asked = {
  readonly method?: string
  readonly json?: unknown
  readonly body?: Uint8Array | string
  readonly headers?: Record<string, string>
  // Leaves out what the page would add: its cookies, its address.
  readonly bare?: boolean
  // How its body comes, when not all at once.
  readonly way?: BodyWay
}

export type Answer = {
  // Zero when no answer came.
  readonly status: number
  readonly ok: boolean
  readonly headers: Headers
  readonly text: string
  readonly json: Record<string, any> | null
  readonly bytes: Uint8Array
  readonly error: string | null
  // There was no line between the page and the computer: whatever answered was not the board.
  readonly unmet?: boolean
}

export type Site = 'own' | 'cross-site' | 'none'

const agents = {
  ipad: 'Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Safari',
  phone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 ' +
    'Version/26.0 Safari',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari',
}
export type BrowserKind = keyof typeof agents

// How long a browser waits for an answer.
const gives_up_ms = 300_000

export class Browser {
  readonly cookies = new Map<string, string>()
  readonly storage = new Map<string, string>()
  // Whether a page of the board is open in it, and the board's generation as that page was told
  // it. Few boards have one.
  paged = false
  generation: string | null = null
  program: Program
  // The one that runs, and those before it: what they asked for may still be on its way.
  readonly programs = new WeakSet<Program>()
  // By which the board knows this device in its list of those paired, where that is known.
  device_id: string | null = null
  // At an address on the internet, a page's own way to the computer: the one open now, and how the
  // next is made.
  road: PageRoad | null = null
  road_make: ((browser: Browser) => PageRoad) | null = null
  // Pages open in it that are told when the device loses its network or finds one.
  readonly on_network = new Set<(event: 'online' | 'offline') => void>()

  constructor(
    // Whose hands it is in. A device given away is somebody else's from then on.
    public person: Person,
    readonly computer: Computer,
    readonly kind: BrowserKind,
    // The address of the board as this device knows it.
    public origin: string,
    // The site of the page itself, when it is not the board's.
    private readonly site_other: string | null = null,
  ) {
    this.program = this.started()
  }

  // The site its pages are of.
  get site(): string {
    return this.site_other ?? this.origin
  }

  get agent(): string {
    return agents[this.kind]
  }

  private started(): Program {
    const program = this.computer.start('/Applications/Safari.app/Safari', [], { name: 'browser' })
    this.programs.add(program)
    return program
  }

  // The browser ends, with every page in it, and is opened again. Cookies stay.
  restart(): void {
    this.program.finish({ code: 0, signal: null, error: null })
    this.program = this.started()
    this.paged = false
    this.generation = null
    this.road = null
    this.on_network.clear()
  }

  headers(asked: Asked, method: string, mode: 'navigate' | 'cors' | 'websocket'): Headers {
    const headers = new Headers({ 'user-agent': agents[this.kind], accept: '*/*' })
    if (!asked.bare) {
      const own = this.site === this.origin
      const cookies = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
      // Lax cookies go with a visit from elsewhere, and with nothing else from there.
      if (cookies !== '' && (own || mode === 'navigate')) headers.set('cookie', cookies)
      if (mode !== 'navigate' && (method !== 'GET' || mode === 'websocket' || !own)) {
        headers.set('origin', this.site)
      }
      headers.set('sec-fetch-site', own ? 'same-origin' : 'cross-site')
      headers.set('sec-fetch-mode', mode)
      if (this.generation !== null && mode === 'cors') {
        headers.set(generation_header, this.generation)
      }
    }
    for (const [name, value] of Object.entries(asked.headers ?? {})) headers.set(name, value)
    return headers
  }

  async ask(path: string, asked: Asked = {}): Promise<Answer> {
    const { json } = asked
    const body = json !== undefined ? JSON.stringify(json) : asked.body
    const method = asked.method ?? (body !== undefined ? 'POST' : 'GET')
    const sent = body !== undefined && method !== 'GET' && { body: body as BodyInit }
    const typed = json !== undefined && { 'content-type': 'application/json' }
    const road = path.startsWith('/api/') && !asked.bare ? this.road_open() : null
    if (road !== null) {
      const generation = this.generation !== null && { [generation_header]: this.generation }
      const headers = { ...typed, ...generation, ...asked.headers }
      const answer = await this.read(() => road.fetch(path, { method, headers, ...sent }))
      // What else stands at the board's address says no in plain words, and the board never does.
      const met = answer.ok || road.line.startsWith('open') || answer.json !== null
      return met ? answer : { ...answer, status: 0, unmet: true, error: `${road.line}: ${
        answer.error ?? answer.text}` }
    }
    const own = { ...asked, headers: { ...typed, ...asked.headers } }
    const headers = this.headers(own, method, 'cors')
    return this.read((signal) => {
      const request = new Request(this.origin + path, { method, headers, ...sent, signal })
      if (asked.way !== undefined) this.computer.network.body_ways.set(request, asked.way)
      return this.fetch_plainly(request)
    })
  }

  // Asks for something that is read as it comes, such as what the board goes on telling a page.
  async stream(path: string, init: RequestInit = {}): Promise<Response> {
    return this.road_open()?.fetch(path, init) ?? this.fetch_plainly(this.origin + path, init)
  }

  // The way of the page that is open, or of a new one.
  private road_open(): PageRoad | null {
    if (this.road_make === null || !this.origin.startsWith('https:')) return null
    if (this.road === null || !this.road.open) this.road = this.road_make(this)
    return this.road
  }

  // As a page asks when nothing of the page's own is in between. What the browser adds is added.
  async fetch_plainly(input: string | Request, init?: RequestInit): Promise<Response> {
    let request = typeof input === 'string' ? new Request(input, init) : input
    if (typeof input === 'string') {
      const own = { headers: Object.fromEntries(request.headers) }
      const headers = this.headers(own, request.method, 'cors')
      if (!request.headers.has(generation_header)) headers.delete(generation_header)
      request = new Request(request, { headers })
    }
    const response = await this.computer.network.ask(this.program.place, request)
    for (const cookie of response.headers.getSetCookie()) this.cookie_set(cookie)
    return response
  }

  // Opens a page of the board, and reads from it what a page of Yink is told as it opens. `by`:
  // the site's own program in this browser, which may answer in the place of the computer.
  async open(
    path: string, by: ((request: Request) => Promise<Response | null>) | null = null,
  ): Promise<Answer> {
    this.road?.close()
    this.road = null
    const headers = this.headers({}, 'GET', 'navigate')
    const answer = await this.read(async (signal) => {
      const request = new Request(this.origin + path, { headers, signal })
      return await by?.(request) ?? this.fetch_plainly(request)
    })
    // A page that could not be opened leaves an error of the browser's in its place.
    this.paged = answer.ok
    this.generation = /data-board-generation="([^"]+)"/.exec(answer.text)?.[1] ?? null
    return answer
  }

  private async read(asked: (signal: AbortSignal) => Promise<Response>): Promise<Answer> {
    const none = { status: 0, ok: false, headers: new Headers(), text: '', json: null,
      bytes: new Uint8Array(0) }
    const { gone, late, stop } = this.patience()
    try {
      const response = await Promise.race([asked(gone), late])
      const bytes = new Uint8Array(await Promise.race([response.arrayBuffer(), late]))
      const text = new TextDecoder().decode(bytes)
      let json: Record<string, any> | null = null
      if (response.headers.get('content-type')?.includes('json')) {
        try {
          json = JSON.parse(text) as Record<string, any> | null
        } catch {
          json = null
        }
      }
      const { status, ok, headers } = response
      return { status, ok, headers, text, json, bytes, error: null }
    } catch (error) {
      return { ...none, error: String((error as Error).message) }
    } finally {
      stop()
    }
  }

  // A browser stops waiting for an answer that does not come. While its device sleeps it does not
  // count.
  private patience(): { gone: AbortSignal; late: Promise<never>; stop: () => void } {
    const { computer } = this
    const { clock } = computer
    const over = new AbortController()
    let stop = () => {}
    const late = new Promise<never>((_, fail) => {
      const look = () => {
        const asleep_ms = computer.asleep_until_ms - clock.elapsed_ms()
        if (asleep_ms > 0) return wait(asleep_ms + gives_up_ms)
        over.abort()
        fail(new Error('The request timed out.'))
      }
      const wait = (ms: number) => {
        const job = clock.after(ms, null, look)
        stop = () => clock.cancel(job)
      }
      wait(gives_up_ms)
    })
    late.catch(() => {})
    return { gone: over.signal, late, stop: () => stop() }
  }

  cookie_set(line: string): void {
    const [pair = '', ...rest] = line.split(';')
    const at = pair.indexOf('=')
    const name = pair.slice(0, at).trim()
    const value = pair.slice(at + 1).trim()
    const ends = rest.map((one) => one.trim().toLowerCase())
    if (ends.includes('secure') && !this.origin.startsWith('https:')) return
    if (value === '' || ends.includes('max-age=0')) this.cookies.delete(name)
    else this.cookies.set(name, value)
  }

  connect(path: string): Live {
    const url = (this.origin + path).replace(/^http/, 'ws')
    return this.road_open()?.socket(url) ?? this.connect_plainly(url)
  }

  connect_plainly(url: string): ClientSocket {
    const headers = Object.fromEntries(this.headers({}, 'GET', 'websocket'))
    return this.computer.network.connect(this.program.place, url, headers)
  }
}
