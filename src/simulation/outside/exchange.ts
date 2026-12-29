import { assert } from '../../shared/assert'
import type { Clock, Job, Owner } from './clock'
import type { Host, Listener, Network, Place, Sent } from './network'

export const silence_ms = 60_000

function connection_error(code: string, message: string): Error {
  return Object.assign(new TypeError(message), { code })
}

const refused = (url: string) => Object.assign(
  connection_error('ConnectionRefused',
    'Unable to connect. Is the computer able to access the url?'),
  { path: url, errno: 0 },
)
export const cut = () =>
  connection_error('ECONNRESET', 'The socket connection was closed unexpectedly.')

export class Closed extends Error {
  override name = 'Closed'
}

export type CalledOff = { run: (() => void) | null }

export function heard_once(called_off: CalledOff) {
  return () => {
    const last = called_off.run
    called_off.run = null
    last?.()
  }
}

export function url_named(url: URL, host: string): string {
  const named = new URL(url)
  named.port = ''
  named.host = host
  return named.href
}

export type BodyWay = {
  readonly pieces: number; readonly gap_ms: number; readonly sized: boolean
  readonly stops: { readonly after_pieces: number; readonly cut_ms: number } | null
  readonly endless_bytes?: number
  readonly on_all_taken?: () => void
  readonly claims?: number
}
const wire_bytes_max = 256 * 1024

const closed_early = () => new DOMException('The connection was closed.', 'AbortError')

class SlowBody {
  readonly stream: ReadableStream<Uint8Array>
  readonly seen: ReadableStream<Uint8Array>
  broken = false
  private to: ReadableStreamDefaultController<Uint8Array> | null = null
  private looks_on!: ReadableStreamDefaultController<Uint8Array>
  private taken_bytes = 0
  private more: (() => void) | null = null

  constructor(
    private readonly clock: Clock, private readonly owner: Owner,
    private readonly body: Uint8Array, private readonly way: BodyWay,
    private readonly on_piece: () => void, private readonly on_broken: () => void,
  ) {
    assert(way.pieces > 0, 'a body comes in some pieces')
    this.stream = new ReadableStream<Uint8Array>({
      start: (controller) => void (this.to = controller), pull: () => this.more?.(),
      cancel: () => {
        this.to = null
        this.looks_on.error(closed_early())
      },
    })
    this.seen = new ReadableStream<Uint8Array>({
      start: (controller) => void (this.looks_on = controller), cancel: () => {},
    })
  }

  send(at = 0): void {
    const { to, body, clock, owner, way: { pieces, stops, gap_ms } } = this
    if (to === null) return
    this.on_piece()
    if (stops?.after_pieces === at) return void clock.after(stops.cut_ms, owner, () => this.cut())
    if ((to.desiredSize ?? 1) <= 0) {
      return void (this.more = () => {
        this.more = null
        clock.after(gap_ms, owner, () => this.send(at))
      })
    }
    const size = Math.max(1, Math.ceil(body.length / pieces))
    const { endless_bytes = 0 } = this.way
    if (endless_bytes > 0 && at >= pieces - 1) {
      if (this.taken_bytes > endless_bytes) {
        this.way.on_all_taken?.()
        return this.cut()
      }
      this.taken_bytes += size
      to.enqueue(body.subarray(-size))
      return void clock.after(gap_ms, owner, () => this.send(at + 1))
    }
    if (at * size < body.length) {
      to.enqueue(body.slice(at * size, (at + 1) * size))
      this.looks_on.enqueue(body.slice(at * size, (at + 1) * size))
    }
    if ((at + 1) * size >= body.length) {
      this.to = null
      this.looks_on.close()
      return to.close()
    }
    clock.after(gap_ms, owner, () => this.send(at + 1))
  }

  get coming(): boolean {
    return this.to !== null
  }

  cut(): void {
    if (this.to === null) return
    this.broken = true
    this.to.error(closed_early())
    this.looks_on.error(closed_early())
    this.to = null
    this.on_broken()
  }
}

function headers_of(request: Request, url: URL, body: Uint8Array | null): Headers {
  const headers = new Headers(request.headers)
  if (!headers.has('host')) headers.set('host', url.host)
  if (body !== null) headers.set('content-length', String(body.length))
  if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'gzip, deflate, br')
  return headers
}

export class Exchange {
  readonly url: string
  readonly since_ms: number
  readonly to: Place
  readonly answer: Promise<Response>
  private resolve!: (response: Response) => void
  private reject!: (error: unknown) => void
  private state: 'asking' | 'answered' | 'over' = 'asking'
  private answer_lost = false
  private readonly target: Host | null
  private readonly listener: Listener | null
  private readonly called_off: CalledOff = { run: null }
  private readonly stopped = new AbortController()
  private slow: SlowBody | null = null
  private made: 'making' | 'whole' | 'broken' = 'making'
  private readonly chunks: Uint8Array[] = []
  private room: (() => void) | null = null
  private reader: { read(): Promise<{ done: boolean; value?: Uint8Array }>
    cancel(): Promise<void> } | null = null
  private coming: ReadableStreamDefaultController<Uint8Array> | null = null
  private last_at = 0
  private silent: Job | null = null
  goes_on = false

