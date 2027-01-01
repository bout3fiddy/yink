import { expect, test } from 'bun:test'
import type { Editor } from 'tldraw'
import { chat_scope } from './chat_scope'
import { TalkTake } from './talk_take'
import { piece_valid, take_phrases_max } from '../shared/take'
import { microtasks_drain, VirtualTime } from '../simulation/virtual_time'
import { late_text, meter, microphone_taken, opening_ms_max } from './voice_record'
import { decode_orphans } from './voice_heard'
import { voice_report } from './voice_report'
import { microphone_healing, type HealTimers } from './microphone_heal'

function source() {
  let stopped = 0
  const stop = () => { stopped++ }
  const track = Object.assign(new EventTarget(), { readyState: 'live', muted: false, stop })
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  return { stream: stream as unknown as MediaStream, stops: () => stopped, track }
}

class Recorder {
  static isTypeSupported = () => true
  state = 'inactive'
  onstop?: () => void

  start() {
    this.state = 'recording'
  }

  pause() {
    this.state = 'paused'
  }

  resume() {
    this.state = 'recording'
  }

  stop() {
    this.state = 'inactive'
    this.onstop?.()
  }
}

function page(requests: Promise<MediaStream>[], recorder = Recorder) {
  const audioSession = { type: 'auto' }
  const mediaDevices = {
    getUserMedia: () => requests.shift() ?? Promise.reject(new DOMException('', 'NotAllowedError')),
  }
  const globals = {
    document: new EventTarget(),
    window: Object.assign(new EventTarget(), {
      isSecureContext: true,
    }),
    navigator: { audioSession, mediaDevices },
    MediaRecorder: recorder,
  }
  const restore = Object.entries(globals).map(([name, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    return () => {
      if (prior) Object.defineProperty(globalThis, name, prior)
      else Reflect.deleteProperty(globalThis, name)
    }
  })
  return { audioSession, restore: () => restore.forEach((undo) => undo()) }
}

test('late microphone grants cannot take a later press or keep its session alive', async () => {
  const time = new VirtualTime()
  const first = source()
  const expired = source()
  const stale = source()
  const live = source()
  const late = Promise.withResolvers<MediaStream>()
  const grants = [
    Promise.resolve(first.stream), late.promise, Promise.resolve(stale.stream),
    Promise.resolve(live.stream),
  ]
  const { audioSession, restore } = page(grants)
  const scope = chat_scope('default', time)
  try {
    scope.primed.onPointerDown()
    expect(grants.length).toBe(4)
    const recording = await scope.record(() => {})
    recording!.cancel()
    recording!.cancel()
    expect(first.stops()).toBe(1)
    expect(audioSession.type).toBe('auto')

    const opening = microphone_taken(time)
    time.run_next_elapsed(time.elapsed_ms() + opening_ms_max)
    await expect(opening).rejects.toThrow(late_text)

    scope.primed.onPointerDown()
    await microtasks_drain()
    stale.track.muted = true
    const next = await scope.record(() => {})
    late.resolve(expired.stream)
    await microtasks_drain()
    expect(expired.stops()).toBe(1)
    expect(stale.stops()).toBe(1)
    expect(live.stops()).toBe(0)
    expect(audioSession.type).toBe('play-and-record')
    await expect(next!.finish()).rejects.toThrow('Nothing was recorded')
    next!.cancel()
    expect(live.stops()).toBe(1)
    expect(audioSession.type).toBe('auto')
  } finally {
    scope.close()
    grants.length = 0
    await microphone_taken(time).catch(() => undefined)
    restore()
  }
})

for (const order of [[0, 1], [1, 0]]) {
  test('two recorders stop before the browser delivers ' + order.join(' then '), async () => {
    const waiting: (() => void)[] = []
    class Delayed extends Recorder {
      ondataavailable?: (event: { data: Blob }) => void
      override stop() {
        this.state = 'inactive'
        const content = 'voice-' + waiting.length
        waiting.push(() => {
          this.ondataavailable?.({ data: new Blob([content]) })
          this.onstop?.()
        })
      }
    }
    const time = new VirtualTime()
    const scope = chat_scope('default', time)
    const { restore } = page([Promise.resolve(source().stream)], Delayed)
    const editor = {
      getCurrentPageId: () => 'page:test',
      isIn: () => false,
    } as unknown as Editor
    const take = new TalkTake('default', scope)
    const fetch = globalThis.fetch
    const posted: (number | 'end')[] = []
    const audio: [number, string][] = []
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      type Sent = { phrase?: number; closed?: boolean; audio?: string }
      const piece = JSON.parse(String(init?.body)) as Sent
      if (piece.phrase && piece.audio) audio.push([piece.phrase, atob(piece.audio)])
      if (!piece.phrase) posted.push('end')
      else if (piece.closed) posted.push(piece.phrase)
      return new Response(null, { status: 200 })
    }) as typeof fetch
    try {
      take.start(editor, 'lasso')
      await microtasks_drain()
      time.advance(3000)
      take.pause()
      take.resume()
      time.advance(3000)
      take.stop()
      expect(take.held.get()[0]?.said.length).toBe(2)
      take.sent(take.held.get().map((one) => one.id))
      for (const index of order) waiting[index!]!()
      await microtasks_drain()
      expect(posted).toEqual([1, 2, 'end'])
      expect(audio).toEqual([[1, 'voice-0'], [2, 'voice-1']])
    } finally {
      take.dispose()
      scope.close()
      await microphone_taken(time).catch(() => undefined)
      globalThis.fetch = fetch
      restore()
    }
  })
}

