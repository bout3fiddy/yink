// Runs in the browser. Times use its clock throughout, including touch dispatch. The
// WebSocket is the app's own wrapper on a paired screen. Count the bytes below it too.
type Visit = {
  session: string
  start: number
  connections: number
  click_ms?: number
  sync_ms?: number
  message_ms?: number
  ready_ms?: number
  before_gap_ms: number
  after_gap_ms: number
  upload_ms?: number
  live_bytes: number
  board_bytes: number
  done?: boolean
}
type Picker = {
  list_ms?: number
  first_ms?: number
  all_ms?: number
  gap_ms: number
  gap_at_ms?: number
  loaded_before_gap?: number
  long_max_ms?: number
}

declare global {
  interface Window {
    boardLatency: {
      shell_ms?: number
      line_ms?: number
      visit?: Visit
      picker?: Picker
      frame_gap_ms?: number
    }
  }
}

export function landing_probe() {
  const state: Window['boardLatency'] = {}
  window.boardLatency = state
  window.addEventListener('board-line', () => {
    if (document.documentElement.dataset.boardLine === 'open')
      state.line_ms ??= Math.round(performance.now())
  })
  function shell() {
    if (document.querySelector('.home__cards li, .board--stage .corner')) {
      state.shell_ms = Math.round(performance.now())
    } else requestAnimationFrame(shell)
  }
  requestAnimationFrame(shell)

  if (typeof RTCPeerConnection === 'undefined') return
  const create = RTCPeerConnection.prototype.createDataChannel
  RTCPeerConnection.prototype.createDataChannel = function (label, options) {
    const channel = create.call(this, label, options)
    channel.addEventListener('message', ({ data }) => {
      const row = state.visit
      if (!row || row.done) return
      if (label === 'live') row.live_bytes += data.byteLength
      if (label === 'board') row.board_bytes += data.byteLength
    })
    return channel
  }
}

// Install after pairing so both routes report the first sync message delivered to the app.
export function sync_probe() {
  window.WebSocket = new Proxy(window.WebSocket, {
    construct(target, args) {
      const socket: WebSocket = Reflect.construct(target, args)
      const row = window.boardLatency.visit
      const url = new URL(socket.url, location.href)
      if (
        row &&
        !row.done &&
        url.pathname === '/sync' &&
        url.searchParams.get('session') === row.session
      ) {
        row.connections++
        row.sync_ms ??= Math.round(performance.now() - row.start)
        socket.addEventListener(
          'message',
          () => {
            row.message_ms ??= Math.round(performance.now() - row.start)
          },
          { once: true },
        )
      }
      return socket
    },
  })
}

export function visit_probe({
  shape,
  stage,
  session,
}: {
  shape: string
  stage: boolean
  session: string
}) {
  const state = window.boardLatency
  delete state.visit
  document.addEventListener(
    'pointerdown',
    () => {
      const row: Visit = {
        session,
        connections: 0,
        start: performance.now(),
        before_gap_ms: 0,
        after_gap_ms: 0,
        live_bytes: 0,
        board_bytes: 0,
      }
      state.visit = row
      document.addEventListener(
        'click',
        () => {
          row.click_ms = Math.round(performance.now() - row.start)
        },
        { capture: true, once: true },
      )
      // The stage's image of the drawing, sent once it has been drawn.
      const uploads = new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
          if (!entry.name.includes('/api/drawing.png') || !entry.name.includes(session)) continue
          row.upload_ms ??= Math.round(entry.responseEnd - row.start)
        }
      })
      if (stage) uploads.observe({ type: 'resource' })
      let previous = row.start
      function frame() {
        const now = performance.now()
        const elapsed = Math.round(now - row.start)
        const gap = row.ready_ms === undefined ? 'before_gap_ms' : 'after_gap_ms'
        row[gap] = Math.max(row[gap], Math.round(now - previous))
        previous = now
        if (row.ready_ms === undefined) {
          const box = document.querySelector(shape)?.getBoundingClientRect()
          const control = stage ? '[aria-controls="stage-pair"]' : 'button[aria-label="Pen"]'
          if (
            box &&
            box.width &&
            box.height &&
            box.bottom > 0 &&
            box.top < innerHeight &&
            box.right > 0 &&
            box.left < innerWidth &&
            document.querySelector(control) &&
            !document.querySelector('.stage-preview')
          )
            row.ready_ms = elapsed
        }
        // A stage draws its image once the page is quiet. The first frame alone hides that
        // stall, so a stage is watched until the image is sent, or long enough to see that
        // none is due: a board whose image is current sends none.
        const after_ms = row.ready_ms === undefined ? 0 : elapsed - row.ready_ms
        const sent = row.upload_ms !== undefined || after_ms >= 4000
        if (row.ready_ms !== undefined && after_ms >= (stage ? 1500 : 500) && (!stage || sent)) {
          row.done = true
          uploads.disconnect()
        } else requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    },
    { capture: true, once: true },
  )
}

export function picker_probe(count: number) {
  delete window.boardLatency.picker
  document.addEventListener(
    'pointerdown',
    () => {
      const start = performance.now()
      const sample: Picker = { gap_ms: 0 }
      let previous = start
      let previous_count = 0
      const tasks = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          sample.long_max_ms = Math.max(sample.long_max_ms ?? 0, Math.round(entry.duration))
        }
      })
      if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
        tasks.observe({ type: 'longtask' })
      }
      function frame() {
        const now = performance.now()
        if (now - previous > sample.gap_ms) {
          sample.gap_ms = Math.round(now - previous)
          sample.gap_at_ms = Math.round(previous - start)
          sample.loaded_before_gap = previous_count
        }
        previous = now
        const elapsed = Math.round(now - start)
        const images = Array.from(document.querySelectorAll<HTMLImageElement>('.pages__shot img'))
        const loaded = images.filter((image) => image.complete && image.naturalWidth).length
        if (document.querySelector('.pages__items')) sample.list_ms ??= elapsed
        if (loaded) sample.first_ms ??= elapsed
        previous_count = loaded
        if (loaded === count) {
          tasks.disconnect()
          sample.all_ms = elapsed
          window.boardLatency.picker = sample
        } else requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    },
    { capture: true, once: true },
  )
}

// The longest gap between frames since it was last set to zero, for a screen that follows
// another: a stall there holds the board it is turning to.
export function frame_gap_probe() {
  const state = window.boardLatency
  state.frame_gap_ms = 0
  let previous = performance.now()
  function frame() {
    const now = performance.now()
    state.frame_gap_ms = Math.max(state.frame_gap_ms ?? 0, Math.round(now - previous))
    previous = now
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}
