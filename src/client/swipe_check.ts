// Swipe to check, as iOS does it: a line follows the finger to the right, and in the gap it
// leaves a round evergreen action grows and its tick draws. Past the line, a tap of haptics
// where there are any, and the action springs to ride the line's edge. Let go there, or flick,
// and the line is thrown on at the finger's speed and `thrown` is told; let go short and it
// springs home, keeping the finger's speed, and a hand may catch it on the way. A tap moves
// nothing and is left to the line. Moved a frame at a time, as the camera is: the springs are
// drawn motion; where the reader asks for stillness (motion_ms is 0) nothing travels.

import { useEffect, useRef, type PointerEvent, type RefObject } from 'react'
import { motion_ms } from './motion'

// How far the line is pulled to check it, the action's size, and its room from the edge it
// rides; how far a pull must go to choose sideways over scrolling.
const line = 88
const size = 44
const edge = 10
const slop = 6

// A flick checks from half the pull, at this speed in px/ms.
const flick = 0.6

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

type Swipe = {
  id: number
  from_x: number
  from_y: number
  axis: '' | 'x' | 'y'
  x: number
  speed: number
  last_x: number
  last_ms: number
  past: boolean
  done: boolean
  at: number
  at_speed: number
  mode: Mode
  frame: number
  clock: number
}

type Parts = {
  // The line that moves, and the action under it with its tick, drawn with pathLength 1.
  row: RefObject<HTMLElement | null>
  action: RefObject<HTMLElement | null>
}

