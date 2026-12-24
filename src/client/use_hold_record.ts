// The microphone held (`hold_record`): sound alone is recorded until the finger lifts, then
// waits with its chat to be sent. A tap on the button stays what it was. Slid to the left while
// held, the recording locks: the lift no longer ends it, and a tap does.
//
// A device may take a touch away as its microphone opens (`pointercancel`), and the lift is
// then never told. The recording goes on, and a tap on the button ends it: it never ends by
// itself under a finger that is still down.

import { useEffect, useRef, type PointerEvent } from 'react'
import type { PrimeEvents } from './voice_record'
import { use_press_hold } from './press_hold'

// How far left of where it came down a finger locks the recording.
const lock_px = 56

type Holds = {
  readonly raw: boolean
  readonly lock: () => void
  readonly holdable: boolean
  readonly hold: () => void
  readonly release: () => void
}

// The window hears the slide and the lift wherever the finger has gone. Gives what stops it.
function hold_watch(pointer: number, from_x: number, latest: { readonly current: Holds }) {
  const stop = () => {
    window.removeEventListener('pointermove', slid)
    window.removeEventListener('pointerup', over)
    window.removeEventListener('pointercancel', over)
  }
  const slid = (event: globalThis.PointerEvent) => {
    if (event.pointerId !== pointer || from_x - event.clientX < lock_px) return

    stop()
    latest.current.lock()
  }
  const over = (event: globalThis.PointerEvent) => {
    if (event.pointerId !== pointer) return

    stop()
    if (event.type === 'pointerup') latest.current.release()
  }
  window.addEventListener('pointermove', slid)
  window.addEventListener('pointerup', over)
  window.addEventListener('pointercancel', over)
  return stop
}

export function use_hold_record(voice: Holds) {
  const latest = useRef(voice)
  latest.current = voice
  const pointer = useRef(0)
  const from_x = useRef(0)
  const unwatch = useRef(() => {})
  useEffect(() => () => unwatch.current(), [])

  const watch = () => {
    unwatch.current()
    unwatch.current = hold_watch(pointer.current, from_x.current, latest)
  }
  const press = use_press_hold({
    able: () => latest.current.holdable,
    sure: () => {},
    held: () => {
      watch()
      latest.current.hold()
    },
    let_go: () => {},
  })

  // The button's handlers: the hold's beside those that ready a microphone for a tap.
  const props = (primed: Partial<PrimeEvents>) => {
    // Kept on while sound is held, so the tap that ends it is heard as a new press.
    if (!voice.holdable && !voice.raw) return primed

    const { events } = press
    return {
      ...primed,
      ...events,
      'data-holdable': true,
      'aria-description': 'Hold to record sound only, sent when you say',
      onPointerDown: (event: PointerEvent) => {
        pointer.current = event.pointerId
        from_x.current = event.clientX
        primed.onPointerDown?.(event)
        events.onPointerDown(event)
      },
      onPointerUp: (event: PointerEvent) => {
        primed.onPointerUp?.()
        events.onPointerUp(event)
      },
      onPointerCancel: (event: PointerEvent) => {
        primed.onPointerCancel?.()
        events.onPointerCancel(event)
      },
    }
  }
  return { props, tapped: press.tapped }
}
