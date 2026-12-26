// The microphone flicked to the left (`hold_record`): sound alone, recorded until it is tapped.
// The button goes with the finger and draws a pill out behind it. Let go, it flies to the left
// end, gives against it and springs to rest as Stop; tapped there it rolls home, and the sound
// waits with its chat to be sent. Pulled too little, it springs home and nothing is recorded.
// Held still, it records until the finger lifts. A tap on the button stays what it was.
//
// An iPhone takes a touch away (`pointercancel`) as a microphone opens under it, and tells of no
// lift. So a pull asks for no microphone: a flick asks as the finger lifts, and nothing breaks
// it. A hold must ask under the finger: taken away then, it goes left as a flick does, where the
// button shows Stop, and a tap ends it. It never ends by itself under a finger still down.
//
// Moved a frame at a time, as a line swiped to be checked is: the springs are drawn motion, and
// where the reader asks for stillness (motion_ms is 0) nothing travels.

import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from 'react'
import './voice_flick.css'
import { motion_ms } from './motion'
import { use_press_hold } from './press_hold'
import type { PrimeEvents } from './voice_record'

// How far a finger goes before the button follows; how far a pull records wherever it is let
// go; and how far, at what speed in px/ms, a flick does.
const slop = 6
const arm = 44
const flick_px = 12
const flick = 0.3

// A lift later than this after the last move is a finger that stopped, not a flick.
const flick_rest_ms = 80

// The button's room within the pill, how much of the pill shows behind a press and a hold, and
// how far past an end the button gives.
const room = 4
const peek_press = 18
const peek_hold = 148
const give_most = 12

// The springs, per ms: left it is loose, so that it lands with a bounce; home is quicker.
const left = { k: 0.00024, c: 0.0125 }
const home = { k: 0.0004, c: 0.019 }
const swell = { k: 0.0009, c: 0.02 }
const draw_out = { k: 0.0005, c: 0.03 }

const clamp = (value: number) => Math.min(1, Math.max(0, value))

// Whether a pull let go here, at this speed, records. Left is below 0.
export const flicked = (x: number, speed: number) =>
  x <= -arm || (x <= -flick_px && speed <= -flick)

// Where the button is drawn, and how flat it lies against the end it ran into, from 0 to 1. Past
// an end it gives less the further it goes.
export function button_at(x: number, far: number): { x: number; flat: number } {
  const over = x < -far ? x + far : Math.max(0, x)
  if (over === 0) return { x, flat: 0 }

  const flat = 1 - 1 / (Math.abs(over) / (2 * give_most) + 1)
  return { x: (over < 0 ? -far : 0) + Math.sign(over) * flat * give_most, flat }
}

type Spring = { at: number; speed: number; to: number }
const spring = (at: number): Spring => ({ at, speed: 0, to: at })

function spring_step(it: Spring, { k, c }: { k: number; c: number }, ms: number) {
  it.speed += (k * (it.to - it.at) - c * it.speed) * ms
  it.at += it.speed * ms
}

const spring_rests = (it: Spring, near: number) =>
  Math.abs(it.at - it.to) < near && Math.abs(it.speed) < near / 40

function spring_rest(it: Spring) {
  it.at = it.to
  it.speed = 0
}

type Parts = {
  button: RefObject<HTMLElement | null>
  pill: RefObject<HTMLElement | null>
}

// The button's place from home, left of it below 0, its size, and how much of the pill shows
// before it has moved.
export class Flick {
  readonly x = spring(0)
  readonly size = spring(1)
  readonly peek = spring(0)
  // Told as it comes to rest at home.
  rested: () => void = () => {}
  finger = -1
  pulled = false
  private from_x = 0
  private last_x = 0
  private last_ms = 0
  private far = 0
  private tail = 0
  private width = 0
  private frame = 0
  private clock = 0

  constructor(private readonly parts: Parts) {}

  // The button's way to the left end, and what stands to its right, as they are laid out now.
  private measure() {
    const button = this.parts.button.current
    const around = this.parts.pill.current?.offsetParent
    if (!button || !(around instanceof HTMLElement)) return

    let at = 0
    for (let node: HTMLElement | null = button; node !== null && node !== around;) {
      at += node.offsetLeft
      node = node.offsetParent as HTMLElement | null
    }
    this.width = button.offsetWidth
    this.far = at - room
    this.tail = around.clientWidth - at - this.width - room
  }

