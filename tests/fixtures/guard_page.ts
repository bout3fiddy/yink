import type { Check, limits, requests } from '../guards'
import type { frame } from '../../src/shared/relay_frames'

// Serialized into each document. Keep only the first crossing of each limit, even on a
// long journey. Reporting only crossings also keeps them across a reload or page.close().
export function guard_page(
  meter: typeof requests,
  limit: typeof limits,
  wire: typeof frame,
  prefix: string,
) {
  if (window !== top) return
  const reported = new Set<Check>()
  function report(check: Check, detail: string) {
    if (reported.has(check)) return
    reported.add(check)
    console.debug(prefix + check + ' ' + location.pathname + ' ' + detail)
  }
  const now = performance.now.bind(performance)
  const raf = requestAnimationFrame.bind(window)
  const direct = meter(limit, report, true)
  let href = ''
  let total = 0
  let paired = false
  let opening = true

  function visit() {
    if (href === location.href) return
    if (href) arm()
    href = location.href
    direct.visit(new URL(href), now())
    total = 0
    opening = true
  }
  function received(bytes: number) {
    visit()
    if (!opening) return
    total += bytes
    const cap = paired ? limit.paired_bytes : limit.local_bytes
    if (total > cap) report('bytes', total + ' opening bytes, limit ' + cap)
  }

  // The first input on the mounted drawing ends its open. Include all batches up to it.
  // Never count a later movie playback or an hour of edits as an opening.
  let active_to = -1
  let previous = -1
  function interact() {
    visit()
    if (opening && document.querySelector('.tl-canvas')) opening = false
    arm()
  }
  function arm() {
    const at = now()
    if (at > active_to) {
      previous = at
      raf(tick)
    }
    active_to = at + 2500
  }
  function freeze(ms: number, kind: string) {
    if (!document.hidden && ms > limit.freeze_ms) {
      report('freeze', kind + ' ' + Math.round(ms) + ' ms')
    }
  }
  function tick() {
    const at = now()
    if (paired) direct.sample(at)
    if (previous >= 0) freeze(at - previous, 'frame gap')
    previous = at
    if (at < active_to) raf(tick)
  }
  for (const event of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'input']) {
    addEventListener(event, interact, { capture: true, passive: true })
  }
  document.addEventListener('visibilitychange', () => { previous = -1 })
  if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
    new PerformanceObserver((list) => {
      for (const task of list.getEntries()) {
        if (task.startTime <= active_to) freeze(task.duration, 'long task')
      }
    }).observe({ type: 'longtask' })
  }

  // API bodies, not the app bundle, icons or fonts. The paired page's worker serves
  // media already counted below. Read the browser's counters without fetching bodies.
  new PerformanceObserver((list) => {
    if (paired) return
    for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
      if (entry.name.startsWith(location.origin + '/api/')) received(entry.encodedBodySize)
    }
  }).observe({ type: 'resource' })

  window.WebSocket = new Proxy(window.WebSocket, {
    construct(target, args) {
      const socket: WebSocket = Reflect.construct(target, args)
      if (new URL(socket.url).pathname === '/sync') {
        visit()
        const encoder = new TextEncoder()
        socket.addEventListener('message', ({ data }) => {
          if (!opening) return
          received(typeof data === 'string' ? encoder.encode(data).length : data.size ?? data.byteLength)
        })
      }
      return socket
    },
  })

  if (typeof RTCPeerConnection === 'undefined') return
  const create = RTCPeerConnection.prototype.createDataChannel
  RTCPeerConnection.prototype.createDataChannel = function (label, options) {
    const channel = create.call(this, label, options)
    if (label !== 'live' && label !== 'board') return channel
    paired = true
    if (label === 'board') channel.addEventListener('close', () => direct.clear())
    channel.addEventListener('message', ({ data }) => {
      received(data.byteLength)
      if (label === 'board') observe(new Uint8Array(data), false)
    })
    if (label === 'board') {
      const send = channel.send.bind(channel)
      channel.send = ((data: Uint8Array<ArrayBuffer>) => {
        observe(data, true)
        send(data)
      }) as typeof channel.send
    }
    return channel
  }

  // Each line part starts with a continuation flag. Only the first part has a frame
  // header. Read only the method and path, never join or copy a picture or sync payload.
  const continued = { sent: false, heard: false }
  function observe(part: Uint8Array, sent: boolean) {
    if (part.length < 2) return
    const direction = sent ? 'sent' : 'heard'
    const first = !continued[direction]
    continued[direction] = part[0] === 1
    if (!first || part.length < 6) return
    const id = new DataView(part.buffer, part.byteOffset).getUint32(2)
    if (sent && part[1] === wire.request) {
      visit()
      const head = new TextDecoder().decode(part.subarray(6))
      const path = /^\{"m":"([A-Z]+)","p":"([^"]+)"/.exec(head)
      if (path) direct.start(id, new URL(path[2]!, location.href), path[1]!, now())
    } else if (part[1] === wire.abort || (!sent && part[1] === wire.end)) {
      direct.finish(id, now())
    }
  }
  for (const name of ['pushState', 'replaceState'] as const) {
    const original = history[name]
    history[name] = function (...args) {
      original.apply(this, args)
      visit()
    }
  }
  addEventListener('popstate', visit)
  addEventListener('pagehide', () => direct.sample(now()))
}
