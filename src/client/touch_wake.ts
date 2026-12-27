// iOS standalone PWAs can return from backgrounding or a sheet transition with WebKit's
// fixed-root hit-test layer drifted or touch-to-click synthesis stalled: buttons look normal
// and JS still runs, yet taps produce no click until the app is killed.
//
// Two small guards prevent a freeze without changing healthy taps:
//   1. Returning to sight resets any drifted root scroll offset and flushes layout.
//   2. After a lone primary touch tap on an enabled control, if no click arrives within
//      `click_wait_ms`, the control is clicked and the tap is tagged `recovered` in telemetry.

import { assert } from '../shared/assert'
import {
  type Contact,
  type EndReason,
  button_tap_clicking,
  button_tap_started_ms,
  contact_touch_alone,
  contact_touch_serial,
  contact_video_serial,
  contacts_listen,
  tap_duration_ms_max,
  tap_slop_px,
  touch_recovery_click,
} from './contacts'
import { keyboard_open } from './screen_keyboard'
import { telemetry_tap_mark, telemetry_tap_miss } from './telemetry'

export const click_wait_ms = 250
export const ghost_click_ms = 500
const keyboard_settle_ms = 350
const chrome_edge_px = 110
const miss_rate_ms = 2000

const tap_control_selector = [
  'button',
  'a[href]',
  '[role="button"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[data-kind="word"]',
].join(',')

function control_live(control: HTMLElement): boolean {
  if (!control.isConnected || typeof control.click !== 'function') return false
  if (control.matches(':disabled')) return false
  if (control.getAttribute('aria-disabled') === 'true') return false
  return control.closest('[inert]') === null
}

function target_control(target: unknown): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(tap_control_selector) : null
}

type ControlCheck =
  | { readonly ok: true; readonly control: HTMLElement }
  | { readonly ok: false; readonly reason: string; readonly hit: Element | null }

function check_tap_control(
  page: Document,
  target: unknown,
  x: number,
  y: number,
): ControlCheck {
  const control = target_control(target)

  if (control === null) {
    return { ok: false, reason: 'miss:target', hit: target instanceof Element ? target : null }
  }

  if (!control.isConnected) return { ok: false, reason: 'gone', hit: null }

  if (control.getAttribute('data-touch-wake') === 'off' || typeof control.click !== 'function') {
    return { ok: false, reason: 'skip', hit: null }
  }

  if (control.matches(':disabled') || control.getAttribute('aria-disabled') === 'true') {
    return { ok: false, reason: 'miss:disabled', hit: control }
  }

  if (control.closest('[inert]') !== null) {
    return { ok: false, reason: 'miss:inert', hit: control }
  }

  const at = typeof page.elementFromPoint === 'function' ? page.elementFromPoint(x, y) : control

  if (at?.closest(tap_control_selector) !== control) {
    return { ok: false, reason: 'miss:point', hit: at ?? control }
  }

  return { ok: true, control }
}

function click_matches(page: Document, event: Event, control: HTMLElement): boolean {
  const detail = 'detail' in event ? (event as { detail?: unknown }).detail : undefined

  if (detail === 0) return false

  return pending_matches(page, event, control)
}

function pending_matches(page: Document, event: Event, control: HTMLElement): boolean {
  if (event.target instanceof Element) return target_control(event.target) === control

  return event.target === page
}

function wake_root(page: Document): void {
  if (page.visibilityState !== 'visible') return

  if (typeof window.scrollTo === 'function') window.scrollTo(0, 0)

  if (page.documentElement) page.documentElement.scrollTop = 0

  if (page.body) page.body.scrollTop = 0

  void page.documentElement.offsetHeight
}

function viewport_drifted(): boolean {
  const view = window.visualViewport
  return (
    (window.scrollY ?? 0) !== 0 ||
    (window.scrollX ?? 0) !== 0 ||
    (view?.offsetTop ?? 0) !== 0 ||
    (view?.offsetLeft ?? 0) !== 0
  )
}

