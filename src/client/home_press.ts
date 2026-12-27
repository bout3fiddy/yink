// A press on the picture of Home, before the app behind it is running (home_snapshot.ts). It is
// held, and given to the app once Home is the app's own: the two stand alike, so the same place
// holds the same thing. Only the last press counts, as a person presses again what did nothing.

import {
  button_tap_click,
  contact_touch_note,
  contact_touch_serial,
  tap_duration_ms_max,
  tap_slop_px,
  touch_recovery_clicking,
} from './contacts'

type Place = { readonly x: number; readonly y: number }
type Press = {
  readonly at: Place | null
  readonly target: HTMLElement | null
  readonly at_ms: number
  readonly pointer: boolean
  readonly recover: number | null
}

// Longer than this after it was made, a press would be a surprise.
const press_held_ms = 3000
const ghost_click_ms = 500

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

type TimerId = number | ReturnType<typeof setTimeout>

function timer_set(fn: () => void, ms = 0): TimerId {
  return typeof window.setTimeout === 'function' ? window.setTimeout(fn, ms) : setTimeout(fn, ms)
}

function timer_clear(id: TimerId): void {
  if (typeof window.clearTimeout === 'function') window.clearTimeout(id as number)
  else clearTimeout(id)
}

function tap_watch(on_tap: (place: Place, serial: number) => void): () => void {
  let id: number | null = null
  let start: { x: number; y: number; at_ms: number; moved: boolean } | null = null
  const reset = () => {
    id = null
    start = null
  }
  const on_down = (event: Event) => {
    const pointer = event as PointerEvent
    if (pointer.pointerType !== 'touch' || !pointer.isPrimary || pointer.button !== 0) {
      reset()
      return
    }
    id = pointer.pointerId
    start = { x: pointer.clientX, y: pointer.clientY, at_ms: pointer.timeStamp, moved: false }
  }
  const on_move = (event: Event) => {
    const pointer = event as PointerEvent
    if (start === null || pointer.pointerId !== id) return
    if (Math.hypot(pointer.clientX - start.x, pointer.clientY - start.y) > tap_slop_px) {
      start.moved = true
    }
  }
  const on_up = (event: Event) => {
    const pointer = event as PointerEvent
    if (pointer.pointerId !== id) return
    const press = start
    reset()
    if (
      press === null ||
      press.moved ||
      pointer.timeStamp - press.at_ms > tap_duration_ms_max ||
      Math.hypot(pointer.clientX - press.x, pointer.clientY - press.y) > tap_slop_px
    ) {
      return
    }
    on_tap({ x: pointer.clientX, y: pointer.clientY }, contact_touch_serial())
  }
  const on_cancel = (event: Event) => {
    if ((event as PointerEvent).pointerId === id) reset()
  }
  const listeners: ReadonlyArray<readonly [string, EventListener]> = [
    ['pointerdown', on_down], ['pointermove', on_move],
    ['pointerup', on_up], ['pointercancel', on_cancel],
  ]
  for (const [name, fn] of listeners) window.addEventListener(name, fn, { capture: true })
  return () => {
    reset()
    for (const [name, fn] of listeners) window.removeEventListener(name, fn, { capture: true })
  }
}

function ghost_click(at: Place, target: unknown): void {
  let timer: TimerId | null = null
  const stop = () => {
    if (timer !== null) timer_clear(timer)
    timer = null
    window.removeEventListener('click', on_click, { capture: true })
    window.removeEventListener('pointerdown', on_press, { capture: true })
    window.removeEventListener('touchstart', on_press, { capture: true })
  }
  const near = (x: unknown, y: unknown) =>
    typeof x === 'number' && typeof y === 'number' &&
    Math.hypot(x - at.x, y - at.y) <= tap_slop_px
  const on_press = (event: Event) => {
    const touch = (event as TouchEvent).changedTouches?.[0]
    const x = touch ? touch.clientX : (event as MouseEvent).clientX
    const y = touch ? touch.clientY : (event as MouseEvent).clientY
    if (near(x, y)) stop()
  }
  const on_click = (event: Event) => {
    const mouse = event as MouseEvent
    if (mouse.detail === 0) return
    if (!near(mouse.clientX, mouse.clientY) && event.target !== target) return
    event.preventDefault()
    event.stopImmediatePropagation()
    stop()
  }
  window.addEventListener('click', on_click, { capture: true })
  window.addEventListener('pointerdown', on_press, { capture: true })
  window.addEventListener('touchstart', on_press, { capture: true })
  timer = timer_set(stop, ghost_click_ms)
}

function non_touch_pointer(event: PointerEvent): boolean {
  return event.pointerType === 'mouse' || event.pointerType === 'pen'
}

