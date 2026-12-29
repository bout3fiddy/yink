import { assert } from '../shared/assert'
import { path_sync } from '../shared/constants'
import { sync_gzip_param } from '../shared/sync_gzip_bounds'
import {
  PartsJoiner,
  line_ping,
  line_ping_ms,
  line_silent_ms_max,
  line_word,
  parts_cut,
  sync_encoding_header,
} from '../shared/line_parts'
import { Lanes, type Lane } from '../shared/line_lanes'
import {
  headers_crossing,
  live_message_bytes_max,
  piece_bytes_max,
  streams_max,
  type Header,
} from '../shared/relay_frames'
import { VisitorCore, type Opened, type VisitorAction } from '../shared/relay_visitor'
import { SavedOpenings } from './sync_resume'
import { join_delivered, join_missed, join_take } from './sync_join'
import { SyncInbox } from './sync_inbox'

let elapsed_safe_ms = 0

export function elapsed_wall_safe_ms(): number {
  const host = typeof process === 'undefined' ? null : process
  const candidate_ms = typeof host?.hrtime?.bigint === 'function'
    ? Number(host.hrtime.bigint() / 1_000_000n)
    : Math.floor(performance.now())
  elapsed_safe_ms = Math.max(elapsed_safe_ms, candidate_ms)
  return elapsed_safe_ms
}

export type PageLineDeps = {
  readonly join?: boolean
  readonly send: (part: Uint8Array, lane: Lane) => void
  readonly live?: () => boolean
  readonly drop: (reason: string) => void
  readonly now_ms: () => number
  readonly unread_ms?: number
}

type Asked = {
  readonly resolve: (response: Response) => void
  readonly reject: (error: Error) => void
  readonly method: string
  readonly body: Blob | null
  sent: number
  upload: 'ready' | 'reading' | 'sent'
  pulls: number
  answer: ReadableStreamDefaultController<Uint8Array> | null
  readonly pieces: Uint8Array[]
  wanted: number
  response: 'headers' | 'body' | 'ended'
  consumer: 'unread' | 'reading' | 'discarding'
  readonly abort: (() => void) | null
  readonly sent_told: ((bytes: number) => void) | null
}

const bodiless = new Set([101, 204, 205, 304])
export const unread_ms_max = 60_000
const waiting_max = 1024

export class PageLine {
  private readonly saved = new SavedOpenings()
  private readonly core = new VisitorCore()
  private readonly joiners = { board: new PartsJoiner(), live: new PartsJoiner() }
  private readonly lanes = new Lanes()
  private readonly asked = new Map<number, Asked>()
  private readonly sockets = new Map<number, DirectSocket>()
  private readonly joined = new Map<number, URL>()
  private readonly now_ms: () => number
  private heard_ms: number
  private heard_count = 0
  private over = false
  private readonly pinger: ReturnType<typeof setInterval>
  private readonly waiting = new Set<(reserved: boolean) => void>()
  private reserved = 0

  constructor(private readonly deps: PageLineDeps) {
    assert(typeof deps.send === 'function', 'a line has a channel to send on')
    const at = deps.now_ms()
    const wall_like = Math.abs(at - Date.now()) <= 1000
    this.now_ms = wall_like ? elapsed_wall_safe_ms : deps.now_ms
    this.heard_ms = this.now_ms()
    this.pinger = setInterval(() => this.ping(), line_ping_ms)
    ;(this.pinger as { unref?: () => void }).unref?.()
  }

  get ended(): boolean {
    return this.over
  }

  get streams_open(): number {
    return this.core.streams_open
  }

  private get full(): boolean {
    assert(this.reserved >= 0, 'reserved stream count never goes negative')
    return this.core.streams_open + this.reserved >= streams_max
  }

  get live_streams(): number {
    return this.lanes.live_streams
  }

  ping(): void {
    if (this.over) return
    if (this.now_ms() - this.heard_ms > line_silent_ms_max) return this.end('silent')
    this.deps.send(line_ping, 'board')
  }

  probe(wait_ms: number): void {
    if (this.over) return
    assert(wait_ms > 0 && wait_ms < line_silent_ms_max, 'a probe is quicker than silence')
    if (this.now_ms() - this.heard_ms > line_silent_ms_max) return this.end('silent')
    const heard = this.heard_count
    this.deps.send(line_ping, 'board')
    const timer = setTimeout(() => {
      if (!this.over && this.heard_count === heard) this.end('silent')
    }, wait_ms)
    ;(timer as { unref?: () => void }).unref?.()
  }

