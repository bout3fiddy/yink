import { assert } from '../shared/assert'
import { chat_wait_ms } from '../shared/constants'
import {
  held_asks_max,
  held_heard_read,
  held_path_valid,
  held_said_encode,
  path_held,
  type HeldSaid,
} from '../shared/held'
import { time_real } from '../shared/time'
import { on_return } from './reconnect_watch'
import { poll_fetch } from './poll_fetch'

type Fetch = (path: string, init: RequestInit) => Promise<Response>

export type HeldWire = {
  readonly readyState: number
  onopen: ((event: Event) => void) | null
  onclose: ((event: CloseEvent) => void) | null
  onerror: ((event: Event) => void) | null
  onmessage: ((event: MessageEvent) => void) | null
  send(text: string): void
  close(): void
}

export type HeldDeps = {
  readonly href: string
  readonly connect: (href: string) => HeldWire
  readonly plain: Fetch
  readonly now_ms: () => number
  readonly returns?: (run: () => void) => () => void
}

type Asked = {
  readonly path: string
  readonly init: RequestInit
  readonly on: HeldWire
  readonly resolve: (answer: Response | Promise<Response>) => void
  readonly unlisten: () => void
}

const open_state = 1
const abnormal_close = 1006
export const held_open_ms_max = 3000
export const held_plain_ms = 30_000
const plain_ms_max = 10 * 60_000
const lasted_ms_min = 5000
const plain_held_max = 1
const plain_poll_ms = 350
export const held_silent_ms_max = chat_wait_ms + 5000
export const held_alive_ms = 3000

const given_up = () => new DOMException('The question was given up.', 'AbortError')

export class HeldReads {
  private board: string | null = null
  private chat: string | null = null
  private readonly pending = new Map<AbortController, { session: string; path: string }>()

  private is_pinned_chat(session: string, path: string): boolean {
    if (session !== this.chat) return false
    const route = path.split('?')[0]
    return route === '/api/whiteboard/chat' || route === '/api/status'
  }

  private allowed(session: string, path: string): boolean {
    return this.board === null || session === this.board || this.is_pinned_chat(session, path)
  }

  turn(next: string | null): void {
    this.board = next
    for (const [run, info] of this.pending) {
      if (info.session !== next && !this.is_pinned_chat(info.session, info.path)) {
        run.abort()
      }
    }
  }

  pin(chat: string | null): void {
    const previous = this.chat
    this.chat = chat
    for (const [run, info] of this.pending) {
      const unpinned =
        previous !== null && chat === null && info.session === previous && this.board !== previous
      if (unpinned || !this.allowed(info.session, info.path)) run.abort()
    }
  }

  async read(path: string, init: RequestInit, send: Fetch): Promise<Response> {
    const session = new URLSearchParams(path.split('?')[1]).get('session')
    if (session === null) return send(path, init)
    if (!this.allowed(session, path)) throw given_up()
    if (init.signal?.aborted) throw given_up()

    const run = new AbortController()
    const stop = () => run.abort()
    this.pending.set(run, { session, path })
    init.signal?.addEventListener('abort', stop, { once: true })
    try {
      const response = await send(path, { ...init, signal: run.signal })
      if (run.signal.aborted) {
        void response.body?.cancel().catch(() => undefined)
        throw given_up()
      }
      return response
    } finally {
      this.pending.delete(run)
      init.signal?.removeEventListener('abort', stop)
    }
  }
}

type Connection =
  | { phase: 'idle' }
  | { phase: 'opening'; ready: Promise<HeldWire | null> }
  | { phase: 'shared'; socket: HeldWire; opened_ms: number }
  | { phase: 'cooldown'; until_ms: number }

type Watch =
  | { phase: 'quiet' }
  | { phase: 'watching' | 'probing'; timer: ReturnType<typeof setTimeout> }

export class HeldSocket {
  private plain_held = 0
  private readonly next_poll = new Map<string, number>()
  private connection: Connection = { phase: 'idle' }
  private plain_ms = held_plain_ms
  private asked_count = 0
  private readonly asked = new Map<number, Asked>()
  private monitor: Watch = { phase: 'quiet' }

  private get socket() {
    return this.connection.phase === 'shared' ? this.connection.socket : null
  }

