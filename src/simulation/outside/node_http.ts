// Node's web server (`node:http`) over the simulated network. A program hears of a request as Node
// tells it: a stream to read, a stream to answer with, and the connection both came on. What asks
// to become a live connection comes as `upgrade`, and is refused by writing to the connection.
// Each connection carries one request.

import { EventEmitter } from 'node:events'
import http from 'node:http'
import { Duplex, Readable, Writable } from 'node:stream'
import { assert } from '../../shared/assert'
import type { Job } from './clock'
import { Closed, heard_once, type CalledOff } from './exchange'
import type { ServerSocket, SimulatedServer } from './network'
import type { Program } from './program'

type Told = (...args: unknown[]) => void
type Given = Record<string, unknown>
type Answer = Response | undefined

const told_of = (given: readonly unknown[]) =>
  given.filter((one): one is Told => typeof one === 'function').at(-1)
const node_error = (code: string, message: string, more: object = {}) =>
  Object.assign(new Error(message), { code, ...more })
// What Node refuses in the value of a header.
const header_wrong = /[^\t\x20-\x7e\x80-\xff]/

// The connection a request came on.
export class Connection extends Duplex {
  readonly encrypted = false
  // Opens the live connection it asked to become, where it asked.
  live: ((data: unknown) => ServerSocket) | null = null
  private quiet: Job | null = null
  private quiet_ms = 0
  private readonly written: Buffer[] = []

  constructor(private readonly program: Program, readonly remoteAddress: string | undefined) {
    super()
    this.once('finish', () => this.answered(Buffer.concat(this.written)))
  }

  // What was written on it by hand, once that is all.
  answered: (bytes: Buffer) => void = () => {}

  override _read(): void {}

  override _write(chunk: Buffer, _encoding: string, done: () => void): void {
    this.written.push(Buffer.from(chunk))
    this.quiet_from_now()
    done()
  }

  override _destroy(error: Error | null, done: (error: Error | null) => void): void {
    this.program.computer.clock.cancel(this.quiet)
    this.quiet = null
    done(error)
  }

  setTimeout(ms: number, told?: Told): this {
    if (told !== undefined) this.once('timeout', told)
    this.quiet_ms = ms
    this.quiet_from_now()
    return this
  }

  private quiet_from_now(): void {
    const { clock } = this.program.computer
    clock.cancel(this.quiet)
    this.quiet = this.quiet_ms === 0 || this.destroyed ? null
      : clock.after(this.quiet_ms, this.program, () => this.emit('timeout'))
  }

  setNoDelay() { return this }
  setKeepAlive() { return this }
  ref() { return this }
  unref() { return this }
}

// A request as Node gives it.
class Incoming extends Readable {
  readonly httpVersion = '1.1'
  readonly method: string
  readonly url: string
  readonly headers: Record<string, string | undefined>
  readonly rawHeaders: string[]
  complete = false
  aborted = false

  constructor(request: Request, readonly socket: Connection) {
    super()
    const { pathname, search } = new URL(request.url)
    this.method = request.method
    this.url = pathname + search
    this.headers = Object.fromEntries(request.headers)
    this.rawHeaders = [...request.headers].flat()
    if (request.body === null) this.whole()
    else void this.come(request.body)
  }

  // Whoever has not read what came is sent no more: the connection waits.
  private wanted: (() => void) | null = null
  override _read(): void {
    this.wanted?.()
    this.wanted = null
  }

  private whole(): void {
    this.complete = true
    this.push(null)
  }

  private async come(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return this.whole()
        if (!this.push(Buffer.from(value))) {
          await new Promise<void>((read) => void (this.wanted = read))
        }
      }
    } catch {
      this.lost()
    }
  }

  // Its connection ended before all of it had come. An error is told only to who listens.
  lost(): void {
    if (this.complete || this.destroyed) return
    this.aborted = true
    this.emit('aborted')
    const heard = this.listenerCount('error') > 0
    this.destroy(heard ? node_error('ECONNRESET', 'aborted') : undefined)
  }
}

