import http from 'node:http'
import https from 'node:https'
import type { AddressInfo, Socket } from 'node:net'
import { type Duplex, Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import { assert } from '../shared/assert'
import type { ServeOptions, Server, ServerSocket } from './serve'

type Upgrade<T> = { phase: 'offered' } | { phase: 'taken'; data: T }
type Heartbeat = {
  readonly socket: WebSocket
  phase: 'heard' | 'pinged' | 'terminating' | 'closed'
}

const header_bytes_max = 64 * 1024
const connection_idle_ms = 10_000
const socket_heard_ms = 60_000
const socket_backlog_bytes_max = 16 * 1024 * 1024
const early_bytes_max = 64 * 1024
const refusal_bytes_max = 64 * 1024

export async function serve_node<T>(
  options: ServeOptions<T>,
  idle_ms = connection_idle_ms,
): Promise<Server<T>> {
  const server = new NodeServer(options, idle_ms)
  await server.listen()
  return server
}

class NodeServer<T> implements Server<T> {
  readonly hostname: string
  private readonly secure: boolean
  private readonly addresses = new WeakMap<Request, string>()
  private readonly upgrades = new WeakMap<Request, Upgrade<T>>()
  private readonly over = new WeakSet<http.IncomingMessage>()
  private readonly connections = new Set<Socket>()
  private readonly live = new Set<Heartbeat>()
  private readonly sockets: WebSocketServer
  private readonly listener: http.Server
  private bound_port = 0
  private heartbeat: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly options: ServeOptions<T>,
    private readonly idle_ms: number,
  ) {
    this.secure = options.tls !== undefined
    this.hostname = options.hostname ?? '0.0.0.0'
    this.sockets = new WebSocketServer({
      noServer: true,
      maxPayload: options.websocket.max_message_bytes,
      perMessageDeflate: {
        threshold: 0,
        serverNoContextTakeover: true,
        clientNoContextTakeover: true,
      },
    })
    const limits = { maxHeaderSize: header_bytes_max, requestTimeout: 0 }
    const tls = options.tls && { handshakeTimeout: idle_ms, ...options.tls }
    this.listener = tls ? https.createServer({ ...limits, ...tls }) : http.createServer(limits)
    this.listener.on('connection', (connection: Socket) => {
      this.connections.add(connection)
      connection.once('close', () => this.connections.delete(connection))
    })
    this.listener.timeout = idle_ms
    this.listener.on('request', (incoming, outgoing) => {
      this.handle(incoming, outgoing).catch(() => {
        if (outgoing.headersSent) outgoing.destroy()
        else outgoing.writeHead(this.over.has(incoming) ? 413 : 500, { connection: 'close' }).end()
      })
    })
    this.listener.on('upgrade', (incoming, socket: Duplex, head) => {
      this.upgrade_handle(incoming, socket, head)
    })
  }

  get port(): number {
    return this.bound_port
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.listener.once('error', reject)
      this.listener.listen(this.options.port, this.hostname, () => {
        this.listener.off('error', reject)
        this.bound_port = (this.listener.address() as AddressInfo).port
        this.heartbeat = setInterval(() => this.sockets_ping(), socket_heard_ms)
        this.heartbeat.unref()
        resolve()
      })
    })
  }

  upgrade(request: Request, { data }: { data: T }): boolean {
    const upgrade = this.upgrades.get(request)

    if (upgrade?.phase !== 'offered') return false

    this.upgrades.set(request, { phase: 'taken', data })
    return true
  }

  requestIP(request: Request): { address: string } | null {
    const address = this.addresses.get(request)
    return address === undefined ? null : { address }
  }

  stop(close_active = false): Promise<void> {
    if (this.heartbeat !== null) clearInterval(this.heartbeat)
    this.heartbeat = null
    return new Promise((resolve) => {
      this.listener.close(() => resolve())
      if (!close_active) return

      for (const beat of this.live) this.terminate(beat)
      for (const connection of this.connections) connection.destroy()
    })
  }

  private request_make(incoming: http.IncomingMessage, body: boolean, signal?: AbortSignal) {
    const headers = new Headers()

    for (let at = 0; at + 1 < incoming.rawHeaders.length; at += 2) {
      headers.append(incoming.rawHeaders[at]!, incoming.rawHeaders[at + 1]!)
    }

    const host = incoming.headers.host ?? `${this.hostname}:${this.port}`
    const target = incoming.url ?? '/'
    const absolute = /^https?:\/\//i.test(target) ? URL.parse(target) : null
    const route = absolute === null ? target : `${absolute.pathname}${absolute.search}`
    const url = `${this.secure ? 'https' : 'http'}://${host}${route}`
    const init: RequestInit = { method: incoming.method, headers, signal }
    if (body) {
      const sent = body_stream(incoming, this.options.max_body_bytes, () => this.over.add(incoming))
      Object.assign(init, { body: sent, duplex: 'half' })
    }
    const request = new Request(url, init)
    this.addresses.set(request, address_plain(incoming.socket.remoteAddress))
    return request
  }

  private async handle(incoming: http.IncomingMessage, outgoing: http.ServerResponse) {
    const length = Number(incoming.headers['content-length'] ?? 0)

    if (length > this.options.max_body_bytes) {
      outgoing.writeHead(413, { connection: 'close' }).end()
      return
    }

    const gone = new AbortController()
    outgoing.on('close', () => {
      if (!outgoing.writableFinished) gone.abort()
    })
    const body = incoming.method !== 'GET' && incoming.method !== 'HEAD'
    let request: Request

    try {
      request = this.request_make(incoming, body, gone.signal)
    } catch {
      outgoing.writeHead(400).end()
      return
    }

    const socket = incoming.socket
    const clear_idle = () => {
      if (!socket.destroyed) socket.setTimeout(0)
    }
    if (!body || incoming.complete) clear_idle()
    else incoming.once('end', clear_idle)
    try {
      const answered = await this.options.fetch(request, this)
      const response = answered ?? new Response(null, { status: 400 })

      if (this.over.has(incoming)) {
        await response.body?.cancel()
        outgoing.writeHead(413, { connection: 'close' }).end()
        return
      }

      if (!socket.destroyed) socket.setTimeout(this.idle_ms)
      await response_send(response, outgoing, incoming.method === 'HEAD')
    } finally {
      incoming.off('end', clear_idle)
      if (!socket.destroyed) socket.setTimeout(this.idle_ms)
    }
  }

  private upgrade_handle(incoming: http.IncomingMessage, stream: Duplex, head: Buffer) {
    stream.on('error', () => stream.destroy())

    const bodied =
      incoming.headers['transfer-encoding'] !== undefined ||
      Number(incoming.headers['content-length'] ?? 0) !== 0
    if (bodied || stream !== incoming.socket) {
      stream.destroy()
      incoming.socket.destroy()
      return
    }

    const socket = stream as Socket
    socket.setTimeout(this.idle_ms, () => socket.destroy())
    const gone = new AbortController()
    const abort = () => gone.abort()
    if (socket.destroyed) gone.abort()
    else socket.once('close', abort)
    let request: Request

    try {
      request = this.request_make(incoming, false, gone.signal)
    } catch {
      socket.off('close', abort)
      void refusal_send(socket, undefined)
      return
    }

    if (incoming.headers.upgrade?.toLowerCase() !== 'websocket') {
      socket.off('close', abort)
      void refusal_send(socket, undefined)
      return
    }

    this.upgrades.set(request, { phase: 'offered' })
    const early = early_read(socket)
    socket.setTimeout(0)
    Promise.resolve()
      .then(() => this.options.fetch(request, this))
      .then(async (response) => {
        const upgrade = this.upgrades.get(request)
        this.upgrades.delete(request)
        socket.off('close', abort)
        const sent = early()
        if (socket.destroyed) return void (await response?.body?.cancel())
        if (upgrade?.phase !== 'taken') {
          socket.setTimeout(this.idle_ms, () => socket.destroy())
          return refusal_send(socket, response)
        }
        const { data } = upgrade
        const first = Buffer.concat([head, sent])
        this.sockets.handleUpgrade(incoming, socket, first, (open) => this.socket_open(open, data))
        socket.resume()
      })
      .catch(() => {
        this.upgrades.delete(request)
        socket.destroy()
      })
      .finally(() => socket.off('close', abort))
  }

  private socket_open(socket: WebSocket, data: T) {
    const { websocket } = this.options
    const beat: Heartbeat = { socket, phase: 'heard' }
    this.live.add(beat)
    const wrapped = socket_wrap(socket, data)
    socket.on('message', (message: RawData, binary: boolean) => {
      if (beat.phase === 'terminating' || beat.phase === 'closed') return
      beat.phase = 'heard'
      const bytes = Buffer.isBuffer(message)
        ? message
        : Array.isArray(message) ? Buffer.concat(message) : Buffer.from(message)
      websocket.message(wrapped, binary ? bytes : bytes.toString('utf8'))
    })
    socket.on('pong', () => {
      if (beat.phase === 'pinged') beat.phase = 'heard'
    })
    socket.on('close', () => {
      if (!this.live.delete(beat)) return
      beat.phase = 'closed'
      websocket.close(wrapped)
    })
    socket.on('error', () => this.terminate(beat))
    websocket.open(wrapped)
  }

  private terminate(beat: Heartbeat) {
    if (beat.phase === 'terminating' || beat.phase === 'closed') return
    beat.phase = 'terminating'
    beat.socket.terminate()
  }

  private sockets_ping() {
    for (const beat of this.live) {
      if (beat.phase === 'pinged') this.terminate(beat)
      if (beat.phase !== 'heard') continue
      beat.phase = 'pinged'
      beat.socket.ping()
    }
  }
}

