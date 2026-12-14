// Only the paired drawing socket takes gzip. Its binary messages are complete
// compressed text messages. Keep later edits and a remote close behind a decode
// without delaying other sockets, HTTP answers or the next board.
import { assert } from '../shared/assert'
import { live_message_bytes_max } from '../shared/relay_frames'

// Bound both the inflated text and the input to each step of the native decoder.
export async function sync_text(
  data: Uint8Array,
  limit = live_message_bytes_max,
  signal?: AbortSignal,
) {
  let at = 0
  const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      signal?.throwIfAborted()
      if (at >= data.length) return controller.close()
      const end = Math.min(data.length, at + 4096)
      controller.enqueue(new Uint8Array(data.subarray(at, end)))
      at = end
    },
  })
  const reader = input.pipeThrough(new DecompressionStream('gzip')).getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let text = ''
  try {
    for (;;) {
      const part = await reader.read()
      signal?.throwIfAborted()
      if (part.done) return text + decoder.decode()
      size += part.value.byteLength
      if (size > limit) throw new RangeError('Drawing message too large')
      text += decoder.decode(part.value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

type Message = string | Uint8Array
const waiting_max = 1024

export class SyncInbox {
  private readonly queue: Message[] = []
  private readonly decode = new AbortController()
  private bytes = 0
  private final: (() => void) | null = null

  constructor(
    private readonly deliver: (message: string) => void,
    private readonly fail: () => void,
  ) {}

  receive(message: Message) {
    if (this.decode.signal.aborted || this.final) return
    if (this.queue.length === 0 && typeof message === 'string') return this.deliver(message)
    this.bytes += this.size(message)
    if (this.queue.length >= waiting_max || this.bytes > live_message_bytes_max) {
      this.stop()
      return this.fail()
    }
    this.queue.push(message)
    if (this.queue.length === 1) void this.drain()
  }

  close(done: () => void) {
    if (this.queue.length === 0) done()
    else this.final = done
  }

  stop() {
    this.decode.abort()
    this.final = null
    this.queue.length = 0
  }

  private size(data: Message) {
    return typeof data === 'string' ? data.length * 2 : data.byteLength
  }

  private async drain() {
    const { signal } = this.decode
    while (this.queue.length > 0) {
      const next = this.queue[0]!
      let text: string
      try {
        text = typeof next === 'string'
          ? next
          : await sync_text(next, live_message_bytes_max, signal)
      } catch {
        if (signal.aborted) return
        this.stop()
        return this.fail()
      }
      if (signal.aborted) return
      this.bytes -= this.size(next)
      this.queue.shift()
      this.deliver(text)
    }
    assert(signal.aborted || this.bytes === 0, 'all queued messages were delivered')
    this.final?.()
  }
}
