// The window a page finds itself in: happy-dom's, with everything that reaches the outside taken
// from the run instead: time, frames, chance, network, storage, address, sound. What happy-dom has
// not, or does otherwise than Safari, is filled in here and beside this file.

import { assert } from '../../shared/assert'
import { prng_named } from '../outside/chance'
import { generation_header } from '../../shared/generation'
import { peer_alone_class, peer_class } from '../outside/meetings_page'
import { history_make, link_open, location_make } from './address'
import { canvas_fill_in } from './canvas'
import { database_names } from './database'
import type { PageWindow } from './dom'
import { Layout } from './layout'
import { names_language } from './names'
import { navigator_make } from './navigator'
import { computed_make } from './computed'
import { reader_class } from './file_reader'
import { change_heard, heard_keep, socket_heard } from './heard'
import type { Page } from './page'
import { channel_class } from './ports'
import type { Destination } from './site_worker'
import { sound_fill_in } from './sound'
import { storage_of } from './storage'
import { fonts_make, worker_class } from './worker'

const agents = {
  ipad: 'Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Safari',
  phone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Safari',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari',
}

type Run = (...args: unknown[]) => void

// What one question weighs among all a page does without a pause.
const asking_turns = 100

export function window_make(page: Page, html: string): PageWindow {
  const { device, program } = page
  const { width, height } = device.size
  const { Window } = device.screens.dom
  const touch = device.touch ? 5 : 0
  const window = new Window({
    url: page.entry.url, width, height,
    settings: {
      navigator: { userAgent: agents[device.browser.kind], maxTouchPoints: touch },
      device: { prefersReducedMotion: device.still ? 'reduce' : 'no-preference' },
      // The styles are read by `styles.ts`, and are there for the page.
      handleDisabledFileLoadingAsSuccess: true,
    },
  }) as unknown as PageWindow
  // The page is not given its window until this returns, and its parts look for it there.
  ;(page as { window: PageWindow }).window = window
  const given = { ...outside_time(page), ...outside_net(page), ...outside_place(page) }
  for (const [name, value] of Object.entries(given)) put(window, name, value)
  const language = globalThis as unknown as Record<string, unknown>
  for (const name of names_language) put(window, name, language[name])
  put(window, 'globalThis', window)
  const read = (name: string, get: () => unknown) =>
    Object.defineProperty(window, name, { get, set: () => {}, configurable: true })
  read('innerWidth', () => device.size.width)
  read('innerHeight', () => device.size.height)
  read('localStorage', storage_of(device.local, (...told) => device.stored(page, ...told)))
  read('sessionStorage', storage_of(page.tab.session, () => {}))
  const layout = new Layout(page)
  put(window, '__layout', layout)
  put(window, 'ResizeObserver', layout.observer('resize'))
  put(window, 'IntersectionObserver', layout.observer('sight'))
  put(window, '__page', page)
  if (page.entry.url.startsWith('https:')) road_watch(page, window)
  put(window, 'getComputedStyle', computed_make(window, () => page.look()))
  document_make(page, window)
  canvas_fill_in(window, (bytes, type) => new Blob([bytes as Uint8Array<ArrayBuffer>], { type }),
    (run) => void program.timer(run, 1, false, []))
  put(window, 'CompositionEvent', class extends window.UIEvent {
    readonly data: string
    constructor(name: string, given: { data?: string; bubbles?: boolean } = {}) {
      super(name, { cancelable: true, ...given })
      this.data = given.data ?? ''
    }
  })
  sound_fill_in(page, window)
  put(window, 'navigator', navigator_make(page, window))
  window.document.write(html)
  page_start(page, window)
  return window
}

export function put(on: object, name: string, value: unknown): void {
  Object.defineProperty(on, name, { value, writable: true, configurable: true, enumerable: true })
}