function socket_wrap<T>(socket: WebSocket, data: T): ServerSocket<T> {
  return {
    data,
    get readyState() {
      return socket.readyState
    },
    send(message, compress = false) {
      if (socket.readyState !== socket.OPEN) return 0

      if (socket.bufferedAmount > socket_backlog_bytes_max) {
        socket.terminate()
        return 0
      }

      socket.send(message, { compress })
      return Buffer.byteLength(message)
    },
    getBufferedAmount() {
      return socket.bufferedAmount
    },
    close(code, reason) {
      if (socket.readyState >= socket.CLOSING) return

      socket.close(code, reason)
    },
  }
}

function body_stream(
  incoming: http.IncomingMessage,
  bytes_max: number,
  on_over: () => void,
): ReadableStream {
  let seen = 0
  const bound = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.byteLength
      if (seen <= bytes_max) return controller.enqueue(chunk)

      on_over()
      controller.error(new Error('The body is larger than allowed.'))
    },
  })
  return (Readable.toWeb(incoming) as unknown as ReadableStream<Uint8Array>).pipeThrough(bound)
}

async function response_send(response: Response, outgoing: http.ServerResponse, head: boolean) {
  const cookies = response.headers.getSetCookie()
  const headers: Record<string, string | string[]> = {}

  for (const [name, value] of response.headers) {
    if (name !== 'set-cookie') headers[name] = value
  }

  if (cookies.length > 0) headers['set-cookie'] = cookies

  outgoing.writeHead(response.status, response.statusText || undefined, headers)

  if (response.body === null || head) {
    outgoing.end()
    return
  }

  await pipeline(Readable.fromWeb(response.body as never), outgoing).catch(() => undefined)
}

