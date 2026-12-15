// Both preview sizes use the tab's media slot through the last byte,
// even on a rejection or an unused response. Keep generation fencing.
import { page_write } from './page_generation'
import { media_slot } from './poll_fetch'
import { signal_within } from './signal_within'

// Include time in line. A stalled upload must release the media slot even
// when this board stays open and nobody asks for a new rendering.
const give_wait_ms_max = 15_000

export function preview_request<T>(
  path: string,
  init: RequestInit & { signal: AbortSignal },
  consume: (response: Response) => Promise<T>,
) {
  return media_slot(init.signal, async () => {
    const response = await page_write(path, init)
    try {
      return await consume(response)
    } finally {
      if (!response.bodyUsed) await response.body?.cancel().catch(() => undefined)
    }
  })
}

export function preview_put(path: string, png: Blob, gone: AbortSignal) {
  const signal = signal_within(give_wait_ms_max, gone)
  return preview_request(
    path,
    { method: 'PUT', headers: { 'content-type': 'image/png' }, body: png, signal },
    async (response) => response.ok,
  )
}
