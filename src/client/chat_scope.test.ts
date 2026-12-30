import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { Editor } from 'tldraw'
import type { Time } from '../shared/time'
import { microtasks_drain, VirtualTime } from '../simulation/virtual_time'
import type { Heard } from './auto_ear'
import type { AutoSend } from './auto_send'
import { TalkTake } from './talk_take'
import {
  microphone_taken, voice_record, type prime_events, type Recording, type VoiceSpent,
} from './voice_record'

type Stop = () => void
type Listening = AutoSend & {
  readonly ear: {
    tap(stream: MediaStream, live: () => boolean, levels: readonly number[]): Stop
    heard(): Heard | null
    forget(): void
  }
}
type ChatScope = {
  readonly signal: AbortSignal
  readonly primed: typeof prime_events
  after(ms: number, run: () => void): Stop
  every(ms: number, run: () => void): Stop
  record(full: () => void, spent?: VoiceSpent): Promise<Recording | null>
  auto_send(board: AutoSend['board']): Listening
  pause(): void
  resume(): void
  close(): void
}

async function open(clock: Time = time): Promise<ChatScope> {
  const path = './chat_scope'
  const api: { chat_scope(session: string, time: Time): ChatScope } = await import(path)
  const scope = api.chat_scope('default', clock)
  scopes.push(scope)
  return scope
}

function microphone() {
  let stops = 0
  const stop = () => { stops++ }
  const track = Object.assign(new EventTarget(), { readyState: 'live', muted: false, stop })
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const end = () => track.dispatchEvent(new Event('ended'))
  return { stream: stream as unknown as MediaStream, stops: () => stops, end }
}

class Recorder {
  static isTypeSupported = () => true
  state = 'inactive'
  ondataavailable?: (event: { data: Blob }) => void
  onstop?: () => void
  start() {
    recorders.push(this)
    this.state = 'recording'
  }
  pause() { this.state = 'paused' }
  resume() { this.state = 'recording' }
  stop() {
    this.state = 'inactive'
    this.onstop?.()
  }
}

const scopes: ChatScope[] = []
const recorders: Recorder[] = []
const grants: Promise<MediaStream>[] = []
const saved = new Map<string, PropertyDescriptor | undefined>()
let time: VirtualTime
let requests: number
let posts: string[]

function provide(values: Record<string, unknown>) {
  for (const [name, value] of Object.entries(values)) {
    if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true })
  }
}

beforeEach(() => {
  time = new VirtualTime()
  requests = 0
  posts = []
  const mediaDevices = {
    getUserMedia() {
      requests++
      return grants.shift() ?? Promise.reject(new DOMException('', 'NotAllowedError'))
    },
  }
  provide({
    document: Object.assign(new EventTarget(), { hidden: false }),
    navigator: { mediaDevices, audioSession: { type: 'auto' } },
    window: Object.assign(new EventTarget(), {
      isSecureContext: true,
    }),
    MediaRecorder: Recorder,
    fetch: async (url: string) => {
      posts.push(url)
      return Response.json({ ready: false })
    },
  })
})

afterEach(async () => {
  for (const scope of scopes.splice(0)) scope.close()
  grants.length = 0
  recorders.length = 0
  if (requests) await microphone_taken(time).catch(() => undefined)
  for (const [name, was] of saved) {
    if (was) Object.defineProperty(globalThis, name, was)
    else Reflect.deleteProperty(globalThis, name)
  }
  saved.clear()
})

async function advance(ms: number) {
  const end = time.elapsed_ms() + ms
  while (time.run_next_elapsed(end)) await microtasks_drain()
  await microtasks_drain()
}

function idle() {
  expect(time.run_next_elapsed(time.elapsed_ms() + 60_000)).toBe(false)
}

