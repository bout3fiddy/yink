import { assert } from '../shared/assert'
import type { Why } from '../shared/direct_why'
import { socket_unmade, type DirectSocket, type PageLine } from './direct_line'
import { direct_path, type Met } from './direct_meet'

const handshake_only = ['/api/devices/pair', '/api/devices/cookie', direct_path]
const sync_path = '/sync'
const retry_ms = [1000, 3000, 8000, 20_000, 60_000]
const return_ms = [1000, 1000, 1000, 1000, ...retry_ms.slice(1)]
const lasted_ms_min = 5000
const hold_misses_max = 1
const probe_wait_ms = 3000
const meeting_stale_ms = 1000
const rest_look_ms = 2000

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export type DirectDeps = {
  readonly fetch: Fetch
  readonly origin: string
  readonly meet: (ended: () => void, gone: AbortSignal) => Promise<Met>
  readonly wait: (ms: number) => Promise<void>
  readonly now_ms: () => number
  readonly noted?: (state: DirectState) => void
}

export type DirectState =
  | { readonly at: 'idle' | 'meeting' | 'open' | 'unmet' | 'off' }
  | { readonly at: 'blocked'; readonly why: Why }

type Route = PageLine | 'blocked' | 'handshake'

type Trying = { readonly began_ms: number; readonly anew: () => void }

export class DirectRoad {
  private line: PageLine | null = null
  private close: (() => void) | null = null
  private meeting: Promise<Route> | null = null
  private trying: Trying | null = null
  private state: DirectState = { at: 'idle' }
  private failures = 0
  private opened_ms = 0
  private returning = false
  private had_line = false
  private misses = 0
  private again: Promise<void> | null = null
  private again_end: (() => void) | null = null
  private readonly turned = new Set<() => void>()
  private live_waits = false

  constructor(private readonly deps: DirectDeps) {
    assert(deps.origin.startsWith('https://'), 'only a page at an https address has a line')
  }

  get now(): DirectState {
    return this.state
  }

  get open(): boolean {
    return this.line !== null && !this.line.ended
  }

  private note(state: DirectState): void {
    assert(state.at !== 'open' || this.open, 'an open line is said only while there is one')
    this.state = state
    this.deps.noted?.(state)
  }

  private can_hold(hold: boolean): boolean {
    return hold && this.had_line && this.misses <= hold_misses_max
  }

  ready(hold = true): Promise<Route> {
    if (this.open) return Promise.resolve(this.line!)
    if (this.state.at === 'blocked' && (this.meeting || this.again)) {
      return Promise.resolve('blocked')
    }
    if (this.meeting !== null) {
      const meeting = this.meeting
      if (!this.can_hold(hold)) return meeting
      return meeting.then((route) => (route === 'handshake' ? this.ready(hold) : route))
    }
    if (this.state.at === 'off') return Promise.resolve('handshake')
    if (this.again !== null) {
      const waiting = this.state.at === 'idle' ||
        (this.state.at === 'unmet' && this.can_hold(hold))
      if (!waiting) return Promise.resolve('handshake')
      return this.again.then(() => this.ready(hold))
    }

    const meeting = this.met().finally(() => {
      if (this.meeting === meeting) this.meeting = null
    })
    this.meeting = meeting
    if (!this.can_hold(hold)) return meeting
    return meeting.then((route) => (route === 'handshake' ? this.ready(hold) : route))
  }

  private async met(): Promise<Route> {
    if (this.state.at !== 'blocked') this.note({ at: 'meeting' })
    const met = await this.tried()

    if ('unmet' in met && met.unmet === 'off' && !this.had_line) {
      this.note({ at: 'off' })
      return 'handshake'
    }

    if (!('line' in met)) {
      this.failures += 1
      this.misses += 1
      this.note('why' in met ? { at: 'blocked', why: met.why } : { at: 'unmet' })
      this.retry()
      return 'why' in met ? 'blocked' : 'handshake'
    }

    this.line = met.line
    this.close = met.close
    this.opened_ms = this.deps.now_ms()
    this.had_line = true
    this.misses = 0
    if (this.returning) this.failures = 0
    this.returning = false
    this.note({ at: 'open' })

    if (this.live_waits) for (const tell of [...this.turned]) tell()
    this.live_waits = false
    return met.line
  }

  private async tried(): Promise<Met> {
    for (;;) {
      let line: PageLine | null = null
      let anew = () => {}
      const replaced = new Promise<null>((done) => (anew = () => done(null)))
      const gone = new AbortController()
      const trying: Trying = { began_ms: this.deps.now_ms(), anew }
      assert(this.trying === null, 'one meeting at a time is waited on')
      this.trying = trying
      const meet = this.deps
        .meet(() => this.lost(line), gone.signal)
        .catch((): Met => ({ unmet: 'now' }))
      const met = await Promise.race([meet, replaced])
      this.trying = null

      if (met !== null) {
        if ('line' in met) line = met.line
        return met
      }

      gone.abort()
      void meet.then((late) => 'line' in late && late.close())
    }
  }

