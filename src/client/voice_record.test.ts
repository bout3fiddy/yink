import { expect, test } from 'bun:test'
import type { Editor } from 'tldraw'
import { chat_scope } from './chat_scope'
import { TalkTake } from './talk_take'
import { piece_valid, take_phrases_max } from '../shared/take'
import { microtasks_drain, VirtualTime } from '../simulation/virtual_time'
import { late_text, meter, microphone_taken, opening_ms_max } from './voice_record'

// The page owns an audio session until every requested stream is released.
// An expired or abandoned promise can return while the next press is live.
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
    // Restore the page to the unasked state for the next test.
    grants.length = 0
    await microphone_taken(time).catch(() => undefined)
    restore()
  }
})

// A browser may deliver the final blob for a recorder after its successor
// has stopped. Both phrases must reach the host before the end of the take.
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

test('paused WebRTC audio levels are discarded and do not enter resumed meter bars', async () => {
  const saved = new Map<string, PropertyDescriptor | undefined>()
  const set = (name: string, value: unknown) => {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  let stats_level = 0.9
  let live = true
  class Call {
    localDescription: { type: string; sdp: string } | null = null
    addTrack() {
      return {
        getStats: async () =>
          new Map([['audio', { type: 'media-source', audioLevel: stats_level }]]),
      }
    }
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
  const levels: number[] = []
  const timers = {
    elapsed_ms: () => 0,
    after: () => () => {},
    every: (_ms: number, run: () => void) => {
      const h = setInterval(run, 50)
      return () => clearInterval(h)
    },
  }
  const heard = meter(stream, () => live, () => {}, levels, timers, () => () => {})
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
    for (const [name, prior] of saved) {
      if (prior) Object.defineProperty(globalThis, name, prior)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})
