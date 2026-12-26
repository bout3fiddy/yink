// A page open in a browser of the run: Yink's real page, loaded over the run's network and run in a
// window of its own. Its timers, frames and requests end when it is closed, and what it throws
// that nobody catches is written down.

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

// A frame comes this long after it was asked for. A page that only asks for the next one, and does
// nothing else, is given them later and later, up to a second, so that minutes in which nothing
// happens cost little and what needs a few frames in a row still gets there soon.
const frame_ms = 16
const frames_prompt = 4
const frames_slower = 2
const frame_ms_max = 1000
// As src/shared/constants.ts has it for a hidden page.
const hidden_frame_ms = 50
const said_max = 60
const where_lines_max = 16
const stopped_ms = 5000
const slowed_ms = 30_000
const nameless_chance = 0.3

// What a script beside a long hidden page waits at least when it asks for about a second or more.
// A board lets go of a page it has not heard for twenty seconds, which such a script prevents.
const beside_slow_ms = 15_000
const rounds_least = 100
const rounds_ms_max = 150
// A page does far less than this at one moment, also when it draws a large board at once.
const turns_max = 100_000

export type Said = { readonly at_ms: number; readonly how: string; readonly words: string }

// A field that asks for files, where the page was when it did, and whether the field stood in it.
type FilesAsked = {
  readonly field: HTMLInputElement
  readonly url: string
  readonly held: boolean
}

export class Page {
  readonly program: Program
  // Set as it is made: the page's own text already runs then.
  readonly window!: PageWindow
  readonly world: World
  readonly pack: PagePack
  readonly number: number
  readonly opened_ms: number
  // Its own errors and warnings, and what it wrote to the console as one.
  readonly said: Said[] = []
  closed = false
  // Counts what ran in it, to notice one that never rests.
  readonly ran = { frames: 0, jobs: 0 }
  asked_count = 0
  // Told each address as it is asked for, also those of questions on the live connection.
  on_ask: ((method: string, to: URL) => void) | null = null
  // Set while something goes wrong with what it sends: an answer in place of the computer's, or
  // null for what goes well.
  failing: ((request: Request, send: () => Promise<Response>) => Promise<Response>) | null = null
  // Pages it asked the browser to open, here or elsewhere, or once more.
  opened_count = 0
  // The latest its clock ever was ahead: below that, it was set back since the page was opened.
  private ahead_ms = Number.NEGATIVE_INFINITY
  // Somebody pressed or wrote on it: a page may make sound only from then on.
  touched = false
  // The last answer of each address it asked, by its path.
  readonly heard = new Map<string, Heard>()
  // The addresses whose last answer was no, and which.
  readonly refused = new Map<string, number>()
  heard_count = 0
  // How the program beside it reaches it, on a page that may have one.
  container: Container | null = null
  // How often it was told no.
  refused_count = 0
  // When it went out of sight.
  readonly hidden_at: number[] = []
  // What this page wrote to what its browser keeps, by name.
  readonly kept = new Set<string>()
  // What of its sound goes on: measures, recorders, and files being read.
  readonly sounding = { contexts: 0, recorders: 0, reads: 0 }
  // Those that record just now, and do not rest.
  readonly hearing = new Set<object>()
  // What was pressed on it last.
  pressed: Element | null = null
  // The field for which the system shows the person their files now.
  files_asked: FilesAsked | null = null
  // What waits for that.
  readonly touch_waits: (() => void)[] = []
  // Its live connections, with the address each was made to.
  sockets: { readonly path: string; readonly socket: { readonly readyState: number } }[] = []
  // Whether it asks by its own way to the computer, and its sides of the meetings for that.
  has_road = false
  private readonly peers = new Set<Peer>()
  // The address of its own program, which its build gives it.
  app = ''
  // It has no script, or the network failed as it was brought: the browser shows the page as it
  // came, with nothing that works, until the person loads it again.
  unstarted = false
  // Whether its first script came and ran.
  started = false
  // Whether its program was read, which takes a while.
  read = false
  // The fingers and pencils on the screen now, each with the element that holds it.
  readonly pointers = new Map<number, Element | null>()
  private pointers_count = 1
  // Those that are down, and those whose lift is still to be told.
  readonly fingers = new Set<Finger>()
  readonly lifts = new Set<Finger>()
  readonly taps = new Taps(this)
  // How often its device tells of a touch otherwise than it should.
  readonly faults: { readonly prng: Prng; readonly share: number }
  readonly timers: Timers
  // What came for it while the system lets it do nothing, kept for when it may again.
  private frozen: (() => void)[] | null = null
  private readonly frames = new Map<number, (at_ms: number) => void>()
  private frames_count = 0
  private frame_job: Job | null = null
  // Work that comes round by itself, and is no sign that anything happens.
  private readonly quiet_runs = new WeakSet<() => void>()
  private frames_idle = 0