for (const away of ['pause', 'hide']) {
  test('a replacement waits for the person after ' + away, async () => {
    const first = microphone()
    const next = microphone()
    grants.push(Promise.resolve(first.stream), Promise.resolve(next.stream))
    const recording = await voice_record('default', () => {}, undefined, time)
    try {
      first.end()
      expect(first.stops()).toBe(1)
      if (away === 'pause') recording.pause()
      else Object.assign(document, { hidden: true })
      await advance(750)
      expect(requests).toBe(1)
      if (away === 'pause') recording.resume()
      else Object.assign(document, { hidden: false })
      await advance(250)
      expect(requests).toBe(2)
      expect(recorders.at(-1)?.state).toBe('recording')
    } finally {
      recording.cancel()
    }
    expect(next.stops()).toBe(1)
    idle()
  })
}

test('the recorder cancels its pending rest when it ends', async () => {
  const first = microphone()
  grants.push(Promise.resolve(first.stream))
  const recording = await voice_record('default', () => {}, undefined, time)
  first.end()
  expect(recording.waking()).toBe(true)
  recording.cancel()
  expect(first.stops()).toBe(1)
  idle()
})

test('pausing a canvas take retires the device wait and the clock together', async () => {
  const first = microphone()
  grants.push(Promise.resolve(first.stream))
  const take = new TalkTake('default', await open())
  try {
    take.start({ getCurrentPageId: () => 'page:test' } as unknown as Editor, 'lasso')
    await microtasks_drain()
    expect(take.phase.get()).toBe('running')
    first.end()
    take.pause()
    expect(take.phase.get()).toBe('paused')
    expect(first.stops()).toBe(1)
    idle()
  } finally {
    take.dispose()
  }
})

for (const away of ['pause', 'hide', 'close']) {
  test('a replacement granted after ' + away + ' is released without recording', async () => {
    const first = microphone()
    const next = microphone()
    const late = Promise.withResolvers<MediaStream>()
    grants.push(Promise.resolve(first.stream), late.promise)
    const recording = await voice_record('default', () => {}, undefined, time)
    try {
      first.end()
      await advance(250)
      expect(requests).toBe(2)
      if (away === 'pause') recording.pause()
      if (away === 'hide') Object.assign(document, { hidden: true })
      if (away === 'close') recording.cancel()
      late.resolve(next.stream)
      await microtasks_drain()
      expect(next.stops()).toBe(1)
      expect(recorders).toHaveLength(1)
    } finally {
      recording.cancel()
    }
    expect(next.stops()).toBe(1)
  })
}

test('a pause ends one lifetime, a close ends the chat', async () => {
  const board = await open()
  const queued: Stop[] = []
  const sheet = await open({
    now_ms: () => time.now_ms(),
    elapsed_ms: () => time.elapsed_ms(),
    order_next: () => time.order_next(),
    timeout_set(run, ms) {
      queued.push(run)
      return time.timeout_set(run, ms)
    },
    timeout_clear: (handle) => time.timeout_clear(handle),
  })
  const first = sheet.signal
  const calls: string[] = []
  const tick = () => { calls.push('sheet') }
  const cancel = sheet.after(5, tick)
  cancel()
  cancel()
  sheet.after(30, tick)
  sheet.every(10, tick)
  board.after(20, () => calls.push('board'))
  await advance(10)
  expect(calls).toEqual(['sheet'])
  sheet.pause()
  sheet.pause()
  expect(first.aborted).toBe(true)
  expect(board.signal.aborted).toBe(false)
  sheet.after(1, tick)
  expect(await sheet.record(tick)).toBeNull()
  sheet.resume()
  expect(sheet.signal).not.toBe(first)
  expect(sheet.signal.aborted).toBe(false)
  expect(queued.length).toBeGreaterThan(0)
  for (const run of queued.splice(0)) run()
  sheet.after(25, tick)
  await advance(25)
  expect(calls).toEqual(['sheet', 'board', 'sheet'])
  sheet.every(5, tick)
  sheet.close()
  sheet.close()
  sheet.resume()
  expect(sheet.signal.aborted).toBe(true)
  sheet.after(1, tick)
  expect(await sheet.record(tick)).toBeNull()
  expect(requests).toBe(0)
  idle()
})