// iOS Safari shifts the layout/visual viewport when the soft keyboard or a video/dialog viewer
// opens on a `position: fixed` root, and can leave that offset behind after closing — causing
// every subsequent tap to hit 50-100px below the finger. Snap back to (0, 0) once clear.
function viewport_reset_install(page: Document, signal: AbortSignal): () => void {
  let timer: number | null = null
  const clear = () => {
    if (timer === null) return
    window.clearTimeout(timer)
    timer = null
  }
  const settle = () => {
    wake_root(page)
    clear()
    timer = window.setTimeout(() => {
      timer = null
      const active = page.activeElement instanceof Element ? page.activeElement : null
      if (!editable_target(active) && !keyboard_open()) wake_root(page)
    }, keyboard_settle_ms)
  }
  const on_focusout = (event: Event) => {
    if (event.target instanceof Element && editable_target(event.target)) settle()
  }
  const on_viewport = () => {
    if (!keyboard_open() && viewport_drifted()) wake_root(page)
  }
  page.addEventListener('focusout', on_focusout, { passive: true, signal })
  page.addEventListener('close', settle, { capture: true, passive: true, signal })
  page.addEventListener('webkitendfullscreen', settle, { capture: true, passive: true, signal })
  window.addEventListener('scroll', on_viewport, { passive: true, signal })
  window.visualViewport?.addEventListener('resize', on_viewport, { passive: true, signal })
  window.visualViewport?.addEventListener('scroll', on_viewport, { passive: true, signal })
  return clear
}

type Timed = {
  timer: number
  control: HTMLElement
  order: number
  from?: string
  serial: number
  end_ms: number
}
type NativeClick = { timer: number; control: HTMLElement }
type TapSource = 'pointer' | 'touch'
type SeenTap = {
  control: HTMLElement
  source: TapSource
  at_ms: number
  end_ms: number
}
const tap_source = (from: string): TapSource => (from === 'recovered:touch' ? 'touch' : 'pointer')
const pending_max = 8
const suppressed_max = 64
// Both the touchend fallback and the pointer contacts listener can observe one physical tap.
const same_tap_ms = 25

class ClickRecovery {
  private pending: Timed[] = []
  private suppressed: Timed[] = []
  private seen_taps: SeenTap[] = []
  private native_click: NativeClick | null = null
  private order_next = 1
  private recovering = false

  constructor(
    private readonly page: Document,
    private readonly wait_ms: number,
    private readonly ghost_ms: number,
  ) {}

  clear_pending(): void {
    for (const one of this.pending) window.clearTimeout(one.timer)
    this.pending = []
  }

  clear_suppressed(control?: HTMLElement): void {
    const keep: Timed[] = []
    for (const one of this.suppressed) {
      if (control === undefined || one.control === control) window.clearTimeout(one.timer)
      else keep.push(one)
    }
    this.suppressed = keep
  }

  clear_native_click(): void {
    if (this.native_click === null) return
    window.clearTimeout(this.native_click.timer)
    this.native_click = null
  }

  cancel_all(): void {
    this.clear_pending()
    this.clear_suppressed()
    this.clear_native_click()
    this.seen_taps = []
  }

  native_ended(contact: Contact, reason: EndReason, target: unknown): void {
    if (reason !== 'up' || contact.type === 'touch' || contact.button !== 0) return
    const down = target_control(contact.target)
    const up = target_control(target ?? contact.target)
    if (down === null || up !== down) return
    this.clear_native_click()
    this.native_click = {
      timer: window.setTimeout(() => this.clear_native_click(), 0),
      control: down,
    }
  }

  schedule(
    control: HTMLElement,
    from: string,
    at_ms: number,
    end_ms: number,
    source: TapSource = tap_source(from),
  ): void {
    const end = Math.max(at_ms, end_ms)
    const seen_at = this.seen_taps.findIndex(
      (one) =>
        one.control === control &&
        Math.abs(one.at_ms - at_ms) <= same_tap_ms &&
        at_ms <= one.end_ms &&
        one.at_ms <= end,
    )
    if (seen_at >= 0) {
      if (this.seen_taps[seen_at]!.source !== source) this.seen_taps.splice(seen_at, 1)
      return
    }

    this.remember_tap(control, source, at_ms, end)
    if (this.pending.length >= pending_max) {
      const oldest = this.pending.shift()
      if (oldest !== undefined) window.clearTimeout(oldest.timer)
    }
    const entry: Timed = {
      timer: 0,
      control,
      order: this.order_next++,
      from,
      serial: contact_touch_serial(),
      end_ms: end,
    }
    entry.timer = window.setTimeout(() => this.fire(entry), this.wait_ms)
    this.pending.push(entry)
    assert(this.pending.length <= pending_max, 'pending click recoveries are bounded')
  }