test('a take stops at its phrase limit without sending a 601st phrase', async () => {
  const time = new VirtualTime()
  const scope = chat_scope('default', time)
  const grants = [Promise.resolve(source().stream)]
  const { restore } = page(grants)
  const editor = {
    getCurrentPageId: () => 'page:test',
    isIn: () => false,
  } as unknown as Editor
  const take = new TalkTake('default', scope)
  const fetch_before = globalThis.fetch
  const posted: Record<string, unknown>[] = []
  globalThis.fetch = Object.assign(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      posted.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return new Response(null, { status: 200 })
    },
    { preconnect: fetch_before.preconnect },
  ) as typeof fetch
  const advance = async (ms: number) => {
    const end = time.elapsed_ms() + ms
    while (time.run_next_elapsed(end)) await microtasks_drain()
    await microtasks_drain()
  }
  try {
    take.start(editor, 'lasso')
    await microtasks_drain()
    for (let phrase = 1; phrase <= take_phrases_max; phrase += 1) {
      await advance(2100)
      take.pause()
      await microtasks_drain()
      if (phrase < take_phrases_max) {
        take.resume()
        await microtasks_drain()
      }
    }
    take.resume()
    await microtasks_drain()
    expect(
      take.lasso({
        ids: ['shape:one'],
        crossed: 1,
        points: [{ x: 0, y: 0 }, { x: 10, y: 10 }],
      }),
    ).toBe(true)
    await advance(100)

    expect(take.held.get()).toHaveLength(1)
    const phrase_posts = posted.filter((body) => 'phrase' in body)
    expect(phrase_posts.length).toBe(take_phrases_max)
    expect(phrase_posts.every((body) => piece_valid(body))).toBe(true)
    expect(posted.some((body) => 'length_ms' in body)).toBe(true)
  } finally {
    take.dispose()
    scope.close()
    grants.length = 0
    await microphone_taken(time).catch(() => undefined)
    globalThis.fetch = fetch_before
    restore()
  }
}, 30_000)