test('a microphone primed by a press belongs only to that chat', async () => {
  const board = await open()
  const sheet = await open()
  const first = microphone()
  const warm = microphone()
  const own = microphone()
  grants.push(...[first, warm, own].map(({ stream }) => Promise.resolve(stream)))
  const before = await board.record(() => {})
  before!.cancel()
  expect(first.stops()).toBe(1)
  board.primed.onPointerDown({ pointerType: 'touch' })
  await microtasks_drain()
  expect(requests).toBe(1)
  board.primed.onPointerDown({ pointerType: 'mouse' })
  board.primed.onPointerUp()
  await microtasks_drain()
  expect(requests).toBe(2)
  const recording = await sheet.record(() => {})
  expect(requests).toBe(3)
  board.close()
  await microtasks_drain()
  expect(warm.stops()).toBe(1)
  expect(own.stops()).toBe(0)
  recording!.cancel()
  expect(own.stops()).toBe(1)
  idle()
})

test('a first grant after pause belongs to neither the resume nor another chat', async () => {
  const scope = await open()
  const late = Promise.withResolvers<MediaStream>()
  const old = microphone()
  const fresh = microphone()
  grants.push(late.promise, Promise.resolve(fresh.stream))
  const pending = scope.record(() => {})
  expect(requests).toBe(1)
  scope.pause()
  idle()
  scope.resume()
  const recording = await scope.record(() => {})
  expect(recording).not.toBeNull()
  late.resolve(old.stream)
  expect(await pending).toBeNull()
  await microtasks_drain()
  expect(old.stops()).toBe(1)
  expect(recorders).toHaveLength(1)
  expect(fresh.stops()).toBe(0)
  scope.close()
  expect(fresh.stops()).toBe(1)
  expect(recorders[0]!.state).toBe('inactive')
  expect(posts).toEqual([])
  idle()
})

for (const leave of ['pause', 'close'] as const) {
  test(leave + ' releases the recorder, ear, timers and a replacement in flight', async () => {
    const scope = await open()
    const auto = scope.auto_send(null)
    const first = microphone()
    const next = microphone()
    const late = Promise.withResolvers<MediaStream>()
    grants.push(Promise.resolve(first.stream), late.promise)
    const recording = await scope.record(() => {})
    expect(recording).not.toBeNull()
    first.end()
    await advance(249)
    expect(requests).toBe(1)
    await advance(1)
    expect(requests).toBe(2)
    scope[leave]()
    idle()
    late.resolve(next.stream)
    await microtasks_drain()
    expect(first.stops()).toBe(1)
    expect(next.stops()).toBe(1)
    expect(recorders).toHaveLength(1)
    expect(auto.ear.heard()).toBeNull()
    idle()
  })
}

test('ending a chat keeps the final slice of a recording already being saved', async () => {
  const scope = await open()
  const mic = microphone()
  grants.push(Promise.resolve(mic.stream))
  const recording = await scope.record(() => {})
  const recorder = recorders[0]!
  const stopped = recorder.onstop!
  recorder.onstop = undefined
  const draft = recording!.finish()
  scope.close()
  expect(mic.stops()).toBe(1)
  const audio = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0])
  recorder.ondataavailable!({ data: new Blob([audio]) })
  stopped()
  expect(await draft).toMatchObject({
    session: 'default', type: 'audio/webm', audio: btoa(String.fromCharCode(...audio)),
  })
  await microtasks_drain()
  idle()
})

const loud = () => Array<number>(20).fill(0.6)
const rested = () => [...loud(), ...Array<number>(50).fill(0.01)]
const live = () => true