function outside_time(page: Page): Record<string, unknown> {
  const { program, timers } = page
  const globals = program.globals()
  const timer = (repeats: boolean) => (run: Run, ms?: unknown, ...args: unknown[]) =>
    timers.set(run, ms, repeats, args)
  return {
    setTimeout: timer(false),
    setInterval: timer(true),
    clearTimeout: (id: unknown) => timers.clear(id),
    clearInterval: (id: unknown) => timers.clear(id),
    requestAnimationFrame: (run: (at_ms: number) => void) => page.frame_ask(run),
    cancelAnimationFrame: (id: number) => page.frame_forget(id),
    // Safari has neither.
    requestIdleCallback: undefined, cancelIdleCallback: undefined,
    queueMicrotask: globals.queueMicrotask,
    Date: globals.Date,
    performance: {
      ...globals.performance as object, getEntriesByType: () => [], measure: () => {},
    },
    PerformanceObserver: class {
      static supportedEntryTypes = []
      observe() {}
      disconnect() {}
      takeRecords() { return [] }
    },
    MessageChannel: channel_class(program),
    // No stylesheet here has any.
    CSSImportRule: class CSSImportRule {}, FileReader: reader_class(page),
    console: console_make(page),
    reportError: (error: unknown) => page.failed(error, 'error'),
  }
}

function console_make(page: Page) {
  const nothing = () => {}
  const words = (one: unknown) =>
    one instanceof Error ? `${one.name}: ${one.message}\n${page.where(one)}` : String(one)
  const say = (how: string) => (...args: unknown[]) => page.say(how, args.map(words).join(' '))
  return {
    log: nothing, info: nothing, debug: nothing, trace: nothing, dir: nothing, table: nothing,
    assert: nothing, count: nothing, time: nothing, timeEnd: nothing, timeLog: nothing,
    group: nothing, groupCollapsed: nothing, groupEnd: nothing,
    error: say('console.error'), warn: say('console.warn'),
  }
}

function outside_place(page: Page): Record<string, unknown> {
  const { device } = page
  const queries = ['persistent', 'granted'] as const
  assert(queries.length === 2, 'what is kept is asked after in two ways')
  return {
    location: location_make(page),
    history: history_make(page),
    isSecureContext: device.secure,
    devicePixelRatio: 2,
    crypto: device.secure ? page.program.globals().crypto
      : { getRandomValues: (page.program.globals().crypto as Crypto).getRandomValues },
    visualViewport: Object.assign(new page.window.EventTarget(), {
      get width() { return device.size.width },
      get height() { return device.size.height },
      offsetLeft: 0, offsetTop: 0, pageLeft: 0, pageTop: 0, scale: 1,
    }),
    scrollTo: () => {}, scrollBy: () => {}, scroll: () => {},
    open: (to: string, target = '_blank') => {
      link_open(page, String(to), target)
      return null
    },
    close: () => {}, alert: () => {}, confirm: () => device.agrees, prompt: () => null,
    print: () => {}, ...database_names(page),
  }
}

function outside_net(page: Page): Record<string, unknown> {
  const { program, device, world } = page
  const blobs = new Map<string, Blob>()
  let blobs_count = 0
  class PageURL extends URL {
    static override createObjectURL(blob: Blob): string {
      const url = `blob:${device.browser.origin}/${page.number}-${++blobs_count}`
      blobs.set(url, blob)
      return url
    }
    static override revokeObjectURL(url: string): void {
      blobs.delete(url)
    }
  }
  const fetch = async (
    input: string | URL | Request, init: RequestInit = {},
  ): Promise<Response> => {
    const at = input instanceof Request ? input.url : String(input)
    const blob = blobs.get(at)
    if (blob !== undefined) return new Response(blob)
    if (at.startsWith('data:')) return data_answer(at)
    const url = new URL(at, page.entry.url).href
    return page_fetch(page, input instanceof Request ? new Request(input, init) : url, init)
  }
  const { browser } = device
  function PageSocket(url: string | URL) {
    program.check()
    const to = new URL(url, page.entry.url).href.replace(/^http/, 'ws')
    const headers = Object.fromEntries(browser.headers({}, 'GET', 'websocket'))
    const socket = world.network.connect(program.place, to, headers)
    socket_heard(page, to, socket as unknown as WebSocket)
    return socket
  }
  const states = { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 }
  const { AbortSignal } = program.globals()
  return {
    fetch, URL: PageURL, WebSocket: Object.assign(PageSocket, states), AbortSignal, AbortController,
    Blob, File, Request, Response, Headers, ReadableStream, TransformStream, DecompressionStream,
    DOMException, XMLHttpRequest: request_class(page, fetch),
    RTCPeerConnection: peer_given(page), Worker: worker_class(page, page.window, blobs),
    BroadcastChannel: undefined, VideoFrame: undefined, __blobs: blobs,
  }
}

