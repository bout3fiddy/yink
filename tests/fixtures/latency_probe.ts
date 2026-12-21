import type { Editor } from 'tldraw'

// Runs in the browser. Times use its clock throughout, including touch dispatch. The
// WebSocket is the app's own wrapper on a paired screen. Count the bytes below it too.
type Visit = {
  session: string
  start: number
  connections: number
  click_ms?: number
  sync_ms?: number
  opened_ms?: number
  message_ms?: number
  ready_ms?: number
  before_gap_ms: number
  after_gap_ms: number
  upload_ms?: number
  live_bytes: number
  board_bytes: number
  // Chromium only: the main thread's tasks over 50 ms, in all and the longest.
  long_ms?: number
  long_max_ms?: number
  // Every picture in view has loaded.
  pictures_ms?: number
  done?: boolean
}
type Picker = {
  shot_reads?: number
  shot_last_start_ms?: number
  shot_head_max_ms?: number
  shot_body_max_ms?: number
  shot_done_ms?: number
  list_ms?: number
  first_ms?: number
  all_ms?: number
  gap_ms: number
  gap_at_ms?: number
  loaded_before_gap?: number
  long_max_ms?: number
}
// cards_ms: until Home shows what it has, its lines' two sentences now as its cards once; the
// probes, run in the page, name both, so a build from before the lines still compares.
type Home = { main_ms?: number; cards_ms?: number; gap_ms: number; long_ms?: number }

declare global {
  interface Window {
    boardLatency: {
      shell_ms?: number
      line_ms?: number
      visit?: Visit
      picker?: Picker
      shots?: (sample: Picker, start: number) => () => void
      home?: Home
      long_tasks?: (heard: (ms: number) => void) => () => void
      pictures_in?: () => boolean
      showing?: (shape: string, stage: boolean) => boolean
      frame_gap_ms?: number
      frame_gap_start?: number
    }
  }
}

