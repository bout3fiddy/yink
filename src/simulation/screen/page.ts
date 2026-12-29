import { assert } from '../../shared/assert'
import { prng_named } from '../outside/chance'
import type { Job } from '../outside/clock'
import type { Peer } from '../outside/meetings'
import { Gone, NotSimulated, type Program } from '../outside/program'
import type { Prng } from '../prng'
import { key_of } from '../world/findings'
import type { World } from '../world/world'
import type { Entry, HowGone } from './address'
import type { Container } from './container'
import type { Device } from './device'
import { dom_changes, time, time_stop, type PageWindow } from './dom'
import type { Finger } from './finger'
import { frame_load, frame_of } from './frames'
import type { Heard } from './heard'
import type { PagePack } from './pack_page'
import { Look } from './styles'
import type { Tab } from './tab'
import { Taps } from './taps'
import { Timers } from './timers'
import { plain_fetch, window_make } from './window'

const frame_ms = 16
const frames_prompt = 4
const frames_slower = 2
const frame_ms_max = 1000
const hidden_frame_ms = 50
const said_max = 60
const where_lines_max = 16
const stopped_ms = 5000
const slowed_ms = 30_000
const nameless_chance = 0.3

const beside_slow_ms = 15_000
const rounds_least = 100
const rounds_ms_max = 150
const turns_max = 100_000

export type Said = { readonly at_ms: number; readonly how: string; readonly words: string }

type FilesAsked = {
  readonly field: HTMLInputElement
  readonly url: string
  readonly held: boolean
}

export class Page {
  readonly program: Program
  readonly window!: PageWindow
  readonly world: World
  readonly pack: PagePack
  readonly number: number
  readonly opened_ms: number
  readonly said: Said[] = []
  closed = false
  readonly ran = { frames: 0, jobs: 0 }
  asked_count = 0
  on_ask: ((method: string, to: URL) => void) | null = null
  failing: ((request: Request, send: () => Promise<Response>) => Promise<Response>) | null = null
  opened_count = 0
  private ahead_ms = Number.NEGATIVE_INFINITY
  touched = false
  readonly heard = new Map<string, Heard>()
  readonly refused = new Map<string, number>()
  heard_count = 0
  container: Container | null = null
  refused_count = 0
  readonly hidden_at: number[] = []
  readonly kept = new Set<string>()
  readonly sounding = { contexts: 0, recorders: 0, reads: 0 }
  readonly hearing = new Set<object>()
  pressed: Element | null = null
  files_asked: FilesAsked | null = null
  readonly touch_waits: (() => void)[] = []
  sockets: { readonly path: string; readonly socket: { readonly readyState: number } }[] = []
  has_road = false
  private readonly peers = new Set<Peer>()
  app = ''
  unstarted = false
  started = false
  read = false
  readonly pointers = new Map<number, Element | null>()
  private pointers_count = 1
  readonly fingers = new Set<Finger>()
  readonly lifts = new Set<Finger>()
  readonly taps = new Taps(this)
  readonly faults: { readonly prng: Prng; readonly share: number }
  readonly timers: Timers
  private frozen: (() => void)[] | null = null
  private readonly frames = new Map<number, (at_ms: number) => void>()
  private frames_count = 0
  private frame_job: Job | null = null
  private readonly quiet_runs = new WeakSet<() => void>()
  private frames_idle = 0

  constructor(
    readonly tab: Tab,
    public entry: Entry,
    html: string,
    controlled: boolean,
  ) {
    const { browser, world, pack } = tab.device
    this.world = world
    this.pack = pack
    this.program = browser.computer.start_beside(browser.program, 'page')
    this.number = ++tab.device.screens.pages_count
    this.opened_ms = world.clock.elapsed_ms()
    world.pages.set(this.program, browser)
    this.program.on('uncaughtException', (error) => this.failed(error, 'error'))
    this.program.on('unhandledRejection', (error) => this.failed(error, 'unhandledrejection'))
    const enter = this.program.enter.bind(this.program)
    this.program.enter = (run) => {
      if (this.frozen !== null) return void this.frozen.push(run)
      this.time_take()
      if (!this.quiet_runs.delete(run)) this.woken()
      enter(() => {
        this.turn(1)
        run()
      })
    }
    this.time_take()
    this.program.closing(time_stop)
    this.timers = new Timers(world.clock, this.program)
    this.faults = { share: tab.device.faults_share,
      prng: prng_named(world.seed, `the touches of page ${this.number}`) }
    if (controlled) tab.device.site_worker.control(this)
    window_make(this, html)
  }

  get device(): Device {
    return this.tab.device
  }

  private time_take(): void {
    const { computer } = this.device.browser
    time.now = this.now
    time.date_now = this.date_now
    this.ahead_ms = Math.max(this.ahead_ms, computer.date_skew_ms)
  }
  private readonly now = () => this.world.clock.elapsed_ms() - this.opened_ms
  private readonly date_now = () => this.device.browser.computer.date_ms()