test('two chats on one board judge only their own microphone', async () => {
  const board = await open()
  const sheet = await open()
  const sends: string[] = []
  const listen = (scope: ChatScope, name: string) => {
    const auto = scope.auto_send(null)
    auto.chat = {
      free: true, agents: [], lane: null, voice: null, aside: async () => ({ kind: 'sent' }),
    }
    auto.microphone = {
      send: () => { sends.push(name) },
      close: () => {},
      restart: () => {},
      keep: async () => false,
    }
    return auto.ear
  }
  const under = listen(board, 'board')
  const levels = loud()
  under.tap(microphone().stream, live, levels)
  const over = listen(sheet, 'sheet')
  over.tap(microphone().stream, live, rested())
  await advance(100)
  expect(sends).toEqual(['sheet'])
  expect(over.heard()).toBeNull()
  expect(under.heard()?.speaking).toBe(true)
  sheet.close()
  levels.push(...Array<number>(50).fill(0.01))
  await advance(100)
  expect(sends).toEqual(['sheet', 'board'])
  expect(under.heard()).toBeNull()
  board.close()
  idle()
})

for (const restart of ['board', 'sheet']) {
  test('a fresh recording and a healed device belong to the ' + restart, async () => {
    const board = await open()
    const under = board.auto_send(null).ear
    const first = under.tap(microphone().stream, live, loud())
    const sheet = await open()
    const over = sheet.auto_send(null).ear
    const second = over.tap(microphone().stream, live, loud())
    const [mine, other] = restart === 'board' ? [under, over] : [over, under]
    const end = restart === 'board' ? first : second
    end()
    const levels = rested()
    const release = mine.tap(microphone().stream, live, levels)
    expect(mine.heard()?.speaking).toBe(false)
    expect(other.heard()?.speaking).toBe(true)
    mine.forget()
    release()
    mine.tap(microphone().stream, live, levels)
    expect(mine.heard()).toBeNull()
    levels.push(...loud())
    if (restart === 'board') sheet.close()
    else board.close()
    expect(other.heard()).toBeNull()
    expect(mine.heard()?.speaking).toBe(true)
    mine.forget()
    levels.push(...loud())
    expect(mine.heard()?.speaking).toBe(true)
  })
}

class Context {
  state = 'suspended'
  resumes = 0
  destination = {}
  audioWorklet = { addModule: async () => {} }
  async resume() {
    this.resumes++
    this.state = 'running'
  }
  async close() { this.state = 'closed' }
  createGain = () => ({ gain: { value: 1 }, connect() {} })
  createMediaStreamSource = () => ({ connect: (node: unknown) => node })
  createMediaStreamDestination = () => ({})
  createAnalyser = () => ({
    connect() {},
    getFloatTimeDomainData: (wave: Float32Array) => wave.fill(0.36),
  })
}

test('the recorder feeds this ear until pause and leaves no running work', async () => {
  Object.assign(window, { AudioContext: Context })
  const scope = await open()
  const auto = scope.auto_send(null)
  const first = microphone()
  grants.push(Promise.resolve(first.stream))
  const recording = await scope.record(() => {})
  await advance(1000)
  expect(recording!.levels).toHaveLength(20)
  expect(auto.ear.heard()?.speaking).toBe(true)
  scope.pause()
  expect(first.stops()).toBe(1)
  expect(recorders[0]!.state).toBe('inactive')
  expect(auto.ear.heard()).toBeNull()
  idle()
})

