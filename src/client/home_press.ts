// A press on the picture of Home, before the app behind it is running (home_snapshot.ts). It is
// held, and given to the app once Home is the app's own: the two stand alike, so the same place
// holds the same thing. Only the last press counts, as a person presses again what did nothing.

import { button_tap_click } from './contacts'

type Place = { readonly x: number; readonly y: number }
type Press = {
  readonly at: Place | null
  readonly target: HTMLElement | null
  readonly at_ms: number
  readonly pointer: boolean
}

// Longer than this after it was made, a press would be a surprise.
const press_held_ms = 3000

let held: Press | null = null
let stop: (() => void) | null = null

export function press_fresh(made_ms: number, now_ms: number): boolean {
  return now_ms - made_ms <= press_held_ms
}

function element_center(element: HTMLElement): Place | null {
  if (typeof element.getBoundingClientRect !== 'function') return null
  const box = element.getBoundingClientRect()
  if (box.width <= 0 && box.height <= 0) return null
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
}

function keyboard_target(event: MouseEvent): HTMLElement | null {
  const raw = event.target instanceof HTMLElement ? event.target : document.activeElement
  if (!(raw instanceof HTMLElement)) return null
  if (raw === document.body || raw === document.documentElement) return null
  return raw
}

export function home_press_hold(): void {
  if (stop !== null) return

  const press = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    const at_ms = performance.now()
    // A keyboard activation carries (0, 0): record the focused control and its viewport box so
    // replay hits the live control even after React replaces the cached Home markup.
    if (event.detail === 0 && event.clientX === 0 && event.clientY === 0) {
      const target = keyboard_target(event)
      held =
        target === null ? null : { at: element_center(target), target, at_ms, pointer: false }
      return
    }
    held = {
      at: { x: event.clientX, y: event.clientY },
      target: null,
      at_ms,
      pointer: event.detail !== 0,
    }
  }
  window.addEventListener('click', press, { capture: true })
  stop = () => window.removeEventListener('click', press, { capture: true })
}

export function home_press_give(): void {
  stop?.()
  stop = null
  const press = held
  held = null
  if (press === null || !press_fresh(press.at_ms, performance.now())) return

  const replay = (click: () => void) => (press.pointer ? button_tap_click(click) : click())
  const { target } = press
  if (
    target !== null &&
    (target.isConnected === true || (target.isConnected !== false && press.at === null))
  ) {
    replay(() => target.click())
    return
  }

  if (press.at === null) return

  const at = document.elementFromPoint(press.at.x, press.at.y)
  replay(() => {
    if (at instanceof HTMLElement) at.click()
    else at?.closest<HTMLElement>('a, button')?.click()
  })
}