function deaf_meter_env(get_stats: () => Promise<Map<string, unknown>>) {
  const saved = new Map<string, PropertyDescriptor | undefined>()
  const set = (name: string, value: unknown) => {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  class Call {
    localDescription: { type: string; sdp: string } | null = null
    addTrack() { return { getStats: get_stats } }
    async setLocalDescription() { this.localDescription = { type: 'offer', sdp: 'v=0' } }
    async setRemoteDescription() {}
    close() {}
  }
  class Context {
    state = 'running' as const
    createAnalyser() {
      return { fftSize: 1024, connect() {}, getFloatTimeDomainData: (o: Float32Array) => o.fill(0) }
    }
    createMediaStreamSource() { return { connect() {} } }
    createMediaStreamDestination() { return {} }
    async resume() {}
    async close() {}
  }
  const track = { readyState: 'live', stop() {}, addEventListener() {}, removeEventListener() {} }
  const stream = {
    getAudioTracks: () => [track], getTracks: () => [track], clone: () => stream,
  } as unknown as MediaStream
  set('RTCPeerConnection', Call)
  set('MediaRecorder', class { static isTypeSupported = () => false })
  set('document', { hidden: false })
  set('window', { AudioContext: Context })
  const timers = {
    elapsed_ms: () => 0,
    after: () => () => {},
    every: (ms: number, run: () => void) => {
      const h = setInterval(run, ms)
      return () => clearInterval(h)
    },
  }
  return {
    stream,
    timers,
    restore: () => {
      for (const [name, prior] of saved) {
        if (prior) Object.defineProperty(globalThis, name, prior)
        else Reflect.deleteProperty(globalThis, name)
      }
    },
  }
}

test('paused WebRTC audio levels are discarded and do not enter resumed meter bars', async () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  let [stats_level, live] = [0.9, true]
  const env = deaf_meter_env(async () =>
    new Map([['audio', { type: 'media-source', audioLevel: stats_level }]]),
  )
  const levels: number[] = []
  const heard = meter(env.stream, () => live, () => {}, levels, env.timers, () => () => {})
  try {
    await wait(300)
    heard.pause(); live = false; stats_level = 0.9
    await wait(150)
    stats_level = 0
    const from = levels.length
    live = true; heard.resume()
    await wait(250)
    expect(levels.length).toBeGreaterThan(from)
    expect(Math.max(...levels.slice(from))).toBe(0)
  } finally {
    heard.stop()
    env.restore()
  }
})

test('WebRTC stats reads begun while paused or spanning a pause are discarded', async () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  type Deferred = ReturnType<typeof Promise.withResolvers<Map<string, unknown>>>
  const requests: Deferred[] = []
  let live = true
  const sample = (v: number) => new Map([['audio', { type: 'media-source', audioLevel: v }]])
  const env = deaf_meter_env(() => {
    const req = Promise.withResolvers<Map<string, unknown>>()
    requests.push(req)
    return req.promise
  })
  const levels: number[] = []
  const heard = meter(env.stream, () => live, () => {}, levels, env.timers, () => () => {})
  try {
    for (let n = 0; n < 50 && requests.length === 0; n++) await wait(10)
    live = false; heard.pause(); live = true; heard.resume()
    const from_span = levels.length
    requests[0]!.resolve(sample(0.9))
    await wait(80)
    expect(Math.max(0, ...levels.slice(from_span))).toBe(0)

    live = false; heard.pause()
    for (let n = 0; n < 50 && requests.length < 2; n++) await wait(10)
    const from_paused = levels.length
    live = true; heard.resume()
    requests[1]!.resolve(sample(0.9))
    await wait(120)
    expect(levels.length).toBeGreaterThan(from_paused)
    expect(Math.max(...levels.slice(from_paused))).toBe(0)
  } finally {
    heard.stop()
    for (const req of requests) req.resolve(sample(0))
    env.restore()
  }
})

