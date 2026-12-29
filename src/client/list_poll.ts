// Home and the rail keep the last whole list on screen while reading. The list names its
// version (shared/news.ts), and the next question waits on the computer until there is another.
// A local edit supersedes an older read even if the next answer has the same bytes.
import { chat_wait_ms } from '../shared/constants'
import { news_same, news_version_read } from '../shared/news'
import { held_fetch } from './held_fetch'
import {
  kept_listen, kept_refuse, refusal_emptied, refusal_reload_begin, refusal_reload_clear,
} from './kept'
import { ListEdits } from './list_edits'
import { poll_fetch } from './poll_fetch'
import { on_return } from './reconnect_watch'
import { signal_within } from './signal_within'

type Snapshot = { text: string; generation: number }

export function arrival(
  shown: Snapshot | null, read: Snapshot, current: number,
): 'superseded' | 'same' | 'changed' {
  if (read.generation !== current) return 'superseded'
  if (shown?.generation === current && shown.text === read.text) return 'same'
  return 'changed'
}

// Null where the computer did not answer. `since` names the version to wait for a change from.
export type ListRead = (
  since: string | null,
  gone: AbortSignal,
  refused?: () => void,
) => Promise<string | null>

type List<T> = {
  read: ListRead
  parse: (text: string) => T | null
  show: (value: T) => void
  edits?: ListEdits
  failed?: (failed: boolean) => void
  // Told each answer shown, whole, to keep for the next opening (kept.ts).
  keep?: (text: string) => void
  refused?: () => void
}

// How the page waits. A test may hold the clock.
type Waits = {
  now_ms: () => number
  pause: (ms: number, ended: AbortSignal) => Promise<void>
  hidden: () => boolean
  returns: (run: () => void) => () => void
}

const request_timeout_ms = 5000

// A busy board changes many times a second. The page asks no oftener than this, and each list
// carries everything up to then.
export const list_soon_ms = 250

// With nothing to wait on, a computer from before versions or one that did not answer, the list
// is asked for as often as it always was.
export const list_every_ms = 3000

export function list_read(
  path: string,
  plain: (path: string, init: RequestInit) => Response | Promise<Response> = poll_fetch,
): ListRead {
  return async (since, gone, refused = device_refused) => {
    const ms = since === null ? request_timeout_ms : chat_wait_ms + request_timeout_ms
    const init: RequestInit = {
      redirect: 'error', cache: 'no-store', signal: signal_within(ms, gone),
    }
    try {
      const response = await (since === null
        ? plain(path, init)
        : held_fetch(`${path}?since=${since}`, init))
      if (response.status === 403) {
        const body = (await response.json().catch(() => null)) as { code?: unknown } | null
        if (body?.code === 'unpaired') refused()
      }
      if (!response.ok) return null
      refusal_reload_clear()
      return await response.text()
    } catch {
      return null
    }
  }
}

function device_refused(): void {
  try {
    kept_refuse()
  } finally {
    if (typeof window === 'undefined' || typeof window.location?.reload !== 'function') return
    if (!refusal_reload_begin()) return
    void refusal_emptied().then(() => window.location.reload())
  }
}

type Source = { epoch: number }
const sources = new WeakMap<ListRead, Source>()

function source_of(read: ListRead): Source {
  const known = sources.get(read)
  if (known !== undefined) return known
  const source = { epoch: 0 }
  sources.set(read, source)
  return source
}

const page_waits: Waits = {
  now_ms: () => performance.now(), pause, hidden: () => document.hidden, returns: on_return,
}

export function list_poll<T>(list: List<T>, waits = page_waits): () => void {
  const { read, parse, show, edits = new ListEdits(), failed, keep, refused } = list
  const source = source_of(read)
  let shown: Snapshot | null = null
  // The question or the pause in hand. An edit here, or the page coming back, ends it.
  let turn = new AbortController()
  let left = false

  // Whether the list moved on: only then is the next question worth asking at once.
  const received = (text: string | null, since: string | null, generation: number): boolean => {
    if (text === null) return (failed?.(true), false)
    if (news_same(text, since)) return (failed?.(false), false)
    const next = { text, generation }
    switch (arrival(shown, next, edits.generation)) {
      case 'superseded': return false
      case 'same': return (failed?.(false), false)
      case 'changed': {
        const value = parse(text)
        failed?.(value === null)
        if (value === null) return false
        source.epoch += 1
        shown = next
        show(value)
        keep?.(text)
        return news_version_read(text) !== null
      }
    }
  }

  const ask = async (signal: AbortSignal): Promise<number> => {
    const asked_ms = waits.now_ms()
    const { generation } = edits
    const since = shown?.generation === generation ? news_version_read(shown.text) : null
    const epoch = source.epoch
    const text = await read(since, signal, device_refused)
    if (signal.aborted || epoch !== source.epoch) return list_soon_ms
    if (received(text, since, generation)) return list_soon_ms
    return Math.max(list_soon_ms, list_every_ms - (waits.now_ms() - asked_ms))
  }

  const run = async (): Promise<void> => {
    while (!left) {
      turn = new AbortController()
      const { signal } = turn
      const asks = edits.settled && (!waits.hidden() || !shown)
      const ms = asks ? await ask(signal) : list_every_ms
      await waits.pause(ms, signal)
    }
  }

  const again = () => turn.abort()
  const forget = () => {
    left = true
    shown = null
    again()
    refused?.()
  }
  const stops = [edits.hear(again), waits.returns(again), kept_listen(forget)]
  void run()
  return () => {
    left = true
    for (const stop of stops) stop()
    again()
  }
}

function pause(ms: number, ended: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (ended.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      ended.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    ended.addEventListener('abort', done, { once: true })
  })
}
