import { expect, test } from 'bun:test'
import { time_real } from './time'

test('elapsed time runs through sleep while the monotonic clock stands still', () => {
  const performance_now = performance.now
  const monotonic_ms = performance_now()
  const date_now = Date.now
  let wall_ms = date_now()
  Date.now = () => wall_ms
  performance.now = () => monotonic_ms
  try {
    const asleep_ms = 4 * 60 * 60_000
    wall_ms += asleep_ms
    const slept_ms = time_real.elapsed_ms()
    expect(slept_ms).toBeGreaterThanOrEqual(Math.floor(monotonic_ms) + asleep_ms - 1)
    wall_ms -= asleep_ms + 60_000
    expect(time_real.elapsed_ms()).toBe(slept_ms)
  } finally {
    Date.now = date_now
    performance.now = performance_now
  }
})
