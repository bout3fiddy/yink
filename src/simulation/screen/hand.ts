// The hand of a person at a page: it sees what is shown, without knowing what Yink calls it, and
// presses, holds, drags, draws, writes and pastes there, with the events a browser gives for each,
// in their order. What a browser itself does after an event nobody stopped is done here too.

import { assert } from '../../shared/assert'
import type { World } from '../world/world'
import { dot_bytes } from './canvas'
import type { PageWindow } from './dom'
import { focusable } from './elements'
import { camera_of } from './layout'
import type { Page } from './page'
import { fault_some, Finger, type Point, type Pointer } from './finger'
import { scroller_of, sight_bring } from './scrolls'
import type { Look } from './styles'

export type { Finger, Point, Pointer } from './finger'

const frame_ms = 16
const pressable = 'button,a[href],[role="button"],[role="tab"],[role="menuitem"],[role="option"],' +
  '[role="switch"],[role="checkbox"],[role="radio"],[role="link"],summary,label,select,' +
  'input[type="checkbox"],input[type="radio"],[aria-haspopup],[tabindex="0"]'
const writable = 'textarea,input:not([type]),input[type="text"],input[type="search"],' +
  'input[type="email"],input[type="url"],input[type="password"],input[type="number"],' +
  'input[type="tel"],input[type="date"],input[type="time"],' +
  '[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]'

export type Held = {
  readonly metaKey?: boolean
  readonly ctrlKey?: boolean
  readonly shiftKey?: boolean
  readonly altKey?: boolean
}

// When something happened that the page is told of only later.
function happened(event: Event, at_ms: number | null): void {
  if (at_ms !== null) Object.defineProperty(event, 'timeStamp', { value: at_ms })
}

// A press on a picture in a button sends the form of that button. happy-dom sends it for a press on
// the button itself alone.
function form_sent(target: Element): void {
  const button = target.closest<HTMLButtonElement>('button')
  if (button === null || button === target || button.disabled || button.type !== 'submit') return
  button.form?.requestSubmit(button)
}

export class Hand {
  // The keys of the keyboard that are down meanwhile.
  held: Held = {}

  constructor(readonly world: World, readonly page: Page) {}

  private get window(): PageWindow {
    return this.page.window
  }

  get there(): boolean {
    return !this.page.closed && !this.page.program.gone
  }

  // Does something as the page, and waits until it is done. False when the page is gone or stopped.
  act(run: () => void): Promise<boolean> {
    const { clock } = this.world
    let late = false
    return new Promise((done) => {
      if (!this.there || this.page.device.asleep) return done(false)
      this.page.device.used()
      clock.after(0, this.page.program, () => {
        if (late) return
        this.page.frames_soon()
        this.page.touch()
        this.page.guarded(run)
        done(true)
      })
      clock.after(1, null, () => {
        late = true
        done(false)
      })
    })
  }

  wait(ms: number): Promise<void> {
    return new Promise((done) => void this.world.clock.after(ms, null, done))
  }

  look(): Look {
    return this.page.look()
  }

  // What stands in front of all else, when something does.
  front(look = this.look()): Element | null {
    const all = [...this.document.querySelectorAll('[aria-modal="true"],dialog[open]')]
    return all.filter((one) => look.drawn(one)).at(-1) ?? null
  }

  get document(): Document {
    return this.window.document as unknown as Document
  }

  // `through` for the board itself and what is drawn on it: layers lie over them that hand on what
  // they are not for, and most shapes leave the presses to the board.
  private found(selector: string, through = false): readonly Element[] {
    return this.page.as_it_stands(`found${through ? ' through' : ''} ${selector}`, () => {
      const look = this.look()
      const from = this.front(look) ?? this.document.body
      return [...from.querySelectorAll(selector)].filter((one) =>
        (through ? look.drawn(one) : look.pressed(one)) &&
        !(one as HTMLButtonElement).disabled && one.getAttribute('aria-disabled') !== 'true' &&
        (through || look.covered_by(one) === null))
    })
  }

  pressables(): Element[] {
    return [...this.found(pressable), ...this.shades()]
  }

  // The shade behind what lies over the page, which people press to put that away.
  shades(): readonly Element[] {
    return this.page.as_it_stands('shades', () => {
      const look = this.look()
      const from = this.front(look) ?? this.document.body
      return look.shades().filter((one) => from.contains(one) && look.covered_by(one) === null)
    })
  }

  // All that is seen of the page or of a part of it, whatever it is for.
  drawn(part: string | null): Element[] {
    return this.found('div,span,p,li,h1,h2,h3,section,header,svg').filter((one) =>
      part === null || one.closest(part) !== null)
  }

  writables(): Element[] {
    return this.found(writable).filter((one) => !(one as HTMLInputElement).readOnly)
  }

  // Where the board can be drawn on, when nothing is in front of it.
  canvas(): Element | null {
    return this.found('.tl-canvas', true)[0] ?? null
  }