  connected(): Set<string> {
    this.sockets = this.sockets.filter(({ socket }) => socket.readyState < 3)
    return new Set(this.sockets.filter(({ socket }) => socket.readyState === 1)
      .map(({ path }) => path))
  }

  get clock_back(): boolean {
    return this.device.browser.computer.date_skew_ms < this.ahead_ms
  }

  pointer_next(): number {
    return ++this.pointers_count
  }

  touch(): void {
    this.touched = true
    this.device.touched_ms = this.world.clock.elapsed_ms()
    for (const run of this.touch_waits.splice(0)) run()
  }

  private stands_changes = -1
  private stands_size: object | null = null
  private readonly worked_out = new Map<string, unknown>()
  as_it_stands<T extends object>(name: string, make: () => T): T {
    const { size } = this.device
    const changes = dom_changes(this.window)
    if (changes !== this.stands_changes || size !== this.stands_size) this.worked_out.clear()
    this.stands_changes = changes
    this.stands_size = size
    const known = this.worked_out.get(name) as T | undefined
    if (known !== undefined) return known
    const made = make()
    this.worked_out.set(name, made)
    return made
  }

  changed(): void {
    this.worked_out.clear()
  }

  look(): Look {
    return this.as_it_stands('look', () => new Look(this.window, this.pack.styles))
  }

  private turns = 0
  private turns_ms = -1
  turn(count: number): void {
    const now_ms = this.world.clock.elapsed_ms()
    if (now_ms !== this.turns_ms) this.turns = 0
    this.turns_ms = now_ms
    this.turns += count
    if (this.turns < turns_max) return
    if (!this.closed) {
      this.say('endless', `it goes round for ever\n${this.where(new Error('it goes round'))}`)
      this.tab.given_up(this)
    }
    throw new Gone('the page was given up')
  }

  enter(run: () => void): void {
    this.world.clock.after(0, this.program, run)
  }

  frame_ask(run: (at_ms: number) => void): number {
    const id = ++this.frames_count
    this.frames.set(id, run)
    this.frame_plan()
    return id
  }

  frame_forget(id: number): void {
    this.frames.delete(id)
  }

  frame_wish(): void {
    this.frame_plan()
  }

  private frame_plan(): void {
    if (this.frame_job !== null || !this.device.shows(this)) return
    if (this.frames.size === 0 && !this.window.__layout.due) return
    const late = Math.max(0, this.frames_idle - frames_prompt)
    const wait_ms = Math.min(frame_ms_max, frame_ms * frames_slower ** Math.min(late, 10))
    this.frame_job = this.quietly(wait_ms, () => this.frame_run())
  }

  private quietly(wait_ms: number, run: () => void): Job {
    this.quiet_runs.add(run)
    return this.world.clock.after(wait_ms, this.program, run)
  }

  private frame_run(): void {
    this.frame_job = null
    this.frames_idle += 1
    this.ran.frames += 1
    const all = [...this.frames.values()]
    this.frames.clear()
    const at_ms = this.world.clock.elapsed_ms() - this.opened_ms
    this.window.__layout.scrolls_tell()
    for (const run of all) this.guarded(() => run(at_ms))
    this.window.__layout.settle()
    this.frame_plan()
  }

  beside(run: () => void, wait_ms = 0): Job {
    const frame = wait_ms > 0 && wait_ms <= hidden_frame_ms
    const late = this.device.shows(this) ? 0 : Math.max(0, this.frames_idle - frames_prompt)
    const slowed = frame ? wait_ms * frames_slower ** Math.min(late, 10) : wait_ms
    const least_ms = this.timers.slowed && (frame || wait_ms >= 900 || this.round_again(wait_ms))
      ? beside_slow_ms : 0
    return this.quietly(Math.max(least_ms, wait_ms, Math.min(frame_ms_max, slowed)), () => {
      if (frame) this.frames_idle += 1
      this.guarded(run)
    })
  }

  private readonly waits = new Map<number, number>()
  private round_again(wait_ms: number): boolean {
    const count = (this.waits.get(Math.round(wait_ms)) ?? 0) + 1
    this.waits.set(Math.round(wait_ms), count)
    return wait_ms > 0 && wait_ms < rounds_ms_max && count > rounds_least &&
      this.device.microphone.tracks.size === 0
  }

  beside_wait(run: () => void, wait_ms: number): number {
    this.beside(run, Math.max(1, wait_ms))
    return 0
  }

  private woken(): void {
    this.ran.jobs += 1
    this.frames_soon(frames_prompt)
  }

  frames_soon(idle = 0): void {
    const slow = this.frames_idle > frames_prompt
    this.frames_idle = Math.min(this.frames_idle, idle)
    if (!slow) return
    this.world.clock.cancel(this.frame_job)
    this.frame_job = null
    this.frame_plan()
  }

