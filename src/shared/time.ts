// Time is passed in, never reached for. Production hands out the real clock; the simulator
// hands out a virtual one, which is what makes every run replayable from a seed.

import { assert } from './assert'

export type TimerHandle = { readonly timer: unique symbol }

export type Time = {
  now_ms(): number // Wall dates. May jump in either direction.
  elapsed_ms(): number // Durations and deadlines, on the same timeline as timers.
  steady_ms?(): number // Monotonic time a wall-clock correction never moves.
  order_next(): number // A shared sequence, even for events in the same millisecond.
  timeout_set(callback: () => void, delay_ms: number, unref?: boolean): TimerHandle
  timeout_clear(handle: TimerHandle): void
}

let elapsed = 0
let steady = 0
let order = 0
// Some runtimes hold performance.now() still for a whole machine sleep, which would keep a
// lease alive past the wall date shown with it. The wall count from the same origin carries
// elapsed through sleep too, while the clamp keeps a wall step backward out of it.
const wall_base_ms = Date.now() - performance.now()

function system_uptime_ms(): number | null {
  const host = globalThis as {
    process?: { getBuiltinModule?: (name: string) => unknown }
  }
  const module = host.process?.getBuiltinModule?.('node:os') as
    { uptime?: () => number } | undefined
  const seconds = module?.uptime?.()
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return null
  const ms = Math.floor(seconds * 1000)
  assert(Number.isSafeInteger(ms) && ms >= 0, 'system uptime fits in whole milliseconds')
  return ms
}

export const time_real: Time = {
  now_ms: () => Date.now(),
  elapsed_ms() {
    const wall_span_ms = Math.floor(Date.now() - wall_base_ms)
    elapsed = Math.max(elapsed, wall_span_ms, Math.floor(performance.now()))
    assert(Number.isSafeInteger(elapsed), 'elapsed time fits in whole milliseconds')
    return elapsed
  },
  steady_ms() {
    const now = system_uptime_ms() ?? Math.floor(performance.now())
    steady = Math.max(steady, now)
    assert(Number.isSafeInteger(steady) && steady >= 0, 'steady time fits in whole milliseconds')
    return steady
  },
  order_next() {
    assert(order < Number.MAX_SAFE_INTEGER, 'the next event has a distinct position')
    return ++order
  },
  timeout_set(callback, delay_ms, unref) {
    const handle = setTimeout(callback, delay_ms)
    if (unref) handle.unref?.()
    return handle as unknown as TimerHandle
  },
  timeout_clear: (handle) => clearTimeout(handle as unknown as ReturnType<typeof setTimeout>),
}