// iPad Safari emits stylus TouchEvents alongside pen PointerEvents for Apple Pencil. Ignore
// purely stylus TouchEvents so they never clear a non-touch click marker; any direct finger
// touch in the event still clears it.
function stylus_only_touch(event: Event): boolean {
  const changed = (event as TouchEvent).changedTouches
  if (!changed || changed.length === 0) return false
  for (let index = 0; index < changed.length; index += 1) {
    const touch = changed[index] as { touchType?: string } | undefined
    if (touch?.touchType !== 'stylus') return false
  }
  return true
}

function non_touch_watch(): { readonly take: () => boolean; readonly stop: () => void } {
  let non_touch_id: number | null = null
  let native_mouse = false
  let native_timer: TimerId | null = null
  const clear_native = () => {
    if (native_timer !== null) timer_clear(native_timer)
    native_timer = null
    native_mouse = false
  }
  const on_down = (event: Event) => {
    clear_native()
    const pointer = event as PointerEvent
    if (pointer.pointerType === 'touch') contact_touch_note()
    non_touch_id =
      non_touch_pointer(pointer) && pointer.button === 0 ? pointer.pointerId : null
  }
  const on_cancel = (event: Event) => {
    if ((event as PointerEvent).pointerId === non_touch_id) non_touch_id = null
  }
  const on_up = (event: Event) => {
    const pointer = event as PointerEvent
    const from_down = non_touch_id !== null && pointer.pointerId === non_touch_id
    const direct =
      non_touch_pointer(pointer) && (pointer.button === undefined || pointer.button === 0)
    non_touch_id = null
    clear_native()
    if (from_down || direct) {
      native_mouse = true
      native_timer = timer_set(clear_native)
    }
  }
  const on_touch = (event: Event) => {
    if (stylus_only_touch(event)) return
    if (event.type === 'touchstart') contact_touch_note()
    non_touch_id = null
    clear_native()
  }
  const listeners: ReadonlyArray<readonly [string, EventListener]> = [
    ['pointerdown', on_down], ['pointerup', on_up], ['pointercancel', on_cancel],
    ['touchstart', on_touch], ['touchend', on_touch],
  ]
  for (const [name, fn] of listeners) window.addEventListener(name, fn, { capture: true })
  return {
    take: () => {
      const hit = native_mouse
      clear_native()
      return hit
    },
    stop: () => {
      non_touch_id = null
      clear_native()
      for (const [name, fn] of listeners) window.removeEventListener(name, fn, { capture: true })
    },
  }
}

export function home_press_hold(): void {
  if (stop !== null) return

  const mouse = non_touch_watch()
  const stop_taps = tap_watch((place, serial) => {
    held = { at: place, target: null, at_ms: performance.now(), pointer: true, recover: serial }
  })
  const press = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    const at_ms = performance.now()
    // A delayed touch recovery fires its own detail-0 click: never consume a pending non-touch
    // marker or overwrite a newer held press, and hold it only if nothing else is waiting.
    const recovery_serial = touch_recovery_clicking()
    if (recovery_serial !== null) {
      if (held !== null && held.recover === null) return
      if (recovery_serial < contact_touch_serial()) return
      const target = keyboard_target(event)
      if (target === null) return
      held = { at: element_center(target), target, at_ms, pointer: false, recover: recovery_serial }
      return
    }
    const from_mouse = mouse.take()
    // A keyboard activation carries (0, 0): record the focused control and its viewport box so
    // replay hits the live control even after React replaces the cached Home markup.
    if (event.detail === 0 && event.clientX === 0 && event.clientY === 0) {
      const target = keyboard_target(event)
      held =
        target === null
          ? null
          : { at: element_center(target), target, at_ms, pointer: false, recover: null }
      return
    }
    // Only touch replays use button_tap_click: mouse and Pencil clicks held by cached Home must
    // not cancel an unrelated pending touch recovery.
    held = {
      at: { x: event.clientX, y: event.clientY },
      target: null,
      at_ms,
      pointer: event.detail !== 0 && !from_mouse,
      recover: null,
    }
  }
  window.addEventListener('click', press, { capture: true })
  stop = () => {
    mouse.stop()
    stop_taps()
    window.removeEventListener('click', press, { capture: true })
  }
}

export function home_press_give(): void {
  stop?.()
  stop = null
  const press = held
  held = null
  if (press === null || !press_fresh(press.at_ms, performance.now())) return
  if (press.recover !== null && press.recover < contact_touch_serial()) return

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
  const hit = at instanceof HTMLElement ? at : at?.closest<HTMLElement>('a, button') ?? null
  replay(() => hit?.click())
  if (hit !== null && press.target === null && press.recover !== null) {
    ghost_click(press.at, hit)
  }
}