  heard(part: Uint8Array, lane: Lane = 'board'): void {
    if (this.over) return
    assert(part instanceof Uint8Array, 'a message is bytes')
    this.heard_ms = this.now_ms()
    this.heard_count += 1
    const word = line_word(part)

    if (word === 'pong') return
    if (word === 'ping') return this.end('a ping from a computer')

    const whole = this.joiners[lane].take(part)

    if (whole === null) return
    if (!(whole instanceof Uint8Array)) return this.end(whole.refused)

    this.lanes.heard(whole, lane)
    this.act(this.core.from_line(whole))
  }

  end(reason: string | null = null): void {
    if (this.over) return
    this.over = true
    this.saved.clear()
    clearInterval(this.pinger)
    this.act(this.core.line_closed())
    for (const wake of this.waiting) wake(false)
    const whole = [...this.asked.values()].every((asked) => asked.response === 'ended')
    assert(whole, 'only whole answers outlast the line')
    assert(this.sockets.size === 0, 'an ended line holds no live connection')
    if (reason !== null) this.deps.drop(reason)
  }

  async fetch(
    request: Request,
    sent_told: ((bytes: number) => void) | null = null,
    given: Blob | null = null,
  ): Promise<Response> {
    const url = new URL(request.url)
    const method = request.method.toUpperCase()
    const sends = method !== 'GET' && method !== 'HEAD'
    assert(given === null || sends, 'only a request that sends is given a body')
    const body = sends ? (given ?? (await request.blob())) : null
    const headers = this.headers(request.headers, body)

    let held = false
    while (
      (this.full || this.waiting.size > 0 || this.reserved > 0) &&
      !this.over &&
      !request.signal.aborted
    ) {
      if (this.waiting.size >= waiting_max) throw new TypeError('The line is too busy.')
      const wait = this.wait_once(request.signal)
      this.wake_next()
      held = await wait
      if (held) break
    }

    if (held) {
      assert(this.reserved > 0, 'a woken waiter holds a reserved stream')
      this.reserved -= 1
    }

    if (this.over || request.signal.aborted) {
      if (held) this.wake_next()
      throw failure(request.signal)
    }

    const opened = this.core.request(method, url.pathname + url.search, headers, sends)

    if (opened === null) {
      if (held) this.wake_next()
      throw new TypeError('The line cannot carry this request.')
    }

    return this.ask_open(opened, method, body, request.signal, sent_told)
  }

  private ask_open(
    opened: Opened,
    method: string,
    body: Blob | null,
    signal: AbortSignal,
    sent_told: ((bytes: number) => void) | null,
  ): Promise<Response> {
    return new Promise<Response>((resolve, reject) => {
      const abort = () => {
        const one = this.asked.get(opened.id)
        if (one === undefined) return
        this.asked.delete(opened.id)
        this.act(this.core.gone(opened.id))
        this.fail(one, failure(signal))
      }
      signal.addEventListener('abort', abort, { once: true })
      this.asked.set(opened.id, {
        resolve,
        reject,
        method,
        body,
        sent: 0,
        upload: body ? 'ready' : 'sent',
        pulls: 0,
        answer: null,
        pieces: [],
        wanted: 0,
        response: 'headers',
        consumer: 'unread',
        abort: () => signal.removeEventListener('abort', abort),
        sent_told,
      })
      this.act(opened.actions)
    })
  }

  private headers(sent: Headers, body: Blob | null): Header[] {
    const named: [string, string][] = []
    sent.forEach((value, name) => {
      const lower = name.toLowerCase()
      if (lower !== 'content-length' && lower !== 'x-board-sw') named.push([name, value])
    })
    if (body !== null) {
      if (body.type !== '' && !sent.has('content-type')) named.push(['content-type', body.type])
      named.push(['content-length', String(body.size)])
    }
    const crossing = headers_crossing(named)
    assert(crossing.every(([name]) => name === name.toLowerCase()), 'header names are lower case')
    return crossing
  }