  constructor(
    private readonly deps: HeldDeps,
    private readonly reads = new HeldReads(),
  ) {
    assert(/^wss?:\/\/[^/]+\/api\/held$/.test(deps.href), 'a held connection is a live one')
    ;(deps.returns ?? on_return)(() => this.look())
  }

  get waiting(): number {
    return this.asked.size
  }

  turn(next: string | null): void {
    this.reads.turn(next)
  }

  fetch(path: string, init: RequestInit = {}): Promise<Response> {
    return this.reads.read(path, init, (path, init) => this.send(path, init))
  }

  private async send(path: string, init: RequestInit): Promise<Response> {
    assert(held_path_valid(path), 'only a held read goes on the held connection')
    const reads = (init.method ?? 'GET') === 'GET' && init.body == null && init.headers == null
    assert(reads, 'a held question is a plain read')

    if (init.signal?.aborted) throw given_up()

    const socket = this.asked.size < held_asks_max ? await this.ready() : null

    if (init.signal?.aborted) throw given_up()

    if (socket === null || socket !== this.socket || this.asked.size >= held_asks_max) {
      return this.fallback(path, init)
    }

    return this.ask(socket, path, init)
  }

  private async fallback(path: string, init: RequestInit): Promise<Response> {
    if (this.plain_held < plain_held_max) {
      this.plain_held++
      try {
        return await this.deps.plain(path, init)
      } finally {
        this.plain_held--
      }
    }
    const url = new URL(path, this.deps.href)
    if (url.searchParams.has('wait')) url.searchParams.delete('wait')
    else url.searchParams.delete('since')
    const query = url.pathname + url.search
    assert(!held_path_valid(query), 'the additional read answers without waiting')
    const delay = (this.next_poll.get(url.pathname) ?? 0) - this.deps.now_ms()
    if (delay > 0) await poll_after(Math.min(delay, plain_poll_ms), init.signal)
    this.next_poll.set(url.pathname, this.deps.now_ms() + plain_poll_ms)
    return this.deps.plain(query, init)
  }

  private ask(socket: HeldWire, path: string, init: RequestInit): Promise<Response> {
    this.asked_count += 1
    const id = this.asked_count
    const signal = init.signal ?? null
    return new Promise<Response>((resolve, reject) => {
      const gone = () => {
        if (this.asked.get(id)?.on !== socket) return
        this.asked.delete(id)
        this.say(socket, { gone: id })
        reject(given_up())
        this.watch(false)
      }
      signal?.addEventListener('abort', gone, { once: true })
      const unlisten = () => signal?.removeEventListener('abort', gone)
      this.asked.set(id, { path, init, on: socket, resolve, unlisten })
      this.say(socket, { ask: id, path })
      this.watch(false)
    })
  }

  private ready(): Promise<HeldWire | null> {
    const socket = this.socket

    if (socket !== null && socket.readyState === open_state) return Promise.resolve(socket)

    if (socket !== null) this.drop(socket)

    const current = this.connection
    if (current.phase === 'opening') return current.ready
    if (current.phase === 'cooldown' && this.deps.now_ms() < current.until_ms) {
      return Promise.resolve(null)
    }
    return this.open()
  }

  private open(): Promise<HeldWire | null> {
    let socket: HeldWire

    try {
      socket = this.deps.connect(this.deps.href)
    } catch {
      this.plainly()
      return Promise.resolve(null)
    }

    const ready = new Promise<HeldWire | null>((done) => {
      const failed = () => {
        clearTimeout(timer)
        socket.onopen = socket.onclose = socket.onerror = null
        this.plainly()
        socket.close()
        done(null)
      }
      const timer = setTimeout(failed, held_open_ms_max)
      socket.onerror = socket.onclose = failed
      socket.onopen = () => {
        clearTimeout(timer)
        assert(this.socket === null, 'one held connection at a time')
        this.connection = { phase: 'shared', socket, opened_ms: this.deps.now_ms() }
        socket.onerror = null
        socket.onclose = (event) => {
          this.closed(socket, this.monitor.phase === 'probing' && event.code === abnormal_close)
        }
        socket.onmessage = (event) => this.heard(socket, event.data)
        done(socket)
      }
    })
    this.connection = { phase: 'opening', ready }
    return ready
  }