  constructor(
    private readonly network: Network, readonly from: Place, readonly request: Request,
    private readonly body: Uint8Array | null, private readonly url_shown: string,
  ) {
    const url = new URL(request.url)
    this.url = request.url
    this.since_ms = network.clock.elapsed_ms()
    this.target = network.resolve(url.hostname, from.host)
    const listener = this.listener = network.listener(from.host, url)
    this.to = listener === null ? from : { host: listener.host, owner: listener.owner }
    this.answer = new Promise((resolve, reject) => Object.assign(this, { resolve, reject }))
  }

  begin(): void {
    const { network, request } = this
    network.askings.add(this)
    this.called_off.run = () => {
      const { state, coming } = this
      if (state === 'asking') this.state = 'over'
      this.stop()
      if (state === 'asking') this.reject(request.signal.reason)
      else coming?.error(request.signal.reason)
    }
    request.signal.addEventListener('abort', heard_once(this.called_off), { once: true })
    network.line_take(this)
  }

  goes(): void {
    if (this.state !== 'asking') return
    const { network, from, request, target, listener } = this
    const { clock, prng } = network
    if (target !== null && target !== from.host) {
      const down = from.host.reach === 'down' || target.reach === 'down'
      if (down) return this.fail(refused(request.url))
      if (!network.reaches(from.host, target)) {
        return void clock.after(silence_ms, from.owner, () => this.fail(cut()))
      }
    }
    if (listener === null || target === null) return this.fail(refused(request.url))

    const lost = target !== from.host &&
      prng.below(1000) < Math.max(from.host.lost_per_thousand, target.lost_per_thousand)
    if (lost && prng.chance(0.5)) {
      return void clock.after(prng.between(1, 5000), from.owner, () => this.fail(cut()))
    }
    this.answer_lost = lost || (network.loses_answer?.(from, request) ?? false)
    const arrives = (asked: Request) => () => {
      if (this.state !== 'over') this.arrives(asked, listener, target)
    }
    const lets_in = () => clock.first(listener.owner, arrives(this.asked_make(listener)))
    if (network.at_door?.(request, lets_in)) return
    const asked = this.asked_make(listener)
    clock.after(network.delay_between(from.host, target), listener.owner, arrives(asked))
  }

  fail(error: Error): void {
    const { network: { clock }, from, coming } = this
    if (coming !== null) {
      this.coming = null
      this.over()
      return void clock.after(0, from.owner, () => coming.error(error))
    }
    if (this.state !== 'asking') return
    this.state = 'over'
    this.over()
    clock.after(0, from.owner, () => this.reject(error))
  }

  stop(): void {
    const { network, from, listener, reader } = this
    this.over()
    this.coming = null
    this.room?.()
    if (listener === null || listener.owner.gone) return
    network.clock.after(network.delay_between(from.host, listener.host), listener.owner, () => {
      this.stopped.abort(new DOMException('The operation was aborted.', 'AbortError'))
      this.cut()
    })
    if (reader === null || this.made !== 'making') return
    network.clock.after(0, listener.owner, () => void reader.cancel().catch(() => {}))
  }

  cut(): void {
    this.slow?.cut()
  }

  private said(): void {
    const { network: { clock }, listener } = this
    clock.cancel(this.silent)
    const silent_ms = listener?.options.silent_ms?.() ?? 0
    this.silent = silent_ms === 0 || this.made !== 'making' || this.state === 'over' ? null
      : clock.after(silent_ms, listener!.owner, () => {
        if (!this.slow?.coming) this.network.on_silent?.(this)
        this.close(listener!)
      })
  }

  private close(listener: Listener): void {
    const { slow, reader } = this
    this.made = 'broken'
    this.stopped.abort(new DOMException('The connection was closed.', 'AbortError'))
    slow?.cut()
    void reader?.cancel().catch(() => {})
    this.later(listener, () => this.fail(cut()))
  }

  private over(): void {
    this.network.asking_over(this)
    this.network.clock.cancel(this.silent)
    this.called_off.run = null
  }

  private asked_make({ owner }: Listener): Request {
    const { network, request, body } = this
    const url = new URL(request.url)
    const headers = headers_of(request, url, body)
    const way = network.body_ways.get(request)
    if (way !== undefined && body !== null) {
      this.slow = new SlowBody(network.clock, owner, body, way, () => this.said(), () => {
        this.stopped.abort(new DOMException('The connection was closed.', 'AbortError'))
        this.fail(cut())
      })
    }
    if (way?.sized === false) headers.delete('content-length')
    if (way?.claims !== undefined) headers.set('content-length', String(way.claims))
    return new Request(url_named(url, headers.get('host')!), {
      method: request.method, headers, signal: this.stopped.signal,
      ...(body !== null && { body: this.slow?.stream ?? body as Uint8Array<ArrayBuffer> }),
    })
  }

