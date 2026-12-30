import { expect, test } from 'bun:test'
import type { Editor } from 'tldraw'
import { microtasks_drain, VirtualTime } from '../simulation/virtual_time'
import { chat_scope } from './chat_scope'
import { TalkTake } from './talk_take'
import { microphone_taken } from './voice_record'
type Sent = { phrase?: number; length_ms?: number; audio?: string }
async function stopped(refuse_tail: boolean): Promise<{ ready: boolean; posts: Sent[] }> {
  class Recorder {
    static isTypeSupported = () => true
    state = 'inactive'
    onstop?: () => void
    start() { this.state = 'recording' }
    stop() { this.state = 'inactive'; this.onstop?.() }
  }
  const track = Object.assign(new EventTarget(), { readyState: 'live', stop: () => {} })
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const grants = [Promise.resolve(stream as unknown as MediaStream)]
  const denied = () => Promise.reject(new DOMException('', 'NotAllowedError'))
  const saved: [string, PropertyDescriptor | undefined][] = []
  const put = (values: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(values)) {
      saved.push([name, Object.getOwnPropertyDescriptor(globalThis, name)])
      Object.defineProperty(globalThis, name, { value, configurable: true })
    }
  }
  put({
    document: new EventTarget(),
    window: Object.assign(new EventTarget(), { isSecureContext: true }),
    MediaRecorder: Recorder,
    navigator: {
      audioSession: { type: 'auto' },
      mediaDevices: { getUserMedia: () => grants.shift() ?? denied() },
    },
  })
  const fetch_before = globalThis.fetch
  const posts: Sent[] = []
  globalThis.fetch = Object.assign(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (!init?.body) return new Response(null, { status: 404 })
    const body = JSON.parse(String(init.body)) as Sent
    posts.push(body)
    if (refuse_tail && posts.filter((body) => body.phrase !== undefined).length > 1) {
      return Response.json({ message: 'The board refused the take.' }, { status: 409 })
    }
    return new Response(null, { status: 200 })
  }, { preconnect: fetch_before.preconnect }) as typeof fetch
  const time = new VirtualTime()
  const scope = chat_scope('default', time)
  const editor = { getCurrentPageId: () => 'page:test', isIn: () => false } as unknown as Editor
  const take = new TalkTake('default', scope)
  const drain = async () => { for (let i = 0; i < 10; i += 1) await microtasks_drain() }
  try {
    take.start(editor, 'lasso')
    await drain()
    time.advance(2100)
    take.pause()
    await drain()
    take.resume()
    take.lasso({ ids: ['shape:one'], crossed: 0, points: [{ x: 0, y: 0 }] })
    take.stop()
    await drain()
    return { ready: await take.held.get()[0]!.board_ready, posts }
  } finally {
    take.dispose()
    scope.close()
    await microphone_taken(time).catch(() => undefined)
    globalThis.fetch = fetch_before
    for (const [name, was] of saved) {
      was ? Object.defineProperty(globalThis, name, was)
        : Reflect.deleteProperty(globalThis, name)
    }
  }
}
test('a stopped take is ready only once its closing piece is kept', async () => {
  const refused = await stopped(true)
  expect(refused.ready).toBe(false)
  const kept = await stopped(false)
  expect(kept.posts.some((body) => 'length_ms' in body)).toBe(true)
  expect(kept.ready).toBe(true)
})
test('a closed chat stops asking the board for its held take', async () => {
  class Recorder {
    onstop?: () => void; static isTypeSupported = () => true; state = 'inactive'
    start() { this.state = 'recording' }; stop() { this.state = 'inactive'; this.onstop?.() }
  }
  const track = Object.assign(new EventTarget(), { readyState: 'live', stop: () => {} })
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const grants = [Promise.resolve(stream as unknown as MediaStream)]
  const denied = () => Promise.reject(new DOMException('', 'NotAllowedError'))
  const saved: [string, PropertyDescriptor | undefined][] = []
  const put = (values: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(values)) {
      saved.push([name, Object.getOwnPropertyDescriptor(globalThis, name)])
      Object.defineProperty(globalThis, name, { value, configurable: true })
    }
  }
  const win = Object.assign(new EventTarget(), {
    isSecureContext: true, location: { protocol: 'https:', host: 'x' } })
  put({
    document: new EventTarget(),
    window: win,
    MediaRecorder: Recorder,
    navigator: {
      audioSession: { type: 'auto' },
      mediaDevices: { getUserMedia: () => grants.shift() ?? denied() },
    },
  })
  const time = new VirtualTime(); const before = globalThis.fetch
  let closed = false, after = 0
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://board.test')
    if (url.pathname !== '/api/whiteboard/take/view') return new Response(null, { status: 200 })
    if (closed) after += 1
    const view = {
      id: url.searchParams.get('take') ?? '', page: 'page:test', length_ms: 2100,
      stopped: true, hearing: false, rev: 1,
      phrases: [{ n: 1, start_ms: 0, end_ms: 2100, ids: [], drawn_ms: [], state: 'unheard' }],
    }
    return await new Promise<Response>((resolve, reject) => {
      const timer = time.timeout_set(() => resolve(Response.json(view)), 8000)
      const abort = () => { time.timeout_clear(timer); reject(new Error('aborted')) }
      init?.signal?.addEventListener('abort', abort, { once: true })
    })
  }, { preconnect: before.preconnect }) as typeof fetch
  const scope = chat_scope('default', time)
  const editor = { getCurrentPageId: () => 'page:test', isIn: () => false } as unknown as Editor
  const take = new TalkTake('default', scope)
  const drain = async (n = 10) => { for (let i = 0; i < n; i += 1) await microtasks_drain() }
  try {
    take.chat_here('Pip', null)
    take.start(editor, 'lasso')
    await drain()
    time.advance(2100)
    take.stop()
    await drain(20)
    expect(take.held.get().length).toBe(1)
    closed = true
    take.chat_here(null, null)
    for (let step = 0; step < 120; step += 1) { time.advance(500); await drain(4) }
    expect(after).toBe(0)
  } finally {
    take.dispose(); scope.close()
    await microphone_taken(time).catch(() => undefined)
    globalThis.fetch = before
    for (const [name, was] of saved) {
      was ? Object.defineProperty(globalThis, name, was)
        : Reflect.deleteProperty(globalThis, name)
    }
  }
})
test('a take hidden while opening the microphone never starts recording', async () => {
  class Recorder {
    static isTypeSupported = () => true
    state = 'inactive'
    onstop?: () => void
    start() { this.state = 'recording' }
    stop() { this.state = 'inactive'; this.onstop?.() }
  }
  const saved: [string, PropertyDescriptor | undefined][] = []
  const put = (values: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(values)) {
      saved.push([name, Object.getOwnPropertyDescriptor(globalThis, name)])
      Object.defineProperty(globalThis, name, { value, configurable: true })
    }
  }
  const editor = { getCurrentPageId: () => 'page:test', isIn: () => false } as unknown as Editor
  try {
    for (const away of ['hidden', 'pagehide'] as const) {
      let stops = 0
      const track = Object.assign(new EventTarget(), {
        readyState: 'live',
        muted: false,
        stop: () => { stops += 1 },
      })
      const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
      const grant = Promise.withResolvers<MediaStream>()
      const grants = [grant.promise]
      const denied = () => Promise.reject(new DOMException('', 'NotAllowedError'))
      const doc = Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' })
      const win = Object.assign(new EventTarget(), { isSecureContext: true })
      put({
        document: doc,
        window: win,
        MediaRecorder: Recorder,
        navigator: {
          audioSession: { type: 'auto' },
          mediaDevices: { getUserMedia: () => grants.shift() ?? denied() },
        },
      })
      const time = new VirtualTime()
      const scope = chat_scope('default', time)
      const take = new TalkTake('default', scope)
      try {
        take.start(editor, 'lasso')
        if (away === 'hidden') {
          Object.assign(doc, { hidden: true, visibilityState: 'hidden' })
          doc.dispatchEvent(new Event('visibilitychange'))
        } else {
          win.dispatchEvent(new Event('pagehide'))
        }
        grant.resolve(stream as unknown as MediaStream)
        await microtasks_drain()
        expect(take.phase.get()).toBe('idle')
        expect(stops).toBe(1)
      } finally {
        take.dispose()
        scope.close()
        await microphone_taken(time).catch(() => undefined)
      }
    }
  } finally {
    for (const [name, was] of saved.reverse()) {
      was ? Object.defineProperty(globalThis, name, was)
        : Reflect.deleteProperty(globalThis, name)
    }
  }
})