function heal_timers(): HealTimers & { advance(ms: number): void } {
  let [now, next_id] = [0, 1]
  const tasks = new Map<number, { at: number; every: number; run: () => void }>()
  const add = (ms: number, every: number, run: () => void) => {
    const id = next_id++
    tasks.set(id, { at: now + ms, every, run })
    return () => void tasks.delete(id)
  }
  return {
    elapsed_ms: () => now,
    after: (ms, run) => add(ms, 0, run),
    every: (ms, run) => add(ms, ms, run),
    advance(ms) {
      const end = now + ms
      while (true) {
        let pick: [number, { at: number; every: number; run: () => void }] | null = null
        for (const entry of tasks) {
          if (entry[1].at <= end && (pick === null || entry[1].at < pick[1].at)) pick = entry
        }
        if (pick === null) break
        const [id, task] = pick
        now = task.at
        if (task.every === 0) tasks.delete(id)
        else task.at += task.every
        task.run()
      }
      now = end
    },
  }
}

function deaf_clip_env(loud: () => number) {
  const saved = new Map<string, PropertyDescriptor | undefined>()
  const set = (name: string, value: unknown) => {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  class Context {
    state = 'running' as const
    createAnalyser() {
      return { fftSize: 1024, connect() {}, getFloatTimeDomainData: (o: Float32Array) => o.fill(0) }
    }
    createMediaStreamSource() { return { connect() {} } }
    createMediaStreamDestination() { return {} }
    async resume() {}
    async close() {}
  }
  class ClipRecorder {
    static isTypeSupported = () => true
    state = 'inactive'
    ondataavailable: ((e: { data: Blob }) => void) | null = null
    onstop: (() => void) | null = null
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob(['clip']) })
      this.onstop?.()
    }
  }
  class ClipAudio {
    async decodeAudioData() {
      return { duration: 0.2, getChannelData: () => new Float32Array(800).fill(loud()) }
    }
  }
  const track = {
    readyState: 'live', muted: false, stop() {}, addEventListener() {}, removeEventListener() {},
  }
  const stream = {
    getAudioTracks: () => [track], getTracks: () => [track], clone: () => stream,
  } as unknown as MediaStream
  set('window', { AudioContext: Context })
  set('document', { hidden: false })
  set('MediaRecorder', ClipRecorder)
  set('OfflineAudioContext', ClipAudio)
  set('RTCPeerConnection', undefined)
  return {
    stream,
    restore: () => {
      for (const [name, prior] of saved) {
        if (prior) Object.defineProperty(globalThis, name, prior)
        else Reflect.deleteProperty(globalThis, name)
      }
    },
  }
}

test('pausing resets the silence streak so resumed speech is not cut off', async () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  let [clip_loud, live, paused] = [0.5, true, false]
  const env = deaf_clip_env(() => clip_loud)
  const timers = heal_timers()
  const held = { stream: env.stream, session_back() {} }
  let current: ReturnType<typeof meter> | undefined
  const said: string[] = []
  const input = microphone_healing(held, {
    able: () => true,
    away: (heard) => void said.push(`away ${heard}`),
    back: () => void said.push('back'),
    live: () => live,
    paused: () => paused,
    ended: () => void said.push('ended'),
    healed: () => void said.push('healed'),
    open: async () => held,
    listen: (s, on, done, lvls) => (current = meter(s, on, done, lvls, timers, () => () => {})),
  }, timers)
  try {
    timers.advance(100)
    await wait(250)
    timers.advance(50)
    expect(current!.hearing().ever).toBe(true)

    clip_loud = 0
    for (let n = 0; n < 10 && current!.hearing().unheard_ms === 0; n++) {
      await wait(250)
      timers.advance(50)
    }
    timers.advance(2300)
    expect(current!.hearing().unheard_ms).toBe(2350)

    ;[live, paused] = [false, true]
    input.pause()
    expect(current!.hearing().unheard_ms).toBe(0)
    ;[clip_loud, live, paused] = [0.5, true, false]
    input.resume()
    timers.advance(200)
    expect(said).toEqual([])
  } finally {
    input.stop()
    env.restore()
  }
})

