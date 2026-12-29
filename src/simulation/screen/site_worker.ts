import { generation_header } from '../../shared/generation'
import { prng_named } from '../outside/chance'
import type { Job } from '../outside/clock'
import type { Program } from '../outside/program'
import type { Prng } from '../prng'
import { caches_make, type Stores } from './caches'
import type { Device } from './device'
import type { Page } from './page'
import { channel_class } from './ports'

const script_path = '/sw.js'
const idle_ms_max = 30_000
const event_ms_max = 5 * 60_000
const start_ms_max = 60
const turn_ms_max = 4

type Heard = (event: object) => void
type Kind = 'install' | 'activate' | 'fetch' | 'message'
export type Destination = '' | 'document' | 'image' | 'video' | 'script'

export type About = {
  readonly mode: 'navigate' | 'cors' | 'no-cors'
  readonly destination: Destination
  readonly client: string
}

type Told = { answer: Promise<Response> | null; readonly works: Promise<unknown>[] }

const failed = () => new TypeError('Load failed')

async function done_all(works: Promise<unknown>[], from = 0): Promise<unknown[]> {
  const some = await Promise.allSettled(works.slice(from))
  const wrong = some.flatMap((one) => one.status === 'rejected' ? [one.reason as unknown] : [])
  const count = from + some.length
  return works.length > count ? [...wrong, ...await done_all(works, count)] : wrong
}

class Running {
  readonly program: Program
  readonly end = new AbortController()
  private readonly heard: Record<Kind, Heard[]> =
    { install: [], activate: [], fetch: [], message: [] }
  private readonly ready_ms: number
  private open = 0
  private idle: Job | null = null

  constructor(readonly site: SiteWorker, text: string) {
    const { device: { browser, world }, prng } = site
    this.program = browser.computer.start_beside(browser.program, 'worker')
    this.ready_ms = world.clock.elapsed_ms() + prng.between(1, start_ms_max)
    world.pages.set(this.program, browser)
    this.program.closing(() => {
      world.pages.delete(this.program)
      world.clock.cancel(this.idle)
      this.end.abort(failed())
      site.ended(this)
    })
    this.program.on('uncaughtException', (error) => site.wrong(error))
    this.program.on('unhandledRejection', (error) => site.wrong(error))
    this.rests()
    const given = this.names()
    this.program.enter(() => new Function(...Object.keys(given), text)(...Object.values(given)))
  }

  private names(): Record<string, unknown> {
    const { site, program } = this
    const { device: { browser, local }, prng } = site
    const { setTimeout, clearTimeout, Date, performance } = program.globals()
    const turn = () => new Promise<void>((done) =>
      void program.computer.clock.after(prng.between(0, turn_ms_max), program, done))
    const clients = {
      claim: async () => turn().then(() => site.claim()),
      get: async (id: string) => turn().then(() => site.client(id)),
      matchAll: async (asked: { includeUncontrolled?: boolean } = {}) =>
        turn().then(() => site.clients(asked.includeUncontrolled === true)),
    }
    const self = {
      addEventListener: (kind: Kind, run: Heard) => void this.heard[kind]?.push(run),
      skipWaiting: turn, location: new URL(script_path, browser.origin), clients,
    }
    return {
      self, globalThis: self, clients, location: self.location,
      caches: caches_make(site.stores, { origin: browser.origin, state: () => local.state, turn }),
      fetch: (input: string | Request, init?: RequestInit) => site.fetch(program, input, init),
      MessageChannel: channel_class(program, () => this.waits()),
      setTimeout, clearTimeout, Date, performance, window: undefined, document: undefined,
      process: undefined, require: undefined, Bun: undefined,
    }
  }

  private waits(): () => void {
    const { clock } = this.program.computer
    clock.cancel(this.idle)
    this.idle = null
    this.open += 1
    let over = false
    const ends = () => {
      if (over) return
      over = true
      clock.cancel(limit)
      this.open -= 1
      if (this.open === 0 && !this.program.gone) this.rests()
    }
    const limit = clock.after(event_ms_max, null, ends)
    return ends
  }

  private rests(): void {
    const { prng } = this.site
    this.idle = this.program.computer.clock
      .after(prng.between(idle_ms_max / 6, idle_ms_max), null, () => this.stop())
  }

  stop(): void {
    this.program.finish({ code: 0, signal: null, error: null })
  }

  tell(kind: Kind, more: object): Promise<Told> {
    const { program, site: { prng } } = this
    const { clock } = program.computer
    const ends = this.waits()
    const wait_ms = Math.max(0, this.ready_ms - clock.elapsed_ms()) + prng.between(0, turn_ms_max)
    return new Promise((done, lost) => {
      this.end.signal.addEventListener('abort', () => lost(failed()), { once: true })
      clock.after(wait_ms, program, () => {
        const told: Told = { answer: null, works: [] }
        const event = {
          ...more, waitUntil: (work: Promise<unknown>) => void told.works.push(work),
          respondWith: (answer: Response | Promise<Response>) => {
            told.answer = Promise.resolve(answer)
            told.works.push(told.answer)
          },
        }
        for (const run of this.heard[kind]) {
          try {
            run(event)
          } catch (error) {
            this.site.wrong(error)
          }
        }
        done(told)
        void done_all(told.works).then(ends)
      })
    })
  }
}