async function page_during_opening(change: boolean): Promise<{
  phase: string
  starts: number
  stops: number
}> {
  let starts = 0
  let stops = 0
  class Recorder {
    static isTypeSupported = () => true
    state = 'inactive'
    onstop?: () => void
    start() { starts += 1; this.state = 'recording' }
    stop() { this.state = 'inactive'; this.onstop?.() }
  }
  const track = Object.assign(new EventTarget(), {
    readyState: 'live', muted: false, stop: () => { stops += 1 },
  })
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const grant = Promise.withResolvers<MediaStream>()
  const grants = [grant.promise]
  const denied = () => Promise.reject(new DOMException('', 'NotAllowedError'))
  const saved: [string, PropertyDescriptor | undefined][] = []
  const put = (values: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(values)) {
      saved.push([name, Object.getOwnPropertyDescriptor(globalThis, name)])
      Object.defineProperty(globalThis, name, { value, configurable: true })
    }
  }
  let page = 'page:one'
  const editor = { getCurrentPageId: () => page, isIn: () => false } as unknown as Editor
  try {
    put({
      document: Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' }),
      window: Object.assign(new EventTarget(), { isSecureContext: true }),
      MediaRecorder: Recorder,
      navigator: {
        audioSession: { type: 'auto' },
        mediaDevices: { getUserMedia: () => grants.shift() ?? denied() },
      },
    })
    const time = new VirtualTime()
    const scope = chat_scope('default', time)
    const take = new TalkTake('default', scope)
    try {
      take.start(editor, 'lasso')
      if (change) page = 'page:two'
      grant.resolve(stream as unknown as MediaStream)
      await microtasks_drain()
      return { phase: take.phase.get(), starts, stops }
    } finally {
      take.dispose()
      scope.close()
      await microphone_taken(time).catch(() => undefined)
    }
  } finally {
    for (const [name, was] of saved.reverse()) {
      was ? Object.defineProperty(globalThis, name, was)
        : Reflect.deleteProperty(globalThis, name)
    }
  }
}