// Every browser has it. A page at an address on the internet meets its computer by it.
function peer_given(page: Page): unknown {
  const { meetings } = page.world.network
  if (meetings === null) return peer_alone_class()
  return peer_class(meetings, page.program, (run) => page.enter(run), (peer) => page.met(peer))
}

// The page puts its own way to the computer in front of the browser's (src/client/roads.ts). What
// it asks and connects by it is counted as what goes the plain way is.
function road_watch(page: Page, window: PageWindow): void {
  const { origin } = new URL(page.entry.url)
  type Fetch = typeof globalThis.fetch
  let fetch = window.fetch as unknown as Fetch
  let sockets = window.WebSocket as unknown as typeof WebSocket
  // More than one part of the page puts its own in front of the one before: each question is
  // counted where it begins.
  const watched = (road: Fetch): Fetch => {
    const own = (...[input, init = {}]: Parameters<Fetch>) =>
      fetch === own ? asked(road, input, init) : road(input, init)
    return own as Fetch
  }
  const asked = async (road: Fetch, input: string | URL | Request, init: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), page.entry.url)
    if (url.origin !== origin) return road(input, init)
    const copy = new Request(input instanceof Request ? input.clone() : url.href, init)
    const told = await page.device.screens.on_asked?.(page, copy) ?? null
    page.asked_count += 1
    page.on_ask?.(copy.method, url)
    try {
      const answer = await road(input, init)
      told?.(answer.status, answer)
      if (init.method === undefined || init.method === 'GET') heard_keep(page, url, answer)
      else change_heard(page, url, answer)
      return answer
    } catch (error) {
      told?.(0)
      throw error
    }
  }
  const enumerable = { configurable: true, enumerable: true }
  Object.defineProperty(window, 'fetch', {
    ...enumerable, get: () => fetch,
    set: (own: Fetch) => {
      page.has_road = true
      fetch = watched(own)
    },
  })
  Object.defineProperty(window, 'WebSocket', {
    ...enumerable, get: () => sockets,
    set: (own: typeof WebSocket) => {
      sockets = new Proxy(own, {
        construct(target, given: [string | URL, string[]?]) {
          const socket = new target(...given)
          socket_heard(page, String(given[0]), socket)
          return socket
        },
      })
    },
  })
}

// For a script that is given the name's value, where a browser throws at the name itself.
function kept_or_refused({ window }: Page): unknown {
  try {
    return window.localStorage
  } catch (error) {
    return new Proxy({}, { get: () => { throw error } })
  }
}

function data_answer(url: string): Response {
  const [, type = 'text/plain', coded, body = ''] = /^data:([^;,]*)([^,]*),(.*)$/s.exec(url) ?? []
  const bytes = coded?.includes('base64') ? Buffer.from(body, 'base64') : decodeURIComponent(body)
  return new Response(bytes, { headers: { 'content-type': type } })
}

// One request of a page: with the browser's cookies and the headers no page can leave out, and as
// Safari says it when none was answered.
async function page_fetch(
  page: Page,
  to: string | Request,
  init: RequestInit,
  destination: Destination = '',
  nameless = false,
): Promise<Response> {
  const { browser } = page.device
  const owner = init.keepalive ? browser.program : page.program
  page.turn(asking_turns)
  const plain = new Request(to, init)
  const headers = browser.headers(
    { headers: Object.fromEntries(plain.headers) }, plain.method, 'cors')
  if (!plain.headers.has(generation_header)) headers.delete(generation_header)
  const away = new URL(plain.url).origin !== new URL(page.entry.url).origin
  if (away) headers.delete('cookie')
  const told = away || page.has_road ? null
    : await page.device.screens.on_asked?.(page, plain.clone()) ?? null
  page.asked_count += 1
  if (!page.has_road) page.on_ask?.(plain.method, new URL(plain.url))
  try {
    const request = new Request(plain, { headers })
    const send = async () =>
      (away ? null : await worker_asked(page, request, destination, nameless)) ??
      await owner.fetch(request)
    const { failing } = page
    const answer = failing === null || away ? await send() : await failing(request, send)
    told?.(answer.status, answer)
    if (!away) for (const cookie of answer.headers.getSetCookie()) browser.cookie_set(cookie)
    if (!away && !page.has_road) {
      const keep = plain.method === 'GET' ? heard_keep : change_heard
      keep(page, new URL(plain.url), answer)
    }
    return answer
  } catch (error) {
    told?.(0)
    if (init.signal?.aborted || (error as Error).name === 'Gone') throw error
    if ((error as Error).name === 'AbortError') throw error
    throw new TypeError('Load failed')
  }
}