// The answer to a request, sent with its first bytes.
class Outgoing extends Writable {
  statusCode = 200
  statusMessage: string | undefined
  headersSent = false
  private readonly headers = new Headers()
  private body: ReadableStreamDefaultController<Uint8Array> | null = null
  private begun = false

  constructor(
    readonly req: Incoming, readonly socket: Connection,
    private readonly answer: (answer: Response) => void,
  ) {
    super()
    socket.once('close', () => this.destroy())
  }

  setHeader(name: string, value: string | number | readonly string[]): this {
    if (this.headersSent) {
      throw node_error('ERR_HTTP_HEADERS_SENT', 'Cannot set headers after they are sent')
    }
    this.headers.delete(name)
    this.header_add(name, value)
    return this
  }

  private header_add(name: string, value: string | number | readonly string[]): void {
    for (const one of Array.isArray(value) ? value as string[] : [String(value)]) {
      if (header_wrong.test(one)) {
        const message = `Invalid character in header content ["${name}"]`
        throw Object.assign(new TypeError(message), { code: 'ERR_INVALID_CHAR' })
      }
      this.headers.append(name, one)
    }
  }

  getHeader(name: string): string | undefined {
    return this.headers.get(name) ?? undefined
  }

  removeHeader(name: string): void {
    this.headers.delete(name)
  }

  writeHead(status: number, ...given: unknown[]): this {
    if (this.headersSent) {
      throw node_error('ERR_HTTP_HEADERS_SENT', 'Cannot write headers after they are sent')
    }
    this.statusCode = status
    if (typeof given[0] === 'string') this.statusMessage = given[0]
    const named = given.at(-1)
    if (typeof named === 'object' && named !== null) {
      for (const [name, value] of Object.entries(named)) {
        this.headers.delete(name)
        this.header_add(name, value as string)
      }
    }
    this.headersSent = true
    return this
  }

  // Node keeps the headers until the first bytes after them.
  flushHeaders(): void {
    this.begin(true)
  }

  private begin(more: boolean): void {
    if (this.begun) return
    this.begun = true
    this.headersSent = true
    const { statusCode: status, headers } = this
    const empty = status === 204 || status === 304 || this.req.method === 'HEAD'
    const body = !more || empty ? null : new ReadableStream<Uint8Array>({
      start: (controller) => void (this.body = controller), pull: () => this.taken(),
      cancel: () => {
        this.body = null
        this.taken()
      },
    })
    const statusText = this.statusMessage ?? http.STATUS_CODES[status] ?? 'unknown'
    this.answer(new Response(body, { status, statusText, headers }))
  }

  override _write(chunk: Buffer, _encoding: string, done: () => void): void {
    this.begin(true)
    this.waits = done
    if (this.body === null) return this.taken()
    this.body.enqueue(new Uint8Array(chunk))
    if ((this.body.desiredSize ?? 1) > 0) this.taken()
  }

  // Told once there is room for more.
  private waits: (() => void) | null = null
  private taken(): void {
    const { waits } = this
    this.waits = null
    waits?.()
  }

  override _final(done: () => void): void {
    this.begin(false)
    this.body?.close()
    this.body = null
    done()
  }

  // Ended as it should be, or broken off: then its connection is as well.
  override _destroy(error: Error | null, done: (error: Error | null) => void): void {
    this.body?.error(new Closed())
    this.body = null
    if (!this.socket.destroyed) this.socket.destroy()
    done(error)
  }
}

// What was written by hand on a connection, read as an answer.
function answer_read(bytes: Buffer): Response {
  const end = bytes.indexOf('\r\n\r\n')
  assert(end > 0, 'an answer has a head')
  const [first, ...lines] = bytes.subarray(0, end).toString('latin1').split('\r\n')
  const [, status, statusText] = /^HTTP\/1\.1 (\d{3}) ?(.*)$/.exec(first!) ?? []
  assert(status !== undefined, 'an answer begins with its status')
  const headers = new Headers()
  for (const line of lines) {
    const at = line.indexOf(':')
    headers.append(line.slice(0, at), line.slice(at + 1).trim())
  }
  const body = bytes.subarray(end + 4)
  const empty = body.length === 0 || status === '204' || status === '304'
  return new Response(empty ? null : new Uint8Array(body), {
    status: Number(status), statusText, headers,
  })
}

