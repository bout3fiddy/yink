// iOS standalone PWAs can return from backgrounding or a sheet transition with WebKit's
// fixed-root hit-test layer drifted or touch-to-click synthesis stalled: buttons look normal
// and JS still runs, yet taps produce no click until the app is killed.
//
// Two small guards prevent a freeze without changing healthy taps:
//   1. Returning to sight resets any drifted root scroll offset and flushes layout.
//   2. After a lone primary touch tap on an enabled control, if no click arrives within
//      `click_wait_ms`, the control is clicked and the tap is tagged `recovered` in telemetry.

import { assert } from '../shared/assert'
import { contacts_listen } from './contacts'
import { telemetry_tap_mark } from './telemetry'

export const click_wait_ms = 250
export const ghost_click_ms = 500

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
  if (!control.isConnected) return false
  if (control.matches(':disabled')) return false
  if (control.getAttribute('aria-disabled') === 'true') return false
  return control.closest('[inert]') === null
}

function target_control(target: unknown): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(tap_control_selector) : null
}

function tap_control(
  page: Document,
  target: unknown,
  x: number,
  y: number,
): HTMLElement | null {
  const control = target_control(target)

  if (control === null || !control_live(control)) return null

  const at = typeof page.elementFromPoint === 'function' ? page.elementFromPoint(x, y) : control
  return at?.closest(tap_control_selector) === control ? control : null
}

function click_matches(page: Document, event: Event, control: HTMLElement): boolean {
  const detail = 'detail' in event ? (event as { detail?: unknown }).detail : undefined

  if (detail === 0) return false

  if (event.target instanceof Element) return target_control(event.target) === control

  return event.target === page
}

function wake_root(page: Document): void {
  if (page.visibilityState !== 'visible') return

  if (typeof window.scrollTo === 'function') window.scrollTo(0, 0)

  void page.documentElement.offsetHeight
}

type Timed = { timer: number; control: HTMLElement }
const suppressed_max = 8

class ClickRecovery {
  private pending: Timed | null = null
  private suppressed: Timed[] = []
  private recovering = false

  constructor(
    private readonly page: Document,
    private readonly wait_ms: number,
    private readonly ghost_ms: number,
  ) {}

  clear_pending(): void {
    if (this.pending === null) return
    window.clearTimeout(this.pending.timer)
    this.pending = null
  }

  clear_suppressed(control?: HTMLElement): void {
    const keep: Timed[] = []
    for (const one of this.suppressed) {
      if (control === undefined || one.control === control) window.clearTimeout(one.timer)
      else keep.push(one)
    }
    this.suppressed = keep
  }

  cancel_all(): void {
    this.clear_pending()
    this.clear_suppressed()
  }

  began(target: unknown): void {
    this.clear_pending()
    if (this.suppressed.length === 0) return
    const hit = target_control(target)
    this.clear_suppressed(hit ?? undefined)
  }

  schedule(control: HTMLElement): void {
    this.clear_pending()
    const timer = window.setTimeout(() => {
      if (this.pending?.control !== control) return
      this.pending = null
      if (this.page.visibilityState !== 'visible' || !control_live(control)) return
      this.suppress(control)
      this.recovering = true
      try {
        telemetry_tap_mark(control)
        control.click()
      } finally {
        this.recovering = false
      }
    }, this.wait_ms)
    this.pending = { timer, control }
  }

  private suppress(control: HTMLElement): void {
    if (this.ghost_ms <= 0) return
    if (this.suppressed.length >= suppressed_max) {
      const oldest = this.suppressed.shift()
      if (oldest !== undefined) window.clearTimeout(oldest.timer)
    }
    const entry: Timed = { timer: 0, control }
    entry.timer = window.setTimeout(() => {
      this.suppressed = this.suppressed.filter((one) => one !== entry)
    }, this.ghost_ms)
    this.suppressed.push(entry)
    assert(this.suppressed.length <= suppressed_max, 'suppressed clicks are bounded')
  }

  on_click(event: Event): void {
    if (this.recovering) return
    const index = this.suppressed.findIndex((one) => click_matches(this.page, event, one.control))
    if (index >= 0) {
      const [hit] = this.suppressed.splice(index, 1)
      if (hit !== undefined) window.clearTimeout(hit.timer)
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    this.clear_pending()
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

  const stop_contacts = contacts_listen({
    began: (contact) => recovery.began(contact.target),
    ended: ({ contact, tap, x, y }) => {
      recovery.clear_pending()
      if (!tap || contact.type !== 'touch' || !contact.primary || contact.button !== 0) return
      const control = tap_control(page, contact.target, x, y)
      if (control !== null) recovery.schedule(control)
    },
  })

  const on_visibility = () => {
    if (page.visibilityState === 'hidden') recovery.cancel_all()
    else wake_root(page)
  }
  const on_pageshow = () => wake_root(page)
  const events = new AbortController()
  const { signal } = events

  page.addEventListener('click', (event) => recovery.on_click(event), { capture: true, signal })
  page.addEventListener('visibilitychange', on_visibility, { passive: true, signal })
  window.addEventListener('pageshow', on_pageshow, { passive: true, signal })

  return () => {
    recovery.cancel_all()
    events.abort()
    stop_contacts()
  }
}