  constructor(
    readonly tab: Tab,
    public entry: Entry,
    html: string,
    // Whether the site's own program stands between it and the network from the start.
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

  // The addresses it is connected to now.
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

  // Counts what it does while the time stands still. One that never comes to rest would hold up
  // everything for ever: it is closed, as a browser closes it once the person gives it up.
  // What is worked out of the page as it stands, once until something in it may have changed.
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

  // Something changed that no element says.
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

  // Runs something as the page, at once when the page runs already.
  enter(run: () => void): void {
    this.world.clock.after(0, this.program, run)
  }

  // Frames.

  frame_ask(run: (at_ms: number) => void): number {
    const id = ++this.frames_count
    this.frames.set(id, run)
    this.frame_plan()
    return id
  }

  frame_forget(id: number): void {
    this.frames.delete(id)
  }

  // Something of the picture changed, though nobody asked for a frame.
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

  // Work of a script beside the page, which a hidden page takes its time from. Frames that follow
  // each other for ever are slowed when nothing else happens, and what comes round every few
  // seconds once the page was long hidden. A short wait is kept as it is: what is held up there
  // while the page goes on would be a fault no browser has.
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

  // Whether that same short wait came many times since the page went out of sight: then it is one
  // that comes round for as long as the page is open. One of a fifth of a second is left alone:
  // tldraw's throttled functions (lodash) set one more timer whenever such a wait ends late.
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

  // Something other than a frame ran: frames come at once again.
  private woken(): void {
    this.ran.jobs += 1
    this.frames_soon(frames_prompt)
  }

  // Frames come at once again: a few after the person did something, one after anything else.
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

  // Out of sight its timers are slowed after a while, and on a device held in the hand the page is
  // stopped soon.
  hidden(): void {
    const { clock } = this.world
    this.hidden_at.push(clock.elapsed_ms())
    clock.cancel(this.frame_job)
    this.frame_job = null
    const out = () => !this.closed && !this.device.shows(this)
    if (this.device.touch) clock.after(stopped_ms, null, () => out() && this.freeze())
    else clock.after(slowed_ms, null, () => out() && this.timers.slow(true))
  }

  // The system stops a page that is out of sight, and lets it go on when it is seen again: what
  // it waited for meanwhile comes then, all at once.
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

  // A side of a meeting it made. It answers nothing while the page is stopped.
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

  // What one listener or frame throws keeps no other from running.
  guarded(run: () => void): void {
    try {
      run()
    } catch (error) {
      this.program.failed(error, 'uncaughtException')
    }
  }

  // Going elsewhere: the tab loads it, and this page goes on until it is there.
  go(url: string, how: HowGone): void {
    this.program.check()
    this.opened_count += 1
    this.tab.go(url, how, this)
  }

  // A picture asked for: brought by the network like anything else, and it says when it is here.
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

  // What a film element asks for, as Safari's player does it: two bytes, by which it learns how
  // long the film is and that it is given in parts, and then all of it. On a tablet the player
  // does not always say for which page it asks.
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

  // Errors.

  failed(error: unknown, kind: 'error' | 'unhandledrejection'): void {
    if (this.closed || error instanceof NotSimulated) return
    // What a request given up rejects with, when nobody waits for it any more, is no error in
    // the console of Safari either.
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
    // React's own lines say nothing of what went wrong.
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

  // The page is gone, with all it still had to do. `told` when the browser tells it first.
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