test('worklets, wake callbacks and delayed answers stay with their chat', async () => {
  const nodes: Worklet[] = []
  class Worklet {
    port = { onmessage: null as null | ((event: { data: Float32Array }) => void) }
    constructor(readonly context: Context) { nodes.push(this) }
    connect(node: unknown) { return node }
    sound(value: number) { this.port.onmessage?.({ data: Float32Array.of(value) }) }
  }
  const pending = Promise.withResolvers<Response>()
  const samples: { page: string; value: number }[] = []
  const answer = (words: string) =>
    Response.json({ ready: true, speaking: true, quiet: 0, words, done: null })
  provide({
    AudioContext: Context,
    AudioWorkletNode: Worklet,
    fetch: async (_url: string, init: RequestInit) => {
      const { sound, page } = JSON.parse(String(init.body))
      if (!sound) return Response.json({ ready: false })
      const bytes = Uint8Array.from(atob(sound), (c) => c.charCodeAt(0))
      expect(bytes).toHaveLength(2)
      const value = new Int16Array(bytes.buffer)[0]!
      samples.push({ page, value })
      return value > 0 ? answer('board') : pending.promise
    },
  })
  const board = await open()
  const under = board.auto_send(null).ear
  under.tap(microphone().stream, live, [])
  await microtasks_drain()
  const sheet = await open()
  const over = sheet.auto_send(null).ear
  over.tap(microphone().stream, live, [])
  await microtasks_drain()
  const [a, b] = [nodes[0]!, nodes[1]!]
  a.sound(1)
  b.sound(-1)
  await advance(100)
  expect(samples.map(({ value }) => value).sort((a, b) => a - b)).toEqual([-32767, 32767])
  expect(new Set(samples.map(({ page }) => page)).size).toBe(2)
  expect(under.heard()?.words).toBe('board')
  sheet.close()
  const reopened = await open()
  const fresh = reopened.auto_send(null).ear
  fresh.tap(microphone().stream, live, [])
  const before = a.context.resumes
  a.context.state = 'suspended'
  b.sound(-1)
  pending.resolve(answer('sheet'))
  await microtasks_drain()
  await advance(100)
  expect(samples).toHaveLength(2)
  expect(a.context.resumes).toBe(before + 1)
  expect(b.context.state).toBe('closed')
  expect(over.heard()).toBeNull()
  expect(fresh.heard()).toBeNull()
  expect(under.heard()?.words).toBe('board')
  reopened.close()
  board.close()
  expect(a.context.state).toBe('closed')
  idle()
})

test('wall clock jumps do not shift recording durations or healing deadlines', async () => {
  const scope = await open()
  const first = microphone()
  const next = microphone()
  const third = microphone()
  grants.push(...[first, next, third].map(({ stream }) => Promise.resolve(stream)))
  const recording = await scope.record(() => {})
  expect(recording).not.toBeNull()
  try {
    await advance(500)
    expect(recording!.seconds()).toBe(0.5)
    time.wall_step(-60_000)
    await advance(500)
    expect(recording!.seconds()).toBe(1)
    time.wall_step(600_000)
    await advance(500)
    expect(recording!.seconds()).toBe(1.5)
    first.end()
    await advance(100)
    recording!.pause()
    time.wall_step(-60_000)
    recording!.resume()
    await advance(149)
    expect(requests).toBe(1)
    await advance(1)
    expect(requests).toBe(2)
  } finally {
    recording!.cancel()
  }
  const take = new TalkTake('default', scope)
  try {
    take.start(
      { getCurrentPageId: () => 'page:test', isIn: () => false } as unknown as Editor,
      'lasso',
    )
    await microtasks_drain()
    await advance(500)
    time.wall_step(-60_000)
    await advance(500)
    expect(take.clock.get().seconds).toBe(1)
  } finally {
    take.dispose()
  }
  scope.close()
  idle()
})

test('a right or non-primary press on the voice button opens no microphone', async () => {
  const scope = await open()
  const first = microphone()
  const warm = microphone()
  grants.push(Promise.resolve(first.stream))
  const recording = await scope.record(() => {})
  recording!.cancel()
  expect(first.stops()).toBe(1)
  requests = 0
  scope.primed.onPointerDown({ pointerType: 'mouse', button: 2, isPrimary: true })
  scope.primed.onPointerDown({ pointerType: 'mouse', button: 1, isPrimary: true })
  scope.primed.onPointerDown({ pointerType: 'mouse', button: 0, isPrimary: false })
  await microtasks_drain()
  expect(requests).toBe(0)
  grants.push(Promise.resolve(warm.stream))
  scope.primed.onPointerDown({ pointerType: 'mouse', button: 0, isPrimary: true })
  await microtasks_drain()
  expect(requests).toBe(1)
  scope.primed.onPointerUp()
  scope.close()
  await microtasks_drain()
  expect(warm.stops()).toBe(1)
  idle()
})
