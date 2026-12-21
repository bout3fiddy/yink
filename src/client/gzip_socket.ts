// The board's live connection, read through one step: a message the board sent gzipped
// (`src/shared/sync_gzip_bounds.ts`) is inflated before the sync library sees it, and every
// message, gzipped or not, is handed on in the order it came, whole or not at all.
//
// A message that will not inflate, or would inflate past its bound or the connection's, ends the
// connection: the sync library is told it closed and makes another, as it does after any other
// message it cannot read. Nothing of a refused message is handed on.

import { assert } from '../shared/assert'
import { sync_gzip_param } from '../shared/sync_gzip_bounds'
import { SyncInbox, type GzipBounds } from './sync_inbox'

// The code a page closes with when it cannot read what the board sent: one of a page's own.
export const gzip_refused_code = 4400

// Whether this page asks for gzip. A page at an https address reaches its board by the direct
// line, the handshake server or Tailscale's front, none of which deflates what it carries, and
// asks. One at a plain http address is on the board's own network, where its socket deflates,
// and does not. Safari before 16.4 has no inflater, and is sent text.
export function gzip_wanted(): boolean {
  const https = globalThis.location?.protocol === 'https:'
  return https && typeof DecompressionStream === 'function'
}

// The sync address, asking for large messages gzipped where this page wants them.
export function gzip_asked(address: URL, wanted: boolean): URL {
  if (wanted) address.searchParams.set(sync_gzip_param, '1')
  return address
}

type Handler = ((event: never) => void) | null

// The members of a WebSocket the sync library uses.
export type RawSocket = {
  readonly readyState: number
  binaryType: BinaryType
  onopen: Handler
  onmessage: Handler
  onclose: Handler
  onerror: Handler
  send(data: string): void
  close(code?: number, reason?: string): void
}

type Told = (event: unknown) => void

// The sync library only uses these handlers. Closing here cancels as well as disconnects.
export class GzipSocket {
  onopen: Told | null = null
  onmessage: Told | null = null
  onclose: Told | null = null
  onerror: Told | null = null
  private readonly inbox: SyncInbox
  private phase: 'open' | 'draining' | 'released' = 'open'

  constructor(private readonly raw: RawSocket, bounds?: GzipBounds) {
    assert(raw.readyState === 0, 'a socket is read from its start')
    this.inbox = new SyncInbox(
      (data) => this.tell('message', { data }),
      (reason) => this.refuse(reason),
      bounds,
    )
    raw.binaryType = 'arraybuffer'
    raw.onopen = (event: Event) => this.tell('open', event)
    raw.onmessage = ({ data }: MessageEvent) => {
      if (typeof data === 'string') return this.inbox.receive(data)
      if (data instanceof ArrayBuffer) return this.inbox.receive(new Uint8Array(data))
      if (this.phase === 'open') this.refuse('a message neither text nor bytes')
    }
    raw.onclose = (event: CloseEvent) => {
      if (this.phase !== 'open') return
      this.phase = 'draining'
      this.inbox.close(() => {
        this.tell('close', event)
        this.phase = 'released'
      })
    }
    raw.onerror = (event: Event) => this.inbox.receive(() => this.tell('error', event))
  }

  get readyState(): number {
    return this.raw.readyState
  }

  send(data: string): void {
    this.raw.send(data)
  }

  close(code?: number, reason?: string): void {
    this.phase = 'released'
    this.inbox.stop()
    this.raw.close(code, reason)
  }

  // What a handler throws is its own, as with a browser's socket: the next is told all the same.
  private tell(name: 'open' | 'message' | 'close' | 'error', event: unknown): void {
    if (this.phase === 'released') return
    try {
      this[`on${name}`]?.(event)
    } catch (error) {
      globalThis.reportError?.(error)
    }
  }

  // The connection is over from this side. The sync library is told so, and makes another.
  private refuse(reason: string): void {
    assert(this.phase !== 'released', 'a socket is refused once')
    const told = this.onclose
    this.close(gzip_refused_code, reason.slice(0, 120))
    console.warn(`The board's connection is let go for ${reason}, and made again.`)
    told?.({ code: gzip_refused_code, reason, wasClean: false })
  }
}

type AdapterClass<A> = new (uri: () => Promise<string>) => A
type Adapting = { _setNewSocket(socket: WebSocket): void }

// The sync library's own connection, made to read every socket it opens through a GzipSocket.
// For a page that does not want gzip it is the library's, unchanged: such a page never asks.
export function gzip_adapter<A extends Adapting>(
  Adapter: AdapterClass<A>,
  wanted: boolean,
): AdapterClass<A> {
  const own = (Adapter as unknown as { prototype: Partial<Adapting> }).prototype
  assert(typeof own._setNewSocket === 'function', 'the library sets its sockets')
  if (!wanted) return Adapter
  const Base = Adapter as unknown as new (uri: () => Promise<string>) => Adapting
  class GzipAdapter extends Base {
    override _setNewSocket(socket: WebSocket): void {
      super._setNewSocket(new GzipSocket(socket) as unknown as WebSocket)
    }
  }
  return GzipAdapter as unknown as AdapterClass<A>
}

// A browser can still deliver a queued open or message task after WebSocket.close().
// @tldraw/sync-core orphans its socket on close and asserts neither handler fires again.
// Detach both before closing so leaving a board mid-handshake never throws.
export function quiet_close_adapter<A extends Adapting>(Adapter: AdapterClass<A>): AdapterClass<A> {
  const own = (Adapter as unknown as { prototype: Partial<Adapting> }).prototype
  assert(typeof own._setNewSocket === 'function', 'the library sets its sockets')
  const Base = Adapter as unknown as new (uri: () => Promise<string>) => Adapting
  class QuietCloseAdapter extends Base {
    override _setNewSocket(socket: WebSocket): void {
      super._setNewSocket(socket)
      const close = socket.close.bind(socket)
      socket.close = (code?: number, reason?: string) => {
        socket.onopen = null
        socket.onmessage = null
        close(code, reason)
      }
    }
  }
  return QuietCloseAdapter as unknown as AdapterClass<A>
}