test('a take whose page changes while opening the microphone never records', async () => {
  const moved = await page_during_opening(true)
  expect(moved.phase).toBe('idle')
  expect(moved.starts).toBe(0)
  expect(moved.stops).toBe(1)
  const stayed = await page_during_opening(false)
  expect(stayed.phase).toBe('running')
  expect(stayed.starts).toBe(1)
  expect(stayed.stops).toBe(0)
})

async function recorder_error_trial(): Promise<{ audio?: string; closed?: boolean }[]> {
  const time = new VirtualTime()
  const encode = (word: string) => new TextEncoder().encode(word)
  const first = encode('first'), second = encode('second'), last = encode('last')
  class Recorder {
    static isTypeSupported = () => true
    state = 'inactive'
    ondataavailable?: (event: { data: Blob }) => void
    onstop?: () => void; onerror?: () => void
    private give(bytes: Uint8Array) {
      this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)]) })
    }
    start(): void {
      this.state = 'recording'
      time.timeout_set(() => this.give(first), 1000)
      time.timeout_set(() => this.give(second), 2000)
      time.timeout_set(() => {
        if (this.state !== 'recording') return; this.state = 'inactive'
        time.timeout_set(() => { this.onerror?.(); this.give(last); this.onstop?.() }, 20)
      }, 2200)
    }
    stop(): void {
      this.state = 'inactive'; time.timeout_set(() => { this.give(last); this.onstop?.() }, 20)
    }
  }
  const track = Object.assign(new EventTarget(), { readyState: 'live', stop: () => {} })
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const grants = [Promise.resolve(stream as unknown as MediaStream)]
  const denied = () => Promise.reject(new DOMException('', 'NotAllowedError'))
  const saved: [string, PropertyDescriptor | undefined][] = []
  const put = (values: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(values)) {
      saved.push([name, Object.getOwnPropertyDescriptor(globalThis, name)])
      Object.defineProperty(globalThis, name, { value, configurable: true })
    }
  }
  const before = globalThis.fetch; const posts: { audio?: string; closed?: boolean }[] = []
  globalThis.fetch = Object.assign(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (!init?.body) return new Response(null, { status: 404 })
    posts.push(JSON.parse(String(init.body)) as { audio?: string; closed?: boolean })
    return new Response(null, { status: 200 })
  }, { preconnect: before.preconnect }) as typeof fetch
  put({
    document: Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' }),
    window: Object.assign(new EventTarget(), { isSecureContext: true }),
    MediaRecorder: Recorder, navigator: {
      audioSession: { type: 'auto' },
      mediaDevices: { getUserMedia: () => grants.shift() ?? denied() },
    },
  })
  const scope = chat_scope('default', time)
  const editor = { getCurrentPageId: () => 'page:test', isIn: () => false } as unknown as Editor
  const take = new TalkTake('default', scope)
  try {
    take.start(editor, 'lasso')
    await microtasks_drain()
    const end = time.elapsed_ms() + 2600
    while (time.run_next_elapsed(end)) await microtasks_drain()
    await microtasks_drain()
    return posts
  } finally {
    take.dispose(); scope.close()
    await microphone_taken(time).catch(() => undefined)
    globalThis.fetch = before
    for (const [name, was] of saved.reverse()) {
      was ? Object.defineProperty(globalThis, name, was)
        : Reflect.deleteProperty(globalThis, name)
    }
  }
}

