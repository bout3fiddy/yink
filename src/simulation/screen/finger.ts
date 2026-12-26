// One finger, Pencil or mouse, from when it is laid on a page until it is lifted, with what an
// iPhone or iPad does now and then to the events of a touch: the click after it comes late or
// never, and its lift is told in another order, late, or by one kind of event alone.

import { pick, pick_weighted } from '../outside/chance'
import type { Prng } from '../prng'
import type { Hand } from './hand'
import type { Page } from './page'
import { taken_away, type Press } from './taps'

export type Pointer = 'touch' | 'pen' | 'mouse'
export type Point = { readonly x: number; readonly y: number }

// How long after it happened the page is told, or null when it never is.
export type Fault = {
  readonly click_ms: number | null
  readonly pointer_ms: number | null
  readonly touch_ms: number
  readonly touch_first: boolean
}
export const healthy: Fault = { click_ms: 0, pointer_ms: 0, touch_ms: 0, touch_first: false }

// Some devices do it now and then, some often, some never.
const often = [0, 0.05, 0.1, 0.4]
// Farther than this from where it was laid, the system takes a touch for something else.
const slip_px = 10
// A person means a press by a finger that hardly moved, and none by one that went away.
const still_px = 3
const away_px = 30
const tap_ms_max = 300
// A click comes at most about a second after the lift.
const late_ms_max = 1000

export function fault_draw(prng: Prng): Fault {
  const clicks = pick_weighted(prng, [['comes', 2], ['late', 3], ['never', 3]])
  const lifts = pick_weighted(prng, [['in order', 4], ['touch first', 1], ['pointer late', 1],
    ['touch late', 1], ['pointer never', 1]])
  return {
    click_ms: clicks === 'never' ? null : clicks === 'comes' ? 0 : prng.between(20, late_ms_max),
    pointer_ms: lifts === 'pointer never' ? null
      : lifts === 'pointer late' ? prng.between(50, 500) : 0,
    touch_ms: lifts === 'touch late' ? prng.between(50, 500) : 0,
    touch_first: lifts === 'touch first',
  }
}

export function fault_some({ world, device, faults }: Page, kind: Pointer): Fault {
  if (kind !== 'touch' || !device.touch || world.calm) return healthy
  return faults.prng.chance(faults.share) ? fault_draw(faults.prng) : healthy
}
export const faults_share = (prng: Prng): number => pick(prng, often)

export function fault_words(fault: Fault): string {
  const { click_ms, pointer_ms, touch_ms, touch_first } = fault
  return [click_ms === null ? 'its click never came' : click_ms > 0 ? 'its click came late' : '',
    pointer_ms === null ? 'its pointerup never came' : pointer_ms > 0 ? 'its pointerup came late'
      : '',
    touch_ms > 0 ? 'its touchend came late' : '',
    touch_first ? 'its touchend came before its pointerup' : ''].filter(Boolean).join(', ')
}

export class Finger {
  readonly id: number
  // The first of its kind on the screen.
  primary = true
  // Which button of a mouse is down: the first, or the other one.
  button: 0 | 2 = 0
  private state: 'up' | 'down' | 'over' = 'up'
  private clicks = true
  private mouse = true
  private readonly around: Element[] = []
  private readonly from: Point
  private far_px = 0
  private down_ms = 0
  // Why it counts for nothing, once something made it so.
  private void_by: string | null = null
  private crowded = false
  private press: Press | null = null
  // What of its lift is still to be told.
  private untold: (() => void)[] = []

  constructor(
    private readonly hand: Hand,
    readonly kind: Pointer,
    readonly target: Element,
    public at: Point,
    private readonly fault: Fault,
  ) {
    this.id = kind === 'mouse' ? 1 : hand.page.pointer_next()
    this.from = at
    for (let one: Element | null = target; one !== null; one = one.parentElement) {
      this.around.push(one)
    }
  }

  private get page(): Page {
    return this.hand.page
  }

  private get now_ms(): number {
    return this.page.world.clock.elapsed_ms() - this.page.opened_ms
  }

  private get over(): Element {
    const held = this.page.pointers.get(this.id)
    if (held?.isConnected) return held
    // What it was laid on may be gone: then it is over what that stood in.
    return this.around.find((one) => one.isConnected) ?? this.hand.document.body
  }

