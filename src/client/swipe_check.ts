// Swipe to check, as iOS does it: a line follows the finger to the right, and in the gap it
// leaves a round evergreen action grows and its tick draws. Past the line, a tap of haptics
// where there are any, and the action springs to ride the line's edge. Let go there, or flick,
// and the line is thrown on at the finger's speed and `thrown` is told; let go short and it
// springs home, keeping the finger's speed, and a hand may catch it on the way. A tap moves
// nothing and is left to the line. Moved a frame at a time, as the camera is: the springs are
// drawn motion; where the reader asks for stillness (motion_ms is 0) nothing travels.

import { useEffect, useRef, type MouseEvent, type PointerEvent, type RefObject } from 'react'
import { motion_ms } from './motion'

// How far the line is pulled to check it, the action's size, and its room from the edge it
// rides; how far a pull must go to choose sideways over scrolling (above tap_slop_px = 8 so a
// wobbly finger tap never locks into a swipe and swallows the click).
const line = 88
const size = 44
const edge = 10
const slop = 10

// A flick checks from half the pull, at this speed in px/ms.
const flick = 0.6

// A lift later than this after the last move is a finger that stopped, not a flick.
const flick_rest_ms = 80

// The springs, per ms: home is stiff and a little under critical, so it barely overshoots; the
// action following the edge is quicker.
const home = { k: 0.00045, c: 0.034 }
const follow = { k: 0.0016, c: 0.06 }

const clamp = (value: number) => Math.min(1, Math.max(0, value))
const ease_out = (t: number) => 1 - (1 - t) ** 3

// Pulled the wrong way, a line gives less the further it goes, never past `most`.
export const rubber = (x: number, most: number) =>
  Math.sign(x) * most * (1 - 1 / ((Math.abs(x) * 0.55) / most + 1))

// Where the action stands, its centre from the line's start: in the middle of the gap, or once
// past the line, riding the edge.
export const action_at = (x: number, riding: boolean) =>
  riding ? Math.max(size / 2 + 8, x - edge - size / 2) : x / 2

// Whether a let go checks: past the line, or flicked from half of it, and not pulled back.
export const lets_go = (x: number, speed: number, past: boolean) =>
  speed > -0.3 && (past || (speed > flick && x > line / 2))

type Mode = 'still' | 'finger' | 'home' | 'thrown'

type Parts = {
  // The line that moves, and the action under it with its tick, drawn with pathLength 1.
  row: RefObject<HTMLElement | null>
  action: RefObject<HTMLElement | null>
}

// One line's swipe: where it is and how fast, where the finger took it from, and the action's
// own spring. `can` says whether it checks; a line that cannot gives a little.
class Swipe {
  can = false
  thrown: () => void = () => {}
  id = -1
  from_x = 0
  from_y = 0
  start_x = 0
  axis: '' | 'x' | 'y' = ''
  x = 0
  speed = 0
  prior_x = 0
  prior_ms = 0
  last_x = 0
  last_ms = 0
  past = false
  done = false
  at = 0
  at_speed = 0
  mode: Mode = 'still'
  frame = 0
  clock = 0

  constructor(private readonly parts: Parts) {}

  draw() {
    const row = this.parts.row.current
    const action = this.parts.action.current
    if (row === null) return

    row.style.transform = this.x === 0 ? '' : `translate3d(${this.x}px, 0, 0)`
    if (action === null) return

    const pulled = clamp(this.x / line)
    const riding = this.past || this.mode === 'thrown'
    const scale = riding ? 1 : 0.25 + 0.75 * ease_out(pulled)
    if (riding && motion_ms('standard') === 0) this.at = action_at(this.x, true)
    // Small, it stays whole inside the gap rather than cut by the line's start.
    if (!riding) this.at = Math.max(action_at(this.x, false), (scale * size) / 2 + 4)
    action.style.transform = `translate3d(${this.at}px, 0, 0) scale(${scale})`
    action.style.opacity = String(riding ? 1 : clamp((pulled - 0.15) * 2.5))
    action.style.setProperty('--drawn', String(clamp((pulled - 0.4) / 0.6)))
  }

  // The action springs toward the edge while it rides it.
  ride(ms: number) {
    if (!this.past || this.mode === 'thrown') return
    const want = action_at(this.x, true)
    this.at_speed += (follow.k * (want - this.at) - follow.c * this.at_speed) * ms
    this.at += this.at_speed * ms
  }

  // One step of the springs: home, a little under critical; thrown, gathering speed.
  step(ms: number) {
    if (this.mode === 'home') {
      this.speed += (-home.k * this.x - home.c * this.speed) * ms
      this.x += this.speed * ms
      if (Math.abs(this.x) < 0.3 && Math.abs(this.speed) < 0.01) this.rest()
    } else if (this.mode === 'thrown') {
      this.speed = Math.max(this.speed, 0.9) * 1.012 ** ms
      this.x += this.speed * ms
    }
    this.ride(ms)
    this.draw()
  }

  rest() {
    this.x = 0
    this.speed = 0
    this.mode = 'still'
  }