  private remember_tap(control: HTMLElement, source: TapSource, at_ms: number, end_ms: number) {
    this.seen_taps = this.seen_taps.filter((one) => one.control.isConnected)
    if (this.seen_taps.length >= suppressed_max) this.seen_taps.shift()
    // Event timelines, not delivery time, identify a pair: either lift may be stalled arbitrarily.
    this.seen_taps.push({ control, source, at_ms, end_ms })
    assert(this.seen_taps.length <= suppressed_max, 'recent tap guards are bounded')
  }

  private fire(entry: Timed): void {
    const index = this.pending.indexOf(entry)
    if (index < 0) return
    this.pending.splice(index, 1)
    if (this.page.visibilityState !== 'visible' || !control_live(entry.control)) return
    this.suppress(entry)
    this.recovering = true
    try {
      telemetry_tap_mark(entry.control, entry.from ?? 'recovered')
      touch_recovery_click(() => entry.control.click(), entry.serial)
    } finally {
      this.recovering = false
    }
  }

  private suppress(recovered: Timed): void {
    if (this.ghost_ms <= 0) return
    if (this.suppressed.length >= suppressed_max) {
      const oldest = this.suppressed.shift()
      if (oldest !== undefined) window.clearTimeout(oldest.timer)
    }
    const entry: Timed = {
      timer: 0,
      control: recovered.control,
      order: this.order_next++,
      serial: 0,
      end_ms: recovered.end_ms,
    }
    entry.timer = window.setTimeout(() => {
      this.suppressed = this.suppressed.filter((one) => one !== entry)
    }, this.ghost_ms)
    this.suppressed.push(entry)
    assert(this.suppressed.length <= suppressed_max, 'suppressed clicks are bounded')
  }