export class SiteWorker {
  readonly stores: Stores = new Map()
  readonly prng: Prng
  readonly ready: Promise<void>
  private ready_told: () => void = () => {}
  private taken: { readonly text: string; readonly origin: string } | null = null
  private running: Running | null = null
  private readonly controlled = new Set<Page>()
  private taking: Promise<void> = Promise.resolve()

  constructor(readonly device: Device) {
    this.prng = prng_named(device.world.seed, `beside the pages on ${device.name}`)
    this.ready = new Promise((done) => (this.ready_told = done))
  }

  get active(): boolean {
    return this.taken?.origin === this.device.browser.origin
  }

  ended(running: Running): void {
    if (this.running === running) this.running = null
  }

  stop(): void {
    this.running?.stop()
  }

  dropped(): void {
    this.stores.clear()
    if (this.device.pages.length > 0) return
    this.stop()
    this.taken = null
  }

  as_of(other: SiteWorker): void {
    this.taken = other.taken
    for (const [name, store] of other.stores) this.stores.set(name, new Map(store))
    if (this.taken !== null) this.ready_told()
  }

  wrong(error: unknown): void {
    const words = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    this.device.pages[0]?.say('beside the page', words)
  }

  private run(): Running {
    return this.running ??= new Running(this, this.taken!.text)
  }

  register(): Promise<void> {
    if (this.device.local.state === 'refused') {
      return Promise.reject(new DOMException('The operation is insecure.', 'SecurityError'))
    }
    return this.taking = this.taking.catch(() => {}).then(() => this.take())
  }

  private async take(): Promise<void> {
    const { browser } = this.device
    const { origin } = browser
    const headers = { 'service-worker': 'script' }
    const answer = await browser.fetch_plainly(origin + script_path, { headers })
    if (!answer.ok || !/javascript/.test(answer.headers.get('content-type') ?? '')) throw failed()
    const text = await answer.text()
    if (this.active && text === this.taken!.text) return
    if (!this.active) this.stores.clear()
    const next = new Running(this, text)
    const { works } = await next.tell('install', {})
    if ((await done_all(works)).length > 0) return next.stop()
    this.running?.stop()
    this.running = next
    this.taken = { text, origin }
    this.ready_told()
    for (const page of this.controlled) page.container?.changed()
    await next.tell('activate', {})
  }

  controls(page: Page): boolean {
    return this.controlled.has(page)
  }

  control(page: Page): void {
    this.controlled.add(page)
    page.program.closing(() => this.controlled.delete(page))
  }

  claim(): void {
    for (const page of this.device.pages) {
      if (this.controls(page)) continue
      this.control(page)
      page.container?.changed()
    }
  }

  clients(all: boolean): object[] {
    return this.device.pages.filter((page) => all || this.controls(page))
      .map((page) => this.client_of(page))
  }

  client(id: string): object | undefined {
    const page = this.device.pages.find(({ number }) => String(number) === id)
    return page === undefined ? undefined : this.client_of(page)
  }

  private client_of(page: Page): object {
    const shown = this.device.shows(page)
    return {
      id: String(page.number), url: page.entry.url, type: 'window', focused: shown,
      visibilityState: shown ? 'visible' : 'hidden',
      postMessage: page.container?.told,
    }
  }

  hears(page: Page, data: unknown): void {
    const event = { data: structuredClone(data), source: this.client_of(page), ports: [] }
    void this.run().tell('message', event).catch(() => {})
  }

  async answer(asked: Request, { mode, destination, client }: About): Promise<Response | null> {
    const running = this.run()
    const request = new Request(asked)
    Object.defineProperty(request, 'mode', { value: mode })
    Object.defineProperty(request, 'destination', { value: destination })
    const told = await running.tell('fetch', { request, clientId: client })
    if (told.answer === null) return null
    const given = await Promise.race([
      told.answer.catch(() => null),
      new Promise<null>((done) =>
        running.end.signal.addEventListener('abort', () => done(null), { once: true })),
    ])
    if (!(given instanceof Response) || given.type === 'error') throw failed()
    const { status, headers, body } = given
    if (body === null) return given
    const { signal } = running.end
    return new Response(body.pipeThrough(new TransformStream(), { signal }), { status, headers })
  }

  async fetch(
    program: Program, input: string | Request, init: RequestInit = {},
  ): Promise<Response> {
    const { browser } = this.device
    const given = input instanceof Request ? input : null
    const own = new Headers(given?.headers ?? init.headers)
    const mode = (given?.mode as string) === 'navigate' ? 'navigate' : 'cors'
    const headers = browser.headers({ headers: Object.fromEntries(own) }, 'GET', mode)
    if (!own.has(generation_header)) headers.delete(generation_header)
    const url = new URL(given?.url ?? String(input), browser.origin).href
    const signal = given?.signal ?? init.signal ?? null
    try {
      const answer = await program.fetch(new Request(url, { headers, signal }))
      for (const cookie of answer.headers.getSetCookie()) browser.cookie_set(cookie)
      return answer
    } catch (error) {
      if (signal?.aborted || (error as Error).name === 'Gone') throw error
      throw failed()
    }
  }
}
