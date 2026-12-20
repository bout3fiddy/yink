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

function tap_control(
  page: Document,
  target: unknown,
  x: number,
  y: number,
): HTMLElement | null {
  if (!(target instanceof Element)) return null

  const control = target.closest<HTMLElement>(tap_control_selector)

  if (control === null || !control_live(control)) return null

  const at = typeof page.elementFromPoint === 'function' ? page.elementFromPoint(x, y) : control
  return at?.closest(tap_control_selector) === control ? control : null
}

function wake_root(page: Document): void {
  if (page.visibilityState !== 'visible') return

  if (typeof window.scrollTo === 'function') window.scrollTo(0, 0)

  void page.documentElement.offsetHeight
}

// Installs the recovery and resume guards on `page`. Returns how to remove them.
export function touch_wake_install(page: Document, wait_ms: number = click_wait_ms): () => void {
  assert(wait_ms >= 0, 'the click wait is never negative')
  let pending: { timer: number; control: HTMLElement } | null = null

  const cancel = () => {
    if (pending === null) return

    window.clearTimeout(pending.timer)
    pending = null
  }

  const stop_contacts = contacts_listen({
    began: cancel,
    ended: ({ contact, tap, x, y }) => {
      cancel()

      if (!tap || contact.type !== 'touch' || !contact.primary || contact.button !== 0) return

      const control = tap_control(page, contact.target, x, y)

      if (control === null) return

      const timer = window.setTimeout(() => {
        if (pending?.control !== control) return

        pending = null

        if (page.visibilityState !== 'visible' || !control_live(control)) return

        telemetry_tap_mark(control)
        control.click()
      }, wait_ms)
      pending = { timer, control }
    },
  })

  const on_visibility = () => {
    if (page.visibilityState === 'hidden') cancel()
    else wake_root(page)
  }
  const on_pageshow = () => wake_root(page)
  const events = new AbortController()
  const { signal } = events

  page.addEventListener('click', cancel, { capture: true, passive: true, signal })
  page.addEventListener('visibilitychange', on_visibility, { passive: true, signal })
  window.addEventListener('pageshow', on_pageshow, { passive: true, signal })

  return () => {
    cancel()
    events.abort()
    stop_contacts()
  }
}