export class HttpServer extends EventEmitter {
  // How long a connection may say nothing. Zero is for ever.
  timeout = 0
  listening = false
  private server: SimulatedServer | null = null
  private readonly connections = new Set<Connection>()

  constructor(private readonly program: Program, heard?: Told) {
    super()
    if (heard !== undefined) this.on('request', heard)
  }

  listen(...given: unknown[]): this {
    const { program } = this
    program.check()
    const { clock, network } = program.computer
    const told = told_of(given)
    const named = typeof given[0] === 'object' && given[0] !== null ? given[0] as Given : {}
    const port = Number(named.port ?? given[0] ?? 0)
    const hostname = String(named.host ?? (typeof given[1] === 'string' ? given[1] : '0.0.0.0'))
    if (port !== 0 && network.port_taken(program.computer.host, port)) {
      const at = { syscall: 'listen', errno: -48, address: hostname, port }
      const message = `listen EADDRINUSE: address already in use ${hostname}:${port}`
      clock.after(0, program, () => this.emit('error', node_error('EADDRINUSE', message, at)))
      return this
    }
    this.server = network.serve(program.place, {
      port, hostname, silent_ms: () => this.timeout, own_pings: true,
      fetch: (request) => this.heard(request),
      websocket: {
        open: () => {},
        message: ({ data }, message) => (data as LiveSocket).heard(message),
        close: ({ data }, code, reason) => (data as LiveSocket).ended(code, reason),
      },
    })
    clock.after(0, program, () => {
      this.listening = true
      if (told !== undefined) this.once('listening', told)
      this.emit('listening')
    })
    return this
  }

  // One request, told of by Node's events.
  private heard(request: Request): Promise<Answer> {
    const { program, server } = this
    if (server === null) return Promise.reject(new Closed())
    const connection = new Connection(program, server.requestIP(request)?.address)
    this.connections.add(connection)
    const called_off: CalledOff = { run: () => connection.destroy() }
    request.signal.addEventListener('abort', heard_once(called_off), { once: true })
    return new Promise((resolve, reject) => {
      connection.once('close', () => {
        called_off.run = null
        this.connections.delete(connection)
        incoming.lost()
        reject(new Closed())
        this.close_maybe()
      })
      const incoming = new Incoming(request, connection)
      const live = server.live(request)
      const upgrades = request.headers.get('upgrade') !== null && this.listenerCount('upgrade') > 0
      program.enter(() => {
        this.emit('connection', connection)
        if (!upgrades) {
          return void this.emit('request', incoming, new Outgoing(incoming, connection, resolve))
        }
        connection.live = live === null ? null : (data) => {
          const end = live(data)
          resolve(undefined)
          return end
        }
        connection.answered = (bytes) => {
          if (bytes.length > 0) resolve(answer_read(bytes))
        }
        this.emit('upgrade', incoming, connection, Buffer.alloc(0))
      })
    })
  }

  address() {
    return this.server === null ? null
      : { port: this.server.port, address: this.server.hostname, family: 'IPv4' }
  }

  // Takes no more, and has closed once the last connection has.
  close(told?: Told): this {
    this.program.check()
    const { clock } = this.program.computer
    if (this.server === null) {
      const error = node_error('ERR_SERVER_NOT_RUNNING', 'Server is not running.')
      if (told !== undefined) clock.after(0, this.program, () => told(error))
      return this
    }
    if (told !== undefined) this.once('close', () => told())
    void this.server.stop()
    this.server = null
    this.listening = false
    this.close_maybe()
    return this
  }

  private close_maybe(): void {
    const { computer } = this.program
    if (this.server !== null || this.connections.size > 0 || this.program.gone) return
    computer.clock.after(0, this.program, () => this.emit('close'))
  }

  closeAllConnections(): void {
    for (const connection of [...this.connections]) {
      if (connection.live === null) connection.destroy()
    }
  }

