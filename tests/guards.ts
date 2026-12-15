// The transport matters. The Mac gives two windows six HTTP/1.1 connections between them.
// Leave two free for a write and an answer. Count bursts separately from sustained demand.
// A local WebSocket reports *inflated* messages (stage_open has a 1.7 MB single page).
// A paired phone reports actual channel bytes. Moss measured 51 KB for one page and over
// 500 KB for ten with exactly the same drawing in sight.
export const limits = {
  burst: 16,
  held: 2,
  held_ms: 750,
  cleanup_ms: 250,
  freeze_ms: 900,
  local_bytes: 3 * 1024 * 1024,
  paired_bytes: 384 * 1024,
}

// Chromium reports reads of in-memory PNGs as requests, even offline.
// Only a GET of local data or this origin's blob is an embedded resource.
// A host with the same prefix and a foreign blob are still external.
export function request_scope(url: URL, origin: string, method: string) {
  if (method === 'GET' && url.protocol === 'data:') return 'embedded'
  if (url.origin !== origin) return 'external'
  if (method === 'GET' && url.protocol === 'blob:') return 'embedded'
  return 'board'
}

export type Check = 'requests' | 'lifetime' | 'freeze' | 'bytes'
export type Report = (check: Check, detail: string) => void
export type Exception = { check: Check; reason: string }

export function exception_check(exception: Exception | undefined) {
  if (exception === undefined) return
  const checks: Check[] = ['requests', 'lifetime', 'freeze', 'bytes']
  if (!checks.includes(exception.check) || !exception.reason?.trim()) {
    throw new Error('A journey may set aside one named check with a written reason.')
  }
}

// Used in the runner for HTTP and in the page for requests multiplexed over WebRTC.
// Sample before removing a request too: even one that eventually completes can have
// starved a foreground read. Never include a pairing code, credentials or body in output.
export function requests(limit: typeof limits, report: Report, direct = false) {
  type Open = {
    path: string; start: number; owned: boolean; http: boolean; method: string; left?: number
  }
  const open = new Map<unknown, Open>()
  let place = ''
  let board: string | undefined
  let clock: 'http' | 'all' = 'all'
  const shared = new Set(['/api/follow', '/api/sessions', '/api/features', '/api/multiplayer/me'])

  function sample(now: number) {
    let held = 0
    for (const item of open.values()) {
      if (item.http && now - item.start >= limit.held_ms) held++
      if (item.left !== undefined && now - item.left > limit.cleanup_ms) {
        const delay = Math.round(now - item.left)
        const road = item.http ? 'HTTP ' : direct ? 'paired ' : 'socket '
        report('lifetime', road + item.path + ' still open ' + delay + ' ms after leaving')
      }
    }
    if (open.size > limit.burst || held > limit.held) {
      const entries = Array.from(open.values(), (item) => {
        const road = item.http ? 'HTTP' : direct ? 'paired' : 'socket'
        return road + ' ' + item.method + ' ' + item.path + ' ' + Math.round(now - item.start) + 'ms'
      })
      report('requests', open.size + ' open, ' + held + ' held: ' + entries.join(', '))
    }
  }

  return {
    visit(url: URL, now: number, source: 'http' | 'all' = 'all') {
      clock = source
      board = /^\/s\/([^/]+)/.exec(url.pathname)?.[1]
      const next = url.pathname + '?' + (url.searchParams.get('at') ?? '')
      if (place !== '' && place !== next) {
        for (const item of open.values()) {
          if (item.owned && (item.http || clock === 'all')) item.left ??= now
        }
      }
      place = next
    },
    start(key: unknown, url: URL, method: string, now: number, http = !direct) {
      const path = url.pathname
      if (!path.startsWith('/api/')) return
      // Writes have to finish. Follow, device identity and the rail live across screens.
      const owned = (method === 'GET' || method === 'HEAD') && !shared.has(path)
      // An old callback may start a read after the turn. Home has no single
      // session and legitimately opens another board's chat in a sheet.
      const session = board && owned ? url.searchParams.get('session') : null
      const stale = session && session !== board && (http || clock === 'all')
      open.set(key, { path, start: now, owned, http, method, left: stale ? now : undefined })
      sample(now)
    },
    finish(key: unknown, now: number) {
      if (!open.has(key)) return
      sample(now)
      open.delete(key)
    },
    clear: () => open.clear(),
    sample,
  }
}

