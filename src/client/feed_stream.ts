// Follows a feed's changes for as long as a dashboard shows it. The page asks with `fetch`, not
// an EventSource: a paired device has a line of its own to the computer (roads.ts), and what the
// page fetches goes down it. The browser asks the handshake server for an EventSource's stream,
// and that carries nothing of a board, so a dashboard on a phone never heard of a change.

import { assert } from '../shared/assert'
import { feed_stream_url, type FeedPingEvent } from '../shared/data_feed'
import { reply_unused } from './page_generation'

const again_ms = 4_000
// The computer says something every five seconds (http_feeds.ts). A stream silent for this long
// is lost, as one is that a tablet slept through.
const silent_ms_max = 20_000
const event_chars_max = 64 * 1024

type Told = (ping: FeedPingEvent) => void

// `told` is said once as each stream opens, and at every change after. Returns how to stop.
export function feed_follow(name: string, told: Told): () => void {
  const gone = new AbortController()
  void follow(name, told, gone.signal)
  assert(!gone.signal.aborted, 'a feed is followed until it is let go')
  return () => gone.abort()
}

async function follow(name: string, told: Told, gone: AbortSignal): Promise<void> {
  while (!gone.aborted) {
    await stream_read(name, told, gone)
    if (gone.aborted) return
    await new Promise<void>((done) => {
      const timer = setTimeout(done, again_ms)
      gone.addEventListener('abort', () => (clearTimeout(timer), done()), { once: true })
    })
  }
}

// One stream, until it ends, falls silent or is let go.
async function stream_read(name: string, told: Told, gone: AbortSignal): Promise<void> {
  const over = new AbortController()
  const end = () => over.abort()
  gone.addEventListener('abort', end, { once: true })
  let timer = setTimeout(end, silent_ms_max)
  const sounded = () => {
    clearTimeout(timer)
    timer = setTimeout(end, silent_ms_max)
  }
  try {
    const init = { signal: over.signal, cache: 'no-store' } as const
    const answer = await fetch(feed_stream_url(name), init)
    if (answer.ok && answer.body !== null) await pings_read(answer.body, told, sounded)
    else reply_unused(answer)
  } catch {
    // No way to the computer just now: asked for again.
  } finally {
    clearTimeout(timer)
    gone.removeEventListener('abort', end)
    end()
  }
}

async function pings_read(
  body: ReadableStream<Uint8Array>,
  told: Told,
  sounded: () => void,
): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  for (;;) {
    const part = await reader.read()
    if (part.done) return
    sounded()
    const events = (text + decoder.decode(part.value, { stream: true })).split('\n\n')
    text = events.pop()!
    if (text.length > event_chars_max) throw new RangeError('This event has no end.')
    for (const event of events) {
      const ping = ping_read(event)
      if (ping !== null) told(ping)
    }
  }
}

// What one event says of its feed: null for a keepalive, or words that are no event of ours.
export function ping_read(event: string): FeedPingEvent | null {
  const line = event.split('\n').find((one) => one.startsWith('data: '))
  if (line === undefined) return null
  try {
    const said = JSON.parse(line.slice('data: '.length)) as FeedPingEvent | null
    const whole = typeof said?.rev === 'number' && typeof said.updated_ms === 'number'
    return whole ? said : null
  } catch {
    return null
  }
}
