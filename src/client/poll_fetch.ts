// A background request owns its response until the last byte, including over HTTPS.
// A failed Wi-Fi connection leaves even quick reads waiting. Over plain HTTP two
// windows used every connection just finding out whether the computer was back.
// Keep room for a foreground request in each.
import { assert } from '../shared/assert'
import { held_answer_bytes_max } from '../shared/held'

const active_max = 2
const waiting_max = 32

export class Polls {
  private active = 0
  private media = false
  private readonly waiting = new Set<{ media: boolean; wake: () => void }>()

  run(signal: AbortSignal | null | undefined, read: () => Promise<Response>) {
    return this.slot(signal, async () => complete(await read(), signal), false)
  }

  // Never occupy both places with stalled photos or video decodes. A
  // waiting chat or Follow can pass a picture that cannot start yet.
  private take(media: boolean) {
    if (this.active >= active_max || (media && this.media)) return false
    this.active++
    if (media) this.media = true
    return true
  }

  async slot<T>(signal: AbortSignal | null | undefined, read: () => Promise<T>, media: boolean) {
    signal?.throwIfAborted()
    if (!this.take(media)) await this.turn(signal, media)
    try {
      signal?.throwIfAborted()
      return await read()
    } finally {
      assert(this.active > 0 && this.active <= active_max, 'a read gives up its place')
      this.active--
      if (media) this.media = false
      for (const next of this.waiting) {
        if (!this.take(next.media)) continue
        next.wake()
        break
      }
    }
  }

  private turn(signal: AbortSignal | null | undefined, media: boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.waiting.size >= waiting_max) return reject(new TypeError('Too many waiting reads'))
      const abort = () => {
        this.waiting.delete(entry)
        reject(signal?.reason)
      }
      const wake = () => {
        this.waiting.delete(entry)
        signal?.removeEventListener('abort', abort)
        resolve()
      }
      const entry = { media, wake }
      this.waiting.add(entry)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }
}

// Fetch resolves at the headers. The connection stays busy until the last byte,
// even on a refusal the caller will never read. These polls only carry JSON.
async function complete(response: Response, signal?: AbortSignal | null): Promise<Response> {
  if (!response.body) return response
  let bytes = new Uint8Array(0)
  let size = 0
  const reader = response.body.getReader()
  const cancel = () => void reader.cancel().catch(() => undefined)
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    signal?.throwIfAborted()
    for (;;) {
      const part = await reader.read()
      signal?.throwIfAborted()
      if (part.done) return new Response(bytes.subarray(0, size), response)
      const end = size + part.value.byteLength
      if (end > held_answer_bytes_max) throw new RangeError('Poll answer too large')
      if (end > bytes.length) {
        const capacity = Math.min(held_answer_bytes_max, Math.max(end, bytes.length * 2))
        const more = new Uint8Array(capacity)
        more.set(bytes)
        bytes = more
      }
      bytes.set(part.value, size)
      size = end
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    cancel()
  }
}

const polls = new Polls()

// A local chat body and two slow images can tie up three connections even
// when each queue respects its own bound. A media read ends at load or abort.
export function media_slot<T>(
  signal: AbortSignal, read: () => Promise<T>, protocol = globalThis.location?.protocol,
) {
  return protocol === 'http:' ? polls.slot(signal, read, true) : read()
}

export async function poll_fetch(
  path: string,
  init: RequestInit,
  send: (path: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<Response> {
  if (typeof location === 'undefined' || location.protocol !== 'http:') {
    return complete(await send(path, init), init.signal)
  }
  return polls.run(init.signal, () => send(path, init))
}