  // The other fingers and pencils on the screen now.
  get beside(): Finger[] {
    return [...this.page.fingers].filter((one) => one !== this && one.kind !== 'mouse')
  }

  // A touch with anything else on the screen is no press. A Pencil beside a resting palm, or a
  // mouse beside a finger, can be taken either way.
  private together(): void {
    const others = [...this.page.fingers].filter((one) => one !== this)
    for (const one of others.length > 0 ? [this, ...others] : []) {
      if (one.kind === 'touch') one.void_by ??= 'with another on the screen'
      else one.crowded = true
    }
  }

  async down(): Promise<boolean> {
    const { hand, id, kind, at, page } = this
    const done = await hand.act(() => {
      // What is late of an earlier lift comes before the next finger does.
      for (const one of page.lifts) one.told_all()
      this.state = 'down'
      this.primary = ![...page.fingers].some((one) => one.kind === kind)
      page.fingers.add(this)
      this.together()
      this.down_ms = this.now_ms
      hand.meant(this.target)
      this.press = page.taps.begins(this.target, kind)
      const { told } = hand
      page.pointers.set(id, null)
      told.pointer(this, 'pointerover', at, this.over, null)
      if (!told.pointer(this, 'pointerdown', at, this.over, null)) this.mouse = false
      if (kind === 'mouse') {
        const { button } = this
        const more = { button, buttons: button === 0 ? 1 : button }
        if (told.mouse('mousedown', at, this.over, more)) hand.focus_move(this.over, kind)
        if (button !== 0) {
          this.broken('with the other button')
          told.mouse('contextmenu', at, this.over, more)
        }
      } else if (!told.touch(this, 'touchstart', at, this.over, null)) this.clicks = false
    })
    if (!done) this.lost()
    return done
  }

  move(to: Point): Promise<boolean> {
    const { hand, kind } = this
    return hand.act(() => {
      if (this.state !== 'down') return
      if (Math.hypot(to.x - this.at.x, to.y - this.at.y) > slip_px && kind !== 'mouse') {
        // A finger that went on its way presses nothing where it is lifted.
        this.clicks = false
      }
      this.at = to
      this.far_px = Math.max(this.far_px, Math.hypot(to.x - this.from.x, to.y - this.from.y))
      hand.told.pointer(this, 'pointermove', to, this.over, null)
      if (kind === 'mouse') hand.told.mouse('mousemove', to, this.over, { buttons: 1 })
      else hand.told.touch(this, 'touchmove', to, this.target, null)
    })
  }

