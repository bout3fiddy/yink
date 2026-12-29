import type { Check, held_questions, limits, requests } from '../guards'
import type { frame } from '../../src/shared/relay_frames'

export function guard_page(
  meter: typeof requests,
  questions: typeof held_questions,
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
  const held = meter(limit, report)
  let board: RTCDataChannel | null = null
  let href = location.href
  let page = ''
  let total = 0
  let paired = false
  let opening = true
  direct.visit(new URL(href), now())
  held.visit(new URL(href), now())

  function visit() {
    if (href === location.href) return
    const old = new URL(href)
    href = location.href
    direct.visit(new URL(href), now())
    held.visit(new URL(href), now())
    if (old.pathname !== location.pathname) {
      page = ''
      begin()
    }
    const at = new URL(href).searchParams.get('at')
    if (old.pathname !== location.pathname || old.searchParams.get('at') !== at) {
      const path = location.pathname + '?at=' + encodeURIComponent(at ?? '')
      console.debug(prefix + 'turn ' + (performance.timeOrigin + now()) + ' ' + path)
      arm()
    }
  }
  function begin() {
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

  const keep = Storage.prototype.setItem
  Storage.prototype.setItem = function (key, value) {
    keep.call(this, key, value)
    if (typeof key === 'string' && key.startsWith('tldraw-sync.page.')) {
      const next = key + '/' + value
      if (page !== next && (page || !opening || document.querySelector(mounted))) {
        begin()
        arm()
      }
      page = next
    }
  }

  const mounted = 'button[aria-label="Pen"], [aria-controls="stage-pair"]'
  let active_to = -1
  let previous = -1
  let frames = 0
  let inputs_seen = 0
  let input_at = -1
  let pending = false
  let timer: ReturnType<typeof setInterval> | undefined
  let pulse = 0
  let timer_gap = 0
  let last = 'navigation'
  function sample_time(at: number) {
    timer_gap = Math.max(timer_gap, at - pulse)
    pulse = at
  }
  const down = new Set<number>()
  function interact(event: Event) {
    inputs_seen++
    last = event.type + ' ' + ((event.target as Element | null)?.tagName ?? '')
    if (event instanceof PointerEvent) {
      if (event.type === 'pointerdown') down.add(event.pointerId)
      else down.delete(event.pointerId)
    }
    visit()
    const standing = document.querySelector(':not([data-leaving]) > .stage-preview')
    if (opening && document.querySelector(mounted) && !standing) {
      opening = false
    }
    arm(event.timeStamp ?? 0)
  }
  function arm(stamp?: number) {
    const at = now()
    active_to = at + 2500
    const start = stamp !== undefined && stamp > 0 && stamp <= at ? stamp : at
    if (stamp !== undefined) input_at = start
    if (previous < 0 || start < previous) previous = start
    if (pending) return
    pending = true
    pulse = at
    timer_gap = 0
    timer = setInterval(() => {
      const current = now()
      sample_time(current)
      if (current >= active_to && !down.size) clearInterval(timer)
    }, 100)
    raf(tick)
  }
  function freeze(ms: number, kind: string) {
    if (!document.hidden && ms > limit.freeze_ms) {
      const at = now()
      const age = input_at < 0 ? '' : ', input age ' + Math.round(at - input_at) + ' ms'
      report('freeze', kind + ' ' + Math.round(ms) + ' ms at frame ' + frames +
        ', inputs ' + inputs_seen + ', ' + document.readyState + ', at ' + Math.round(at) + age +
        ', timer gap ' + Math.round(timer_gap) + ' ms, ' + last + ', focus ' + document.hasFocus())
    }
  }
  function tick() {
    const at = now()
    sample_time(at)
    frames++
    if (paired) direct.sample(at)
    else held.sample(at)
    if (previous >= 0) freeze(at - previous, 'frame gap')
    previous = at
    timer_gap = 0
    pending = at < active_to || down.size > 0
    if (pending) raf(tick)
    else {
      clearInterval(timer)
      previous = -1
    }
  }
  const inputs = ['pointerdown', 'pointerup', 'pointercancel', 'keydown', 'wheel', 'input']
  for (const event of inputs) addEventListener(event, interact, { capture: true, passive: true })
  document.addEventListener('visibilitychange', () => {
    previous = -1
    down.clear()
  })
  if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
    new PerformanceObserver((list) => {
      for (const task of list.getEntries()) {
        if (down.size || task.startTime <= active_to) freeze(task.duration, 'long task')
      }
    }).observe({ type: 'longtask' })
  }

  new PerformanceObserver((list) => {
    if (paired) return
    for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
      if (entry.name.startsWith(location.origin + '/api/')) received(entry.encodedBodySize)
    }
  }).observe({ type: 'resource' })

  window.WebSocket = new Proxy(window.WebSocket, {
    construct(target, args, derived) {
      const socket: WebSocket = Reflect.construct(target, args, derived)
      const path = new URL(socket.url).pathname
      if (path === '/api/held') {
        const reads = questions(held)
        const send = socket.send.bind(socket)
        socket.send = (data) => {
          send(data)
          reads.sent(String(data), now())
        }
        socket.addEventListener('message', ({ data }) => reads.heard(String(data), now()))
        socket.addEventListener('close', () => reads.close(now()))
      }
      if (path === '/sync' || path === '/api/held') {
        visit()
        if (active_to >= 0) arm()
        const encoder = new TextEncoder()
        socket.addEventListener('message', ({ data }) => {
          if (!opening) return
          const size = typeof data === 'string' ? encoder.encode(data).length : data.size ?? data.byteLength
          received(size)
        })
      }
      return socket
    },
  })

  for (const name of ['pushState', 'replaceState'] as const) {
    const original = history[name]
    history[name] = function (...args) {
      original.apply(this, args)
      visit()
    }
  }
  addEventListener('popstate', visit)
  addEventListener('pagehide', () => {
    direct.sample(now())
    held.sample(now())
  })

  if (typeof RTCPeerConnection === 'undefined') return
  const create = RTCPeerConnection.prototype.createDataChannel
  RTCPeerConnection.prototype.createDataChannel = function (label, options) {
    const channel = create.call(this, label, options)
    if (label !== 'live' && label !== 'board') return channel
    if (label === 'board') {
      channel.addEventListener('open', () => {
        direct.sample(now())
        direct.clear()
        continued.sent = continued.heard = false
        board = channel
        paired = true
        if (active_to >= 0) arm()
      })
      channel.addEventListener('close', () => {
        if (board !== channel) return
        direct.sample(now())
        direct.clear()
        board = null
        paired = false
      })
    }
    channel.addEventListener('message', ({ data }) => {
      received(data.byteLength)
      if (channel === board) observe(new Uint8Array(data), false)
    })
    if (label === 'board') {
      const send = channel.send.bind(channel)
      channel.send = ((data: Uint8Array<ArrayBuffer>) => {
        if (channel === board) observe(data, true)
        send(data)
      }) as typeof channel.send
    }
    return channel
  }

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
}
