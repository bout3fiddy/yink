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

const slop = 6
const arm = 44
const flick_px = 12
const flick = 0.3

const flick_rest_ms = 80

const room = 4
const peek_press = 18
const peek_hold = 148
const give_most = 12

const left = { k: 0.00024, c: 0.0125 }
const home = { k: 0.0004, c: 0.019 }
const swell = { k: 0.0009, c: 0.02 }
const draw_out = { k: 0.0005, c: 0.03 }

const clamp = (value: number) => Math.min(1, Math.max(0, value))

export const flicked = (x: number, speed: number) =>
  x <= -arm || (x <= -flick_px && speed <= -flick)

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

export class Flick {
  readonly x = spring(0)
  readonly size = spring(1)
  readonly peek = spring(0)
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
      let ms = Math.min(40, Math.max(0, now - this.clock))
      this.clock = now
      for (; ms > 0; ms -= 4) this.step(Math.min(4, ms))
      if (this.rests()) return this.rest()
      this.draw()
      this.frame = requestAnimationFrame(tick)
    }
    this.frame = requestAnimationFrame(tick)
  }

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
  readonly listen_key?: () => unknown
  readonly sounding: boolean
  readonly locked: boolean
  readonly sounds: () => boolean
  readonly hold: () => void
  readonly lock: () => void
  readonly release: () => void
  readonly away_set: (away: boolean) => void
}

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

  if (sounds && voice.locked) return flick.go_left()

  const taken = event.type === 'pointercancel'
  if (taken ? sounds : flicked) return flick_record(flick, voice)

  if (sounds) voice.release()
  flick.go_home()
}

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
    same: () => latest.current.listen_key?.(),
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
