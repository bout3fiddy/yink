// Time is passed in, never reached for. Production hands out the real clock; the simulator
// hands out a virtual one, which is what makes every run replayable from a seed.

import { assert } from './assert'

export type TimerHandle = { readonly timer: unique symbol; unref?(): void }

export type Time = {
  now_ms(): number // Wall dates. May jump in either direction.
  elapsed_ms(): number // Durations and deadlines, on the same timeline as timers.
  order_next(): number // A shared sequence, even for events in the same millisecond.
  timeout_set(callback: () => void, delay_ms: number, unref?: boolean): TimerHandle
  timeout_clear(handle: TimerHandle): void
}

let elapsed = 0
let order = 0

export const time_real: Time = {
  now_ms: () => Date.now(),
  elapsed_ms() {
    elapsed = Math.max(elapsed, Math.floor(performance.now()))
    assert(Number.isSafeInteger(elapsed), 'elapsed time fits in whole milliseconds')
    return elapsed
  },
  order_next() {
    assert(order < Number.MAX_SAFE_INTEGER, 'the next event has a distinct position')
    return ++order
  },
  timeout_set(callback, delay_ms, unref) {
    const handle = setTimeout(callback, delay_ms) as unknown as TimerHandle
    if (unref) handle.unref?.()
    return handle
  },
  timeout_clear: (handle) => clearTimeout(handle as unknown as ReturnType<typeof setTimeout>),
}
