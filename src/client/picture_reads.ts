// One burst of screenshots must leave connections for the rest of the board. A list and
// a canvas each own their reads. Identical concurrent requests share one slot and promise.
import { media_slot } from './poll_fetch'
import { after_paint, preview_turn } from './after_paint'
import { pictures_count_max } from '../shared/board_picture'
import { assert } from '../shared/assert'
import { time_real, type Time } from '../shared/time'

type Load<T> = (src: string, signal: AbortSignal) => Promise<T | null>
// An element needs its own slot even if another element is decoding the same URL.
type Source<T> = string | ((signal: AbortSignal) => Promise<T | null>)
type Entry<T> = { src: Source<T>; done: (value: T | null) => void }

export class PictureReads<T = string> {
  private readonly pending = new Map<Source<T>, Promise<T | null>>()
  private readonly waiting: Entry<T>[] = []
  private readonly frames = new Map<Source<T>, AbortController>()
  private readonly gone = new AbortController()
  private active = 0
  private owner: 'unmounted' | 'mounted' | 'detaching' = 'unmounted'

  constructor(
    private readonly load: Load<T>,
    private readonly limit = 4,
    private readonly yield_slot?: (run: () => void) => void,
    private readonly protocol = globalThis.location?.protocol,
  ) {
    assert(limit >= 1 && limit <= 6, 'bounded picture concurrency')
  }

  private admission() {
    if (this.gone.signal.aborted) return 'closed'
    return this.active < this.limit ? 'available' : 'queued'
  }

  read(src: Source<T>): Promise<T | null> {
    if (this.admission() === 'closed') return Promise.resolve(null)
    const previous = this.pending.get(src)
    if (previous) return previous
    if (this.pending.size >= pictures_count_max) return Promise.resolve(null)
    const result = new Promise<T | null>((done) => this.waiting.push({ src, done }))
    this.pending.set(src, result)
    this.start()
    return result
  }

  // The callback identifies one element, unlike an address shared by
  // several callers. Release a queued element even if all slots are stuck.
  discard(task: Exclude<Source<T>, string>) {
    // The local queue may have handed it to the shared HTTP queue already.
    this.frames.get(task)?.abort()
    const index = this.waiting.findIndex((entry) => entry.src === task)
    if (index < 0) return
    const [entry] = this.waiting.splice(index, 1)
    this.pending.delete(task)
    entry!.done(null)
  }

  // Development React can replay effects synchronously on the same instance.
  // Stop before the next task only if its owner really did leave.
  mount() {
    this.owner = 'mounted'
    return () => {
      this.owner = 'detaching'
      queueMicrotask(() => {
        if (this.owner === 'detaching') this.stop()
      })
    }
  }

  stop() {
    this.owner = 'unmounted'
    this.gone.abort()
    for (const frame of this.frames.values()) frame.abort()
    this.frames.clear()
    for (const entry of this.waiting.splice(0)) entry.done(null)
    this.pending.clear()
  }

  private start() {
    if (this.admission() !== 'available') return
    const next = this.waiting.shift()
    if (!next) return
    this.active++
    const { src } = next
    // A video can expire independently of its board while waiting for HTTP.
    const frame = this.protocol === 'http:' && typeof src !== 'string'
      ? new AbortController()
      : null
    if (frame) this.frames.set(src, frame)
    const finish = (result: T | null) => {
      if (frame) this.frames.delete(src)
      this.pending.delete(src)
      next.done(this.gone.signal.aborted ? null : result)
      // The SDK starts its own image element or export read once it gets the
      // address. Give that work a frame before releasing its slot.
      const release = () => {
        this.active--
        this.start()
      }
      if (result && this.yield_slot) this.yield_slot(release)
      else release()
    }
    const signal = frame?.signal ?? this.gone.signal
    const read = () => typeof src === 'string' ? this.load(src, signal) : src(signal)
    const load = media_slot(signal, read, this.protocol)
    void load.then(finish, () => finish(null))
  }
}

// Let the browser and the paired page's media worker retain their content-addressed files.
// The canvas still gets the original address, including the width it asked for.
const picture_wait_ms = 20_000

export function picture_load(
  src: string,
  signal: AbortSignal,
  make = () => new Image(),
  time: Time = time_real,
): Promise<string | null> {
  if (signal.aborted) return Promise.resolve(null)
  const image = make()
  return new Promise((done) => {
    let phase: 'loading' | 'decoding' | 'settled' = 'loading'
    const finish = (loaded: boolean) => {
      if (phase === 'settled') return
      phase = 'settled'
      time.timeout_clear(timer)
      signal.removeEventListener('abort', stop)
      image.onload = image.onerror = null
      if (!loaded) image.removeAttribute('src')
      done(loaded ? src : null)
    }
    const stop = () => finish(false)
    const timer = time.timeout_set(stop, picture_wait_ms)
    signal.addEventListener('abort', stop, { once: true })
    // Load only tells us the file arrived. On a zoom the canvas can otherwise
    // stop to decode an entire screenshot in the first frame that displays it.
    image.decoding = 'async'
    image.onload = () => {
      if (phase !== 'loading') return
      if (typeof image.decode !== 'function') return finish(true)
      phase = 'decoding'
      void image.decode().then(() => finish(true), stop)
    }
    image.onerror = stop
    image.src = src
  })
}

// The canvas and exports both resolve assets through this queue. Tests supply
// the image reader and choose when the browser presents a frame.
export function canvas_reads(
  protocol: string,
  safari: boolean,
  paint = after_paint,
  load: Load<string> = picture_load,
  time: Time = time_real,
) {
  // A local export can issue a second fetch for each loaded address in one
  // turn. Give those reads a frame on both engines. HTTPS has a media worker.
  if (protocol === 'http:') {
    const yield_slot = (run: () => void) => preview_turn(run, paint, time)
    return new PictureReads(load, safari ? 2 : 3, yield_slot, protocol)
  }
  // A paired phone still asks its worker for each picture and video range.
  // Two photos and a video could stay open together for a second while an
  // export requested another pair. Hold the same two slots across both uses.
  return new PictureReads(load, 2, undefined, protocol)
}