  private heard(socket: HeldWire, data: unknown): void {
    if (socket !== this.socket) return

    const heard = typeof data === 'string' ? held_heard_read(data) : null

    if (heard === null) return this.drop(socket)

    if ('pong' in heard.head) return this.watch(true)

    const { answer, status, type } = heard.head
    const one = this.asked.get(answer)

    if (one === undefined || one.on !== socket) return this.watch(true)

    this.asked.delete(answer)
    one.unlisten()
    this.watch(true)
    const empty = status === 204 || status === 205 || status === 304
    const headers: Record<string, string> = type === '' ? {} : { 'content-type': type }
    one.resolve(new Response(empty ? null : heard.body, { status, headers }))
  }

  private closed(socket: HeldWire, lost_on_return: boolean): void {
    socket.onopen = socket.onclose = socket.onerror = socket.onmessage = null

    const current = this.connection
    if (current.phase === 'shared' && current.socket === socket) {
      this.connection = { phase: 'idle' }
      this.watch(true)
      if (this.deps.now_ms() - current.opened_ms >= lasted_ms_min) this.plain_ms = held_plain_ms
      else if (!lost_on_return) this.plainly()
    }

    for (const [id, one] of [...this.asked]) {
      if (one.on !== socket) continue
      this.asked.delete(id)
      one.unlisten()
      one.resolve(this.send(one.path, one.init))
    }

    assert(![...this.asked.values()].some((one) => one.on === socket), 'nothing waits on it')
  }

  private plainly(): void {
    this.connection = { phase: 'cooldown', until_ms: this.deps.now_ms() + this.plain_ms }
    this.plain_ms = Math.min(plain_ms_max, this.plain_ms * 2)
  }

  private drop(socket: HeldWire, lost_on_return = false): void {
    socket.close()
    this.closed(socket, lost_on_return)
  }

  private say(socket: HeldWire, said: HeldSaid): void {
    if (socket.readyState === open_state) socket.send(held_said_encode(said))
  }

  private watch(heard: boolean): void {
    const monitor = this.monitor
    if (monitor.phase === 'probing' && !heard) return
    const socket = this.socket
    const waiting = socket !== null && [...this.asked.values()].some((one) => one.on === socket)

    if (monitor.phase !== 'quiet') {
      if (!heard && waiting) return
      clearTimeout(monitor.timer)
      this.monitor = { phase: 'quiet' }
    }

    if (!waiting) return
    const timer = setTimeout(() => this.drop(socket), held_silent_ms_max)
    this.monitor = { phase: 'watching', timer }
  }

  private look(): void {
    const socket = this.socket
    if (!socket || socket.readyState !== open_state || this.monitor.phase === 'probing') return

    if (this.monitor.phase === 'watching') clearTimeout(this.monitor.timer)
    const timer = setTimeout(() => this.drop(socket, true), held_alive_ms)
    this.monitor = { phase: 'probing', timer }
    this.say(socket, { ping: true })
  }
}

function poll_after(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(given_up())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

const reads = new HeldReads()
let held: HeldSocket | null = null

export function held_turn(next: string | null): void {
  reads.turn(next)
}

export function held_chat(chat: string | null): void {
  reads.pin(chat)
}

export function board_poll(path: string, init: RequestInit): Promise<Response> {
  return reads.read(path, init, poll_fetch)
}

export function held_fetch(path: string, init: RequestInit = {}): Promise<Response> {
  const socket = held_page()
  return socket === null ? board_poll(path, init) : socket.fetch(path, init)
}

function held_page(): HeldSocket | null {
  if (typeof window === 'undefined' || typeof WebSocket !== 'function') return null

  const href = held_href(window.location)

  if (href === null) return null

  held ??= new HeldSocket(
    {
      href,
      connect: (href) => new WebSocket(href),
      plain: poll_fetch,
      now_ms: () => time_real.elapsed_ms(),
    },
    reads,
  )
  return held
}

export function held_href({ protocol, host }: { protocol: string; host: string }): string | null {
  assert(typeof host === 'string', 'a page has an address')
  return protocol === 'http:' ? `ws://${host}${path_held}` : null
}
