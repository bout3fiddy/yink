import { assert } from '../shared/assert'
import { serve_node } from './serve_node'

export type ServerSocket<T> = {
  readonly data: T
  readonly readyState: number
  send(message: string | Uint8Array, compress?: boolean): number
  getBufferedAmount(): number
  close(code?: number, reason?: string): void
}

export type Server<T> = {
  readonly port: number
  readonly hostname: string | undefined
  upgrade(request: Request, options: { data: T }): boolean
  requestIP(request: Request): { address: string } | null
  stop(close_active?: boolean): Promise<void>
}

export type ServeOptions<T> = {
  port: number
  hostname?: string
  tls?: { cert: string; key: string }
  max_body_bytes: number
  fetch(request: Request, server: Server<T>): Response | undefined | Promise<Response | undefined>
  websocket: {
    max_message_bytes: number
    open(socket: ServerSocket<T>): void
    message(socket: ServerSocket<T>, message: string | Buffer): void
    close(socket: ServerSocket<T>): void
  }
}

type BunServe = <T>(options: object) => Server<T>
const bun = (globalThis as { Bun?: { serve: BunServe } }).Bun

export async function serve<T>(options: ServeOptions<T>): Promise<Server<T>> {
  assert(Number.isInteger(options.port) && options.port >= 0, 'a port, or 0 for any')
  assert(options.max_body_bytes > 0, 'a body has a bound')
  const server = bun === undefined ? await serve_node(options) : serve_bun(options, bun.serve)
  assert(options.port === 0 || server.port === options.port, 'the server listens where asked')
  return server
}

function serve_bun<T>(options: ServeOptions<T>, bun_serve: BunServe): Server<T> {
  const { websocket } = options
  const fetch = (request: Request, server: Server<T>) => {
    const upgrade = request.headers.get('upgrade')
    const connection = request.headers.get('connection')?.toLowerCase() ?? ''
    const upgrading = connection.split(',').some((token) => token.trim() === 'upgrade')
    if (upgrading && upgrade !== null && upgrade.toLowerCase() !== 'websocket') {
      return new Response(null, { status: 400 })
    }
    if (!request.url.startsWith('/') || URL.parse(request.url) !== null) {
      return options.fetch(request, server)
    }
    const host = request.headers.get('host') ??
      `${server.hostname ?? options.hostname ?? '0.0.0.0'}:${server.port}`
    const init: RequestInit = {
      method: request.method,
      headers: request.headers,
      signal: request.signal,
    }
    if (request.body !== null) Object.assign(init, { body: request.body, duplex: 'half' })
    const scheme = options.tls ? 'https' : 'http'
    return options.fetch(new Request(`${scheme}://${host}${request.url}`, init), server)
  }
  return bun_serve<T>({
    port: options.port,
    hostname: options.hostname,
    ...(options.tls ? { tls: options.tls } : {}),
    maxRequestBodySize: options.max_body_bytes,
    fetch,
    websocket: {
      maxPayloadLength: websocket.max_message_bytes,
      perMessageDeflate: { compress: 'shared', decompress: 'shared' },
      open: websocket.open,
      message: websocket.message,
      close: websocket.close,
    },
  })
}
