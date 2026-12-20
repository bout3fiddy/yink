import { describe, expect, test } from 'bun:test'
import {
  deaf_ticks_max,
  hearing_deaf,
  hearing_none,
  hearing_silent,
  hearing_tick,
  recorder_levels,
  recorder_samples,
  silent_ticks_max,
  type Hearing,
} from './voice_heard'

type Heard = { loudest: number | null; recorder?: boolean; hidden?: boolean }

// Ticks of a meter that hears the same each time.
function ticks(from: Hearing, count: number, { loudest, recorder, hidden }: Heard) {
  let hearing = from
  for (let at = 0; at < count; at++) {
    hearing = hearing_tick(hearing, loudest, recorder ?? false, hidden ?? false)
  }
  return hearing
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('a meter whose sound context hears nothing', () => {
  // 2026-12-17: an iPad's bars stayed flat for four seconds over a voice it was recording.
  test('listens to the recorder alone within a fifth of a second', () => {
    expect(deaf_ticks_max * 50).toBeLessThanOrEqual(200)
    for (const loudest of [0, null]) {
      expect(hearing_deaf(ticks(hearing_none, deaf_ticks_max - 1, { loudest }))).toBe(false)
      expect(hearing_deaf(ticks(hearing_none, deaf_ticks_max, { loudest }))).toBe(true)
    }
  })

  test('is silent only once the recorder has heard nothing either for three seconds', () => {
    const nearly = ticks(hearing_none, silent_ticks_max - 1, { loudest: 0 })
    expect(hearing_silent(nearly)).toBe(false)
    const silent = ticks(nearly, 1, { loudest: 0 })
    expect(hearing_silent(silent)).toBe(true)

    const heard = ticks(silent, 1, { loudest: 0, recorder: true })
    expect(hearing_silent(heard)).toBe(false)
    expect(hearing_deaf(heard)).toBe(true)
  })

  test('counts nothing while the page is hidden', () => {
    expect(ticks(hearing_none, 500, { loudest: 0, hidden: true })).toEqual(hearing_none)
  })

  test('goes back to its context as soon as that hears', () => {
    const silent = ticks(hearing_none, silent_ticks_max, { loudest: 0 })
    expect(ticks(silent, 1, { loudest: 0.3 })).toEqual(hearing_none)
    expect(() => hearing_tick(hearing_none, -1, false, false)).toThrow()
  })
})

describe('the levels of the recorder alone', () => {
  const stream = {} as MediaStream
  const clip = (loud: number) => ({
    samples: new Float32Array(800).fill(loud),
    seconds: 0.2,
    bytes: 1,
  })

  test('come a clip late, in order, though a clip is read slowly, and stop when told', async () => {
    let asked = 0
    const levels = recorder_levels(stream, () => true, async (_, ms) => {
      const n = ++asked
      await wait(ms + (n === 1 ? 250 : 10))
      return clip(n === 1 ? 0.25 : 1)
    })
    expect(levels.next()).toBe(0)
    expect(levels.heard()).toBe(false)
    await wait(560)
    expect(levels.heard()).toBe(true)
    expect(levels.heard()).toBe(false)
    expect([1, 2, 3, 4, 5].map(levels.next)).toEqual([0.5, 0.5, 0.5, 0.5, 1])
    levels.stop()
    await wait(250)
    const then = asked
    await wait(450)
    expect(asked).toBe(then)
  })

  test('stand for a moment between clips, then fall to nothing', async () => {
    let live = true
    const levels = recorder_levels(stream, () => live, async (_, ms) => {
      await wait(ms)
      return clip(1)
    })
    await wait(50)
    live = false
    await wait(400)
    const given = Array.from({ length: 12 }, levels.next)
    levels.stop()
    expect(given).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0])
  })

  test('are not asked for without end where no clip can be read', async () => {
    let asked = 0
    recorder_levels(stream, () => true, async () => {
      asked += 1
      return null
    })
    await wait(1800)
    expect(asked).toBe(5)
  })
})

describe('bounded recorder clip reads', () => {
  const stream = {} as MediaStream
  const clip = (loud: number) => ({
    samples: new Float32Array(800).fill(loud),
    seconds: 0.2,
    bytes: 1,
  })

  test('do not open more than five clips while reads are stalled', async () => {
    let opened = 0
    const levels = recorder_levels(stream, () => true, async () => {
      opened += 1
      return new Promise<null>(() => {})
    })
    try {
      await wait(1450)
      expect(opened).toBe(5)
    } finally {
      levels.stop()
    }
  })

  test('pause at the five-clip budget and resume when a slow fifth clip succeeds', async () => {
    let opened = 0
    const fifth = Promise.withResolvers<ReturnType<typeof clip> | null>()
    const levels = recorder_levels(stream, () => true, async () => {
      const n = ++opened
      if (n <= 4) return null
      if (n === 5) return fifth.promise
      return clip(1)
    })
    try {
      await wait(1300)
      expect(opened).toBe(5)
      fifth.resolve(clip(1))
      await wait(300)
      expect(opened).toBeGreaterThan(5)
      expect(levels.heard()).toBe(true)
    } finally {
      fifth.resolve(null)
      levels.stop()
    }
  })

  test('count a rejecting clip read as unreadable instead of stalling', async () => {
    let opened = 0
    const levels = recorder_levels(stream, () => true, async () => {
      opened += 1
      throw new Error('decode failed')
    })
    try {
      await wait(1450)
      expect(opened).toBe(5)
    } finally {
      levels.stop()
    }
  })
})

test('recorder_samples returns null and stops cloned tracks if onstop stalls', async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder')
  let stopped_tracks = 0
  const copy = {
    getTracks: () => [{ stop: () => { stopped_tracks += 1 } }],
  } as unknown as MediaStream
  const fake_stream = { clone: () => copy } as unknown as MediaStream
  class StalledRecorder {
    state = 'inactive'
    ondataavailable: ((event: { data: Blob }) => void) | null = null
    onstop: (() => void) | null = null
    onerror: (() => void) | null = null
    static isTypeSupported = () => true
    start() { this.state = 'recording' }
    stop() { this.state = 'inactive' }
  }
  Object.defineProperty(globalThis, 'MediaRecorder', {
    configurable: true, writable: true, value: StalledRecorder,
  })
  try {
    expect(await recorder_samples(fake_stream, 10, 40)).toBeNull()
    expect(stopped_tracks).toBe(1)
  } finally {
    if (prior) Object.defineProperty(globalThis, 'MediaRecorder', prior)
    else Reflect.deleteProperty(globalThis, 'MediaRecorder')
  }
})