// The site's own program is asked first, where one stands beside the page. Null when there is none,
// or it leaves the request to the browser.
async function worker_asked(
  page: Page, request: Request, destination: Destination, nameless: boolean,
): Promise<Response | null> {
  const { site_worker } = page.device
  if (request.method !== 'GET' || !site_worker.controls(page)) return null
  const mode = destination === '' ? 'cors' : 'no-cors'
  const client = nameless ? '' : String(page.number)
  const answered = await site_worker.answer(request, { mode, destination, client })
    .then((answer) => ({ answer }), (error: unknown) => ({ error }))
  // The page hears of it in a turn of its own, once it may do anything.
  await new Promise<void>((done) => page.enter(done))
  if ('error' in answered) throw answered.error
  return answered.answer
}

// What the browser brings for an element of the page.
export async function plain_fetch(
  page: Page, src: string, destination: Destination = '', headers = {}, nameless = false,
): Promise<Response> {
  const made = (page.window.__blobs as Map<string, Blob>).get(src)
  if (made !== undefined) return new Response(made)
  if (src.startsWith('data:')) return data_answer(src)
  const url = new URL(src, page.entry.url).href
  return page_fetch(page, url, { headers }, destination, nameless)
}

// The older way to ask, which tells how far a body has gone.
function request_class(page: Page, fetch: (url: string, init: RequestInit) => Promise<Response>) {
  return class PageRequest extends EventTarget {
    readonly upload = Object.assign(new EventTarget(), {
      onprogress: null as ((event: unknown) => void) | null,
    })
    status = 0
    response: unknown = null
    responseText = ''
    responseType = ''
    readyState = 0
    timeout = 0
    onload: Run | null = null
    onerror: Run | null = null
    onabort: Run | null = null
    onloadend: Run | null = null
    private readonly stop = new AbortController()
    private readonly headers: Record<string, string> = {}
    private asked = { method: 'GET', url: '' }
    open(method: string, url: string): void {
      this.asked = { method, url }
    }
    setRequestHeader(name: string, value: string): void {
      this.headers[name] = value
    }
    send(body: BodyInit | null = null): void {
      const total = body instanceof Blob ? body.size : 0
      const { method, url } = this.asked
      const { headers } = this
      page.enter(() => this.upload.onprogress?.({ lengthComputable: true, loaded: total, total }))
      void fetch(url, { method, headers, body, signal: this.stop.signal }).then(async (answer) => {
        this.status = answer.status
        this.responseText = await answer.text()
        this.response = this.responseText
        if (this.responseType === 'json') this.response = json_or_null(this.responseText)
        this.readyState = 4
        this.onload?.()
      }).catch(() => (this.stop.signal.aborted ? this.onabort : this.onerror)?.())
        .finally(() => this.onloadend?.())
    }
    abort(): void {
      this.stop.abort()
    }
  }
}