  // Which place of the board is seen at a point of the screen.
  on_paper(at: Point): Point {
    const { scale, left, top } = camera_of(this.document.querySelector('.tl-html-layer'))
    return { x: at.x / scale - left, y: at.y / scale - top }
  }

  // What is drawn and written on the board, that can be pressed there.
  shapes(): Element[] {
    const canvas = this.canvas()
    if (canvas === null) return []
    const { left, right, top, bottom } = canvas.getBoundingClientRect()
    return this.found('.tl-shape', true).filter((one) => {
      const { x, y } = this.middle(one)
      return x > left && x < right && y > top && y < bottom
    })
  }

  // Turns a wheel over something, or spreads two fingers there on a pad beside the keyboard.
  wheel(target: Element, by: number, spread: boolean): Promise<boolean> {
    return this.act(() => this.wheel_tell(target, by, spread))
  }

  private wheel_tell(target: Element, by: number, spread = false): void {
    const at = this.middle(target)
    const more = { deltaX: 0, deltaY: by, deltaMode: 0, ctrlKey: spread, metaKey: false }
    this.tell(target, this.event('WheelEvent', 'wheel', at, more), at)
  }

  // The parts that hold more than is seen of them.
  scrollers(): Element[] {
    return [...this.page.as_it_stands('scrollers', () => {
      const look = this.look()
      const from = this.front(look) ?? this.document.body
      return [...from.querySelectorAll('*')].filter((one) => look.scrolls(one) &&
        look.drawn(one) && one.scrollHeight > one.clientHeight + 1)
    })]
  }

  // Moves what is in such a part, over a few frames. The browser takes the finger for it.
  async scroll(part: Element, by: number): Promise<void> {
    const finger = this.page.device.touch
      ? this.finger('touch', part, this.middle(part)) : null
    if (finger !== null) {
      if (!(await finger.down())) return finger.lost()
      await this.wait(frame_ms)
      await finger.move({ x: finger.at.x, y: finger.at.y - Math.sign(by) * 12 })
      await finger.cancel(5 * frame_ms)
    }
    for (let count = 0; count < 4 && part.isConnected; count += 1) {
      await this.wait(frame_ms)
      await this.act(() => {
        if (finger === null) this.wheel_tell(part, by / 4)
        part.scrollTop += by / 4
      })
    }
  }

  // A picture as a phone's camera gives it, though a small one.
  picture(): File {
    const { File: PageFile } = this.window as unknown as { File: typeof File }
    return new PageFile([dot_bytes], 'IMG_0001.png', { type: 'image/png' })
  }

  middle(element: Element): Point {
    const { x, y, width, height } = element.getBoundingClientRect()
    return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
  }

  // People press a thing anywhere on it, and most often near its middle. What is drawn on a board
  // need not fill its box.
  private spot(element: Element): Point {
    const { world, page: { faults: { prng } } } = this
    const middle = this.middle(element)
    if (world.calm || element.closest('.tl-canvas') !== null || prng.chance(0.5)) return middle
    const { left, top, width, height } = element.getBoundingClientRect()
    const along = (from: number, size: number) =>
      size < 1 ? from : Math.min(from + size - 1, Math.ceil(from + prng.fraction() * size))
    return { x: along(left, width), y: along(top, height) }
  }

  // Pointers.

  private event(kind: string, name: string, at: Point, more: Record<string, unknown>): Event {
    const { window } = this
    const given = {
      bubbles: true, cancelable: true, composed: true, view: window, button: 0,
      clientX: at.x, clientY: at.y, screenX: at.x, screenY: at.y, pageX: at.x, pageY: at.y,
      offsetX: at.x, offsetY: at.y, ...this.held, ...more,
    }
    const event = new (window[kind] as new (name: string, given: object) => Event)(name, given)
    const own = { ...more, view: window, pageX: at.x, pageY: at.y, x: at.x, y: at.y }
    for (const [key, value] of Object.entries(own)) {
      if ((event as unknown as Record<string, unknown>)[key] === value) continue
      Object.defineProperty(event, key, { value, configurable: true })
    }
    return event
  }

  private tell(target: Element, event: Event, at: Point): boolean {
    this.window.__layout.under = { ...at, element: target }
    return target.dispatchEvent(event)
  }

  private pointer(
    { kind, id, primary, button }: Finger, name: string, at: Point, target: Element,
    at_ms: number | null,
  ): boolean {
    const down = name === 'pointerdown' || name === 'pointermove'
    const quick = name === 'pointermove' ? -1 : button
    const more = {
      pointerId: id, pointerType: kind, isPrimary: primary, button: quick,
      buttons: !down ? 0 : button === 0 ? 1 : button,
      width: kind === 'touch' ? 24 : 1, height: kind === 'touch' ? 24 : 1,
      pressure: down ? kind === 'pen' ? 0.3 + (id + at.x) % 7 / 10 : 0.5 : 0, tiltX: 0, tiltY: 0,
    }
    const event = this.event('PointerEvent', name, at, more)
    const same = () => [event]
    Object.assign(event, { getCoalescedEvents: same, getPredictedEvents: () => [] })
    happened(event, at_ms)
    return this.tell(target, event, at)
  }