function stalled_meter_env() {
  type Slot = ReturnType<typeof Promise.withResolvers<AudioBuffer>>
  const samples = new Float32Array(800).fill(0.5)
  const loud = { duration: 0.2, getChannelData: () => samples } as unknown as AudioBuffer
  let [stall, active, most_active] = [true, 0, 0]
  const pending: Slot[] = []
  const env = deaf_meter_env(async () => new Map([['audio', { type: 'media-source' }]]))
  const prev_recorder = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder')
  const prev_offline = Object.getOwnPropertyDescriptor(globalThis, 'OfflineAudioContext')
  class ClipRecorder {
    static isTypeSupported = () => true
    state = 'inactive'
    ondataavailable?: (e: { data: Blob }) => void
    onstop?: () => void
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob(['clip']) })
      this.onstop?.()
    }
  }
  class ControllableDecoder {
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
  Object.defineProperty(globalThis, 'MediaRecorder', {
    value: ClipRecorder, configurable: true, writable: true,
  })
  Object.defineProperty(globalThis, 'OfflineAudioContext', {
    value: ControllableDecoder, configurable: true, writable: true,
  })
  return {
    ...env,
    loud,
    pending,
    most_active: () => most_active,
    unstall: () => { stall = false },
    restall: () => { stall = true },
    restore: () => {
      if (prev_recorder) Object.defineProperty(globalThis, 'MediaRecorder', prev_recorder)
      else Reflect.deleteProperty(globalThis, 'MediaRecorder')
      if (prev_offline) Object.defineProperty(globalThis, 'OfflineAudioContext', prev_offline)
      else Reflect.deleteProperty(globalThis, 'OfflineAudioContext')
      env.restore()
    },
  }
}

test('stalled decoders stay within five across consecutive and overlapping meters', async () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  const env = stalled_meter_env()
  const open: Array<ReturnType<typeof meter>> = []
  try {
    const first = meter(env.stream, () => true, () => {}, [], env.timers, () => () => {})
    open.push(first)
    await wait(1400)
    first.stop()
    const levels_second: number[] = []
    const second = meter(
      env.stream, () => true, () => {}, levels_second, env.timers, () => () => {},
    )
    open.push(second)
    await wait(1400)
    expect(env.pending.length).toBe(5)
    expect(env.most_active()).toBeLessThanOrEqual(5)

    env.unstall()
    env.pending.shift()!.resolve(env.loud)
    for (let i = 0; i < 40 && !second.hearing().ever; i += 1) await wait(25)
    expect(second.hearing().ever).toBe(true)
    expect(Math.max(0, ...levels_second)).toBeGreaterThan(0)
    second.stop()

    while (env.pending.length > 0) env.pending.pop()!.resolve(env.loud)
    await wait(30)
    env.restall()
    const a = meter(env.stream, () => true, () => {}, [], env.timers, () => () => {})
    const b = meter(env.stream, () => true, () => {}, [], env.timers, () => () => {})
    open.push(a, b)
    await wait(1100)
    expect(env.most_active()).toBeLessThanOrEqual(5)
    expect(env.pending.length).toBe(5)
    a.stop()
    b.stop()
  } finally {
    for (const current of open) current.stop()
    while (env.pending.length > 0) env.pending.pop()!.resolve(env.loud)
    await wait(30)
    env.restore()
  }
}, 15_000)