  private arrives(asked: Request, listener: Listener, target: Host): void {
    const { network, from, request, body, slow } = this
    this.said()
    slow?.send()
    const address = network.address_seen(from.host, target)
    listener.asked.set(asked, { address, upgraded: null, live: null })
    const about: Sent = {
      to: listener.owner, method: asked.method, url: asked.url, status: null, headers: null,
    }
    network.on_request?.(from, slow === null ? asked : new Request(asked.url, {
      method: asked.method, headers: asked.headers, body: slow.seen,
    }), about)
    const limit = listener.options.maxRequestBodySize ?? Infinity
    const claims = network.body_ways.get(request)?.claims ?? 0
    const answered = body !== null && Math.max(body.length, claims) > limit
      ? Promise.resolve(new Response(null, { status: 413 }))
      : (async () => listener.options.fetch(asked, listener.server))()
    void answered.catch((error: unknown) => {
      if (error instanceof Closed) return null
      about.failed = error
      return new Response(null, { status: 500, headers: { connection: 'close' } })
    }).then((answer) => {
      if (listener.owner.gone || slow?.broken || this.made === 'broken') return
      if (answer === null) return this.close(listener)
      assert(answer instanceof Response, 'a plain request is answered')
      about.status = answer.status
      about.headers = answer.headers
      network.on_sent?.(from, about, '')
      this.carry_back(answer, about, listener)
    }, () => this.fail(cut()))
  }

  private carry_back(answer: Response, about: Sent, listener: Listener): void {
    if (answer.body === null) this.made = 'whole'
    else {
      this.reader = answer.body.getReader()
      void this.read(about, listener)
    }
    this.later(listener, () => this.answer_there(answer, listener))
  }

  private later({ host }: Listener, run: () => void): void {
    const { network, from } = this
    const now_ms = network.clock.elapsed_ms()
    this.last_at = Math.max(this.last_at, now_ms + network.delay_between(from.host, host))
    network.clock.after(this.last_at - now_ms, from.owner, run)
  }

  private async read(about: Sent, listener: Listener): Promise<void> {
    const { network, from, reader } = this
    const bring = () => {
      if (this.coming !== null) this.later(listener, () => this.hand_over(listener))
    }
    try {
      for (;;) {
        const { done, value } = await reader!.read()
        if (done || listener.owner.gone) break
        this.said()
        const chunk = new Uint8Array(value!)
        network.on_sent?.(from, about, chunk)
        this.chunks.push(chunk)
        bring()
        if (this.bytes_held > wire_bytes_max && this.coming !== null) {
          await new Promise<void>((done) => void (this.room = done))
        }
      }
      if (this.made === 'making') this.made = listener.owner.gone ? 'broken' : 'whole'
    } catch {
      this.made = 'broken'
    }
    network.clock.cancel(this.silent)
    bring()
  }

  get bytes_held(): number {
    return this.chunks.reduce((sum, { length }) => sum + length, 0)
  }

  private answer_there(answer: Response, listener: Listener): void {
    if (this.state !== 'asking' || this.answer_lost) {
      if (this.state === 'asking') this.fail(cut())
      return this.stop()
    }
    this.state = 'answered'
    const { status, statusText, headers } = answer
    this.goes_on = headers.get('content-type')?.startsWith('text/event-stream') ?? false
    const arrived = (body: BodyInit | null) => {
      const response = new Response(body, { status, statusText, headers })
      Object.defineProperty(response, 'url', { value: this.url_shown })
      this.resolve(response)
    }
    const empty = status === 204 || status === 304 || status === 205
    const in_parts = this.bytes_held > this.network.pieces.size(this.bytes_held)
    if (this.made === 'whole' && !in_parts || empty) {
      this.over()
      return arrived(empty || answer.body === null ? null : Buffer.concat(this.chunks))
    }
    arrived(new ReadableStream<Uint8Array>({
      start: (controller) => void (this.coming = controller), cancel: () => this.stop(),
    }))
    this.hand_over(listener)
  }

  private hand_over(listener: Listener): void {
    const { host } = listener
    const { network, from, chunks, coming } = this
    if (coming === null || !network.reaches(from.host, host)) return
    const all = Buffer.concat(chunks.splice(0))
    const size = network.pieces.size(all.length)
    if (size > 0) coming.enqueue(new Uint8Array(all.subarray(0, size)))
    if (size < all.length) {
      chunks.push(all.subarray(size))
      return this.later(listener, () => this.hand_over(listener))
    }
    this.room?.()
    this.room = null
    if (this.made === 'making') return
    this.over()
    this.coming = null
    if (this.made === 'whole') coming.close()
    else coming.error(cut())
  }
}
