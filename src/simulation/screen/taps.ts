import { Effects } from './effects'
import type { Pointer } from './finger'
import { Hand } from './hand'
import type { Page } from './page'

export const controls = 'button,a[href],summary,[role="button"],[role="tab"],[role="menuitem"],' +
  '[role="option"],[role="switch"],[role="checkbox"],[role="radio"],[role="link"]'
const by_finger = '[data-touch-wake="off"]'
const others = '[class^="tl-watermark"]'
const in_shape = '[data-live-control]'

const patience_ms = 2500
const soon_ms = 1000
const look_ms = 100
const made_up_ms = 100
const made_up_usual_ms = 300
const made_up_off_ms = 80
const told_max = 40
export const taken_away = 'its pointer cancelled'

export type How = Pointer | 'key'
const as_it_is = '[aria-selected="true"],[aria-checked="true"],[aria-pressed="true"],' +
  '[aria-current],a[href]'
type Told = { readonly control: Element; readonly name: string; readonly words: string }
export type Miss = Told & { readonly what: string; readonly fault: string; readonly log: string }

const name_of = (control: Element): string => [control.tagName, control.getAttribute('class'),
  (control.getAttribute('aria-label') ?? control.textContent ?? '').trim().slice(0, 60)].join(' ')

export class Press {
  readonly name: string
  due: 0 | 1 | null = null
  fault = ''
  told = ''
  done = 0
  ended_ms: number | null = null

  constructor(
    private readonly taps: Taps,
    readonly control: Element,
    readonly how: How,
    readonly at_ms: number,
    readonly early: boolean,
    readonly soon: boolean,
  ) {
    this.name = name_of(control)
  }

  ends(due: 0 | 1 | null, fault: string, told = ''): void {
    if (this.ended_ms !== null) return
    this.ended_ms = this.taps.now_ms
    const unsure = this.how === 'key' ? this.soon || this.early
      : this.early && !this.control.isConnected
    this.due = this.done > 0 ? 1 : unsure && due === 1 ? null : due
    this.fault = [fault, this.early ? 'before the page was there' : '',
      this.done > 0 ? 'it counts as soon as it is touched' : ''].filter(Boolean)
      .join(', ') || (this.soon ? 'soon after another' : 'nothing special')
    this.told = told
    this.taps.ended(this)
  }

  excused(): void {
    if (this.due === 1) this.due = null
  }
}

export class Taps {
  private presses: Press[] = []
  private readonly log: string[] = []
  private browser: Press | null | undefined
  private last_ms = Number.NEGATIVE_INFINITY
  private count = 0
  private picture: Element | null = null
  private came_ms: number | null = null
  private effects: Effects | null = null
  private readonly said_then = new WeakMap<Element, string | null>()

  constructor(private readonly page: Page) {}

  get now_ms(): number {
    return this.page.world.clock.elapsed_ms() - this.page.opened_ms
  }

  private say(words: string): void {
    this.log.push(`${Math.round(this.now_ms)} ms ${words}`)
    if (this.log.length > told_max) this.log.shift()
  }

  watch(picture: Element | null): void {
    this.picture = picture
    const { window } = this.page
    let left = () => {}
    window.addEventListener('click', ((event: Event) => {
      left()
      const control = (event.target as Element | null)?.closest?.(controls) ?? null
      const from = this.browser
      if (control === null) return
      const reached = () => this.reached(control, from)
      control.addEventListener('click', reached, { capture: true, once: true })
      left = () => control.removeEventListener('click', reached, { capture: true })
    }) as never, { capture: true })
  }

  begins(target: Element, how: How): Press | null {
    const control = target.closest(controls)
    const soon = this.now_ms - this.last_ms < soon_ms
    this.last_ms = this.now_ms
    const early = control !== null && this.picture?.contains(control) === true
    this.say(`${how} down on ${name_of(control ?? target)}`)
    if (control === null || control.closest(others) !== null) return null
    if (control.closest('.tl-shape') !== null && control.closest(in_shape) === null) return null
    const press = new Press(this, control, how, this.now_ms, early, soon)
    if (this.presses.length === 0) {
      this.effects?.end()
      this.effects = early || control.matches(as_it_is) ? null : new Effects(this.page, control)
    }
    this.presses.push(press)
    return press
  }

  by_browser(press: Press | null, send: () => void): void {
    const before = press?.done
    this.browser = press
    this.say('the browser sends a click')
    send()
    this.browser = undefined
    if (press !== null && press.done === before) this.say('the page stopped that click')
  }

  ended(press: Press): void {
    this.last_ms = this.now_ms
    this.say(`${press.how} up: ${press.fault}${press.told && `, ${press.told}`}`)
    if (press.due === 1) this.follow(press)
    const { page } = this
    const count = ++this.count
    page.world.clock.after(patience_ms, null, () => {
      if (count === this.count && page.fingers.size === 0 && !page.program.gone) this.judge()
    })
  }