// Synchronous CLI calls in a journey can delay the runner's event handlers by
// seconds. Reconstruct the overlap from browser timestamps before checking it.
// Keep only the route and timings, never a request, response, body or header.
export function network_events(limit: typeof limits, report: Report) {
  type Timing = { startTime: number; responseEnd: number }
  type Event = { at: number; apply: (at: number) => void; read?: boolean; retired?: number }
  const events: Event[] = []
  const active = new Map<unknown, Event>()
  const meter = requests(limit, report)
  return {
    visit(url: URL, at: number) {
      events.push({ at, apply: (now) => meter.visit(url, now, 'http') })
    },
    start(key: unknown, url: URL, method: string, at: number, http = true) {
      if (!url.pathname.startsWith('/api/')) return
      const read = http && (method === 'GET' || method === 'HEAD')
      const event: Event = { at, read, apply: (now) => meter.start(event, url, method, now, http) }
      events.push(event)
      active.set(key, event)
    },
    response(key: unknown) {
      const event = active.get(key)
      if (event) event.read = false
    },
    document_end(at: number) {
      for (const event of active.values()) event.retired ??= at
    },
    finish(key: unknown, at: number, timing?: Timing) {
      const event = active.get(key)
      if (!event) return
      active.delete(key)
      if (timing && timing.startTime > 0) {
        // Chromium starts its network clock after interception, but responseEnd
        // includes time held by a route. Neither event can be later than receipt.
        event.at = Math.min(event.at, timing.startTime)
        if (timing.responseEnd >= 0) at = Math.min(at, event.at + timing.responseEnd)
      }
      events.push({ at: Math.max(at, event.at), apply: (now) => meter.finish(event, now) })
    },
    sample(at: number) {
      // On a whole-document navigation a browser can discard an unsent GET
      // without emitting requestfailed. Its trace has neither headers nor an
      // end. Preserve any actual late response, stalled body or same-page leak.
      for (const event of active.values()) {
        if (event.read && event.retired !== undefined) {
          events.push({ at: event.retired, apply: (now) => meter.finish(event, now) })
        }
      }
      events.sort((a, b) => a.at - b.at)
      for (const event of events) event.apply(event.at)
      meter.sample(at)
      events.length = 0
      active.clear()
      meter.clear()
    },
  }
}

// Each held socket has its own ids. Only parse the short head of the reply, never
// the chat or recording that follows it. A question ends on cancellation, reply
// or loss of the socket. It occupies no HTTP connection, but still belongs to a screen.
export function held_questions(meter: Pick<ReturnType<typeof requests>, 'start' | 'finish'>) {
  const keys = new Map<number, object>()
  function finish(id: number, at: number) {
    const key = keys.get(id)
    if (key === undefined) return
    meter.finish(key, at)
    keys.delete(id)
  }
  return {
    sent(text: string, at: number) {
      const { ask, path, gone } = JSON.parse(text)
      if (gone !== undefined) finish(gone, at)
      if (ask === undefined) return
      const key = {}
      keys.set(ask, key)
      meter.start(key, new URL(path, 'http://localhost'), 'GET', at, false)
    },
    heard(text: string, at: number) {
      const end = text.indexOf('\n')
      if (end >= 0) finish(JSON.parse(text.slice(0, end)).answer, at)
    },
    close(at: number) {
      for (const id of keys.keys()) finish(id, at)
    },
  }
}
