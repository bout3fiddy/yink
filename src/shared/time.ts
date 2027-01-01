import { assert } from './assert'

export type TimerHandle = { readonly timer: unique symbol }

export type Time = {
  now_ms(): number
  elapsed_ms(): number
  steady_ms?(): number
  order_next(): number
  timeout_set(callback: () => void, delay_ms: number, unref?: boolean): TimerHandle
  timeout_clear(handle: TimerHandle): void
}

let elapsed = 0
let steady = 0
let order = 0
const perf_base_ms = Math.floor(performance.now())
const wall_base_ms = Date.now() - performance.now()
const uptime_base_ms = system_uptime_ms()
const sleep_clock_ms = sleep_clock_open()
const sleep_base_ms = sleep_clock_ms?.() ?? null
const coarse_clock_slack_ms = 1000

function sleep_clock_open(): (() => number | null) | null {
  const host = globalThis as {
    Bun?: unknown
    process?: { platform?: string; getBuiltinModule?: (name: string) => unknown }
  }
  const platform = host.process?.platform
  if (host.Bun === undefined || (platform !== 'darwin' && platform !== 'linux')) return null
  try {
    const ffi = host.process?.getBuiltinModule?.('bun:ffi') as {
      dlopen(path: string, symbols: Record<string, { args: readonly string[]; returns: string }>):
        { symbols: Record<string, (...args: unknown[]) => unknown> }
    } | undefined
    if (ffi === undefined) return null
    if (platform === 'darwin') {
      const lib = ffi.dlopen('/usr/lib/libSystem.B.dylib', {
        mach_continuous_time: { args: [], returns: 'u64' },
        mach_timebase_info: { args: ['ptr'], returns: 'i32' },
      })
      const timebase = new Uint32Array(2)
      const timebase_info = lib.symbols.mach_timebase_info as ((info: Uint32Array) => number)
      const continuous = lib.symbols.mach_continuous_time as () => number | bigint
      if (timebase_info(timebase) !== 0) return null
      const numer = timebase[0]!
      const denom = timebase[1]!
      assert(numer > 0 && denom > 0, 'the system timebase is positive')
      return () => {
        const ms = (Number(continuous()) * numer) / denom / 1_000_000
        assert(Number.isFinite(ms) && ms >= 0, 'continuous uptime is a nonnegative number')
        return ms
      }
    }
    const lib = ffi.dlopen('libc.so.6', {
      clock_gettime: { args: ['i32', 'ptr'], returns: 'i32' },
    })
    const clock_boottime = 7
    const clock_gettime = lib.symbols.clock_gettime as
      ((clock: number, ts: BigInt64Array) => number)
    const ts = new BigInt64Array(2)
    return () => {
      if (clock_gettime(clock_boottime, ts) !== 0) return null
      const ms = Number(ts[0]) * 1000 + Number(ts[1]) / 1_000_000
      assert(Number.isFinite(ms) && ms >= 0, 'boot time is a nonnegative number')
      return ms
    }
  } catch {
    return null
  }
}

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
    const uptime_now_ms = system_uptime_ms()
    const uptime_span_ms =
      uptime_base_ms !== null && uptime_now_ms !== null ? uptime_now_ms - uptime_base_ms : null
    const uptime_candidate_ms =
      uptime_span_ms === null ? null : perf_base_ms + uptime_span_ms
    const sleep_now_ms = sleep_clock_ms?.() ?? null
    const sleep_span_ms =
      sleep_base_ms !== null && sleep_now_ms !== null ? Math.floor(sleep_now_ms - sleep_base_ms)
        : null
    const sleep_candidate_ms =
      sleep_span_ms === null ? null : perf_base_ms + sleep_span_ms
    const wall_span_ms = Math.floor(Date.now() - wall_base_ms)
    let now_ms = Math.max(
      elapsed, wall_span_ms, Math.floor(performance.now()), sleep_candidate_ms ?? 0,
    )
    if (uptime_candidate_ms !== null) {
      if (sleep_base_ms === null) now_ms = Math.max(now_ms, uptime_candidate_ms)
      else if (uptime_candidate_ms > now_ms + coarse_clock_slack_ms) {
        now_ms = uptime_candidate_ms
      }
    }
    elapsed = now_ms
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

const real_elapsed_ms = time_real.elapsed_ms

let held_elapsed_ms = 0

function held_uptime_candidate_ms(): number | null {
  if (uptime_base_ms === null) return null
  const now_ms = system_uptime_ms()
  assert(now_ms === null || now_ms >= uptime_base_ms, 'system uptime never steps back')
  return now_ms === null ? null : perf_base_ms + now_ms - uptime_base_ms
}

export const elapsed_held_ms = (time: Time): number => {
  assert(typeof time.elapsed_ms === 'function', 'a held read keeps a clock')
  if (time.elapsed_ms !== real_elapsed_ms) return time.elapsed_ms()
  const uptime_candidate_ms = held_uptime_candidate_ms()
  let now_ms = Math.max(held_elapsed_ms, Math.floor(performance.now()))
  if (
    uptime_candidate_ms !== null && uptime_candidate_ms > now_ms + coarse_clock_slack_ms
  ) now_ms = uptime_candidate_ms
  held_elapsed_ms = now_ms
  assert(Number.isSafeInteger(held_elapsed_ms) && held_elapsed_ms >= 0,
    'held time fits in whole milliseconds')
  return held_elapsed_ms
}

export const elapsed_monotonic_ms = (time: Time): number => {
  const now_ms = time.elapsed_ms === real_elapsed_ms
    ? time.steady_ms?.() ?? time.elapsed_ms()
    : time.elapsed_ms()
  assert(Number.isSafeInteger(now_ms), 'elapsed time fits in whole milliseconds')
  return now_ms
}