  run(mode: Mode) {
    cancelAnimationFrame(this.frame)
    this.mode = mode
    if (motion_ms('standard') === 0) return this.still()

    this.clock = performance.now()
    const tick = (now: number) => {
      const ms = Math.min(32, now - this.clock)
      this.clock = now
      if (this.mode === 'finger') {
        this.ride(ms)
        this.draw()
      } else this.step(ms)
      const width = this.parts.row.current?.offsetWidth ?? 0
      if (this.mode === 'thrown' && this.x > width + edge) return this.thrown()
      if (this.mode === 'still') return
      this.frame = requestAnimationFrame(tick)
    }
    this.frame = requestAnimationFrame(tick)
  }

  // Where the reader asks for stillness, nothing travels: it is home, or gone, at once.
  still() {
    if (this.mode === 'home') {
      this.rest()
      this.draw()
    } else if (this.mode === 'thrown') this.thrown()
  }

  cross(past: boolean) {
    if (this.past === past) return
    this.past = past
    if (!past) return
    this.at_speed = 0
    navigator.vibrate?.(10)
  }

  // Brought back, as by Undo: from beyond the edge, springing home.
  arrive() {
    this.x = this.parts.row.current?.offsetWidth ?? 0
    this.speed = -1.2
    this.past = false
    this.done = false
    this.run('home')
  }

  down(event: PointerEvent) {
    const swiping = this.id !== -1 && this.mode !== 'still'
    if (this.done || event.isPrimary === false || swiping) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    cancelAnimationFrame(this.frame)
    // Caught on its way home: it goes on from where it is.
    this.id = event.pointerId
    this.from_x = event.clientX - this.x
    this.from_y = event.clientY
    this.start_x = event.clientX
    this.axis = ''
    this.speed = 0
    this.prior_x = event.clientX
    this.prior_ms = event.timeStamp
    this.last_x = event.clientX
    this.last_ms = event.timeStamp
    this.mode = this.x === 0 ? 'still' : 'finger'
  }

  // The first move past the slop chooses: sideways is the swipe's, up or down the page's.
  choose(event: PointerEvent, across: number, down: number): boolean {
    if (Math.abs(across) < slop && Math.abs(down) < slop) return false
    this.axis = Math.abs(across) > Math.abs(down) ? 'x' : 'y'
    if (this.axis === 'y') {
      this.id = -1
      if (this.x !== 0) this.run('home')
      return false
    }
    ;(event.currentTarget as Element).setPointerCapture(event.pointerId)
    this.run('finger')
    return true
  }

  move(event: PointerEvent) {
    if (event.pointerId !== this.id) return
    const pulled = event.clientX - this.from_x
    const across = event.clientX - this.start_x
    if (this.axis === '' && !this.choose(event, across, event.clientY - this.from_y)) return

    this.x = !this.can ? rubber(pulled, 36) : pulled < 0 ? rubber(pulled, 24) : pulled
    this.prior_x = this.last_x
    this.prior_ms = this.last_ms
    this.last_x = event.clientX
    this.last_ms = event.timeStamp
    if (this.can) this.cross(this.x >= line)
    this.draw()
  }

  // Last displacement over elapsed time through lift (at least 8 ms), or 0 after a rest.
  release_speed(lift_ms: number): number {
    if (lift_ms - this.last_ms >= flick_rest_ms) return 0
    const ms = Math.max(8, lift_ms - this.prior_ms)
    return (this.last_x - this.prior_x) / ms
  }

  up(event: PointerEvent) {
    if (event.pointerId !== this.id) return
    this.id = -1
    if (this.axis !== 'x') {
      if (this.x !== 0) this.run('home')
      return
    }
    this.speed = this.release_speed(event.timeStamp)
    const ended = event.type === 'pointerup'
    if (!ended) this.axis = ''
    if (this.can && ended && lets_go(this.x, this.speed, this.past)) {
      this.cross(true)
      this.done = true
      return this.run('thrown')
    }
    this.cross(false)
    this.run('home')
  }

  // A pull sideways is not a press: the click it ends with opens nothing.
  click(event: { stopPropagation(): void; preventDefault(): void }) {
    if (this.axis !== 'x') return
    this.axis = ''
    event.stopPropagation()
    event.preventDefault()
  }
}

// The swipe on one line, and its handlers for the element that holds the line and its action.
export function use_swipe_check(can: boolean, thrown: () => void, parts: Parts) {
  const ref = useRef<Swipe | null>(null)
  ref.current ??= new Swipe(parts)
  const swipe = ref.current
  swipe.can = can
  swipe.thrown = thrown
  useEffect(() => () => cancelAnimationFrame(swipe.frame), [swipe])
  return {
    arrive: () => swipe.arrive(),
    handlers: {
      onPointerDown: (event: PointerEvent) => swipe.down(event),
      onPointerMove: (event: PointerEvent) => swipe.move(event),
      onPointerUp: (event: PointerEvent) => swipe.up(event),
      onPointerCancel: (event: PointerEvent) => swipe.up(event),
      onClickCapture: (event: MouseEvent) => swipe.click(event),
    },
  }
}
