import { describe, expect, test } from 'bun:test'
import {
  deaf_ticks_max,
  decode_orphans,
  hearing_deaf,
  hearing_none,
  hearing_paused,
  hearing_silent,
  hearing_tick,
  levels_beside,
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

  test('pausing clears silence while keeping deafness', () => {
    const silent = ticks(hearing_none, silent_ticks_max, { loudest: 0 })
    const paused = hearing_paused(silent)
    expect(hearing_deaf(paused)).toBe(true)
    expect(hearing_silent(paused)).toBe(false)
    expect(paused).toEqual({ deaf: silent.deaf, unheard: 0 })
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

test('recorder_samples returns null and stops cloned tracks if Blob read stalls', async () => {
  const names = ['MediaRecorder', 'Blob', 'OfflineAudioContext'] as const
  const saved = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const)
  let stopped_tracks = 0
  const copy = {
    getTracks: () => [{ stop: () => { stopped_tracks += 1 } }],
  } as unknown as MediaStream
  const fake_stream = { clone: () => copy } as unknown as MediaStream
  class FastRecorder {
    static isTypeSupported = () => true
    state = 'inactive'
    ondataavailable: ((event: { data: Blob }) => void) | null = null
    onstop: (() => void) | null = null
    onerror: (() => void) | null = null
    start() { this.state = 'recording' }
    stop() { this.state = 'inactive'; this.onstop?.() }
  }
  class StalledBlob {
    size = 0
    arrayBuffer(): Promise<ArrayBuffer> { return new Promise(() => {}) }
  }
  Object.defineProperty(globalThis, 'MediaRecorder', {
    configurable: true, writable: true, value: FastRecorder,
  })
  Object.defineProperty(globalThis, 'Blob', {
    configurable: true, writable: true, value: StalledBlob,
  })
  Object.defineProperty(globalThis, 'OfflineAudioContext', {
    configurable: true, writable: true, value: class {},
  })
  try {
    expect(await recorder_samples(fake_stream, 1, 40)).toBeNull()
    expect(stopped_tracks).toBe(1)
  } finally {
    for (const [name, prior] of saved) {
      if (prior) Object.defineProperty(globalThis, name, prior)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})

test('levels_beside resumes clips after WebRTC failure and stays closed after stop', async () => {
  const saved = new Map<string, PropertyDescriptor | undefined>()
  const set = (name: string, value: unknown) => {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  let [stats, recorders] = [0, 0]
  class FakePeer {
    localDescription: { type: string; sdp: string } | null = null
    addTrack() {
      return {
        getStats: () =>
          ++stats === 1
            ? Promise.resolve(new Map([['audio', { type: 'media-source', audioLevel: 0.9 }]]))
            : Promise.reject(new Error('stats lost')),
      }
    }
    async setLocalDescription() { this.localDescription = { type: 'offer', sdp: 'v=0' } }
    async setRemoteDescription() {}
    close() {}
  }
  class FakeRecorder {
    static isTypeSupported = () => true
    state = 'inactive'
    ondataavailable?: (event: { data: Blob }) => void
    onstop?: () => void
    constructor() { recorders += 1 }
    start() {
      this.state = 'recording'
      setTimeout(() => this.ondataavailable?.({ data: new Blob(['x']) }), 2)
    }
    stop() { this.state = 'inactive'; this.onstop?.() }
  }
  class FakeAudio {
    async decodeAudioData() {
      return { duration: 0.2, getChannelData: () => new Float32Array(400).fill(0.5) }
    }
  }
  const track = { readyState: 'live', stop() {} }
  const one = { getAudioTracks: () => [track], getTracks: () => [track] }
  const source = { ...one, clone: () => one } as unknown as MediaStream
  try {
    set('RTCPeerConnection', FakePeer)
    set('MediaRecorder', FakeRecorder)
    set('OfflineAudioContext', FakeAudio)
    const meter = levels_beside(source, () => true)
    for (let i = 0; i < 25; i++) { meter.tick(); await wait(20) }
    const levels = Array.from({ length: 12 }, () => { meter.tick(); return meter.level() })
    expect(Math.max(...levels)).toBeGreaterThan(0)
    meter.stop()
    const after_stop = recorders
    meter.tick()
    await wait(250)
    expect(recorders).toBe(after_stop)
  } finally {
    for (const [name, prior] of saved) {
      if (prior) Object.defineProperty(globalThis, name, prior)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})

test('levels_beside resumes recorder clips when WebRTC getStats stalls', async () => {
  const saved = new Map<string, PropertyDescriptor | undefined>()
  const set = (name: string, value: unknown) => {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  let stats = 0
  class StalledPeer {
    localDescription: { type: string; sdp: string } | null = null
    addTrack() {
      return {
        getStats: () =>
          ++stats === 1
            ? Promise.resolve(new Map([['audio', { type: 'media-source', audioLevel: 0.9 }]]))
            : new Promise<Map<string, { type: string; audioLevel: number }>>(() => {}),
      }
    }
    async setLocalDescription() { this.localDescription = { type: 'offer', sdp: 'v=0' } }
    async setRemoteDescription() {}
    close() {}
  }
  class FakeRecorder {
    static isTypeSupported = () => true
    state = 'inactive'
    ondataavailable?: (event: { data: Blob }) => void
    onstop?: () => void
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob(['x']) })
      this.onstop?.()
    }
  }
  class FakeAudio {
    async decodeAudioData() {
      return { duration: 0.2, getChannelData: () => new Float32Array(800).fill(0.5) }
    }
  }
  const track = { readyState: 'live', stop() {} }
  const one = { getAudioTracks: () => [track], getTracks: () => [track] }
  const source = { ...one, clone: () => one } as unknown as MediaStream
  set('RTCPeerConnection', StalledPeer)
  set('MediaRecorder', FakeRecorder)
  set('OfflineAudioContext', FakeAudio)
  const meter = levels_beside(source, () => true)
  try {
    let hearing = hearing_none
    let loudest = 0
    for (let i = 0; i < 65; i++) {
      meter.tick()
      loudest = Math.max(loudest, meter.level())
      hearing = hearing_tick(hearing, 0, meter.heard(), false)
      await wait(50)
    }
    expect(loudest).toBeGreaterThan(0)
    expect(hearing_silent(hearing)).toBe(false)
  } finally {
    meter.stop()
    for (const [name, prior] of saved) {
      if (prior) Object.defineProperty(globalThis, name, prior)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})

test('recorder_levels pause discards queued and in-flight clips and resets heard', async () => {
  const stream = {} as MediaStream
  let live = true
  const levels = recorder_levels(stream, () => live, async (_, ms) => {
    await wait(ms)
    return { samples: new Float32Array(800).fill(1), seconds: 0.2, bytes: 1 }
  })
  try {
    await wait(250)
    expect(levels.heard()).toBe(true)
    await wait(50)
    levels.pause()
    live = false
    await wait(260)
    expect(levels.next()).toBe(0)
    expect(levels.heard()).toBe(false)
  } finally {
    levels.stop()
  }
})

test('recorder_levels updates unread streak for clips discarded across a pause', async () => {
  const stream = {} as MediaStream
  const clip = { samples: new Float32Array(800).fill(1), seconds: 0.2, bytes: 1 }
  const until = async (done: () => boolean) => {
    const end = Date.now() + 3000
    while (!done()) {
      if (Date.now() > end) throw new Error('condition was not reached')
      await wait(10)
    }
  }
  let [live, opened] = [true, 0]
  const fifth = Promise.withResolvers<typeof clip | null>()
  const levels = recorder_levels(stream, () => live, async () => {
    const n = ++opened
    return n === 5 ? fifth.promise : null
  })
  try {
    await until(() => opened === 5)
    levels.pause()
    live = false
    fifth.resolve(clip)
    await wait(50)
    expect(levels.heard()).toBe(false)
    expect(levels.next()).toBe(0)
    live = true
    await until(() => opened === 10)
    await wait(300)
    expect(opened).toBe(10)
  } finally {
    fifth.resolve(null)
    levels.stop()
  }

  let [live_fail, opened_fail] = [true, 0]
  const fifth_fail = Promise.withResolvers<typeof clip | null>()
  const failing = recorder_levels(stream, () => live_fail, async () => {
    const n = ++opened_fail
    return n === 5 ? fifth_fail.promise : null
  })
  try {
    await until(() => opened_fail === 5)
    failing.pause()
    live_fail = false
    fifth_fail.resolve(null)
    await wait(50)
    live_fail = true
    await wait(450)
    expect(opened_fail).toBe(5)
  } finally {
    fifth_fail.resolve(null)
    failing.stop()
  }
})

test('levels_beside resumes clips when WebRTC stats stop carrying audioLevel', async () => {
  const saved = new Map<string, PropertyDescriptor | undefined>()
  const set = (name: string, value: unknown) => {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  let [reads, clips_loud] = [0, false]
  class LevelThenMissing {
    localDescription: { type: string; sdp: string } | null = null
    addTrack() {
      return {
        getStats: () =>
          Promise.resolve(
            ++reads === 1
              ? new Map([['audio', { type: 'media-source', audioLevel: 0.9 }]])
              : new Map([['audio', { type: 'media-source' }]]),
          ),
      }
    }
    async setLocalDescription() { this.localDescription = { type: 'offer', sdp: 'v=0' } }
    async setRemoteDescription() {}
    close() {}
  }
  class FakeRecorder {
    static isTypeSupported = () => true
    state = 'inactive'
    ondataavailable?: (event: { data: Blob }) => void
    onstop?: () => void
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob(['x']) })
      this.onstop?.()
    }
  }
  class FakeAudio {
    async decodeAudioData() {
      const sample = clips_loud ? 0.5 : 0
      return { duration: 0.2, getChannelData: () => new Float32Array(400).fill(sample) }
    }
  }
  const track = { readyState: 'live', stop() {} }
  const one = { getAudioTracks: () => [track], getTracks: () => [track] }
  const source = { ...one, clone: () => one } as unknown as MediaStream
  set('RTCPeerConnection', LevelThenMissing)
  set('MediaRecorder', FakeRecorder)
  set('OfflineAudioContext', FakeAudio)
  const meter = levels_beside(source, () => true)
  try {
    let [heard, after] = [0, 0]
    for (let i = 0; i < 12; i++) {
      meter.tick(); heard = Math.max(heard, meter.level()); await wait(20)
    }
    expect(heard).toBeGreaterThan(0)
    expect(reads).toBeGreaterThan(1)
    clips_loud = true
    for (let i = 0; i < 30; i++) {
      meter.tick(); after = Math.max(after, meter.level()); await wait(20)
    }
    expect(after).toBeGreaterThan(0)
  } finally {
    meter.stop()
    for (const [name, prior] of saved) {
      if (prior) Object.defineProperty(globalThis, name, prior)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})

test('levels_beside resumes clips after pause when WebRTC stays at zero', async () => {
  const saved = new Map<string, PropertyDescriptor | undefined>()
  const set = (name: string, value: unknown) => {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  let [live, call_level, clips_loud] = [true, 0.9, false]
  class ZeroAfterPausePeer {
    localDescription: { type: string; sdp: string } | null = null
    addTrack() {
      return {
        getStats: () =>
          Promise.resolve(new Map([['audio', { type: 'media-source', audioLevel: call_level }]])),
      }
    }
    async setLocalDescription() { this.localDescription = { type: 'offer', sdp: 'v=0' } }
    async setRemoteDescription() {}
    close() {}
  }
  class FakeRecorder {
    static isTypeSupported = () => true
    state = 'inactive'
    ondataavailable?: (event: { data: Blob }) => void
    onstop?: () => void
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob(['x']) })
      this.onstop?.()
    }
  }
  class FakeAudio {
    async decodeAudioData() {
      return {
        duration: 0.2,
        getChannelData: () => new Float32Array(800).fill(clips_loud ? 0.5 : 0),
      }
    }
  }
  const track = { readyState: 'live', stop() {} }
  const one = { getAudioTracks: () => [track], getTracks: () => [track] }
  set('RTCPeerConnection', ZeroAfterPausePeer)
  set('MediaRecorder', FakeRecorder)
  set('OfflineAudioContext', FakeAudio)
  const meter = levels_beside({ ...one, clone: () => one } as unknown as MediaStream, () => live)
  try {
    let [before, after, heard_after] = [0, 0, false]
    for (let i = 0; i < 30 && before === 0; i++) {
      meter.tick(); before = Math.max(before, meter.level()); await wait(20)
    }
    expect(before).toBeGreaterThan(0)
    ;[call_level, clips_loud, live] = [0, true, false]
    meter.pause()
    await wait(40)
    live = true
    for (let i = 0; i < 30; i++) {
      meter.tick(); after = Math.max(after, meter.level()); heard_after ||= meter.heard()
      await wait(20)
    }
    expect(after).toBeGreaterThan(0)
    expect(heard_after).toBe(true)
  } finally {
    meter.stop()
    for (const [name, prior] of saved) {
      if (prior) Object.defineProperty(globalThis, name, prior)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})

test('levels_beside cancels in-flight recorder clips when WebRTC flaps or stops', async () => {
  const saved = new Map<string, PropertyDescriptor | undefined>()
  const set = (name: string, value: unknown) => {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  let [reads, open_clips, started] = [0, 0, 0]
  class FlappingPeer {
    localDescription: { type: string; sdp: string } | null = null
    addTrack() {
      return {
        getStats: () =>
          Promise.resolve(
            ++reads % 7 >= 5
              ? new Map([['audio', { type: 'media-source', audioLevel: 0.9 }]])
              : new Map([['audio', { type: 'media-source' }]]),
          ),
      }
    }
    async setLocalDescription() { this.localDescription = { type: 'offer', sdp: 'v=0' } }
    async setRemoteDescription() {}
    close() {}
  }
  class StalledRecorder {
    static isTypeSupported = () => true
    state = 'inactive'
    ondataavailable: ((event: { data: Blob }) => void) | null = null
    onstop: (() => void) | null = null
    onerror: (() => void) | null = null
    constructor() { started += 1 }
    start() { this.state = 'recording' }
    stop() { this.state = 'inactive' }
  }
  const track = { readyState: 'live', stop() {} }
  const stream = {
    getAudioTracks: () => [track],
    getTracks: () => [track],
    clone: () => {
      open_clips += 1
      let stopped = false
      const copy = {
        readyState: 'live',
        stop: () => { if (!stopped) { stopped = true; open_clips -= 1 } },
      }
      return { getAudioTracks: () => [copy], getTracks: () => [copy] }
    },
  } as unknown as MediaStream
  set('RTCPeerConnection', FlappingPeer)
  set('MediaRecorder', StalledRecorder)
  const meter = levels_beside(stream, () => true)
  try {
    let most_open = 0
    const end = Date.now() + 1800
    while (Date.now() < end) {
      meter.tick()
      most_open = Math.max(most_open, open_clips)
      await wait(20)
    }
    expect(started).toBeGreaterThan(5)
    expect(most_open).toBeLessThanOrEqual(5)
    meter.stop()
    expect(open_clips).toBe(0)
  } finally {
    meter.stop()
    for (const [name, prior] of saved) {
      if (prior) Object.defineProperty(globalThis, name, prior)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})

test('recorder_samples aborts cleanly even if recorder.stop throws', async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder')
  let stopped_tracks = 0
  const copy = {
    getTracks: () => [{ stop: () => { stopped_tracks += 1 } }],
  } as unknown as MediaStream
  const fake_stream = { clone: () => copy } as unknown as MediaStream
  class ThrowingRecorder {
    static isTypeSupported = () => true
    state = 'inactive'
    ondataavailable: ((event: { data: Blob }) => void) | null = null
    onstop: (() => void) | null = null
    onerror: (() => void) | null = null
    start() { this.state = 'recording' }
    stop() { throw new Error('invalid state') }
  }
  Object.defineProperty(globalThis, 'MediaRecorder', {
    configurable: true, writable: true, value: ThrowingRecorder,
  })
  const controller = new AbortController()
  try {
    const start = Date.now()
    const pending = recorder_samples(fake_stream, 2000, 2000, controller.signal)
    await wait(20)
    expect(() => controller.abort()).not.toThrow()
    expect(stopped_tracks).toBe(1)
    expect(await pending).toBeNull()
    expect(Date.now() - start).toBeLessThan(1000)
    expect(stopped_tracks).toBe(1)
  } finally {
    if (prior) Object.defineProperty(globalThis, 'MediaRecorder', prior)
    else Reflect.deleteProperty(globalThis, 'MediaRecorder')
  }
})

function globals_stub(entries: Record<string, unknown>) {
  const saved = Object.keys(entries).map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  for (const [name, value] of Object.entries(entries)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  return () => {
    for (const [name, prior] of saved) {
      if (prior) Object.defineProperty(globalThis, name, prior)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
}

class ClipRecorder {
  static isTypeSupported = () => true
  state = 'inactive'
  ondataavailable?: (event: { data: Blob }) => void
  onstop?: () => void
  onerror?: () => void
  start() { this.state = 'recording' }
  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['clip']) })
    this.onstop?.()
  }
}

const loud_clip = () =>
  ({ duration: 0.2, getChannelData: () => new Float32Array(800).fill(0.5) }) as unknown as
    AudioBuffer

type AudioSlot = ReturnType<typeof Promise.withResolvers<AudioBuffer>>

test('levels_beside bounds stalled decoders across flaps and resumes', async () => {
  let [reads, flapping, stall, active, most_active] = [0, true, true, 0, 0]
  const pending: AudioSlot[] = []
  const loud = loud_clip()
  class FlappingPeer {
    localDescription: { type: string; sdp: string } | null = null
    addTrack() {
      return {
        getStats: () => Promise.resolve(new Map([['audio', {
          type: 'media-source',
          ...(flapping && reads++ % 12 === 0 ? { audioLevel: 0.9 } : {}),
        }]])),
      }
    }
    async setLocalDescription() { this.localDescription = { type: 'offer', sdp: 'v=0' } }
    async setRemoteDescription() {}
    close() {}
  }
  class ControllableAudio {
    async decodeAudioData() {
      active += 1
      most_active = Math.max(most_active, active)
      try {
        if (!stall) return loud
        const slot = Promise.withResolvers<AudioBuffer>()
        pending.push(slot)
        return await slot.promise
      } finally { active -= 1 }
    }
  }
  const track = { readyState: 'live', stop() {} }
  const copy = { getTracks: () => [track], getAudioTracks: () => [track] }
  const restore = globals_stub({
    RTCPeerConnection: FlappingPeer,
    MediaRecorder: ClipRecorder,
    OfflineAudioContext: ControllableAudio,
  })
  const meter = levels_beside({ ...copy, clone: () => copy } as unknown as MediaStream, () => true)
  try {
    const end = Date.now() + 2600
    while (Date.now() < end) { meter.tick(); await wait(20) }
    expect(pending.length).toBeGreaterThanOrEqual(5)
    expect(most_active).toBeLessThanOrEqual(5)
    ;[flapping, stall] = [false, false]
    pending.shift()?.resolve(loud)
    let [level, heard] = [0, false]
    for (let i = 0; i < 45; i++) {
      meter.tick()
      level = Math.max(level, meter.level())
      heard ||= meter.heard()
      await wait(20)
    }
    expect(level).toBeGreaterThan(0)
    expect(heard).toBe(true)
  } finally {
    meter.stop()
    while (pending.length > 0) pending.pop()?.resolve(loud)
    restore()
  }
})

test('recorder_samples decodes a clip directly and skips decode after abort', async () => {
  let [stopped_tracks, contexts] = [0, 0]
  const copy = {
    getTracks: () => [{ stop: () => { stopped_tracks += 1 } }],
  } as unknown as MediaStream
  const fake_stream = { clone: () => copy } as unknown as MediaStream
  const loud = loud_clip()
  const restore_ok = globals_stub({
    MediaRecorder: ClipRecorder,
    OfflineAudioContext: class { async decodeAudioData() { return loud } },
  })
  try {
    const sample = await recorder_samples(fake_stream, 10, 400)
    expect(sample).not.toBeNull()
    expect(sample?.seconds).toBe(0.2)
    expect(sample?.samples[0]).toBe(0.5)
    expect(stopped_tracks).toBe(1)
  } finally { restore_ok() }

  const bytes = Promise.withResolvers<ArrayBuffer>()
  const restore_abort = globals_stub({
    MediaRecorder: ClipRecorder,
    Blob: class { size = 4; arrayBuffer() { return bytes.promise } },
    OfflineAudioContext: class {
      constructor() { contexts += 1 }
      async decodeAudioData() { return loud }
    },
  })
  const controller = new AbortController()
  try {
    const pending = recorder_samples(fake_stream, 5, 400, controller.signal)
    await wait(25)
    controller.abort()
    expect(await pending).toBeNull()
    bytes.resolve(new ArrayBuffer(4))
    await wait(20)
    expect(contexts).toBe(0)
  } finally { restore_abort() }
})

test('recorder_levels bounds decoders orphaned by read timeouts', async () => {
  let [calls, active, most_active] = [0, 0, 0]
  const stalled: AudioSlot[] = []
  const loud = loud_clip()
  class MixedAudio {
    async decodeAudioData() {
      const n = ++calls
      active += 1
      most_active = Math.max(most_active, active)
      try {
        if (n % 2 === 1) {
          const slot = Promise.withResolvers<AudioBuffer>()
          stalled.push(slot)
          return await slot.promise
        }
        return loud
      } finally { active -= 1 }
    }
  }
  const track = { readyState: 'live', stop() {} }
  const copy = { getTracks: () => [track], getAudioTracks: () => [track] }
  const stream = { ...copy, clone: () => copy } as unknown as MediaStream
  const restore = globals_stub({ MediaRecorder: ClipRecorder, OfflineAudioContext: MixedAudio })
  const fast_sample: typeof recorder_samples = (s, _ms, _limit, signal, ...rest) =>
    recorder_samples(s, 10, 40, signal, ...rest)
  const levels = recorder_levels(stream, () => true, fast_sample)
  try {
    await wait(2200)
    expect(stalled.length).toBeGreaterThanOrEqual(5)
    expect(most_active).toBeLessThanOrEqual(5)
  } finally {
    levels.stop()
    while (stalled.length > 0) stalled.pop()?.resolve(loud)
    restore()
  }
})

test('concurrent recorder_levels sharing a budget stay within five across stop', async () => {
  let [stall, active, most_active] = [true, 0, 0]
  const stalled: AudioSlot[] = []
  const loud = loud_clip()
  class SharedAudio {
    async decodeAudioData() {
      active += 1
      most_active = Math.max(most_active, active)
      try {
        if (!stall) return loud
        const slot = Promise.withResolvers<AudioBuffer>()
        stalled.push(slot)
        return await slot.promise
      } finally { active -= 1 }
    }
  }
  const track = { readyState: 'live', stop() {} }
  const copy = { getTracks: () => [track], getAudioTracks: () => [track] }
  const stream = { ...copy, clone: () => copy } as unknown as MediaStream
  const restore = globals_stub({ MediaRecorder: ClipRecorder, OfflineAudioContext: SharedAudio })
  const budget = decode_orphans()
  const a = recorder_levels(stream, () => true, recorder_samples, budget)
  const b = recorder_levels(stream, () => true, recorder_samples, budget)
  let c: ReturnType<typeof recorder_levels> | null = null
  try {
    await wait(1100)
    expect(stalled.length).toBe(5)
    expect(most_active).toBeLessThanOrEqual(5)
    a.stop()
    b.stop()
    expect(budget.count()).toBe(5)
    c = recorder_levels(stream, () => true, recorder_samples, budget)
    await wait(300)
    expect(stalled.length).toBe(5)
    stall = false
    stalled.shift()!.resolve(loud)
    let heard = false
    for (let i = 0; i < 40 && !heard; i += 1) {
      heard ||= c.heard()
      await wait(25)
    }
    expect(heard).toBe(true)
  } finally {
    a.stop()
    b.stop()
    c?.stop()
    while (stalled.length > 0) stalled.pop()?.resolve(loud)
    restore()
  }
})