test('voice_report shares the five-decoder budget without hanging when full', async () => {
  const env = stalled_meter_env()
  const fetch_before = globalThis.fetch
  const nav_before = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const posted: Array<Record<string, unknown>> = []
  let stopped_copies = 0
  const copy_track = {
    readyState: 'live',
    muted: false,
    enabled: true,
    label: 'mic',
    getSettings: () => ({}),
    stop: () => { stopped_copies += 1 },
  }
  const stream = {
    getAudioTracks: () => [copy_track],
    getTracks: () => [copy_track],
    clone: () => ({ getAudioTracks: () => [copy_track], getTracks: () => [copy_track] }),
  } as unknown as MediaStream
  const context = { state: 'running', sampleRate: 48_000, currentTime: 0 } as AudioContext
  const win = globalThis.window as unknown as Record<string, unknown>
  win.setTimeout = (run: () => void) => (run(), 0)
  Object.defineProperty(globalThis, 'navigator', {
    value: { mediaDevices: { enumerateDevices: async () => [] }, userAgent: 'test' },
    configurable: true,
    writable: true,
  })
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    posted.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return new Response(null, { status: 200 })
  }) as typeof fetch
  try {
    const budget = decode_orphans()
    const slots = Array.from({ length: 5 }, () => budget.claim())
    await voice_report(stream, context, budget)
    expect(env.most_active()).toBe(0)
    expect(stopped_copies).toBe(1)
    expect(posted).toHaveLength(1)
    expect(posted[0]?.recorder_alone).toBeNull()
    for (const slot of slots) slot.finish()
  } finally {
    globalThis.fetch = fetch_before
    if (nav_before) Object.defineProperty(globalThis, 'navigator', nav_before)
    else Reflect.deleteProperty(globalThis, 'navigator')
    env.restore()
  }
})

test('a failed microphone replacement stops the recording clock', async () => {
  const time = new VirtualTime()
  const first = source()
  const next = source()
  let made = 0
  class FailingRecorder extends Recorder {
    constructor() {
      super()
      made += 1
      if (made === 2) throw new DOMException('no', 'NotSupportedError')
    }
  }
  const { restore } = page(
    [Promise.resolve(first.stream), Promise.resolve(next.stream)],
    FailingRecorder,
  )
  const scope = chat_scope('default', time)
  const advance = async (ms: number) => {
    const end = time.elapsed_ms() + ms
    while (time.run_next_elapsed(end)) await microtasks_drain()
    await microtasks_drain()
  }
  try {
    const recording = await scope.record(() => {})
    await microtasks_drain()
    await advance(2000)
    expect(recording!.seconds()).toBe(2)
    first.track.dispatchEvent(new Event('ended'))
    await advance(5000)
    expect(recording!.seconds()).toBe(2)
  } finally {
    scope.close()
    await microtasks_drain()
    restore()
  }
})

class EarlyRecorder extends Recorder {
  ondataavailable?: (event: { data: Blob }) => void
  static made: EarlyRecorder[] = []
  constructor() {
    super()
    EarlyRecorder.made.push(this)
  }
}

test('a canceled recording posts no early piece after cancellation', async () => {
  const src = source()
  const gate = Promise.withResolvers<void>()
  const calls: string[] = []
  let after_cancel = 0
  let canceled = false
  const before = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('voice/early')) {
      if (canceled) after_cancel += 1
      calls.push(url)
      if (calls.length === 1) await gate.promise
    }
    return new Response(null, { status: 200 })
  }) as typeof fetch
  const { restore } = page([Promise.resolve(src.stream)], EarlyRecorder)
  EarlyRecorder.made = []
  const time = new VirtualTime()
  const scope = chat_scope('default', time)
  try {
    const recording = await scope.record(() => {})
    expect(recording).not.toBeNull()
    const recorder = () => EarlyRecorder.made.at(-1)!
    recorder().ondataavailable?.({ data: new Blob(['chunk-one']) })
    for (let n = 0; n < 50 && calls.length === 0; n += 1) await microtasks_drain()
    recorder().ondataavailable?.({ data: new Blob(['chunk-two']) })
    recording!.cancel()
    canceled = true
    gate.resolve()
    await microtasks_drain()
    await microtasks_drain()
    expect(after_cancel).toBe(0)
  } finally {
    scope.close()
    globalThis.fetch = before
    gate.resolve()
    restore()
  }
})
