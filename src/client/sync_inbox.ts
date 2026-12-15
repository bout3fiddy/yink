// The board's live connection, read through one step: a message the board sent gzipped
// (`src/shared/sync_gzip_bounds.ts`) is inflated before the sync library sees it, and every
// message, gzipped or not, is handed on in the order it came, whole or not at all.
//
// A message that will not inflate, or would inflate past its bound or the connection's, ends the
// connection: the sync library is told it closed and makes another, as it does after any other
// message it cannot read. Nothing of a refused message is handed on.

import { assert } from '../shared/assert'
import {
  gzip_connection_bytes_max,
  gzip_message_bytes_max,
  gzip_waiting_max,
} from '../shared/sync_gzip_bounds'

// What a browser hands the inflater at a time. Gzip makes at most about a thousand bytes of
// each one, and WebKit hands back all it made from a piece at once: so no step of a message
// can make more than about four megabytes before its bound is checked.
const inflate_piece_bytes = 4 * 1024

export type Inflated =
  { readonly text: string; readonly bytes: number } | { readonly refused: string }

// One gzipped message as text, or why it was refused: not gzip, cut short, damaged, past
// `bytes_max` inflated, or not UTF-8. Never more than `bytes_max` is kept.
export async function gzip_inflate(
  bytes: Uint8Array,
  bytes_max: number,
  signal?: AbortSignal,
): Promise<Inflated> {
  assert(Number.isSafeInteger(bytes_max) && bytes_max >= 0, 'an inflated message has a bound')
  const inflater = new DecompressionStream('gzip')
  const reader = inflater.readable.getReader()
  const written = pieces_write(inflater.writable.getWriter(), bytes)
  const pieces: Uint8Array[] = []
  let length = 0

  try {
    for (;;) {
      const read = await reader.read()
      if (signal?.aborted) return { refused: 'a connection that has closed' }
      if (read.done) break
      length += read.value.byteLength
      if (length > bytes_max) return { refused: 'a message larger than its bound' }
      pieces.push(read.value)
    }
    if (!(await written)) return { refused: 'a message that is not whole gzip' }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(joined(pieces, length))
    return { text, bytes: length }
  } catch {
    return { refused: 'a message that is not whole gzipped text' }
  } finally {
    // Whatever was refused stops inflating here: the rest of its input is never read.
    await reader.cancel().catch(() => undefined)
    await written
  }
}

// The input a piece at a time, each written once the inflater has taken the one before. False
// when the inflater refused it, or was let go before the end.
async function pieces_write(
  writer: WritableStreamDefaultWriter<BufferSource>,
  bytes: Uint8Array,
): Promise<boolean> {
  try {
    for (let at = 0; at < bytes.byteLength; at += inflate_piece_bytes) {
      await writer.write(new Uint8Array(bytes.subarray(at, at + inflate_piece_bytes)))
    }
    await writer.close()
    return true
  } catch {
    return false
  }
}

function joined(pieces: readonly Uint8Array[], length: number): Uint8Array {
  const whole = new Uint8Array(length)
  let at = 0
  for (const piece of pieces) {
    whole.set(piece, at)
    at += piece.byteLength
  }
  assert(at === length, 'every piece is joined')
  return whole
}

export type GzipBounds = {
  readonly message_bytes_max: number
  readonly connection_bytes_max: number
  readonly waiting_max: number
}

const bounds_shared: GzipBounds = {
  message_bytes_max: gzip_message_bytes_max,
  connection_bytes_max: gzip_connection_bytes_max,
  waiting_max: gzip_waiting_max,
}

type Message = string | Uint8Array | (() => void)

// The direct line and a native socket share one inbox. A text frame without any work ahead
// is handed on synchronously. An error and a remote close cannot pass an earlier drawing.
export class SyncInbox {
  private readonly queue: Message[] = []
  private readonly decode = new AbortController()
  private pending_bytes = 0
  private inflated_bytes = 0
  private final: (() => void) | null = null

  constructor(
    private readonly deliver: (message: string) => void,
    private readonly fail: (reason: string) => void,
    private readonly bounds = bounds_shared,
  ) {
    assert(bounds.message_bytes_max <= bounds.connection_bytes_max, 'a message fits a connection')
  }

  // Only the message that starts a drain returns its completion. Later messages
  // join that drain in order. With no pending work, text stays synchronous.
  receive(message: Message): void | Promise<void> {
    if (this.decode.signal.aborted || this.final) return
    if (!this.queue.length && typeof message === 'string') return this.deliver(message)
    // The first item is being decoded. All others wait behind it.
    if (this.queue.length > this.bounds.waiting_max) return this.refuse('too many messages held')
    this.pending_bytes += this.size(message)
    if (this.pending_bytes > this.bounds.message_bytes_max) {
      return this.refuse('too many bytes held')
    }
    this.queue.push(message)
    if (this.queue.length === 1) return this.drain()
  }

  close(done: () => void) {
    if (this.queue.length === 0) done()
    else this.final = done
  }

  stop() {
    this.decode.abort()
    this.final = null
    this.queue.length = 0
    this.pending_bytes = 0
  }

  private refuse(reason: string) {
    this.stop()
    this.fail(reason)
  }

  private size(data: Message) {
    if (typeof data === 'function') return 0
    return typeof data === 'string' ? data.length * 2 : data.byteLength
  }

  private async drain() {
    const { signal } = this.decode
    while (this.queue.length > 0) {
      const next = this.queue[0]!
      if (typeof next === 'function') next()
      else if (typeof next === 'string') this.deliver(next)
      else {
        const { message_bytes_max, connection_bytes_max } = this.bounds
        const left = connection_bytes_max - this.inflated_bytes
        const inflated = await gzip_inflate(next, Math.min(message_bytes_max, left), signal)
        if (signal.aborted) return
        if ('refused' in inflated) return this.refuse(inflated.refused)
        this.inflated_bytes += inflated.bytes
        this.deliver(inflated.text)
      }
      if (signal.aborted) return
      this.pending_bytes -= this.size(next)
      this.queue.shift()
    }
    assert(this.pending_bytes === 0, 'all queued messages were delivered')
    this.final?.()
  }
}