  closeIdleConnections() {}
  ref() { return this }
  unref() { return this }
}

export function http_module(program: Program) {
  const refuse = (name: string) => () => {
    throw program.not_simulated(`http.${name}`)
  }
  const module = {
    createServer: (...given: unknown[]) => new HttpServer(program, told_of(given)),
    STATUS_CODES: http.STATUS_CODES,
    METHODS: http.METHODS,
    Agent: http.Agent, IncomingMessage: http.IncomingMessage, ServerResponse: http.ServerResponse,
    request: refuse('request'),
    get: refuse('get'),
  }
  return { ...module, default: module }
}

// The live connections of the ws package, as a server has them.

const key_pattern = /^[+/0-9A-Za-z]{22}==$/
const message_bytes_most = 100 * 1024 * 1024
const reason_bytes_max = 123
// What ws leaves a peer to answer a goodbye.
const goodbye_ms_max = 30_000

function code_valid(code: number): boolean {
  if (code >= 3000 && code <= 4999) return true
  return code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)
}

class LiveSocket extends EventEmitter {
  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSING = 2
  readonly CLOSED = 3
  readyState = 1
  private readonly end: ServerSocket

  constructor(private readonly connection: Connection, private readonly bytes_max: number) {
    super()
    this.end = connection.live!(this)
    connection.once('close', () => this.terminate())
  }

  get bufferedAmount(): number {
    return this.end.getBufferedAmount()
  }

  // After it began to close, what is sent is dropped without a word.
  send(message: string | Uint8Array): void {
    if (this.readyState === 1) this.end.send(message)
  }

  ping(): void {
    if (this.readyState !== 1) return
    this.end.ping(() => {
      if (this.readyState < 3) this.emit('pong', Buffer.alloc(0))
    })
  }

  close(code?: number, reason = ''): void {
    if (this.readyState >= 2) return
    if (code !== undefined && !code_valid(code)) {
      throw new TypeError('First argument must be a valid error code number')
    }
    if (Buffer.byteLength(reason) > reason_bytes_max) {
      throw new RangeError('The message must not be greater than 123 bytes')
    }
    this.readyState = 2
    this.end.goodbye(code ?? 1005, reason, goodbye_ms_max)
  }

  terminate(): void {
    if (this.readyState === 3) return
    this.readyState = 2
    this.end.cut()
  }

  // Told also of what the other end sent before it heard that this one closes.
  heard(message: string | Buffer): void {
    const bytes = Buffer.from(message as string)
    if (bytes.length <= this.bytes_max) {
      return void this.emit('message', bytes, typeof message !== 'string')
    }
    this.close(1009)
    this.emit('error', Object.assign(new RangeError('Max payload size exceeded'), {
      code: 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH',
    }))
  }

  ended(code: number, reason: string): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.connection.destroy()
    this.emit('close', code, Buffer.from(reason))
  }
}

type LiveOptions = { noServer?: boolean; maxPayload?: number }

class LiveServer extends EventEmitter {
  constructor(private readonly options: LiveOptions) {
    super()
    assert(options.noServer === true, 'not simulated: a server of the ws package itself')
  }

  handleUpgrade(
    incoming: Incoming, connection: Connection, _first: Buffer,
    told: (live: LiveSocket, incoming: Incoming) => void,
  ): void {
    const { method, headers } = incoming
    const known = key_pattern.test(headers['sec-websocket-key'] ?? '') &&
      ['8', '13'].includes(headers['sec-websocket-version'] ?? '')
    if (method !== 'GET' || !known) {
      const status = method === 'GET' ? 400 : 405
      connection.once('finish', () => connection.destroy())
      return void connection.end(
        `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\n\r\n`)
    }
    if (connection.destroyed || connection.writableEnded || connection.live === null) {
      return void connection.destroy()
    }
    connection.setTimeout(0)
    told(new LiveSocket(connection, this.options.maxPayload ?? message_bytes_most), incoming)
  }

  close(told?: Told): void {
    told?.()
  }
}

export function live_library() {
  return { WebSocketServer: LiveServer, WebSocket: LiveSocket }
}