  socket(href: string, protocols: string | string[] = []): DirectSocket {
    const url = new URL(href)
    const list = typeof protocols === 'string' ? [protocols] : protocols
    const headers: Header[] = list.length > 0 ? [['sec-websocket-protocol', list.join(', ')]] : []
    const packed = url.pathname === path_sync &&
      url.searchParams.get(sync_gzip_param) !== '1' && typeof DecompressionStream === 'function'
    if (packed) headers.push([sync_encoding_header, 'gzip'])
    const make = !this.over && !this.full && this.waiting.size === 0
    let joined: URL | null = null
    if (make && this.deps.join && url.pathname === path_sync && !list.length) {
      const offer = join_take(url, this.saved)
      if (offer) {
        headers.push(offer)
        joined = url
      }
    }
    const opened = make ? this.core.live(url.pathname + url.search, headers) : null
    const socket = new DirectSocket(href, {
      packed,
      say: (data) => opened !== null && this.act(this.core.say(opened.id, data)),
      close: (code, reason) => {
        if (opened === null || !this.sockets.delete(opened.id)) return false
        this.settle_joined(opened.id, false)
        this.act(this.core.gone(opened.id, code, reason))
        return true
      },
    })

    if (opened === null) {
      if (joined !== null) join_missed(joined)
      queueMicrotask(() => socket.shut(1006, ''))
      return socket
    }

    if (joined !== null) this.joined.set(opened.id, joined)
    this.sockets.set(opened.id, socket)
    this.act(opened.actions)
    return socket
  }

  private settle_joined(id: number, opened: boolean): void {
    const url = this.joined.get(id)
    if (url === undefined) return
    this.joined.delete(id)
    if (opened) join_delivered(url)
    else join_missed(url)
  }

  private wait_once(signal: AbortSignal): Promise<boolean> {
    return new Promise<boolean>((free) => {
      const wake = (reserved: boolean) => {
        this.waiting.delete(wake)
        signal.removeEventListener('abort', drop)
        free(reserved)
      }
      const drop = () => wake(false)
      this.waiting.add(wake)
      signal.addEventListener('abort', drop, { once: true })
    })
  }

  private wake_next(): void {
    while (!this.over && !this.full && this.waiting.size > 0) {
      const wake = this.waiting.values().next().value
      if (wake === undefined) break
      this.reserved += 1
      assert(
        this.core.streams_open + this.reserved <= streams_max,
        'reserved vacancies fit the stream bound',
      )
      wake(true)
    }
  }

  private act(actions: VisitorAction[]): void {
    for (const a of actions) this.one(a)
    this.wake_next()
  }

  private one(a: VisitorAction): void {
    if (a.kind === 'line') {
      if (this.over) return
      const lane = this.lanes.sent(a.bytes, this.deps.live?.() === true)
      for (const part of parts_cut(a.bytes)) this.deps.send(part, lane)
      return
    }
    if (a.kind === 'leave') return this.end(a.reason)

    const asked = this.asked.get(a.id)
    const socket = this.sockets.get(a.id)

    switch (a.kind) {
      case 'pull':
        if (asked !== undefined) this.body_send(a.id, asked)
        return
      case 'head':
        if (asked !== undefined) this.answer_begin(a.id, asked, a.status, a.headers)
        return
      case 'piece':
        if (asked === undefined) return
        asked.pieces.push(a.bytes)
        return this.answer_feed(a.id, asked)
      case 'end':
        if (asked === undefined) return
        asked.response = 'ended'
        return this.answer_feed(a.id, asked)
      case 'fail':
        if (asked === undefined) return
        this.asked.delete(a.id)
        return this.fail(asked, new TypeError('The request failed on the line.'))
      case 'accept':
        this.settle_joined(a.id, true)
        return socket?.opened(a.protocol)
      case 'live':
        return socket?.told(a.data)
      case 'shut':
        if (socket === undefined) return
        this.sockets.delete(a.id)
        this.settle_joined(a.id, false)
        return socket.shut(a.code, a.reason)
    }
  }

  private fail(asked: Asked, error: Error): void {
    asked.abort?.()
    asked.reject(error)
    try {
      asked.answer?.error(error)
    } catch {
    }
  }

  private body_send(id: number, asked: Asked): void {
    if (asked.upload === 'sent') return
    asked.pulls += 1
    if (asked.upload === 'reading') return
    asked.upload = 'reading'

    const next = async (): Promise<void> => {
      while (asked.pulls > 0 && this.asked.get(id) === asked) {
        asked.pulls -= 1
        const body = asked.body
        if (body === null || asked.sent >= body.size) {
          asked.upload = 'sent'
          return this.act(this.core.done(id))
        }
        const piece = body.slice(asked.sent, asked.sent + piece_bytes_max)
        asked.sent += piece.size
        const bytes = new Uint8Array(await piece.arrayBuffer())
        if (this.asked.get(id) !== asked) break
        this.act(this.core.piece(id, bytes))
        asked.sent_told?.(asked.sent)
      }
      asked.upload = 'ready'
    }

    void next().catch(() => {
      if (this.asked.get(id) !== asked) return
      this.asked.delete(id)
      this.act(this.core.gone(id))
      this.fail(asked, new TypeError('The body could not be read.'))
    })
  }

