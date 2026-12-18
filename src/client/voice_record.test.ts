import { expect, test } from 'bun:test'
import type { Editor } from 'tldraw'
import { chat_scope } from './chat_scope'
import { TalkTake } from './talk_take'
import { microtasks_drain, VirtualTime } from '../simulation/virtual_time'
import { late_text, microphone_taken, opening_ms_max } from './voice_record'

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

  stop() {
    this.state = 'inactive'
    this.onstop?.()
  }
}

function page(time: VirtualTime, requests: Promise<MediaStream>[], recorder = Recorder) {
  const audioSession = { type: 'auto' }
  const mediaDevices = {
    getUserMedia: () => requests.shift() ?? Promise.reject(new DOMException('', 'NotAllowedError')),
  }
  const globals = {
    document: new EventTarget(),
    window: Object.assign(new EventTarget(), {
      isSecureContext: true,
      setTimeout: time.timeout_set.bind(time),
      clearTimeout: time.timeout_clear.bind(time),
      // These cases advance through gestures and device events, without a clock tick.
      setInterval: () => 1,
      clearInterval: () => {},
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
  const { audioSession, restore } = page(time, grants)
  const scope = chat_scope('default', time)
  try {
    scope.primed.onPointerDown()
    expect(grants.length).toBe(4)
    const recording = await scope.record(() => {})
    recording!.cancel()
    recording!.cancel()
    expect(first.stops()).toBe(1)
    expect(audioSession.type).toBe('auto')

    const opening = microphone_taken()
    time.run_next(time.now_ms() + opening_ms_max)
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
    await microphone_taken().catch(() => undefined)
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
    const { restore } = page(time, [Promise.resolve(source().stream)], Delayed)
    const editor = {
      getCurrentPageId: () => 'page:test',
      isIn: () => false,
    } as unknown as Editor
    const take = new TalkTake('default')
    const clock = Object.getOwnPropertyDescriptor(performance, 'now')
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
      const now = () => time.now_ms()
      const advance = (ms: number) => {
        const end = now() + ms
        while (time.run_next(end)) {}
      }
      Object.defineProperty(performance, 'now', { value: now, configurable: true })
      take.start(editor, 'lasso')
      await microtasks_drain()
      advance(3000)
      take.pause()
      take.resume()
      advance(3000)
      take.stop()
      expect(take.held.get()[0]?.said.length).toBe(2)
      take.sent(take.held.get().map((one) => one.id))
      for (const index of order) waiting[index!]!()
      await microtasks_drain()
      expect(posted).toEqual([1, 2, 'end'])
      expect(audio).toEqual([[1, 'voice-0'], [2, 'voice-1']])
    } finally {
      take.dispose()
      await microphone_taken().catch(() => undefined)
      if (clock) Object.defineProperty(performance, 'now', clock)
      else Reflect.deleteProperty(performance, 'now')
      globalThis.fetch = fetch
      restore()
    }
  })
}