  shown(): void {
    this.waits.clear()
    this.thaw()
    this.timers.slow(false)
    this.frames_idle = 0
    this.frame_plan()
  }

  hidden(): void {
    const { clock } = this.world
    this.hidden_at.push(clock.elapsed_ms())
    clock.cancel(this.frame_job)
    this.frame_job = null
    const out = () => !this.closed && !this.device.shows(this)
    if (this.device.touch) clock.after(stopped_ms, null, () => out() && this.freeze())
    else clock.after(slowed_ms, null, () => out() && this.timers.slow(true))
  }

  freeze(): void {
    if (this.frozen !== null) return
    this.frozen = []
    this.timers.stop()
    this.world.network.owner_cut(this.program)
    this.peers_hold(true)
  }

  get stopped(): boolean {
    return this.frozen !== null
  }

  thaw(): void {
    const { frozen } = this
    if (frozen === null) return
    this.frozen = null
    this.timers.go_on()
    for (const run of frozen) this.world.clock.after(0, this.program, run)
    this.peers_hold(false)
  }

  met(peer: Peer): void {
    this.peers.add(peer)
    if (this.stopped) this.peers_hold(true)
  }

  private peers_hold(held: boolean): void {
    for (const peer of this.peers) {
      peer.held = held
      this.world.network.meetings?.look(peer)
    }
  }

  guarded(run: () => void): void {
    try {
      run()
    } catch (error) {
      this.program.failed(error, 'uncaughtException')
    }
  }

  go(url: string, how: HowGone): void {
    this.program.check()
    this.opened_count += 1
    this.tab.go(url, how, this)
  }

  picture_load(element: HTMLImageElement & { __loaded?: boolean }, src: string): void {
    delete element.__loaded
    const { window } = this
    void plain_fetch(this, src, 'image').then(async (answer) => {
      await answer.arrayBuffer()
      return answer.ok
    }, () => false).then((ok) => this.enter(() => {
      if (element.getAttribute('src') !== src) return
      element.__loaded = ok
      element.dispatchEvent(new window.Event(ok ? 'load' : 'error') as unknown as Event)
    }))
  }

  async film_bytes(src: string): Promise<Uint8Array | null> {
    const nameless = this.device.touch && this.faults.prng.chance(nameless_chance)
    const part = (range: string) => plain_fetch(
      this, src.replace(/#.*/, ''), nameless ? '' : 'video', { range }, nameless).catch(() => null)
    const first = await part('bytes=0-1')
    if (!first?.ok) return null
    const begun = new Uint8Array(await first.arrayBuffer())
    if (first.status !== 206) return begun
    const size = Number(first.headers.get('content-range')?.split('/')[1])
    const whole = size > 0 ? await part(`bytes=0-${size - 1}`) : null
    return whole?.ok ? new Uint8Array(await whole.arrayBuffer()) : null
  }

  readonly frame_load = (element: HTMLIFrameElement): void => frame_load(this, element)
  readonly frame_window = (element: HTMLIFrameElement): unknown =>
    frame_of(element)?.outside ?? null

  failed(error: unknown, kind: 'error' | 'unhandledrejection'): void {
    if (this.closed || error instanceof NotSimulated) return
    const words = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    this.say(kind, `${words}\n${this.where(error)}`)
    const { window } = this
    if (window === undefined) return
    const event = new window.Event(kind, { cancelable: true })
    Object.assign(event, kind === 'error' ? { error, message: words } : { reason: error })
    window.dispatchEvent(event)
  }

  where(error: unknown): string {
    if (!(error instanceof Error) || error.stack === undefined) return ''
    const lines = this.pack.pack.where(error.stack).filter((line) => !/\/react-dom\//.test(line))
      .slice(0, where_lines_max)
    return (lines.length > 0 ? lines : error.stack.split('\n').slice(1, 6)).join('\n')
  }

  say(how: string, words: string): void {
    this.said.push({ at_ms: this.world.clock.elapsed_ms(), how, words })
    if (this.said.length > said_max) this.said.shift()
    const name = this.device.browser.computer.host.name
    this.world.note(`page ${this.number} on ${name} says (${how}) ${key_of(words)}`)
    this.device.screens.on_said?.(this, how, words)
  }

  close(told: boolean): void {
    assert(!this.closed, 'a page closes once')
    if (told && !this.program.gone) {
      const { window } = this
      const leaving = new window.Event('beforeunload', { cancelable: true })
      this.guarded(() => window.dispatchEvent(leaving))
      const hide = Object.assign(new window.Event('pagehide'), { persisted: false })
      this.guarded(() => window.dispatchEvent(hide))
      if (this.device.shows(this)) {
        this.device.leaving = this
        const event = new window.Event('visibilitychange', { bubbles: true })
        this.guarded(() => window.document.dispatchEvent(event))
        this.device.leaving = null
      }
    }
    this.closed = true
    this.program.finish({ code: 0, signal: null, error: null })
    this.world.pages.delete(this.program)
  }
}