  on_click(event: Event): void {
    if (this.recovering) return
    if (
      this.native_click !== null &&
      click_matches(this.page, event, this.native_click.control)
    ) {
      this.clear_native_click()
      return
    }
    const synthetic = button_tap_clicking()
    const started_ms = button_tap_started_ms()
    const suppressed_at = this.suppressed.findIndex((one) =>
      synthetic
        ? started_ms !== null && started_ms <= one.end_ms &&
          pending_matches(this.page, event, one.control)
        : click_matches(this.page, event, one.control),
    )
    const match_pending = synthetic ? pending_matches : click_matches
    let pending_at = -1
    for (let index = 0; index < this.pending.length; index += 1) {
      const one = this.pending[index]!
      if (!match_pending(this.page, event, one.control)) continue
      const newest = pending_at < 0 ? null : this.pending[pending_at]!
      if (
        newest === null ||
        one.end_ms > newest.end_ms ||
        (one.end_ms === newest.end_ms && one.order > newest.order)
      ) {
        pending_at = index
      }
    }
    if (
      suppressed_at >= 0 &&
      (pending_at < 0 || this.pending[pending_at]!.order < this.suppressed[suppressed_at]!.order)
    ) {
      const [hit] = this.suppressed.splice(suppressed_at, 1)
      if (hit !== undefined) window.clearTimeout(hit.timer)
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    if (pending_at >= 0) {
      const [hit] = this.pending.splice(pending_at, 1)
      if (hit !== undefined) window.clearTimeout(hit.timer)
    }
  }
}

type TouchStart = {
  readonly id: number
  readonly x: number
  readonly y: number
  readonly at_ms: number
  readonly target: unknown
  readonly video: number
  alone: boolean
  moved: boolean
}

const chrome_button_selector =
  '.headline button, .headline a[href], .corner button, .corner a[href]'
const covering_board_selector =
  'dialog[open], .rail-scrim:not([data-leaving]), .bottom-sheet:not([data-leaving]), ' +
  '.board-home:not([data-leaving])'
const side_panel_selector = '.rail:not([data-leaving]), .drawer:not([data-leaving])'

function editable_target(target: Element | null): boolean {
  return (
    target !== null &&
    target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !==
      null
  )
}

// When iOS WebKit lets a tap fall through top chrome buttons to the canvas underneath, recover
// the live visible chrome button whose viewport box actually contains (x, y).
function chrome_fallthrough(
  page: Document,
  hit: Element | null,
  x: number,
  y: number,
): HTMLElement | null {
  if (hit === null || hit.closest('.surface') === null) return null
  if (typeof page.querySelector === 'function' && page.querySelector(covering_board_selector)) {
    return null
  }
  if (typeof page.querySelectorAll !== 'function') return null

  for (const one of page.querySelectorAll<Element>(side_panel_selector)) {
    if (typeof one.getBoundingClientRect !== 'function') continue
    const box = one.getBoundingClientRect()
    if (box.width <= 0 || box.height <= 0) continue
    if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return null
  }

  for (const one of page.querySelectorAll<HTMLElement>(chrome_button_selector)) {
    if (!control_live(one) || typeof one.getBoundingClientRect !== 'function') continue
    const box = one.getBoundingClientRect()
    if (box.width <= 0 || box.height <= 0) continue
    if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue
    if (typeof getComputedStyle === 'function' && getComputedStyle(one).visibility === 'hidden') {
      continue
    }
    return one
  }
  return null
}

function in_chrome_edge(y: number): boolean {
  const height = typeof window.innerHeight === 'number' ? window.innerHeight : 0
  return y <= chrome_edge_px || (height > 0 && y >= height - chrome_edge_px)
}

function touch_pressed(event: TouchEvent): TouchStart | null {
  if (event.touches.length !== 1) return null
  const touch = event.changedTouches[0] ?? event.touches[0]
  if (touch === undefined) return null
  return {
    id: touch.identifier,
    x: touch.clientX,
    y: touch.clientY,
    at_ms: event.timeStamp,
    target: event.target,
    video: contact_video_serial(),
    alone: contact_touch_alone(),
    moved: false,
  }
}

function touch_fallback_install(
  page: Document,
  recovery: ClickRecovery,
  signal: AbortSignal,
  last_miss_ms: { value: number },
): { readonly disturb: (contact: Contact) => void; readonly clear: () => void } {
  let active: TouchStart | null = null

  const start = (event: TouchEvent) => {
    active = touch_pressed(event)
  }

  const move = (event: TouchEvent) => {
    if (active === null || active.moved) return
    const touch = [...event.changedTouches].find((one) => one.identifier === active!.id)
    if (touch === undefined) return
    if (Math.hypot(touch.clientX - active.x, touch.clientY - active.y) > tap_slop_px) {
      active.moved = true
    }
  }

  const end = (event: TouchEvent) => {
    const press = active
    if (press === null) return
    const touch = [...event.changedTouches].find((one) => one.identifier === press.id)
    if (touch === undefined) return
    active = null
    if (
      press.moved ||
      !press.alone ||
      !contact_touch_alone() ||
      press.video !== contact_video_serial() ||
      event.touches.length > 0
    ) {
      return
    }
    const dist = Math.hypot(touch.clientX - press.x, touch.clientY - press.y)
    if (dist > tap_slop_px || event.timeStamp - press.at_ms > tap_duration_ms_max) return
    recover_touch_target(page, recovery, press, touch, event.timeStamp, last_miss_ms)
  }

  const cancel = () => {
    if (active !== null) {
      const control = target_control(active.target)
      if (control !== null && !active.moved) telemetry_tap_miss('miss:touch-cancel', control)
      active = null
    }
  }

  page.addEventListener('touchstart', start, { capture: true, passive: true, signal })
  page.addEventListener('touchmove', move, { capture: true, passive: true, signal })
  page.addEventListener('touchend', end, { capture: true, passive: true, signal })
  page.addEventListener('touchcancel', cancel, { capture: true, passive: true, signal })
  return {
    disturb: (contact) => {
      if (active !== null && (contact.type !== 'touch' || !contact.alone)) active.alone = false
    },
    clear: () => {
      active = null
    },
  }
}

function handle_target_miss(
  page: Document,
  recovery: ClickRecovery,
  hit: Element | null,
  x: number,
  y: number,
  at_ms: number,
  end_ms: number,
  last_ms: { value: number },
  source: TapSource,
): void {
  const through = chrome_fallthrough(page, hit, x, y)
  if (through !== null) {
    recovery.schedule(through, 'recovered:hit', at_ms, end_ms, source)
    return
  }
  const now_ms = Date.now()
  if (in_chrome_edge(y) && !editable_target(hit) && now_ms - last_ms.value >= miss_rate_ms) {
    last_ms.value = now_ms
    telemetry_tap_miss('miss:target', hit)
  }
}

function recover_touch_target(
  page: Document,
  recovery: ClickRecovery,
  press: TouchStart,
  touch: Touch,
  end_ms: number,
  last_miss_ms: { value: number },
): void {
  const check = check_tap_control(page, press.target, touch.clientX, touch.clientY)
  if (check.ok) {
    recovery.schedule(check.control, 'recovered:touch', press.at_ms, end_ms, 'touch')
  } else if (check.reason === 'miss:target') {
    handle_target_miss(
      page, recovery, check.hit, touch.clientX, touch.clientY,
      press.at_ms, end_ms, last_miss_ms, 'touch',
    )
  }
}

// Installs the recovery and resume guards on `page`. Returns how to remove them.
export function touch_wake_install(
  page: Document,
  wait_ms: number = click_wait_ms,
  ghost_ms: number = ghost_click_ms,
): () => void {
  assert(wait_ms >= 0, 'the click wait is never negative')
  assert(ghost_ms >= 0, 'the ghost click window is never negative')
  const recovery = new ClickRecovery(page, wait_ms, ghost_ms)
  const last_miss_ms = { value: 0 }
  const events = new AbortController()
  const { signal } = events
  const touch = touch_fallback_install(page, recovery, signal, last_miss_ms)
  const clear_viewport = viewport_reset_install(page, signal)

  const stop_contacts = contacts_listen({
    began: (contact) => {
      recovery.clear_native_click()
      touch.disturb(contact)
    },
    ended: ({ contact, reason, tap, x, y, target, end_ms }) => {
      if (contact.type !== 'touch') {
        recovery.native_ended(contact, reason, target)
        return
      }
      if (!contact.primary || contact.button !== 0) return
      if (reason === 'reset' || reason === 'cancel' || contact.moved) touch.clear()
      if (reason === 'cancel') {
        const control = target_control(contact.target)
        if (control !== null && !contact.moved) telemetry_tap_miss('miss:cancel', control)
        return
      }
      if (!tap) return
      const lift_ms = end_ms ?? contact.at_ms
      const check = check_tap_control(page, contact.target, x, y)
      if (check.ok) {
        recovery.schedule(check.control, 'recovered', contact.at_ms, lift_ms, 'pointer')
      } else if (check.reason === 'miss:target') {
        handle_target_miss(
          page, recovery, check.hit, x, y, contact.at_ms, lift_ms, last_miss_ms, 'pointer',
        )
      } else if (!['gone', 'skip'].includes(check.reason)) {
        telemetry_tap_miss(check.reason, check.hit)
      }
    },
  })

  const hide = () => {
    clear_viewport()
    touch.clear()
    recovery.cancel_all()
  }
  const on_visibility = () => {
    if (page.visibilityState === 'hidden') hide()
    else wake_root(page)
  }

  page.addEventListener('click', (event) => recovery.on_click(event), { capture: true, signal })
  page.addEventListener('visibilitychange', on_visibility, { passive: true, signal })
  if (window.parent === window) {
    window.addEventListener('blur', touch.clear, { passive: true, signal })
  }
  window.addEventListener('pagehide', hide, { passive: true, signal })
  window.addEventListener('pageshow', () => wake_root(page), { passive: true, signal })

  return () => {
    hide()
    events.abort()
    stop_contacts()
  }
}