function early_read(socket: Socket): () => Buffer {
  const chunks: Buffer[] = []
  let bytes = 0
  const left = () => void socket.destroy()
  const take = (chunk: Buffer) => {
    chunks.push(chunk)
    if ((bytes += chunk.byteLength) > early_bytes_max) left()
  }
  socket.on('data', take)
  socket.once('end', left)
  return () => {
    socket.pause()
    socket.off('data', take)
    socket.off('end', left)
    assert(socket.destroyed || bytes <= early_bytes_max, 'what came early is bounded')
    return Buffer.concat(chunks, bytes)
  }
}

async function refusal_send(socket: Socket, response: Response | undefined) {
  const status = response?.status ?? 400
  assert(status !== 101, 'a refused upgrade is not switched')
  const body = response === undefined ? Buffer.alloc(0) : await body_bounded(response)
  const lines = [`HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? ''}`]
  response?.headers.forEach((value, name) => {
    if (name !== 'content-length' && name !== 'connection') lines.push(`${name}: ${value}`)
  })
  lines.push(`content-length: ${body.byteLength}`, 'connection: close', '', '')
  socket.end(Buffer.concat([Buffer.from(lines.join('\r\n')), body]), () => socket.destroy())
}

async function body_bounded(response: Response): Promise<Buffer> {
  if (response.body === null) return Buffer.alloc(0)

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let seen = 0

  for (;;) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(chunks)

    seen += value.byteLength
    if (seen > refusal_bytes_max) {
      await reader.cancel()
      return Buffer.alloc(0)
    }
    chunks.push(value)
  }
}

function address_plain(address: string | undefined): string {
  if (address === undefined) return ''

  return address.startsWith('::ffff:') && address.includes('.') ? address.slice(7) : address
}