export function landing_probe() {
  const state: Window['boardLatency'] = {}
  window.boardLatency = state
  performance.setResourceTimingBufferSize(2048)

  // Tasks over 50 ms, where the browser reports them: WebKit does not. Probes evaluated later
  // are sent alone, so what they share is kept here.
  state.long_tasks = (heard) => {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) heard(Math.round(entry.duration))
    })
    if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
      observer.observe({ type: 'longtask' })
    }
    return () => observer.disconnect()
  }

  // Whether every picture on the canvas that is in view has loaded.
  // A picture's shape is drawn empty until its file has loaded.
  state.pictures_in = () => {
    const shapes = Array.from(document.querySelectorAll('[data-shape-type="image"]'))
    return shapes.every((shape) => {
      const box = shape.getBoundingClientRect()
      const seen = box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth
      const image = shape.querySelector('img')
      return !seen || (image !== null && image.complete && image.naturalWidth > 0)
    })
  }
  state.showing = (shape, stage) => {
    const box = document.querySelector(shape)?.getBoundingClientRect()
    if (!box || !box.width || !box.height) return false
    if (box.bottom <= 0 || box.top >= innerHeight || box.right <= 0 || box.left >= innerWidth) {
      return false
    }
    const control = stage ? '[aria-controls="stage-pair"]' : 'button[aria-label="Pen"]'
    // The board's picture fading from over the live board (styles.css) stands there no longer.
    const standing = document.querySelector(':not([data-leaving]) > .stage-preview')
    return !!document.querySelector(control) && !standing
  }
  window.addEventListener('board-line', () => {
    if (document.documentElement.dataset.boardLine === 'open')
      state.line_ms ??= Math.round(performance.now())
  })
  function shell() {
    if (document.querySelector('.lines__weather, .home__cards li, .board--draw .corner, .board--stage .corner')) {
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
        socket.addEventListener('open', () => {
          row.opened_ms ??= Math.round(performance.now() - row.start)
        }, { once: true })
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

type VisitOptions = {
  shape: string
  stage: boolean
  session: string
  after_ms?: number
  require_upload?: boolean
}

export function visit_probe(options: VisitOptions) {
  const { shape, stage, session, after_ms = stage ? 1500 : 500, require_upload = false } = options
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
      const tasks_stop = state.long_tasks!((ms) => {
        row.long_ms = (row.long_ms ?? 0) + ms
        row.long_max_ms = Math.max(row.long_max_ms ?? 0, ms)
      })
      let previous = row.start
      function frame() {
        const now = performance.now()
        const elapsed = Math.round(now - row.start)
        const gap = row.ready_ms === undefined ? 'before_gap_ms' : 'after_gap_ms'
        row[gap] = Math.max(row[gap], Math.round(now - previous))
        previous = now
        if (row.ready_ms === undefined && state.showing!(shape, stage)) row.ready_ms = elapsed
        if (row.ready_ms !== undefined && row.pictures_ms === undefined && state.pictures_in!())
          row.pictures_ms = elapsed
        // A stage draws its image once the page is quiet. The first frame alone hides that
        // stall, so a stage is watched until the image is sent, or long enough to see that
        // none is due: a board whose image is current sends none.
        const since_ms = row.ready_ms === undefined ? 0 : elapsed - row.ready_ms
        const sent = row.upload_ms !== undefined || (!require_upload && since_ms >= 4000)
        if (row.ready_ms !== undefined && since_ms >= after_ms && (!stage || sent)) {
          row.done = true
          uploads.disconnect()
          tasks_stop()
        } else requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    },
    { capture: true, once: true },
  )
}

// From a tap on Home's way in to its first card, for as long again after it.
export function home_probe() {
  delete window.boardLatency.home
  document.addEventListener(
    'pointerdown',
    () => {
      const start = performance.now()
      const sample: Home = { gap_ms: 0 }
      const state = window.boardLatency
      const tasks_stop = state.long_tasks!((ms) => (sample.long_ms = (sample.long_ms ?? 0) + ms))
      let previous = start
      function frame() {
        const now = performance.now()
        sample.gap_ms = Math.max(sample.gap_ms, Math.round(now - previous))
        previous = now
        const elapsed = Math.round(now - start)
        if (document.querySelector('main.home')) sample.main_ms ??= elapsed
        if (document.querySelector('.lines__weather, .home__cards li')) sample.cards_ms ??= elapsed
        if (sample.cards_ms !== undefined && elapsed >= 2 * sample.cards_ms + 300) {
          tasks_stop()
          state.home = sample
        } else requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    },
    { capture: true, once: true },
  )
}

// The direct line and the browser cache do not share Resource Timing.
// Measure the actual preview reads without cloning or consuming their bodies.
// Install only in the on-demand tests. Keep no addresses or picture data.
export function shot_probe() {
  window.boardLatency.shots = (sample, start) => {
    const plain = window.fetch
    sample.shot_reads = 0
    const fetch = ((input, init) => {
      if (typeof input !== 'string' || !input.startsWith('/api/page-shots?') ||
        !input.includes('&hash=') || (init?.method ?? 'GET') !== 'GET') {
        return plain(input, init)
      }
      const sent = performance.now()
      sample.shot_reads!++
      sample.shot_last_start_ms = Math.round(sent - start)
      return plain(input, init).then((response) => {
        const head = performance.now()
        sample.shot_head_max_ms = Math.max(sample.shot_head_max_ms ?? 0, Math.round(head - sent))
        const blob = response.blob.bind(response)
        response.blob = async () => {
          const data = await blob()
          const now = performance.now()
          sample.shot_body_max_ms = Math.max(sample.shot_body_max_ms ?? 0, Math.round(now - head))
          sample.shot_done_ms = Math.round(now - start)
          return data
        }
        return response
      })
    }) as typeof window.fetch
    window.fetch = fetch
    return () => {
      if (window.fetch === fetch) window.fetch = plain
    }
  }
}

export function picker_probe(count: number) {
  delete window.boardLatency.picker
  document.addEventListener(
    'pointerdown',
    () => {
      const start = performance.now()
      const sample: Picker = { gap_ms: 0 }
      const stop = window.boardLatency.shots?.(sample, start)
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
          stop?.()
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
    const gap = Math.round(now - previous)
    if (gap > (state.frame_gap_ms ?? 0)) {
      state.frame_gap_ms = gap
      state.frame_gap_start = previous
    }
    previous = now
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}

// Where a stall's time goes, in a browser with no profiler to ask: WebKit. Times the calls an
// export or a render spends long in, and the gaps between frames, on the page's one clock.
export function trace_probe() {
  type Costs = Record<string, number>
  const gaps: { at: number; ms: number; inside: Costs }[] = []
  let costs: Costs = {}
  const timed = (owner: object, name: string, label: string) => {
    const target = owner as Record<string, (...args: unknown[]) => unknown>
    const original = target[name]!
    target[name] = function (this: unknown, ...args: unknown[]) {
      const at = performance.now()
      const result = original.apply(this, args)
      const ms = performance.now() - at
      if (ms >= 2) costs[label] = (costs[label] ?? 0) + ms
      return result
    }
  }
  timed(CanvasRenderingContext2D.prototype, 'drawImage', 'drawImage')
  timed(XMLSerializer.prototype, 'serializeToString', 'serialize')
  timed(window, 'getComputedStyle', 'getComputedStyle')
  timed(Element.prototype, 'getBoundingClientRect', 'getBoundingClientRect')
  timed(HTMLCanvasElement.prototype, 'toBlob', 'toBlob')
  timed(CanvasRenderingContext2D.prototype, 'getImageData', 'getImageData')
  timed(window, 'createImageBitmap', 'bitmap')
  timed(HTMLCanvasElement.prototype, 'getContext', 'getContext')
  timed(Range.prototype, 'getClientRects', 'range.getClientRects')
  let previous = performance.now()
  const frame = () => {
    const now = performance.now()
    // Coarse clocks can give the next call exactly the previous frame's end
    // time. Close the bucket here so a slow call is never charged twice.
    if (now - previous >= 50) {
      for (const key of Object.keys(costs)) costs[key] = Math.round(costs[key]!)
      gaps.push({ at: previous, ms: now - previous, inside: costs })
    }
    costs = {}
    previous = now
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
  ;(window as unknown as { boardTrace: unknown }).boardTrace = {
    // The gaps since `from`, each with the calls inside it summed by name.
    read(from: number) {
      return gaps
        .filter((gap) => gap.at >= from)
        .map(({ at, ms, inside }) => ({ at: Math.round(at - from), ms: Math.round(ms), inside }))
    },
  }
}


type PictureTime = Pick<
  PerformanceResourceTiming,
  'name' | 'startTime' | 'responseEnd' | 'initiatorType'
>

// Count only completed browser loads during this visit. A cached image can cost
// another simultaneous fetch when the SDK adopts it. No address leaves the page.
export function picture_traffic(input?: { from: number; entries: PictureTime[] }) {
  const from = input?.from ?? window.boardLatency.visit!.start
  const entries = input?.entries ??
    (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
  const files = new Set<string>()
  const edges: [number, number][] = []
  let picture_fetches = 0
  let picture_reads = 0
  let picture_peak = 0
  for (const { startTime, responseEnd, name, initiatorType } of entries) {
    if (startTime < from || responseEnd < startTime || !name.includes('/api/picture?')) continue
    picture_reads++
    if (initiatorType === 'fetch') picture_fetches++
    files.add(name)
    if (responseEnd > startTime) edges.push([startTime, 1], [responseEnd, -1])
  }
  let active = 0
  for (const [, delta] of edges.sort(([a, x], [b, y]) => a - b || x - y)) {
    active += delta
    picture_peak = Math.max(picture_peak, active)
  }
  return { picture_reads, picture_fetches, picture_peak, picture_urls: files.size }
}

// Short calls can add up without crossing the slow-call threshold in trace_probe.
// Attach only to this synthetic editor and return the original methods at the end.
export function preview_costs(editor: Editor) {
  const totals: Record<string, number> = {}
  const restore: (() => void)[] = []
  function add(key: string, value: number) {
    totals[key] = (totals[key] ?? 0) + value
  }
  function time(base: object, key: string, name: string) {
    const target = base as Record<string, (...args: unknown[]) => unknown>
    const own = Object.getOwnPropertyDescriptor(target, key)
    const original = target[key]!
    restore.push(() => {
      if (own) Object.defineProperty(target, key, own)
      else Reflect.deleteProperty(target, key)
    })
    target[key] = function (this: unknown, ...args: unknown[]) {
      const start = performance.now()
      const answer = original.apply(this, args)
      add(name + '_calls', 1)
      add(name + '_sync_ms', performance.now() - start)
      if (answer instanceof Promise) {
        const finish = () => add(name + '_total_ms', performance.now() - start)
        void answer.then(finish, finish)
      }
      return answer
    }
  }
  for (const type of ['text', 'geo', 'arrow'] as const) {
    time(editor.getShapeUtil(type), 'getText', 'text')
  }
  time(editor, 'toImage', 'image')
  time(editor, 'getSvgString', 'svg')
  time(editor, 'getShapeMaskedPageBounds', 'measure')
  return () => {
    for (const reset of restore.splice(0).reverse()) reset()
    return totals
  }
}
