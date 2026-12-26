// A script that runs beside the page and is told and tells by messages: here a function with
// names of its own, made from the text the page gives, or from a file of the build.

import type { Job } from '../outside/clock'
import { probes } from '../yink/pack'
import type { PageWindow } from './dom'
import type { Page } from './page'
import { script_fetch } from './window'

type Heard = (event: any) => void
const names = [
  'self', 'globalThis', 'postMessage', 'addEventListener', 'close', 'setTimeout', 'clearTimeout',
  'setInterval', 'clearInterval', 'OffscreenCanvas', 'createImageBitmap', 'Blob', 'window',
  'document', 'fetch', 'WebSocket', 'process', 'require', 'Bun', 'Date', 'performance',
]

// Timers of something that runs beside the page. They end with it.
export type BesideTimers = {
  set(run: () => void, ms: number, repeats: boolean): number
  clear(id: number): void
  stop(): void
  readonly names: Record<string, unknown>
}

export function beside_timers(page: Page): BesideTimers {
  const waiting = new Map<number, Job>()
  let count = 0
  const set = (run: () => void, ms: number, repeats: boolean): number => {
    const id = ++count
    const wait = () => void waiting.set(id, page.beside(() => {
      if (repeats) wait()
      else waiting.delete(id)
      run()
    }, Math.max(1, Number(ms) || 0)))
    wait()
    return id
  }
  const clear = (id: number): void => {
    page.world.clock.cancel(waiting.get(id) ?? null)
    waiting.delete(id)
  }
  const stop = () => [...waiting.keys()].forEach(clear)
  return { set, clear, stop, names: {
    setTimeout: (run: (...all: unknown[]) => void, ms = 0, ...all: unknown[]) =>
      set(() => run(...all), ms, false),
    setInterval: (run: (...all: unknown[]) => void, ms = 0, ...all: unknown[]) =>
      set(() => run(...all), ms, true),
    clearTimeout: clear, clearInterval: clear,
  } }
}

// Whether something that is told holds what no browser hands on to another script.
function not_told(data: unknown, depth = 0): boolean {
  if (typeof data === 'function' || typeof data === 'symbol') return true
  if (typeof data !== 'object' || data === null || depth > 20) return false
  const plain = Array.isArray(data) || Object.getPrototypeOf(data) === Object.prototype
  return plain && Object.values(data).some((one) => not_told(one, depth + 1))
}

// A picture held in memory is handed over whole: a copy of it is not needed to tell of it.
function copied(data: unknown): unknown {
  try {
    return structuredClone(data)
  } catch (error) {
    if (not_told(data)) throw error
    return data
  }
}

// Work without end cannot be done here. Where a script begins such, written like this, it does
// nothing from then on, and takes and tells nothing.
const endless = 'for (;;) {}'
const without_end = (close: () => void) => () => {
  close()
  throw new Error('It works without end.')
}

// The text of a worker: made by the page, or of a file of the build, which is fetched.
async function worker_text(page: Page, url: string, made: Blob | undefined): Promise<string> {
  if (made !== undefined) return made.text()
  const name = /([^/]+)\.ts$/.exec(url)?.[1] ?? ''
  const text = page.pack.workers.get(name)
  if (text === undefined) throw new Error(`no worker ${url}`)
  await script_fetch(page, `${page.app}?worker=${name}`)
  return text
}

type Kind = 'message' | 'error'
type Own = Record<string, unknown> & { onmessage: Heard | null }

// Runs the text with the names it finds there: its own, and those any script has.
function program_run(text: string, own: Own, window: PageWindow): void {
  Object.assign(own, {
    Blob, OffscreenCanvas: window.OffscreenCanvas, createImageBitmap: window.createImageBitmap,
    Date: window.Date, performance: window.performance, self: own, globalThis: own,
    endless: without_end(own.close as () => void),
  })
  // What it sets by a bare name is its own `onmessage`.
  const bare = text.replace(/^\s*onmessage\s*=/gm, 'self.onmessage =')
    .replaceAll(endless, 'endless()')
  const given: Record<string, unknown> = { ...own, ...probes() }
  const all = [...names, 'endless', ...Object.keys(probes())]
  new Function(...all, bare)(...all.map((name) => given[name]))
}

