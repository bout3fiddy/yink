import { assert } from '../shared/assert'

const idle_wait_ms_max = 250

const touch_names = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const

export type PageQuiet = {
  wait(): Promise<void>

  touch(): void

  stop(): void
}

export function page_quiet_start(quiet_ms: number, wait_ms_max: number): PageQuiet {
  assert(quiet_ms >= 0 && wait_ms_max >= quiet_ms, 'the wait is bounded by at least the quiet')
  let touched_ms = performance.now()
  type Wake = { phase: 'delay' | 'idle'; id: number }
  let wake: Wake | null = null
  let waiting: (() => void) | null = null
  const touched = () => (touched_ms = performance.now())
  const options = { capture: true, passive: true }

  for (const name of touch_names) window.addEventListener(name, touched, options)

  const settle = () => {
    if (wake?.phase === 'delay') window.clearTimeout(wake.id)
    if (wake?.phase === 'idle') window.cancelIdleCallback(wake.id)
    wake = null
    const resolve = waiting
    waiting = null
    resolve?.()
  }

  const wait = () =>
    new Promise<void>((resolve) => {
      assert(waiting === null, 'one wait at a time')
      waiting = resolve
      const started_ms = performance.now()
      const check = () => {
        const now_ms = performance.now()
        const quiet_in_ms = touched_ms + quiet_ms - now_ms
        const left_ms = started_ms + wait_ms_max - now_ms

        if (document.hidden || left_ms <= 0) return settle()

        if (quiet_in_ms > 0) {
          const id = window.setTimeout(check, Math.min(quiet_in_ms, left_ms))
          wake = { phase: 'delay', id }
          return
        }

        if (typeof window.requestIdleCallback !== 'function') return settle()

        const timeout = Math.min(left_ms, idle_wait_ms_max)
        const ready = () => {
          if (touched_ms + quiet_ms > performance.now()) return check()
          settle()
        }
        wake = { phase: 'idle', id: window.requestIdleCallback(ready, { timeout }) }
      }
      check()
    })

  const stop = () => {
    for (const name of touch_names) window.removeEventListener(name, touched, options)

    settle()
  }
  return { wait, touch: touched, stop }
}