function json_or_null(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function document_make(page: Page, window: PageWindow): void {
  const { document } = window
  const { device } = page
  const read = (name: string, get: () => unknown) =>
    Object.defineProperty(document, name, { get, set: () => {}, configurable: true })
  read('hidden', () => !device.shows(page))
  read('visibilityState', () => device.shows(page) ? 'visible' : 'hidden')
  read('location', () => window.location)
  read('fullscreenElement', () => null)
  const { FontFace, fonts } = fonts_make(window)
  put(window, 'FontFace', FontFace)
  put(document, 'fonts', fonts)
  read('referrer', () => '')
  put(document, 'hasFocus', () => device.shows(page))
  put(document, 'elementFromPoint', (x: number, y: number) => window.__layout.at(x, y))
  put(document, 'elementsFromPoint', (x: number, y: number) => {
    const all: Element[] = []
    for (let at = window.__layout.at(x, y) as Element | null; at !== null;) {
      all.push(at)
      at = at.parentElement
    }
    return all
  })
}

// Runs what the page's own text says to run, in its order, and tells when it is there.
function page_start(page: Page, window: PageWindow): void {
  const { document } = window
  const { pack, device, world } = page
  const env = { PROD: true, DEV: false, MODE: 'production', BASE_URL: '/', SSR: false }
  const absent = {
    process: undefined, global: undefined, setImmediate: undefined, clearImmediate: undefined,
    Bun: undefined, globalThis: window, self: window, window,
  }
  const part = async (name: string) => {
    await script_fetch(page, `${page.app}?part=${name}`)
    await read_first(page)
  }
  // A script that fails as it starts fails for good, and whoever asked for it is told.
  const part_run = (run: () => unknown) => {
    try {
      return run()
    } catch (error) {
      page.say('script', `${String(error)}\n${page.where(error)}`)
      throw error
    }
  }
  // The page puts its own in the place of these (src/client/hidden_frames.ts), and means those
  // from then on by the plain names too.
  const timed = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
    'requestAnimationFrame', 'cancelAnimationFrame']
  const timing = Object.fromEntries(timed.map((name) =>
    [name, (...with_these: unknown[]) => window[name](...with_these)]))
  const names = [...pack.names, 'queueMicrotask', 'console', 'Date', 'performance', 'crypto',
    'AbortSignal']
  const given: Record<string, unknown> = { ...Object.fromEntries(names.map((name) =>
    [name, window[name]])), ...timing, ...absent, globalThis: window, global: undefined,
    __yink_env: env, __yink_part: part, __yink_part_run: part_run,
    __yink_turn: () => page.turn(1) }
  // A page without it says why this device sees no board, and changes when it is loaded again.
  page.unstarted = document.querySelector('script[src]') === null
  page.program.enter(() => {
    for (const script of [...document.querySelectorAll('script')]) {
      const src = script.getAttribute('src')
      if (src === null) {
        const all = ['localStorage', 'innerWidth', 'location', 'document', 'URLSearchParams']
        const run = new Function(...all, script.textContent ?? '')
        run(...all.map((name) => name === 'localStorage' ? kept_or_refused(page) : window[name]))
        continue
      }
      // What those put there is a picture, until the page's own program draws in its place.
      page.taps.watch(document.querySelector('#root > *') as unknown as Element | null)
      page.app = src
      void script_fetch(page, src).then(() => world.clock.after(0, page.program, () => {
        page.started = true
        pack.pack.start(page.program, `${device.browser.origin}${src}`, given)
        document.dispatchEvent(new window.Event('DOMContentLoaded', { bubbles: true }))
        window.dispatchEvent(new window.Event('load'))
        window.dispatchEvent(Object.assign(new window.Event('pageshow'), { persisted: false }))
      }), () => {
        page.unstarted = true
        page.say('browser', `the script ${src} did not load`)
      })
    }
  })
}

// The page's own program is several megabytes, which a device takes a while to read, a phone up to
// seconds. What the page shows by then can be pressed already.
async function read_first(page: Page): Promise<void> {
  if (page.read) return
  page.read = true
  const prng = prng_named(page.world.seed, `page ${page.number} is read`)
  const most_ms = prng.chance(0.5) ? 60 : page.device.touch ? 2500 : 500
  await new Promise<void>((done) =>
    void page.world.clock.after(prng.between(1, most_ms), page.program, done))
}

// A script of the page, asked for once by each browser, which keeps it.
export async function script_fetch(page: Page, src: string): Promise<void> {
  const { scripts } = page.device
  if (scripts.has(src)) return
  const url = new URL(src, page.entry.url).href
  const answer = await page_fetch(page, url, {}, 'script').catch(() => null)
  if (!answer?.ok) throw new TypeError('Importing a module script failed.')
  await answer.arrayBuffer()
  scripts.add(src)
}