  private answer_begin(id: number, asked: Asked, status: number, headers: Header[]): void {
    asked.response = 'body'
    const empty = bodiless.has(status) || asked.method === 'HEAD'
    const stream = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          asked.answer = controller
        },
        pull: () => {
          asked.consumer = 'reading'
          asked.wanted += 1
          this.answer_feed(id, asked)
        },
        cancel: () => {
          if (this.asked.get(id) !== asked) return
          this.asked.delete(id)
          asked.abort?.()
          this.act(this.core.gone(id))
        },
      },
      { highWaterMark: 0 },
    )
    const named = headers.map(([name, value]): [string, string] => [name, value])
    const init = { status, headers: named }
    asked.resolve(new Response(empty ? null : stream, init))
    if (!empty) this.unread_watch(id, asked)
    if (empty) asked.consumer = 'discarding'
    this.answer_feed(id, asked)
  }

  private unread_watch(id: number, asked: Asked): void {
    const timer = setTimeout(() => {
      if (asked.consumer !== 'unread' || this.asked.get(id) !== asked) return
      this.asked.delete(id)
      asked.abort?.()
      asked.pieces.length = 0
      this.act(this.core.gone(id))
      this.fail(asked, new TypeError('The answer was never read.'))
    }, this.deps.unread_ms ?? unread_ms_max)
    ;(timer as { unref?: () => void }).unref?.()
  }

  private answer_feed(id: number, asked: Asked): void {
    if (asked.answer === null || this.asked.get(id) !== asked) return

    const discard = asked.consumer === 'discarding'
    while ((discard || asked.wanted > 0) && asked.pieces.length > 0) {
      const piece = asked.pieces.shift()!
      if (!discard) {
        asked.wanted -= 1
        asked.answer.enqueue(piece)
      }
      this.act(this.core.took(id))
    }

    if (asked.response === 'ended' && asked.pieces.length === 0) {
      this.asked.delete(id)
      asked.abort?.()
      try {
        asked.answer.close()
      } catch {
      }
    }
  }
}

export function socket_unmade(href: string): DirectSocket {
  const socket = new DirectSocket(href, { say: () => undefined, close: () => false })
  queueMicrotask(() => socket.shut(1006, ''))
  assert(socket.readyState === socket.CONNECTING, 'it fails after it is handed over')
  return socket
}

function failure(signal: AbortSignal): Error {
  if (signal.aborted) return new DOMException('The request was given up.', 'AbortError')
  return new TypeError('The line is gone.')
}

type SocketDeps = {
  readonly packed?: boolean
  readonly say: (data: string | Uint8Array) => void
  readonly close: (code: number, reason: string) => boolean
}

type Listener = ((event: Event) => void) | null

type Outgoing = { readonly data: string | Uint8Array | Blob; readonly size: number }
const outgoing_max = 1024
const outgoing_bytes_max = live_message_bytes_max * 2

function outgoing_size(data: string | Uint8Array | Blob): number {
  if (typeof data === 'string') return data.length * 2
  return data instanceof Blob ? data.size : data.byteLength
}

export class DirectSocket extends EventTarget {
  private readonly inbox?: SyncInbox
  private readonly outgoing: Outgoing[] = []
  private outgoing_head = 0
  private outgoing_bytes = 0
  private outgoing_open = true
  private draining = false
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSING = 2
  readonly CLOSED = 3
  readyState = 0
  protocol = ''
  binaryType: 'blob' | 'arraybuffer' = 'blob'
  readonly extensions = ''
  readonly bufferedAmount = 0
  onopen: Listener = null
  onmessage: Listener = null
  onclose: Listener = null
  onerror: Listener = null

  constructor(
    readonly url: string,
    private readonly deps: SocketDeps,
  ) {
    super()
    assert(url.length > 0, 'a connection has an address')
    if (deps.packed) {
      this.inbox = new SyncInbox((text) => this.message(text), () => {
        this.deps.close(1007, 'Invalid drawing message')
        this.shut(1006, '')
      })
    }
  }

  send(data: string | ArrayBufferLike | ArrayBufferView | Blob): void {
    if (this.readyState === 0) throw new DOMException('Still connecting.', 'InvalidStateError')
    if (this.readyState !== 1 || !this.outgoing_open) return
    const item: string | Uint8Array | Blob =
      typeof data === 'string' || data instanceof Blob
        ? data
        : ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
          : new Uint8Array(data).slice()
    if (!this.draining && !(item instanceof Blob)) return this.deps.say(item)
    const size = outgoing_size(item)
    if (
      this.outgoing.length - this.outgoing_head >= outgoing_max ||
      this.outgoing_bytes + size > outgoing_bytes_max
    ) {
      this.fail_outgoing(1009, 'Too much waiting to send.')
      return
    }
    this.outgoing.push({ data: item, size })
    this.outgoing_bytes += size
    if (!this.draining) void this.drain_outgoing()
  }