  private touch(
    { id, beside: others }: Finger, name: string, at: Point, target: Element,
    at_ms: number | null,
  ) {
    const { window } = this
    const touch = { identifier: id, target, clientX: at.x, clientY: at.y, pageX: at.x, pageY: at.y,
      screenX: at.x, screenY: at.y, radiusX: 12, radiusY: 12, force: 0.5, rotationAngle: 0,
      touchType: 'direct' }
    const rest = others.map((one) => ({ ...touch, identifier: one.id, target: one.target,
      clientX: one.at.x, clientY: one.at.y }))
    const gone = name === 'touchend' || name === 'touchcancel'
    const event = new window.Event(name, { bubbles: true, cancelable: true, composed: true })
    const all = gone ? rest : [touch, ...rest]
    Object.assign(event, {
      touches: all, targetTouches: all.filter((one) => one.target === target),
      changedTouches: [touch], ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
    })
    happened(event as unknown as Event, at_ms)
    return this.tell(target, event as unknown as Event, at)
  }

  // Lays a finger, pencil or mouse on something. What is given back moves it and lifts it.
  finger(kind: Pointer, start: Element, at: Point): Finger {
    return new Finger(this, kind, this.taker(start), at, fault_some(this.page, kind))
  }

  // What is seen but takes no presses leaves them to what it stands in.
  private taker(start: Element): Element {
    const look = this.look()
    let one = start
    while (look.drawn(one) && !look.pressed(one) && one.parentElement !== null) {
      one = one.parentElement
    }
    return one
  }

  // For `Finger` alone: one event of each kind a browser gives for a move of the hand.
  told = {
    pointer: this.pointer.bind(this),
    touch: this.touch.bind(this),
    mouse: (name: string, at: Point, target: Element, more: Record<string, unknown> = {}) => {
      const goes_on = this.tell(target, this.event(name === 'click' ? 'PointerEvent' : 'MouseEvent',
        name, at, { detail: 1, buttons: name === 'mousedown' ? 1 : 0, ...more }), at)
      if (name === 'click' && goes_on) form_sent(target)
      return goes_on
    },
  }

  // The keyboard goes where the hand pressed, as a browser moves it: a button of Safari's takes
  // none, and a finger on one leaves it where it was.
  focus_move(target: Element, kind: Pointer): void {
    const { activeElement } = this.document
    const button = target.closest('button,a[href],[role="button"],summary')
    const to = target.closest(focusable)
    if (to !== null && to !== button) return void (to as HTMLElement).focus()
    if (button !== null && kind !== 'mouse') return
    if (activeElement !== null && !activeElement.contains(target)) {
      (activeElement as HTMLElement).blur()
    }
  }

  // The run is told what somebody is about to press, by whatever way: it notes what stands there.
  meant(target: Element): void {
    this.page.pressed = target
    this.page.device.screens.on_act?.(this.page, target)
  }

  // One press, short or long, that may slip a little.
  async press(target: Element, kind: Pointer, hold_ms = 60, slip: Point | null = null) {
    // What is further down in a list is brought into sight first.
    if (scroller_of(this.page, target) !== null) {
      await this.act(() => sight_bring(this.page, target))
    }
    const finger = this.finger(kind, target, this.spot(target))
    if (this.look().read_out_only(target)) return this.told_to_press(target as HTMLElement)
    if (!(await finger.down())) return false
    if (slip !== null) {
      await this.wait(hold_ms / 2)
      await finger.move({ x: finger.at.x + slip.x, y: finger.at.y + slip.y })
    }
    await this.wait(hold_ms)
    return finger.up()
  }

  // With the other button of a mouse, which is there to ask what can be done with a thing.
  async press_other(target: Element): Promise<boolean> {
    const finger = this.finger('mouse', target, this.middle(target))
    finger.button = 2
    if (!(await finger.down())) return false
    await this.wait(60)
    return finger.up()
  }

  // No finger meets it. The device presses it for whoever has the page read out, by a click alone.
  private told_to_press(target: HTMLElement): Promise<boolean> {
    return this.act(() => {
      const { taps } = this.page
      this.meant(target)
      const press = taps.begins(target, 'key')
      taps.by_browser(press, () => target.click())
      press?.ends(1, '')
    })
  }

  // A line drawn with one or more fingers, each along points of its own, at the pace of frames.
  async draw(kind: Pointer, target: Element, lines: readonly (readonly Point[])[], pace_ms = 16) {
    const fingers: Finger[] = []
    for (const line of lines) {
      assert(line.length > 0, 'a line begins somewhere')
      const finger = this.finger(kind, target, line[0]!)
      if (!(await finger.down())) {
        for (const one of fingers) one.lost()
        return null
      }
      fingers.push(finger)
    }
    const most = Math.max(...lines.map((line) => line.length))
    for (let at = 1; at < most; at += 1) {
      await this.wait(pace_ms)
      for (const [which, finger] of fingers.entries()) {
        const point = lines[which]![at]
        if (point !== undefined) await finger.move(point)
      }
    }
    return fingers
  }
}