  private lost(line: PageLine | null): void {
    if (line === null || this.line !== line) return
    this.line = null
    this.close = null
    this.note({ at: 'idle' })
    assert(!this.open, 'a lost line is not open')
    if (!this.wanted) return

    const lasted = this.deps.now_ms() - this.opened_ms >= lasted_ms_min
    this.failures = lasted ? 0 : this.failures + 1
    this.returning ||= lasted
    if (lasted) void this.ready(false)
    else this.retry()
  }

  private retry(): void {
    if (this.again !== null) return
    const waits_ms = this.returning && this.state.at === 'unmet' ? return_ms : retry_ms
    const wait_ms = waits_ms[Math.min(this.failures, waits_ms.length) - 1] ?? waits_ms[0]!
    assert(wait_ms >= 1000, 'a meeting is not asked for in a hurry')
    let end = () => {}
    const again = new Promise<void>((done) => (end = done))
    this.again = again
    this.again_end = end
    void this.deps.wait(wait_ms).then(() => {
      if (this.again !== again) return
      this.again = null
      this.again_end = null
      end()
      const { at } = this.state
      const tried = at === 'blocked' || at === 'idle' || (at === 'unmet' && this.returning)
      if (!this.open && this.wanted && tried) void this.ready(false)
    })
  }

  private demand: 'asleep' | 'wanted' | 'draining' = 'asleep'

  private get wanted() {
    return this.demand === 'wanted'
  }

  look(network = false): void {
    if (this.open) return this.line!.probe(probe_wait_ms)
    if (!this.wanted || this.state.at === 'off') return
    this.again = null
    this.again_end?.()
    this.again_end = null
    const { trying } = this

    if (trying !== null) {
      const age_ms = this.deps.now_ms() - trying.began_ms
      if (network || age_ms >= meeting_stale_ms || age_ms < 0) trying.anew()
      return
    }
    void this.ready(false)
  }

  rest(): void {
    if (this.demand === 'draining') return
    this.demand = 'draining'
    void this.rested(this.line)
  }

  private async rested(line: PageLine | null): Promise<void> {
    while (!this.wanted && line && this.line === line && line.streams_open > 0) {
      await this.deps.wait(rest_look_ms)
    }
    if (this.demand !== 'draining') return
    this.demand = 'asleep'
    if (line && this.line === line) this.close?.()
  }

  async fetch(
    input: RequestInfo | URL,
    init?: RequestInit,
    sent_told: ((bytes: number) => void) | null = null,
  ): Promise<Response> {
    const path = line_bound(input, this.deps.origin)

    if (path === null) return this.deps.fetch(input, init)

    this.demand = 'wanted'
    const asked = input instanceof Request ? new Request(input, init) : null
    const signal = asked?.signal ?? init?.signal ?? null
    const line = await given_up(this.ready(), signal)

    if (line === 'handshake') {
      return asked === null ? this.deps.fetch(input, init) : this.deps.fetch(asked)
    }
    if (line === 'blocked') throw new TypeError('This network does not reach your computer.')

    const blob = asked === null && init?.body instanceof Blob ? init.body : null
    const bodiless = blob === null ? init : { ...init, body: undefined }
    const request = asked ?? new Request(this.deps.origin + path, bodiless)

    try {
      return await line.fetch(blob === null ? request.clone() : request, sent_told, blob)
    } catch (error) {
      const reads = request.method === 'GET' || request.method === 'HEAD'
      if (!reads || request.signal.aborted || !line.ended) throw error
      const anew = await given_up(this.ready(false), request.signal)
      if (typeof anew === 'string') throw error
      return anew.fetch(request)
    }
  }

  async socket(href: string): Promise<string> {
    this.demand = 'wanted'
    const line = await this.ready()
    this.live_waits = typeof line === 'string' && !this.open
    return href
  }

  live(href: string, protocols?: string | string[]): DirectSocket | null {
    const url = url_read(href)
    if (url === null || url.pathname !== sync_path) return null
    if (url.host !== new URL(this.deps.origin).host) return null
    if (!this.open && this.state.at === 'blocked') return socket_unmade(href)
    if (this.line === null || this.line.ended) return null
    assert(url.protocol === 'wss:' || url.protocol === 'https:', 'the board is at a safe address')
    return this.line.socket(href, protocols)
  }

  on_turn(tell: () => void): () => void {
    this.turned.add(tell)
    assert(this.turned.size <= 64, 'a page holds few live connections')
    return () => void this.turned.delete(tell)
  }
}

function url_read(text: string, base?: string): URL | null {
  try {
    return new URL(text, base)
  } catch {
    return null
  }
}

export function given_up<T>(waited: Promise<T>, signal: AbortSignal | null): Promise<T> {
  if (signal === null) return waited
  const gone = () => new DOMException('The request was given up.', 'AbortError')
  if (signal.aborted) return Promise.reject(gone())
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(gone())
    signal.addEventListener('abort', stop, { once: true })
    void waited.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

export function line_bound(input: RequestInfo | URL, origin: string): string | null {
  assert(origin.startsWith('https://'), 'a page with a line is at an https address')
  const named = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const shape = named.startsWith('/') ? url_read(named, origin) : url_read(named)
  if (shape === null || shape.origin !== origin) return null

  const path = shape.pathname
  if (!path.startsWith('/api/')) return null

  const stays = handshake_only.some((kept) => path === kept || path.startsWith(`${kept}/`))
  return stays ? null : path + shape.search
}
