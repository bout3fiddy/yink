// A page's held questions (shared/held.ts) on one live connection to its board, not an http
// connection each. A browser keeps six connections to one address over http, and a board holds
// a read until it changes: two windows of the board on one computer held all six, and every
// other request waited seconds behind them. A live connection is not one of the six. Each
// question asked here is answered as `fetch` would answer it, by the same route: only the way
// there is shared. Where the connection cannot be had (a board from before it, a guest, a device
// that keeps as many as it may) or is not needed (a page at an https address, `held_href`), the
// question is asked as any request is.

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

// As much of a WebSocket as is used here: a test may hold the other end.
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
  // A question asked as any request is.
  readonly plain: Fetch
  readonly now_ms: () => number
  // Calls `run` whenever the page is back in sight; returns how to stop.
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
// The browser lost the connection without a close frame from the board.
const abnormal_close = 1006
// How long a question waits for the connection to open before it is asked plainly.
export const held_open_ms_max = 3000
// After a connection that could not be had, or hardly lasted, questions are asked plainly for a
// while, longer each time: a board from before held connections refuses one, as it does a
// guest, and is not asked again and again.
export const held_plain_ms = 30_000
const plain_ms_max = 10 * 60_000
const lasted_ms_min = 5000
// Keep the other background slot for quick reads, including the status and the board list.
const plain_held_max = 1
const plain_poll_ms = 350
// Every held question is answered within `chat_wait_ms`: a connection with one waiting that
// says nothing for longer has died without a word, as one held while an iPad slept can.
export const held_silent_ms_max = chat_wait_ms + 5000
// Back in sight, the board is given this long to say the connection still stands.
export const held_alive_ms = 3000

const given_up = () => new DOMException('The question was given up.', 'AbortError')

// A question belongs to its board from the moment it starts, including time
// waiting for a socket or falling back to HTTP. A late callback on the old
// canvas must not start another read. Home may show any board's chat.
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
      // A paired line can resolve after cancellation, even after a return
      // to the very same board. Only this visit owns the response.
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

  // The questions waiting on the connection now.
  get waiting(): number {
    return this.asked.size
  }

  // React can spend a full frame or more unloading a dense drawing. Stop the
  // reads belonging to the old board as soon as the address changes. Follow
  // and the to-do list subscribe across boards.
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

    // No connection to be had, or it went meanwhile, or it holds as many as it may.
    if (socket === null || socket !== this.socket || this.asked.size >= held_asks_max) {
      return this.fallback(path, init)
    }

    return this.ask(socket, path, init)
  }

  // The socket may have closed because the computer restarted. Holding every
  // question over HTTP until the next attempt would fill the pool again. Ask
  // any others for an immediate snapshot, paced so they cannot form a tight loop.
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

    // Closing, and not yet closed: what it held is asked again on the next.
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

    // Not what a board says: the connection is let go, and what it held asked again.
    if (heard === null) return this.drop(socket)

    if ('pong' in heard.head) return this.watch(true)

    const { answer, status, type } = heard.head
    const one = this.asked.get(answer)

    // Given up meanwhile.
    if (one === undefined || one.on !== socket) return this.watch(true)

    this.asked.delete(answer)
    one.unlisten()
    this.watch(true)
    const empty = status === 204 || status === 205 || status === 304
    const headers: Record<string, string> = type === '' ? {} : { 'content-type': type }
    one.resolve(new Response(empty ? null : heard.body, { status, headers }))
  }

  // However the connection ended, each question it held is asked again: a read asked twice
  // reads the same.
  private closed(socket: HeldWire, lost_on_return: boolean): void {
    socket.onopen = socket.onclose = socket.onerror = socket.onmessage = null

    const current = this.connection
    if (current.phase === 'shared' && current.socket === socket) {
      this.connection = { phase: 'idle' }
      this.watch(true)
      // A quick refusal backs off. A connection lost while the page slept gets one fresh
      // attempt, or Follow can take an HTTP slot for a full wait ahead of the waking chat.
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

  // Lets go of a connection now: one that has died closes only when the browser gives up on it.
  private drop(socket: HeldWire, lost_on_return = false): void {
    socket.close()
    this.closed(socket, lost_on_return)
  }

  private say(socket: HeldWire, said: HeldSaid): void {
    if (socket.readyState === open_state) socket.send(held_said_encode(said))
  }

  // A connection with a question on it is watched for silence: anything the board says begins
  // the wait again, and with nothing waiting there is none.
  private watch(heard: boolean): void {
    // Chat and Follow cancel their old reads on return. Even with no questions
    // left, the ping still needs an answer by its original deadline.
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

// Even a snapshot can wait for a polling slot or stop halfway through its body.
// Retire it at the same address change as a held question, before canvas teardown.
export function board_poll(path: string, init: RequestInit): Promise<Response> {
  return reads.read(path, init, poll_fetch)
}

// A held read, asked as `fetch` asks it, and answered as `fetch` would answer it.
export function held_fetch(path: string, init: RequestInit = {}): Promise<Response> {
  const socket = held_page()
  return socket === null ? board_poll(path, init) : socket.fetch(path, init)
}

// The page's held connection, on a page whose requests go by the browser's own six connections.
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

// Where a page keeps its held connection: only at a plain http address, at home or on the Mac,
// where the browser keeps six connections to it. Over https the page reaches its computer by the
// handshake server or Tailscale's front, which carry many requests at once on one connection, or
// by its own direct line, which does too (roads.ts): there are no six to run out of, and the
// handshake server's own bounds on what it carries for each request stay whole. A board refuses
// one that comes that way all the same (server/http.ts).
export function held_href({ protocol, host }: { protocol: string; host: string }): string | null {
  assert(typeof host === 'string', 'a page has an address')
  return protocol === 'http:' ? `ws://${host}${path_held}` : null
}