// The swipe on one line. `can` says whether it checks; a line that cannot gives a little.
export function use_swipe_check(can: boolean, thrown: () => void, parts: Parts) {
  const s = useRef<Swipe>({
    id: -1,
    from_x: 0,
    from_y: 0,
    axis: '',
    x: 0,
    speed: 0,
    last_x: 0,
    last_ms: 0,
    past: false,
    done: false,
    at: 0,
    at_speed: 0,
    mode: 'still',
    frame: 0,
    clock: 0,
  })
  const told = useRef(thrown)
  told.current = thrown

  useEffect(() => () => cancelAnimationFrame(s.current.frame), [])

  const draw = () => {
    const swipe = s.current
    const row = parts.row.current
    const action = parts.action.current
    if (row === null) return

    row.style.transform = swipe.x === 0 ? '' : `translate3d(${swipe.x}px, 0, 0)`
    if (action === null) return

    const pulled = clamp(swipe.x / line)
    const riding = swipe.past || swipe.mode === 'thrown'
    const scale = riding ? 1 : 0.25 + 0.75 * ease_out(pulled)
    // Small, it stays whole inside the gap rather than cut by the line's start.
    if (!riding) swipe.at = Math.max(action_at(swipe.x, false), (scale * size) / 2 + 4)
    action.style.transform = `translate3d(${swipe.at}px, 0, 0) scale(${scale})`
    action.style.opacity = String(riding ? 1 : clamp((pulled - 0.15) * 2.5))
    action.style.setProperty('--drawn', String(clamp((pulled - 0.4) / 0.6)))
  }

  // The action springs toward the edge while it rides it.
  const ride = (ms: number) => {
    const swipe = s.current
    if (!swipe.past || swipe.mode === 'thrown') return
    const want = action_at(swipe.x, true)
    swipe.at_speed += (follow.k * (want - swipe.at) - follow.c * swipe.at_speed) * ms
    swipe.at += swipe.at_speed * ms
  }

  const run = (mode: Mode) => {
    const swipe = s.current
    cancelAnimationFrame(swipe.frame)
    swipe.mode = mode

    if (motion_ms('standard') === 0) {
      if (mode === 'home') {
        Object.assign(swipe, { x: 0, speed: 0, mode: 'still' })
        draw()
      } else if (mode === 'thrown') told.current()
      return
    }

    swipe.clock = performance.now()
    const step = (now: number) => {
      const ms = Math.min(32, now - swipe.clock)
      swipe.clock = now

      if (swipe.mode === 'home') {
        swipe.speed += (-home.k * swipe.x - home.c * swipe.speed) * ms
        swipe.x += swipe.speed * ms
        if (Math.abs(swipe.x) < 0.3 && Math.abs(swipe.speed) < 0.01) {
          Object.assign(swipe, { x: 0, speed: 0, mode: 'still' })
        }
      } else if (swipe.mode === 'thrown') {
        // Thrown, it keeps the finger's speed and gathers more as it goes.
        swipe.speed = Math.max(swipe.speed, 0.9) * 1.012 ** ms
        swipe.x += swipe.speed * ms
      }
      ride(ms)
      draw()

      const width = parts.row.current?.offsetWidth ?? 0
      if (swipe.mode === 'thrown' && swipe.x > width + edge) return told.current()
      if (swipe.mode === 'still') return
      swipe.frame = requestAnimationFrame(step)
    }
    swipe.frame = requestAnimationFrame(step)
  }

  const cross = (past: boolean) => {
    const swipe = s.current
    if (swipe.past === past) return
    swipe.past = past
    if (!past) return
    swipe.at_speed = 0
    navigator.vibrate?.(10)
  }

  // Brought back, as by Undo: from beyond the edge, springing home.
  const arrive = () => {
    const swipe = s.current
    swipe.x = parts.row.current?.offsetWidth ?? 0
    swipe.speed = -1.2
    swipe.past = false
    swipe.done = false
    run('home')
  }

  const onPointerDown = (event: PointerEvent) => {
    const swipe = s.current
    if (swipe.done || (event.pointerType === 'mouse' && event.button !== 0)) return
    cancelAnimationFrame(swipe.frame)
    // Caught on its way home: it goes on from where it is.
    Object.assign(swipe, {
      id: event.pointerId,
      from_x: event.clientX - swipe.x,
      from_y: event.clientY,
      axis: '',
      speed: 0,
      last_x: event.clientX,
      last_ms: event.timeStamp,
      mode: swipe.x === 0 ? 'still' : 'finger',
    })
  }

  const onPointerMove = (event: PointerEvent) => {
    const swipe = s.current
    if (event.pointerId !== swipe.id) return
    const pulled = event.clientX - swipe.from_x
    const down = event.clientY - swipe.from_y

    if (swipe.axis === '') {
      if (Math.abs(pulled) < slop && Math.abs(down) < slop) return
      swipe.axis = Math.abs(pulled) > Math.abs(down) ? 'x' : 'y'
      if (swipe.axis === 'y') {
        swipe.id = -1
        if (swipe.x !== 0) run('home')
        return
      }
      ;(event.currentTarget as Element).setPointerCapture(event.pointerId)
      swipe.mode = 'finger'
      swipe.clock = performance.now()
      const hold = (now: number) => {
        if (swipe.mode !== 'finger') return
        const ms = Math.min(32, now - swipe.clock)
        swipe.clock = now
        ride(ms)
        draw()
        swipe.frame = requestAnimationFrame(hold)
      }
      swipe.frame = requestAnimationFrame(hold)
    }

    swipe.x = !can ? rubber(pulled, 36) : pulled < 0 ? rubber(pulled, 24) : pulled
    const ms = Math.max(8, event.timeStamp - swipe.last_ms)
    swipe.speed = 0.75 * ((event.clientX - swipe.last_x) / ms) + 0.25 * swipe.speed
    swipe.last_x = event.clientX
    swipe.last_ms = event.timeStamp
    if (can) cross(swipe.x >= line)
    draw()
  }

  const let_go = (event: PointerEvent) => {
    const swipe = s.current
    if (event.pointerId !== swipe.id) return
    swipe.id = -1
    if (swipe.axis !== 'x') return
    const checks = can && event.type === 'pointerup' && lets_go(swipe.x, swipe.speed, swipe.past)
    if (checks) {
      cross(true)
      swipe.done = true
      return run('thrown')
    }
    cross(false)
    run('home')
  }

  // A pull sideways is not a press: the click it ends with opens nothing.
  const onClickCapture = (event: { stopPropagation(): void; preventDefault(): void }) => {
    if (s.current.axis !== 'x') return
    s.current.axis = ''
    event.stopPropagation()
    event.preventDefault()
  }

  return {
    arrive,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: let_go,
      onPointerCancel: let_go,
      onClickCapture,
    },
  }
}