  private async drain_outgoing(): Promise<void> {
    assert(!this.draining, 'one outgoing drain runs at a time')
    this.draining = true
    try {
      while (this.outgoing_head < this.outgoing.length) {
        if (this.readyState !== 1 || !this.outgoing_open) return
        const next = this.outgoing[this.outgoing_head]!
        if (next.data instanceof Blob) {
          if (next.data.size > live_message_bytes_max) {
            this.fail_outgoing(1009, 'A message too large.')
            return
          }
          let bytes: ArrayBuffer
          try {
            bytes = await next.data.arrayBuffer()
          } catch {
            if (this.readyState === 1 && this.outgoing_open) this.fail_outgoing(1006, '')
            return
          }
          if (this.readyState !== 1 || !this.outgoing_open) return
          this.outgoing_advance(next.size)
          this.deps.say(new Uint8Array(bytes))
        } else {
          this.outgoing_advance(next.size)
          this.deps.say(next.data)
        }
      }
    } finally {
      this.draining = false
      if (this.outgoing_head >= this.outgoing.length) {
        assert(this.outgoing_bytes === 0, 'drained queue holds zero bytes')
        this.outgoing_clear()
      }
    }
  }

  private outgoing_advance(size: number): void {
    this.outgoing[this.outgoing_head] = { data: '', size: 0 }
    this.outgoing_head += 1
    this.outgoing_bytes -= size
    assert(this.outgoing_bytes >= 0, 'queued outgoing bytes never go negative')
    if (this.outgoing_head >= 64 && this.outgoing_head * 2 >= this.outgoing.length) {
      this.outgoing.splice(0, this.outgoing_head)
      this.outgoing_head = 0
    }
  }

  private outgoing_clear(): void {
    this.outgoing.length = 0
    this.outgoing_head = 0
    this.outgoing_bytes = 0
  }

  private fail_outgoing(code: number, reason: string): void {
    this.outgoing_open = false
    this.outgoing_clear()
    this.deps.close(code, reason)
    this.shut(code, reason)
  }

  close(code = 1000, reason = ''): void {
    if (code !== 1000 && (code < 3000 || code > 4999)) {
      throw new DOMException('A page closes with 1000, or 3000 to 4999.', 'InvalidAccessError')
    }
    if (this.readyState >= 2) return
    const was_open = this.readyState === 1
    this.readyState = 2
    this.outgoing_open = false
    this.outgoing_clear()
    this.inbox?.stop()
    this.deps.close(code, reason)
    queueMicrotask(() => this.shut(was_open ? code : 1006, was_open ? reason : ''))
  }

  opened(protocol: string | null): void {
    if (this.readyState !== 0) return
    this.readyState = 1
    this.protocol = protocol ?? ''
    this.tell('open', new Event('open'))
  }

  told(data: string | Uint8Array): void {
    if (this.inbox) return void this.inbox.receive(data)
    this.message(data)
  }

  private message(data: string | Uint8Array): void {
    if (this.readyState !== 1) return
    const whole = typeof data === 'string' ? data : (data.slice().buffer as ArrayBuffer)
    const blob = typeof whole !== 'string' && this.binaryType === 'blob'
    const shown = blob ? new Blob([whole]) : whole
    this.tell('message', new MessageEvent('message', { data: shown }))
  }

  shut(code: number, reason: string): void {
    this.outgoing_open = false
    this.outgoing_clear()
    if (this.inbox) return this.inbox.close(() => this.closed(code, reason))
    this.closed(code, reason)
  }

  private closed(code: number, reason: string): void {
    if (this.readyState === 3) return
    const clean = this.readyState !== 0 && code !== 1006
    this.readyState = 3
    if (!clean) this.tell('error', new Event('error'))
    this.tell('close', new CloseEvent('close', { code, reason, wasClean: clean }))
  }

  private tell(name: 'open' | 'message' | 'close' | 'error', event: Event): void {
    assert(event.type === name, 'an event is told by its own name')
    try {
      this[`on${name}`]?.call(this, event)
    } catch (error) {
      globalThis.reportError?.(error)
    }
    this.dispatchEvent(event)
  }
}