  private follow(press: Press): void {
    const { page } = this
    const until_ms = this.now_ms + patience_ms
    const look = () => {
      if (press.done > 0 || press.due !== 1 || page.program.gone) return
      if (this.picture?.isConnected === false) this.came_ms ??= this.now_ms
      if (!this.there(press)) return press.excused()
      if (this.now_ms < until_ms) page.world.clock.after(look_ms, null, look)
    }
    look()
  }

  private there({ control, early, name }: Press): boolean {
    const { page } = this
    if (page.closed || !page.device.shows(page)) return false
    const hand = new Hand(page.world, page)
    if (early) {
      return this.picture?.isConnected === true ||
        hand.pressables().some((one) => name_of(one) === name)
    }
    if (!control.isConnected || control.closest('[aria-disabled="true"],:disabled') !== null) {
      return false
    }
    const front = hand.front()
    return hand.look().pressed(control) && (front === null || front.contains(control))
  }

  private reached(control: Element, from: Press | null | undefined): void {
    this.say(`a click comes to ${name_of(control)}${from === undefined ? ', by the page' : ''}`)
    const mine = this.presses.filter((one) => one.ended_ms !== null && (one.control === control ||
      !one.control.isConnected && one.name === name_of(control)))
    const off_ms = (one: Press) => Math.abs(this.now_ms - one.ended_ms! - made_up_usual_ms)
    const near = [...mine].sort((a, b) => off_ms(a) - off_ms(b))
      .find((one) => off_ms(one) <= made_up_off_ms)
    const made_up = from === undefined && near?.done === 0 ? near : undefined
    const its = from ?? made_up ??
      this.presses.find((one) => one.ended_ms === null && one.control === control)
    if (its !== undefined) return void (its.done += 1)
    const open = (due: 1 | null) => mine.find((one) => one.done === 0 && one.due === due)
    const broken = mine.filter((one) => one.done === 0 && one.due === 0 &&
      this.now_ms - one.ended_ms! >= made_up_ms).sort((a, b) => off_ms(a) - off_ms(b))[0]
    const waiting = open(1) ?? open(null) ?? near ?? broken ?? mine.at(-1)
    if (waiting !== undefined) waiting.done += 1
  }

  private judge(): void {
    const all = this.presses
    this.presses = []
    this.effect_judge(all)
    this.early_judge(all.filter(({ early }) => early))
    const names = new Set(all.map(({ control }) => control))
    for (const control of names) this.control_judge(all.filter((one) => one.control === control))
    this.log.length = 0
  }

  private effect_judge(all: readonly Press[]): void {
    const some = this.effects?.end() ?? true
    this.effects = null
    const said = this.page.window.document.body.textContent
    if (some) for (const { control } of all) this.said_then.set(control, said)
    const [press] = all
    if (some || all.length !== 1 || press!.due !== 1 || press!.done !== 1) return
    const { control, name } = press!
    if (!control.isConnected || control.closest(by_finger) !== null) return
    if (this.said_then.get(control) === said) return
    this.miss({ ...press!, fault: name.replace(/zq\w+/g, '…') } as Press, 'does nothing')
  }

  private early_judge(early: readonly Press[]): void {
    const gone = this.picture?.isConnected === false
    for (const one of early) {
      const last = one === early.at(-1)
      if (!last || !gone || this.came_ms === null || this.came_ms - one.at_ms > soon_ms) {
        one.excused()
      }
    }
  }

  private control_judge(all: readonly Press[]): void {
    const most = all.filter(({ due }) => due !== 0).length
    const least = all.filter(({ due }) => due === 1).length
    const done = all.reduce((sum, one) => sum + one.done, 0)
    if (done > most) {
      const twice = all.find((one) => one.done > (one.due === 0 ? 0 : 1)) ?? all[0]!
      const wrong = all.find((one) => one.due === 0 && one.done === 0 && one.at_ms < twice.at_ms &&
        one.fault.startsWith(taken_away) && twice.ended_ms! - one.ended_ms! < made_up_usual_ms) ??
        twice
      this.miss(wrong, wrong.due === 0 ? 'counts, though it should not' : 'counts twice')
    } else if (done < least && all[0]!.control.closest(by_finger) === null) {
      this.miss(all.find((one) => one.done === 0 && one.due === 1) ?? all[0]!, 'counts for nothing')
    }
  }

  private miss({ control, name, how, fault, told, at_ms }: Press, what: string): void {
    const words = how === 'key' ? 'A press of a key' : how === 'mouse' ? 'A mouse click'
      : how === 'pen' ? 'A press of the Pencil' : 'A tap'
    this.page.device.screens.on_miss?.(this.page,
      { control, name, words, what, fault,
        log: `pressed at ${Math.round(at_ms)} ms ${told}\n${this.log.join('\n')}` })
  }
}