test('a recorder error keeps the final sound before closing the phrase', async () => {
  const posts = await recorder_error_trial()
  const last = Buffer.from('last').toString('base64')
  const at = posts.findIndex((body) => body.audio === last)
  expect(at).toBeGreaterThanOrEqual(0)
  expect(posts.findIndex((body) => body.closed === true)).toBeGreaterThan(at)
})

test('a discard the board never receives keeps the take and tells the person', async () => {
  const time = new VirtualTime()
  const scope = chat_scope('default', time)
  const before = globalThis.fetch
  const window_before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', {
    value: { isSecureContext: false }, configurable: true,
  })
  let offline = true
  let posts = 0
  globalThis.fetch = Object.assign(async () => {
    posts += 1
    if (offline) throw new Error('offline')
    return new Response(null, { status: 200 })
  }, { preconnect: before.preconnect }) as typeof fetch
  const take = new TalkTake('default', scope)
  const held = {
    id: 'take-one',
    length_ms: 1000,
    mode: 'sketch' as const,
    board_ready: Promise.resolve(true),
    said: [],
  }
  try {
    take.held.set([held])
    take.discard(held.id)
    for (let step = 0; step < 10; step += 1) {
      await microtasks_drain()
      time.advance(1000)
    }
    expect(posts).toBe(4)
    expect(take.held.get().map((item) => item.id)).toEqual([held.id])
    expect(take.trouble.get()).not.toBe('')
    offline = false
    take.discard(held.id)
    for (let step = 0; step < 5; step += 1) {
      await microtasks_drain()
      time.advance(1000)
    }
    expect(take.held.get()).toEqual([])
  } finally {
    take.dispose()
    scope.close()
    globalThis.fetch = before
    if (window_before) Object.defineProperty(globalThis, 'window', window_before)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