  // How far it is from what it was laid on: nothing while it is on it.
  private get off_px(): number {
    const { left, right, top, bottom } = this.target.getBoundingClientRect()
    const { x, y } = this.at
    return Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom))
  }

  // What a person means by it, or null where that can be taken either way.
  private get due(): 0 | 1 | null {
    // What a press does with a key held is each control's own affair.
    if (Object.values(this.hand.held).includes(true)) return null
    if (this.void_by !== null) return 0
    if (this.far_px >= away_px && this.off_px >= away_px) {
      this.void_by = 'a drag'
      return 0
    }
    // On the drawing a Pencil writes, whatever stands there.
    if (this.kind === 'pen' && this.target.closest('.tl-canvas') !== null) return null
    const brief = this.now_ms - this.down_ms <= tap_ms_max
    return brief && !this.crowded && this.far_px <= still_px ? 1 : null
  }

  async up(): Promise<boolean> {
    const { hand, page, kind, fault } = this
    const done = await hand.act(() => {
      if (this.state !== 'down') return
      const { due } = this
      this.press?.ends(due, this.void_by ?? fault_words(fault), fault === healthy ? ''
        : `click after ${fault.click_ms} ms, pointerup ${fault.pointer_ms}, touchend ${
          fault.touch_ms}`)
      this.lifted()
      const lift_ms = this.now_ms
      const { over } = this
      const pointer = () => this.pointer_up(over, lift_ms)
      if (kind === 'mouse') {
        pointer()
        return this.mouse_up(over)
      }
      const touch = () => this.touch_up(lift_ms)
      const plan = (wait_ms: number, run: () => void) => wait_ms === 0 ? run()
        : this.later(wait_ms, run)
      if (fault.touch_first || (fault.pointer_ms ?? 0) > 0) {
        plan(fault.touch_ms, touch)
        return plan(fault.pointer_ms!, pointer)
      }
      if (fault.pointer_ms === null) page.pointers.delete(this.id)
      else pointer()
      plan(fault.touch_ms, touch)
    })
    if (!done) this.lost()
    return done
  }

  private later(wait_ms: number, run: () => void): void {
    const { page } = this
    const once = () => {
      const at = this.untold.indexOf(once)
      if (at < 0) return
      this.untold.splice(at, 1)
      if (this.untold.length === 0) page.lifts.delete(this)
      page.guarded(run)
    }
    this.untold.push(once)
    page.lifts.add(this)
    page.world.clock.after(wait_ms, page.program, once)
  }

  told_all(): void {
    while (this.untold.length > 0) this.untold[0]!()
  }

  private pointer_up(over: Element, at_ms: number): void {
    const { told } = this.hand
    const on = over.isConnected ? over : this.over
    told.pointer(this, 'pointerup', this.at, on, at_ms)
    this.let_go(on)
    told.pointer(this, 'pointerout', this.at, on, at_ms)
  }

  private touch_up(at_ms: number): void {
    const { hand, fault } = this
    if (!hand.told.touch(this, 'touchend', this.at, this.target, at_ms)) this.clicks = false
    // A touch with others on the screen, or one that was broken off, is no press to the system.
    if (!this.clicks || this.void_by !== null || fault.click_ms === null) return
    if (fault.click_ms === 0) return this.click()
    this.later(Math.max(1, fault.click_ms - fault.touch_ms), () => this.click())
  }

  // What a browser makes of a touch: a mouse that comes, presses and lifts.
  private click(): void {
    const { hand, page, at, target, kind } = this
    const { told } = hand
    if (page.closed || !hand.look().pressed(target)) return
    if (this.mouse) {
      told.mouse('mousemove', at, target)
      if (told.mouse('mousedown', at, target)) hand.focus_move(target, kind)
      told.mouse('mouseup', at, target)
    } else hand.focus_move(target, kind)
    this.clicked(target)
  }

  private mouse_up(over: Element): void {
    const { button } = this
    this.hand.told.mouse('mouseup', this.at, over, { button })
    if (button !== 0) this.hand.told.mouse('auxclick', this.at, over, { button })
    if (!this.clicks || !this.target.isConnected) return
    // Lifted over something else, a mouse presses nothing, unless what it is on holds it.
    if (over === this.target && this.off_px > 0 && this.far_px >= away_px) return
    // Something around it holds the mouse, and works by its moves, as days that are painted.
    if (over !== this.target && over.contains(this.target)) this.press?.excused()
    this.clicked(over)
  }

  private clicked(target: Element): void {
    // A browser sends no click to what is switched off.
    if (!target.isConnected || this.page.closed || target.closest(':disabled') !== null) return
    this.page.taps.by_browser(this.press, () => this.hand.told.mouse('click', this.at, target))
  }

  // The system takes the hand's place: a call, a swipe from the edge, a palm. Now and then it takes
  // only the pointer: that the finger is lifted is still told, a while later.
  cancel(after_ms: number | null = null): Promise<boolean> {
    const { hand } = this
    return hand.act(() => {
      if (this.state !== 'down') return
      const why = after_ms === null ? 'broken off' : `${taken_away}, and lifted after that`
      this.broken(why)
      this.press?.ends(0, why)
      this.lifted()
      const { over } = this
      hand.told.pointer(this, 'pointercancel', this.at, over, null)
      this.let_go(over)
      if (this.kind === 'mouse') return
      const touch = (name: string) => hand.told.touch(this, name, this.at, this.target, null)
      if (after_ms === null) touch('touchcancel')
      else this.later(Math.max(1, after_ms), () => void touch('touchend'))
    })
  }

  // Something happened while it was down, after which nobody would call it a press.
  broken(why: string): void {
    this.void_by = why
    this.clicks = false
  }

  private lifted(): void {
    this.state = 'over'
    this.page.fingers.delete(this)
  }

  // The page went before it was lifted.
  lost(): void {
    this.press?.ends(null, 'lost')
    this.lifted()
  }

  private let_go(over: Element): void {
    const { pointers } = this.page
    if (pointers.get(this.id)) (over as HTMLElement).releasePointerCapture(this.id)
    pointers.delete(this.id)
  }
}
