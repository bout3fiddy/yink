// Follows feeds' changes for as long as a dashboard shows them, with `fetch`, not an EventSource:
// a paired device has a line of its own to the computer (roads.ts), and what the page fetches
// goes down it. The page's feeds share its streams, groups of `feed_streams_max` on one: a
// stream of its own each would keep one of the six connections a browser keeps to one address
// over http for as long as its dashboard is open, so several feeds, or several windows, would
// keep them all, and nothing else the page asked would get through.

import { feed_streams_max, feed_streams_url, type FeedPingEvent } from '../shared/data_feed'
import { reply_unused } from './page_generation'

const again_ms = 4_000
// The computer says something every five seconds (http_feeds.ts). A stream silent for this long
// is lost, as one is that a tablet slept through.
const silent_ms_max = 20_000
const event_chars_max = 64 * 1024

type Told = (ping: FeedPingEvent) => void

const told_of = new Map<string, Set<Told>>()
let current: AbortController | null = null
let running = false

const retune = () => current?.abort()

// `told` is said once as the feeds' stream opens, and at every change after. Returns how to stop.
export function feed_follow(name: string, told: Told): () => void {
  let tolds = told_of.get(name)
  if (tolds === undefined) tolds = told_of.set(name, new Set()).get(name)!
  tolds.add(told)
  retune()
  if (!running) void follow_all()
  let let_go = false
  return () => {
    if (let_go) return
    let_go = true
    const at = told_of.get(name)
    at?.delete(told)
    if (at !== undefined && at.size === 0) told_of.delete(name)
    retune()
  }
}

async function follow_all(): Promise<void> {
  if (running) return
  running = true
  try {
    while (told_of.size > 0) {
      const gone = new AbortController()
      current = gone
      const names = [...told_of.keys()].sort()
      const reads: Promise<void>[] = []
      for (let at = 0; at < names.length; at += feed_streams_max) {
        reads.push(stream_read(names.slice(at, at + feed_streams_max), gone.signal))
      }
      await Promise.all(reads)
      current = null
    }
  } finally {
    running = false
    current = null
  }
}

async function stream_read(names: readonly string[], gone: AbortSignal): Promise<void> {
  while (!gone.aborted) {
    await stream_once(names, gone)
    if (gone.aborted) return
    await new Promise<void>((done) => {
      const end = () => {
        clearTimeout(timer)
        done()
      }
      const timer = setTimeout(() => {
        gone.removeEventListener('abort', end)
        done()
      }, again_ms)
      gone.addEventListener('abort', end, { once: true })
    })
  }
}

// One stream of a group of feeds, until it ends, falls silent or is let go.
async function stream_once(names: readonly string[], gone: AbortSignal): Promise<void> {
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
    const answer = await fetch(feed_streams_url(names), init)
    if (answer.ok && answer.body !== null) await pings_read(answer.body, sounded)
    else reply_unused(answer)
  } catch {
    // No way to the computer just now: asked for again.
  } finally {
    clearTimeout(timer)
    gone.removeEventListener('abort', end)
    end()
  }
}

async function pings_read(body: ReadableStream<Uint8Array>, sounded: () => void): Promise<void> {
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
      if (ping === null) continue
      const tolds = told_of.get(ping.feed)
      if (tolds !== undefined) for (const told of tolds) told(ping)
    }
  }
}

// What one event says of its feed: null for a keepalive, or words that are no event of ours.
export function ping_read(event: string): FeedPingEvent | null {
  const line = event.split('\n').find((one) => one.startsWith('data: '))
  if (line === undefined) return null
  try {
    const said = JSON.parse(line.slice('data: '.length)) as FeedPingEvent | null
    const whole =
      typeof said?.rev === 'number' &&
      typeof said.updated_ms === 'number' &&
      (said.epoch === undefined || typeof said.epoch === 'string')
    return whole ? said : null
  } catch {
    return null
  }
}
