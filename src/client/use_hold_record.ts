// The microphone held (`hold_record`): sound alone is recorded until the finger lifts, then
// waits with its chat to be sent. A tap on the button stays what it was.
//
// A device may take a touch away as its microphone opens (`pointercancel`), and the lift is
// then never told. The recording goes on, and a tap on the button ends it: it never ends by
// itself under a finger that is still down.

import { useEffect, useRef, type PointerEvent } from 'react'
import type { PrimeEvents } from './voice_record'
import { use_press_hold } from './press_hold'

type Holds = {
  readonly holdable: boolean
  readonly hold: () => void
  readonly release: () => void
}

export function use_hold_record(voice: Holds) {
  const latest = useRef(voice)
  latest.current = voice
  const pointer = useRef(0)
  const unwatch = useRef(() => {})
  useEffect(() => () => unwatch.current(), [])

  // The window hears the lift wherever the finger has gone.
  const watch = () => {
    const over = (event: globalThis.PointerEvent) => {
      if (event.pointerId !== pointer.current) return

      unwatch.current()
      if (event.type === 'pointerup') latest.current.release()
    }
    unwatch.current()
    unwatch.current = () => {
      window.removeEventListener('pointerup', over)
      window.removeEventListener('pointercancel', over)
    }
    window.addEventListener('pointerup', over)
    window.addEventListener('pointercancel', over)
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
    if (!voice.holdable) return primed

    const { events } = press
    return {
      ...primed,
      ...events,
      'data-holdable': true,
      'aria-description': 'Hold to record sound only, sent when you say',
      onPointerDown: (event: PointerEvent) => {
        pointer.current = event.pointerId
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