  private draw() {
    const button = this.parts.button.current
    const pill = this.parts.pill.current
    if (!button || !pill) return

    const { x, flat } = button_at(this.x.at, this.far)
    const long = flat > 0 ? 0 : Math.min(0.26, Math.abs(this.x.speed) * 0.13)
    const wide = this.size.at * (1 + long) * (1 - 0.24 * flat)
    const tall = this.size.at * (1 - 0.6 * long) * (1 + 0.12 * flat)
    const still = x === 0 && wide === 1 && tall === 1
    button.style.transform = still ? '' : `translate3d(${x}px, 0, 0) scale(${wide}, ${tall})`

    // The pill goes from the button's left to the well's right, and what it holds keeps clear of
    // the button at either end.
    const out = Math.max(-x, this.peek.at, 0)
    const own = this.width + 2 * room
    pill.style.width = `${own + this.tail + out}px`
    pill.style.opacity = String(clamp(out / 14))
    pill.style.paddingLeft = `${Math.min(own, 14 + Math.max(0, -x))}px`
    pill.style.paddingRight = `${Math.max(0, own + this.tail + Math.min(0, x))}px`
  }

  private step(ms: number) {
    const dragged = this.finger !== -1 && this.pulled
    if (!dragged) spring_step(this.x, this.x.to < 0 ? left : home, ms)
    spring_step(this.size, swell, ms)
    spring_step(this.peek, draw_out, ms)
  }

  private rests() {
    if (this.finger !== -1) return false
    return spring_rests(this.x, 0.4) && spring_rests(this.size, 0.004) &&
      spring_rests(this.peek, 0.4)
  }

  private rest() {
    for (const each of [this.x, this.size, this.peek]) spring_rest(each)
    this.frame = 0
    this.draw()
    if (this.x.to === 0) this.rested()
  }

  private run() {
    this.measure()
    if (motion_ms('standard') === 0) {
      if (this.finger !== -1 && this.pulled) return this.draw()
      return this.rest()
    }
    if (this.frame !== 0) return

    this.clock = performance.now()
    const tick = (now: number) => {
      // Steps of 4 ms at most: the springs are stiff, and a slow frame must not throw them.
      let ms = Math.min(40, Math.max(0, now - this.clock))
      this.clock = now
      for (; ms > 0; ms -= 4) this.step(Math.min(4, ms))
      if (this.rests()) return this.rest()
      this.draw()
      this.frame = requestAnimationFrame(tick)
    }
    this.frame = requestAnimationFrame(tick)
  }

  // The button is gone. The pill, which may outlast it, is not left where it was.
  stop() {
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.parts.pill.current?.removeAttribute('style')
  }

  down({ pointerId, clientX, timeStamp }: PointerEvent) {
    this.finger = pointerId
    this.pulled = false
    this.from_x = clientX
    this.last_x = clientX
    this.last_ms = timeStamp
    this.size.to = 0.84
    this.run()
  }

  // The button goes with the finger. Whether it has gone far enough to record is shown on it.
  move({ clientX, timeStamp }: PointerEvent) {
    const x = clientX - this.from_x
    if (!this.pulled && Math.abs(x) < slop) return
    this.pulled = true
    this.size.to = 1.06
    const speed = (clientX - this.last_x) / Math.max(6, timeStamp - this.last_ms)
    this.x.speed = 0.7 * speed + 0.3 * this.x.speed
    this.last_x = clientX
    this.last_ms = timeStamp
    this.x.at = x
    const armed = x <= -arm
    if (armed && !this.armed()) navigator.vibrate?.(10)
    this.parts.button.current?.toggleAttribute('data-armed', armed)
    this.run()
  }

  private armed = () => this.parts.button.current?.hasAttribute('data-armed') === true

  // The finger is gone. Says whether it flicked.
  up({ timeStamp }: PointerEvent): boolean {
    this.finger = -1
    if (timeStamp - this.last_ms >= flick_rest_ms) this.x.speed = 0
    return this.pulled && flicked(this.x.at, this.x.speed)
  }

  held() {
    this.size.to = 1.12
    this.peek.to = peek_hold
    this.run()
  }

  sure() {
    this.peek.to = peek_press
    this.run()
  }

  // To the left end, at the finger's speed or a good one of its own.
  go_left() {
    this.settle()
    this.measure()
    if (this.x.to !== -this.far) {
      this.x.to = -this.far
      this.x.speed = Math.max(-3.2, Math.min(this.x.speed, -0.9))
    }
    this.run()
  }

  go_home() {
    if (this.finger !== -1) this.pulled = true
    this.settle()
    this.x.to = 0
    this.run()
  }