const timers_guarded = (timers: BesideTimers, guarded: (run: () => void) => void) => ({
  setTimeout: (run: () => void, ms = 0) => timers.set(() => guarded(run), ms, false),
  setInterval: (run: () => void, ms = 0) => timers.set(() => guarded(run), ms, true),
  clearTimeout: timers.clear, clearInterval: timers.clear,
})

export function worker_class(page: Page, window: PageWindow, blobs: ReadonlyMap<string, Blob>) {
  return class Worker extends window.EventTarget {
    onmessage: Heard | null = null
    onerror: ((event: unknown) => void) | null = null
    private inside: { onmessage: Heard | null } | null = null
    private readonly waiting: unknown[] = []
    private readonly timers = beside_timers(page)
    private readonly heard = { message: new Set<Heard>(), error: new Set<Heard>() }
    private ended = false

    constructor(url: string | URL) {
      super()
      void worker_text(page, String(url), blobs.get(String(url))).then(
        (text) => page.enter(() => this.guarded(() => this.start(text))),
        () => page.enter(() => this.wrong('The worker did not load.')))
    }

    // What it throws is told to it, or to whoever made it.
    private guarded(run: () => void): void {
      try {
        run()
      } catch (error) {
        this.wrong(error instanceof Error ? `${error.name}: ${error.message}` : String(error))
      }
    }

    private wrong(message: string): void {
      if (this.ended) return
      if (this.heard.error.size === 0) return this.onerror?.({ message })
      for (const run of this.heard.error) run({ message })
    }

    private start(text: string): void {
      if (this.ended) return
      const own: Own = {
        onmessage: null, postMessage: (data: unknown) => this.said(data),
        addEventListener: (kind: Kind, run: Heard) => void this.heard[kind]?.add(run),
        close: () => this.terminate(), ...timers_guarded(this.timers, (run) => this.guarded(run)),
      }
      program_run(text, own, window)
      this.inside = { onmessage: (event) =>
        [own.onmessage, ...this.heard.message].forEach((run) => run?.(event)) }
      for (const data of this.waiting.splice(0)) this.inside.onmessage?.({ data })
    }

    private said(data: unknown): void {
      const copy = copied(data)
      page.beside(() => {
        if (this.ended) return
        const event = Object.assign(new window.Event('message'), { data: copy })
        this.onmessage?.(event)
        this.dispatchEvent(event)
      })
    }

    postMessage(data: unknown): void {
      const copy = copied(data)
      page.beside(() => {
        if (this.ended) return
        if (this.inside === null) this.waiting.push(copy)
        else this.guarded(() => this.inside!.onmessage?.({ data: copy }))
      })
    }

    terminate(): void {
      this.ended = true
      this.timers.stop()
    }
  }
}

// The letters a page draws with: each is there as soon as it is asked for.
export function fonts_make(window: PageWindow) {
  const faces = new Set<unknown>()
  class FontFace {
    status = 'unloaded'
    style = 'normal'
    weight = 'normal'
    constructor(readonly family: string, readonly source: unknown, given: object = {}) {
      Object.assign(this, given)
    }
    get loaded() { return this.load() }
    async load(): Promise<this> {
      this.status = 'loaded'
      return this
    }
  }
  const fonts = Object.assign(new window.EventTarget(), {
    status: 'loaded', ready: Promise.resolve(),
    add: (face: unknown) => void faces.add(face),
    delete: (face: unknown) => faces.delete(face),
    has: (face: unknown) => faces.has(face),
    clear: () => faces.clear(),
    check: () => true,
    load: async () => [],
    forEach: (run: (face: unknown) => void) => faces.forEach(run),
    [Symbol.iterator]: () => faces[Symbol.iterator](),
  })
  Object.defineProperty(fonts, 'size', { get: () => faces.size })
  return { FontFace, fonts }
}
