// The microphone held (`hold_record`): sound alone is recorded until the finger lifts, then
// waits with its chat to be sent. A tap on the button stays what it was. Held, the button goes
// with the finger to the left, along a track to a lock: there the recording locks, the button
// springs home, the lift no longer ends it, and a tap does.
//
// A device may take a touch away as its microphone opens (`pointercancel`), and the lift is
// then never told. The recording goes on, and a tap on the button ends it: it never ends by
// itself under a finger that is still down.

import { useEffect, useRef, type PointerEvent } from 'react'
import type { PrimeEvents } from './voice_record'
import { use_press_hold } from './press_hold'

// How far left of where it came down a finger locks the recording.
const lock_px = 88

type Holds = {
  readonly raw: boolean
  readonly lock: () => void
  readonly holdable: boolean
  readonly hold: () => void
  readonly release: () => void
}

// Where the button has been slid to, for the stylesheet: how far, and how near the lock.
function slid_show(button: HTMLElement, slid_px: number) {
  button.dataset.sliding = 'true'
  button.style.setProperty('--slid', `${slid_px}px`)
  button.style.setProperty('--near', String(slid_px / lock_px))
}

function slid_clear(button: HTMLElement) {
  delete button.dataset.sliding
  button.style.removeProperty('--slid')
  button.style.removeProperty('--near')
}

type Watch = { pointer: number; from_x: number; button: HTMLElement }

// The window hears the slide and the lift wherever the finger has gone. Gives what stops it.
function hold_watch({ pointer, from_x, button }: Watch, latest: { readonly current: Holds }) {
  slid_show(button, 0)
  const stop = () => {
    slid_clear(button)
    window.removeEventListener('pointermove', slid)
    window.removeEventListener('pointerup', over)
    window.removeEventListener('pointercancel', over)
  }
  const slid = (event: globalThis.PointerEvent) => {
    if (event.pointerId !== pointer) return

    const slid_px = Math.min(Math.max(from_x - event.clientX, 0), lock_px)

    if (slid_px < lock_px) return slid_show(button, slid_px)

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
  const down = useRef<Watch | null>(null)
  const unwatch = useRef(() => {})
  useEffect(() => () => unwatch.current(), [])

  const watch = () => {
    unwatch.current()
    if (down.current !== null) unwatch.current = hold_watch(down.current, latest)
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
        const { pointerId: pointer, clientX: from_x, currentTarget } = event
        down.current = { pointer, from_x, button: currentTarget as HTMLElement }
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