  // The well has another width: Stop stays at its left end.
  refit() {
    if (this.x.to === 0) return
    this.measure()
    this.x.to = -this.far
    this.run()
  }

  private settle() {
    this.finger = -1
    this.size.to = 1
    this.peek.to = 0
    this.parts.button.current?.removeAttribute('data-armed')
  }
}

type Flicks = {
  readonly pill: RefObject<HTMLElement | null>
  readonly holdable: boolean
  // Sound alone is being taken, or its microphone is opening; and the finger is not needed.
  readonly sounding: boolean
  readonly locked: boolean
  // The same, asked now rather than as last drawn.
  readonly sounds: () => boolean
  readonly hold: () => void
  readonly lock: () => void
  readonly release: () => void
  readonly away_set: (away: boolean) => void
}

// The recording locks and the button goes left. Where no recording would start, it goes home.
function flick_record(flick: Flick, voice: Flicks) {
  if (!voice.sounds()) voice.hold()
  if (!voice.sounds()) return flick.go_home()

  voice.lock()
  voice.away_set(true)
  flick.go_left()
}

function flick_up(flick: Flick, voice: Flicks, event: PointerEvent) {
  if (event.pointerId !== flick.finger) return
  const flicked = flick.up(event)
  const sounds = voice.sounds()

  // Pressed as Stop: the click that follows ends it.
  if (sounds && voice.locked) return flick.go_left()

  const taken = event.type === 'pointercancel'
  if (taken ? sounds : flicked) return flick_record(flick, voice)

  if (sounds) voice.release()
  flick.go_home()
}

// The button's handlers beside those that ready a microphone for a tap, and the question its
// click asks.
export function use_voice_flick(voice: Flicks) {
  const button = useRef<HTMLButtonElement>(null)
  const latest = useRef(voice)
  latest.current = voice
  const made = useRef<Flick | null>(null)
  made.current ??= new Flick({ button, pill: voice.pill })
  const flick = made.current
  flick.rested = () => {
    if (!latest.current.sounds()) latest.current.away_set(false)
  }

  const stop = voice.sounding && voice.locked
  useLayoutEffect(() => {
    if (stop) flick.go_left()
    else if (!voice.sounding) flick.go_home()
  }, [flick, stop, voice.sounding, voice.holdable])
  useEffect(() => {
    const refit = () => flick.refit()
    window.addEventListener('resize', refit)
    return () => {
      window.removeEventListener('resize', refit)
      flick.stop()
      latest.current.away_set(false)
    }
  }, [flick])

  const press = use_press_hold({
    able: () => latest.current.holdable,
    sure: () => flick.sure(),
    held: () => {
      latest.current.hold()
      latest.current.away_set(true)
      flick.held()
    },
    let_go: () => {},
  })
  const props = (primed: Partial<PrimeEvents>) =>
    voice.holdable || voice.sounding ? flick_events(flick, latest, primed, press.events) : primed
  // A pull is no press: the click it may end with starts nothing.
  const tapped = (event: MouseEvent) => press.tapped(event) && (event.detail === 0 || !flick.pulled)
  return { button, props, tapped }
}

type PressEvents = ReturnType<typeof use_press_hold>['events']

function flick_events(
  flick: Flick,
  latest: { readonly current: Flicks },
  primed: Partial<PrimeEvents>,
  press: PressEvents,
) {
  return {
    ...primed,
    ...press,
    'data-holdable': true,
    'aria-description': 'Flick left to record sound only, sent when you say',
    'aria-keyshortcuts': 'ArrowLeft',
    onPointerDown: (event: PointerEvent) => {
      primed.onPointerDown?.(event)
      press.onPointerDown(event)
      if (flick.finger !== -1 || !event.isPrimary || event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      flick.down(event)
    },
    onPointerMove: (event: PointerEvent) => {
      press.onPointerMove(event)
      if (event.pointerId !== flick.finger || latest.current.locked && latest.current.sounds()) {
        return
      }
      flick.move(event)
    },
    onPointerUp: (event: PointerEvent) => {
      primed.onPointerUp?.()
      press.onPointerUp(event)
      flick_up(flick, latest.current, event)
    },
    onPointerCancel: (event: PointerEvent) => {
      primed.onPointerCancel?.()
      press.onPointerCancel(event)
      flick_up(flick, latest.current, event)
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' || event.repeat || !latest.current.holdable) return
      event.preventDefault()
      flick_record(flick, latest.current)
    },
  }
}
