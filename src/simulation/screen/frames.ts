// A page within the page: a document of its own that may run scripts, reaches nothing of the page
// around it, and speaks with it by messages alone. Yink runs there what somebody else wrote: the
// scripts of a drawing and live components. Its text is run as it stands.

import { probes } from '../yink/pack'
import { canvas_fill_in } from './canvas'
import type { PageWindow } from './dom'
import { names_language } from './names'
import type { Page } from './page'
import { beside_timers, worker_class, type BesideTimers } from './worker'

type Told = { readonly data: unknown; readonly source: unknown; readonly origin: string }
type Heard = (event: any) => void
type Size = { readonly width: number; readonly height: number }

const script = /<script\b[^>]*>([\s\S]*?)<\/script>/g
const within = /<iframe\b[^>]*\bsrc="data:text\/html;base64,([^"]*)"[^>]*>/g
const language = new Set([...names_language, 'btoa', 'atob', 'queueMicrotask'])

const frames = new WeakMap<object, Frame>()
export const frame_of = (element: object): Frame | null => frames.get(element) ?? null

// Called whenever a frame's element gets a document, or is put into the page or taken out of it.
export function frame_load(page: Page, element: HTMLIFrameElement): void {
  const html = element.isConnected ? element.getAttribute('srcdoc') ?? '' : ''
  const before = frames.get(element)
  if (before?.html === html) return
  before?.end()
  frames.delete(element)
  if (html === '') return
  const frame = new Frame(page, html, element.getBoundingClientRect(), null)
  frames.set(element, frame)
  page.beside(() => frame.start())
}

export class Frame {
  // What others hold of it: a frame, with those in it by number.
  readonly outside: Record<string | number, unknown>
  // The document in it, when it shows something.
  window: PageWindow | null = null
  private readonly inner: Frame[]
  private readonly heard = new Set<Heard>()
  private readonly timers: BesideTimers
  private readonly blobs = new Map<string, Blob>()
  private readonly workers = new Set<{ terminate(): void }>()
  private ended = false

  constructor(
    private readonly page: Page,
    readonly html: string,
    private readonly size: Size,
    // The frame it is in, if any.
    private readonly above: Frame | null,
  ) {
    this.timers = beside_timers(page)
    this.inner = [...html.matchAll(within)].map(([, text]) =>
      new Frame(page, Buffer.from(text!, 'base64').toString(), size, this))
    this.outside = {
      postMessage: (data: unknown) => this.post(() =>
        this.told({ data, source: this.parent, origin: 'null' })),
      ...this.inner.map(({ outside }) => outside), length: this.inner.length,
    }
  }

  private post(run: () => void): void {
    this.page.beside(() => this.ended || run())
  }

  // The page itself is told as a browser tells it.
  private readonly tell_page = (data: unknown): void => this.post(() => {
    const { window } = this.page
    window.dispatchEvent(Object.assign(new window.Event('message'),
      { data, source: this.outside, origin: 'null' }))
  })

  // What its scripts find as the page around them, and as the one around that.
  private readonly parent = {
    postMessage: (data: unknown) => {
      const { above } = this
      if (above === null) return this.tell_page(data)
      this.post(() => above.told({ data, source: this.outside, origin: 'null' }))
    },
    parent: { postMessage: this.tell_page },
  }

  private told(event: Told): void {
    for (const run of this.heard) run(event)
  }

  start(): void {
    if (this.ended) return
    const scope = this.scope()
    if (this.html.includes('id="root"')) this.window = this.document_make(scope)
    for (const [, text] of this.html.matchAll(script)) this.script_run(text!, scope)
    for (const frame of this.inner) frame.start()
  }

  // Any name its text uses is looked for here, and nowhere else.
  private scope(): object {
    const { page } = this
    const window = () => this.window
    const Plain = worker_class(page, page.window, this.blobs)
    const { workers, blobs, heard } = this
    class Worker extends Plain {
      constructor(url: string | URL) {
        super(url)
        workers.add(this)
      }
    }
    let count = 0
    const own: Record<string, unknown> = {
      ...probes(), parent: this.parent, Worker, ...this.timers.names, Blob: page.window.Blob,
      URL: { createObjectURL: (blob: Blob) => {
        blobs.set(`blob:null/${++count}`, blob)
        return `blob:null/${count}`
      }, revokeObjectURL: (url: string) => void blobs.delete(url) },
      performance: page.window.performance, Date: page.window.Date, console: page.window.console,
      MessageChannel: page.window.MessageChannel,
      queueMicrotask: page.window.queueMicrotask,
      requestAnimationFrame: (run: (at: number) => void) =>
        this.timers.set(() => run(page.window.performance.now()), 16, false),
      cancelAnimationFrame: this.timers.clear,
      addEventListener: (name: string, run: Heard, how?: unknown) => {
        if (name === 'message') heard.add(run)
        else window()?.addEventListener(name, run, how as boolean)
      },
      removeEventListener: (name: string, run: Heard) => {
        heard.delete(run)
        window()?.removeEventListener(name, run)
      },
    }
    const built_in = globalThis as unknown as Record<string, unknown>
    const scope: Record<string, unknown> = new Proxy(own, {
      has: (_, name) => typeof name === 'string',
      get: (all, name) => {
        if (typeof name !== 'string') return undefined
        if (['window', 'self', 'globalThis'].includes(name)) return scope
        if (name in all) return all[name]
        return window()?.[name] ?? (language.has(name) ? built_in[name] : undefined)
      },
    })
    return scope
  }

  private script_run(text: string, scope: object): void {
    try {
      new Function('scope', `with (scope) {\n${text}\n}`)(scope)
    } catch (error) {
      const { window } = this
      if (window === null) return
      const message = error instanceof Error ? error.message : String(error)
      window.dispatchEvent(Object.assign(new window.Event('error', { cancelable: true }),
        { error, message }))
    }
  }

  private document_make(scope: object): PageWindow {
    const { page, size: { width, height } } = this
    const { Window } = page.device.screens.dom
    const window = new Window({ url: 'about:srcdoc', width, height }) as unknown as PageWindow
    Object.assign(window, { __page: page, fetch: page.window.fetch })
    canvas_fill_in(window, (bytes, type) => new Blob([bytes as Uint8Array<ArrayBuffer>], { type }),
      (run) => void this.timers.set(run, 1, false))
    window.document.write(this.html.replace(script, ''))
    // A script put into the document runs there and then.
    const { body } = window.document
    const append = body.append.bind(body)
    body.append = (...nodes) => {
      append(...nodes)
      for (const node of nodes) {
        const { tagName, textContent } = node as unknown as Element
        if (tagName === 'SCRIPT') this.script_run(textContent ?? '', scope)
      }
    }
    return window
  }

  // Presses a button in what it shows, or in what a frame in it shows. False when there is none.
  press(choose: (count: number) => number): boolean {
    const all = [...(this.window?.document.querySelectorAll('button') ?? [])]
    if (all.length === 0) return this.inner.some((frame) => frame.press(choose))
    all[choose(all.length)]!.click()
    return true
  }

  end(): void {
    this.ended = true
    this.timers.stop()
    for (const worker of this.workers) worker.terminate()
    for (const frame of this.inner) frame.end()
    this.heard.clear()
  }
}
