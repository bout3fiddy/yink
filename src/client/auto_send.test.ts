import { expect, test } from 'bun:test'
import { createShapeId } from 'tldraw'
import { takes_text } from '../shared/take'
import { microtasks_drain } from '../simulation/virtual_time'
import { heard_levels, type Heard } from './auto_ear'
import { AutoSend, hand, hand_rest, rest, voice_rest } from './auto_send'
import { queue_words, queue_words_set } from './voice_queue'

test('the surer the turn is finished, the sooner it goes', () => {
  expect(voice_rest({ done: 1 })).toBe(rest.least)
  expect(voice_rest({ done: 0.75 })).toBeCloseTo(1.6)
  expect(voice_rest({ done: 0 })).toBe(rest.most)
  expect(voice_rest({ done: null })).toBe(rest.most)
})

test('the hand is given twice its own rest, within bounds', () => {
  expect(hand_rest([], true)).toBe(hand.least)
  expect(hand_rest([0.3, 0.2], false)).toBe(hand.paper_least)
  expect(hand_rest([0.3, 1.6], false)).toBe(3.2)
  expect(hand_rest([9], true)).toBe(hand.most)
})

test('with the models away, the loudness alone says when a voice rests', () => {
  const [quiet, loud] = [Array<number>(30).fill(0.01), Array<number>(20).fill(0.6)]
  expect(heard_levels(quiet)).toBeNull()
  expect(heard_levels([...quiet, ...loud])).toMatchObject({ speaking: true })
  const rested = heard_levels([...loud, ...quiet])
  expect(rested).toMatchObject({ speaking: false, done: null })
  expect(rested!.quiet).toBeGreaterThan(0.9)
})

test('a stroke drawn while an automatic message is in flight is sent next', async () => {
  const first = createShapeId('first')
  const second = createShapeId('second')
  const shapes = new Map<string, object>()
  type Change = {
    added: Record<string, object>
    updated: Record<string, [object, object]>
    removed: Record<string, object>
  }
  let listen: ((event: { changes: Change }) => void) | undefined
  const editor = {
    store: { listen: (run: typeof listen) => { listen = run; return () => {} } },
    getShape: (id: string) => shapes.get(id),
    isShapeHidden: () => false,
    getShapeGeometry: () => ({ vertices: [] }),
    getShapePageTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    getShapePageBounds: () => undefined,
    inputs: { getIsDragging: () => false },
    isIn: () => false,
  }
  const take = { phase: { get: () => 'idle' }, sends_itself: false }
  let now = 0
  let judge: (() => void) | undefined
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => null, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const answer = Promise.withResolvers<void>()
  const sent: string[][] = []
  auto.chat = {
    free: true, agents: [], lane: null, voice: null,
    aside: async (_text, selection) => {
      sent.push([...(selection?.ids ?? [])])
      if (sent.length === 1) await answer.promise
      return { kind: 'sent' }
    },
  }
  const draw = (id: string) => {
    const shape = { id, typeName: 'shape', type: 'draw', props: {} }
    shapes.set(id, shape)
    listen!({ changes: { added: { [id]: shape }, updated: {}, removed: {} } })
  }

  try {
    draw(first)
    now = 5000
    judge!()
    await microtasks_drain()
    expect(sent).toEqual([[first]])
    draw(second)
    answer.resolve()
    await microtasks_drain()

    now += hand.paper_least * 1000
    judge!()
    await microtasks_drain()
    expect(sent).toEqual([[first], [second]])
  } finally {
    auto.dispose()
  }
})

const went_aside = async () => ({ kind: 'sent' }) as const

test('a take stopped by hand goes by itself, once', async () => {
  const id = crypto.randomUUID()
  let phase = 'running'
  const held: { id: string }[] = []
  const sent: string[][] = []
  const take = {
    phase: { get: () => phase }, held: { get: () => held }, sends_itself: false,
    sent: (ids: readonly string[]) => { sent.push([...ids]); held.length = 0 },
  }
  let judge: (() => void) | undefined
  const editor = { store: { listen: () => () => {} } }
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => null, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => 0,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const asides: string[] = []
  auto.chat = {
    free: true, agents: [], lane: null, voice: null,
    aside: async (text) => { asides.push(text); return { kind: 'sent' } },
  }
  try {
    judge!()
    phase = 'idle'
    held.push({ id })
    judge!()
    await microtasks_drain()
    judge!()
    await microtasks_drain()
    expect(asides).toEqual([takes_text([id])])
    expect(sent).toEqual([[id]])
  } finally {
    auto.dispose()
  }
})

test('a message said goes by itself once, and nothing begins the recording again', async () => {
  let now = 0
  let judge: (() => void) | undefined
  let heard: Heard | null = { quiet: 1.2, speaking: false, done: 0.99, words: 'said' }
  const went: string[] = []
  const auto = new AutoSend('default', null, {
    ear: { tap: () => () => {}, heard: () => heard, forget: () => { heard = null } },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  auto.microphone = {
    send: () => { went.push('sent'); auto.microphone = null },
    restart: () => went.push('restarted'), close: () => went.push('closed'),
    keep: async () => false,
  }
  auto.chat = { free: true, agents: [], lane: null, voice: null, aside: went_aside }
  const tick = async (at: number) => { now = at; judge!(); await microtasks_drain() }
  try {
    await tick(1000)
    expect(went).toEqual([])
    heard = { quiet: rest.least, speaking: false, done: 0.99, words: 'said' }
    await tick(1100)
    expect(went).toEqual(['sent'])
    for (const at of [1200, 3200, 20_000]) await tick(at)
    expect(went).toEqual(['sent'])
  } finally {
    auto.dispose()
  }
})

function stopping() {
  let phase = 'running'
  const held: { id: string }[] = []
  const take = {
    phase: { get: () => phase }, held: { get: () => held }, sends_itself: false,
    sent: (ids: readonly string[]) => {
      for (const id of ids) held.splice(held.findIndex((one) => one.id === id), 1)
    },
  }
  let judge: (() => void) | undefined
  const editor = { store: { listen: () => () => {} } }
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => null, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => 0,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const asides: string[] = []
  const chat = {
    free: false, agents: [] as string[], lane: null, voice: null,
    aside: async (text: string) => { asides.push(text); return { kind: 'sent' as const } },
  }
  auto.chat = chat
  const tick = async () => { judge!(); await microtasks_drain() }
  const begin = () => { phase = 'running'; return tick() }
  const end = async (next = 'idle') => {
    const id = crypto.randomUUID()
    phase = next
    held.push({ id })
    await tick()
    return id
  }
  return { auto, asides, chat, tick, begin, end }
}

test('takes stopped by hand while the chat is busy each go by themselves, in turn', async () => {
  const { auto, asides, chat, tick, begin, end } = stopping()
  try {
    await begin()
    const first = await end()
    await begin()
    const second = await end()
    chat.free = true
    await tick()
    await tick()
    expect(asides).toEqual([takes_text([first]), takes_text([second])])
  } finally {
    auto.dispose()
  }
})

test('a take stopped as the next begins goes by itself', async () => {
  const { auto, asides, chat, tick, begin, end } = stopping()
  try {
    await begin()
    const first = await end('running')
    const second = await end()
    chat.free = true
    await tick()
    await tick()
    expect(asides).toEqual([takes_text([first]), takes_text([second])])
  } finally {
    auto.dispose()
  }
})

test('a take stopped by hand goes by itself when an earlier one went as it ran', async () => {
  const { auto, asides, chat, tick, begin, end } = stopping()
  try {
    await begin()
    const first = await end()
    await begin()
    chat.free = true
    await tick()
    const second = await end()
    await tick()
    expect(asides).toEqual([takes_text([first]), takes_text([second])])
  } finally {
    auto.dispose()
  }
})

test('a take begun and stopped between two looks goes by itself', async () => {
  const { auto, asides, chat, tick, begin, end } = stopping()
  try {
    await begin()
    const first = await end()
    const second = await end()
    chat.free = true
    await tick()
    await tick()
    expect(asides).toEqual([takes_text([first]), takes_text([second])])
  } finally {
    auto.dispose()
  }
})

test('a closed recording leaves no words for the next to show', () => {
  const auto = new AutoSend('default', null, {
    ear: { tap: () => () => {}, heard: () => null, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => 0,
    every: () => () => {},
  })
  queue_words_set('private words')
  auto.pause()
  expect(queue_words()).toBe('private words')
  auto.dispose()
  expect(queue_words()).toBe('')
})

function beside() {
  let now = 0
  let judge: (() => void) | undefined
  const state = { phase: 'idle', heard: null as Heard | null }
  const went: string[] = []
  const held: { id: string }[] = []
  const take = {
    phase: { get: () => state.phase }, held: { get: () => held }, sends_itself: false,
    start: () => { state.phase = 'running' },
    stop: () => { state.phase = 'idle'; held.push({ id: crypto.randomUUID() }) },
    discard: () => went.push('take thrown away'),
    sent: (ids: readonly string[]) => {
      for (const id of ids) held.splice(held.findIndex((one) => one.id === id), 1)
    },
  }
  const editor = { store: { listen: () => () => {} } }
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => state.heard, forget: () => { state.heard = null } },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  type Chat = NonNullable<AutoSend['chat']>
  const chat: { -readonly [Key in keyof Chat]: Chat[Key] } = {
    free: true, agents: [], lane: null, voice: null,
    aside: async () => { went.push('take'); return { kind: 'sent' } },
  }
  auto.chat = chat
  const voice = () => { went.push('voice'); chat.voice = null }
  const record = () => {
    auto.microphone = {
      send: () => { went.push('voice'); auto.microphone = null },
      restart: () => went.push('begun again'),
      close: () => { went.push('closed'); auto.microphone = null },
      keep: async () => { auto.microphone = null; chat.voice = voice; return true },
    }
  }
  const tick = async (seconds = 0.1) => {
    now += seconds * 1000
    judge!()
    await microtasks_drain()
  }
  return { auto, chat, state, went, take, record, tick }
}

const speaking: Heard = { quiet: 0, speaking: true, done: null, words: '' }
const said: Heard = { quiet: 3, speaking: false, done: 0.9, words: 'said' }

test('a recording gives way to a take begun before it went, and goes first', async () => {
  const { auto, state, went, take, record, tick } = beside()
  try {
    record()
    state.heard = speaking
    await tick()
    take.start()
    state.heard = null
    await tick()
    expect(auto.microphone).toBeNull()
    await tick()
    expect(went).toEqual(['voice'])
    state.heard = said
    await tick()
    await tick()
    expect(went).toEqual(['voice', 'take'])
    await tick(3)
    expect(went.filter((one) => one === 'closed' || one === 'begun again')).toEqual([])
  } finally {
    auto.dispose()
  }
})

test('a recording put away for a take while the chat is busy still goes before it', async () => {
  const { auto, chat, state, went, take, record, tick } = beside()
  try {
    record()
    state.heard = speaking
    await tick()
    chat.free = false
    take.start()
    state.heard = said
    await tick()
    await tick(5)
    expect(went).toEqual([])
    chat.free = true
    await tick()
    await tick()
    expect(went).toEqual(['voice', 'take'])
  } finally {
    auto.dispose()
  }
})

test('a recording of nothing closes for a take, which goes as ever', async () => {
  const { auto, state, went, take, record, tick } = beside()
  try {
    record()
    await tick()
    take.start()
    await tick()
    expect(went).toEqual(['closed'])
    state.heard = said
    await tick()
    expect(went).toEqual(['closed', 'take'])
  } finally {
    auto.dispose()
  }
})

test('a take gives way to the recording begun after it, and both go', async () => {
  const { auto, state, went, take, record, tick } = beside()
  try {
    take.start()
    state.heard = speaking
    await tick()
    await tick(2)
    record()
    state.heard = null
    await tick()
    await tick()
    expect(state.phase).toBe('idle')
    expect(went).toEqual(['take'])
    state.heard = said
    await tick()
    expect(went).toEqual(['take', 'voice'])
  } finally {
    auto.dispose()
  }
})

test('a recording taken away while its picture is captured is not sent', async () => {
  let now = 0
  let judge: (() => void) | undefined
  const state = { phase: 'idle', heard: null as Heard | null }
  const went: string[] = []
  const held: { id: string }[] = []
  const take = {
    phase: { get: () => state.phase },
    held: { get: () => held },
    sends_itself: false,
    stop: () => { state.phase = 'idle' },
    sent: () => {},
  }
  const editor = { store: { listen: () => () => {} } }
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => state.heard, forget: () => { state.heard = null } },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  type Chat = NonNullable<AutoSend['chat']>
  const chat: { -readonly [Key in keyof Chat]: Chat[Key] } = {
    free: true, agents: [], lane: null, voice: null,
    aside: async () => ({ kind: 'sent' }),
  }
  const voice = () => {
    went.push('voice')
    chat.voice = null
  }
  auto.chat = chat
  auto.microphone = {
    send: () => {},
    restart: () => {},
    close: () => { auto.microphone = null },
    keep: async () => {
      auto.microphone = null
      chat.voice = voice
      return true
    },
  }
  const tick = async () => {
    now += 100
    judge!()
    await microtasks_drain()
  }
  try {
    state.heard = { quiet: 0, speaking: true, done: null, words: '' }
    await tick()
    state.phase = 'running'
    state.heard = null
    await tick()
    expect(chat.voice).not.toBeNull()
    judge!()
    auto.chat = { ...chat, voice: null }
    await microtasks_drain()
    expect(went).toEqual([])
  } finally {
    auto.dispose()
  }
})

function spoken_take() {
  let phase = 'idle'
  let judge: (() => void) | undefined
  const held: { id: string }[] = []
  const take = {
    phase: { get: () => phase }, held: { get: () => held }, sends_itself: false,
    start: () => { phase = 'running' },
    stop: () => {
      if (phase === 'running') held.push({ id: crypto.randomUUID() })
      phase = 'idle'
    },
    sent: (ids: readonly string[]) => {
      for (const id of ids) held.splice(held.findIndex((one) => one.id === id), 1)
    },
  }
  const heard: Heard = { quiet: 3, speaking: false, done: 0.9, words: 'said' }
  const editor = { store: { listen: () => () => {} } }
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => heard, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => 5000,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const asides: string[] = []
  const chat = {
    free: false, agents: [] as string[], lane: null, voice: null,
    aside: async (text: string) => { asides.push(text); return { kind: 'sent' as const } },
  }
  const tick = async () => { judge!(); await microtasks_drain() }
  return { auto, asides, chat, take, tick }
}

test('a spoken take goes by itself once and stops until it is begun again', async () => {
  const { auto, asides, chat, take, tick } = spoken_take()
  auto.chat = { ...chat, free: true }
  try {
    for (const count of [1, 2]) {
      take.start()
      await tick()
      expect(asides).toHaveLength(count)
      expect(take.phase.get()).toBe('idle')
      await tick()
      expect(take.phase.get()).toBe('idle')
      expect(asides).toHaveLength(count)
    }
  } finally {
    auto.dispose()
  }
})

test('a kept recording is not sent after its auto-send is disposed', async () => {
  let now = 0
  let judge: (() => void) | undefined
  const state = { phase: 'idle' }
  const heard: Heard = { quiet: 0, speaking: true, done: null, words: 'words' }
  const take = {
    phase: { get: () => state.phase },
    held: { get: () => [] as { id: string }[] },
    sends_itself: false,
    start: () => { state.phase = 'running' },
    stop: () => { state.phase = 'idle' },
    sent: () => {},
    discard: () => {},
  }
  const auto = new AutoSend(
    'default',
    { editor: { store: { listen: () => () => {} } }, take } as never,
    {
      ear: { tap: () => () => {}, heard: () => heard, forget: () => {} },
      signal: () => new AbortController().signal,
      elapsed_ms: () => now,
      every: (_ms, run) => {
        judge = run
        return () => {}
      },
    },
  )
  type Chat = NonNullable<AutoSend['chat']>
  const chat: { -readonly [Key in keyof Chat]: Chat[Key] } = {
    free: true, agents: [], lane: null, voice: null,
    chat_id: 'chat', voice_key: 'key',
    aside: async () => ({ kind: 'sent' }),
  }
  auto.chat = chat
  let sent = 0
  auto.microphone = {
    send: () => {},
    restart: () => {},
    close: () => { auto.microphone = null },
    keep: async () => {
      auto.microphone = null
      return 'key'
    },
  }
  const tick = async () => {
    now += 100
    judge!()
    await microtasks_drain()
  }
  try {
    await tick()
    state.phase = 'running'
    await tick()
    chat.voice = () => { sent += 1 }
    now += 100
    judge!()
    auto.dispose()
    await microtasks_drain()
    expect(sent).toBe(0)
  } finally {
    auto.dispose()
  }
})

test('a first take begun and stopped between two looks goes by itself', async () => {
  const id = crypto.randomUUID()
  const state = {
    phase: 'idle',
    held: [] as { id: string; length_ms: number; said: never[]; mode: 'sketch' }[],
  }
  const take = {
    phase: { get: () => state.phase },
    held: { get: () => state.held },
    sends_itself: false,
    sent: (ids: readonly string[]) => {
      state.held = state.held.filter((one) => !ids.includes(one.id))
    },
  }
  let judge: (() => void) | undefined
  const auto = new AutoSend(
    'default',
    { editor: { store: { listen: () => () => {} } }, take } as never,
    {
      ear: { tap: () => () => {}, heard: () => null, forget: () => {} },
      signal: () => new AbortController().signal,
      elapsed_ms: () => 0,
      every: (_ms, run) => {
        judge = run
        return () => {}
      },
    },
  )
  const asides: string[] = []
  auto.chat = {
    free: true, agents: [], lane: null, voice: null,
    aside: async (text) => {
      asides.push(text)
      return { kind: 'sent' }
    },
  }
  try {
    state.held = [{ id, length_ms: 100, said: [], mode: 'sketch' }]
    judge!()
    await microtasks_drain()
    judge!()
    await microtasks_drain()
    expect(asides).toEqual([takes_text([id])])
  } finally {
    auto.dispose()
  }
})

test('a recording is not sent after its chat or microphone is gone', async () => {
  type Change = {
    added: Record<string, object>
    updated: Record<string, [object, object]>
    removed: Record<string, object>
  }
  let listen: ((event: { changes: Change }) => void) | undefined
  const editor = {
    store: { listen: (run: typeof listen) => { listen = run; return () => {} } },
    getShape: () => undefined,
    isShapeHidden: () => false,
    getShapeGeometry: () => ({ vertices: [] }),
    getShapePageTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    getShapePageBounds: () => undefined,
    inputs: { getIsDragging: () => false },
    isIn: () => false,
  }
  const seen: boolean[] = []
  const microphone = (): NonNullable<AutoSend['microphone']> => ({
    send: () => void seen.push(true),
    restart: () => {},
    close: () => {},
    keep: async () => false,
  })
  const take = { phase: { get: () => 'idle' }, sends_itself: false }
  let now = 0
  let judge: (() => void) | undefined
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => said, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const chat = (chat_id: string, lane: string) => ({
    free: true, agents: [], lane, voice: null, chat_id, aside: went_aside,
  })
  const [first, second] = [chat('one', 'Moss'), chat('two', 'Pip')]
  const mic = microphone()
  auto.chat = first; auto.microphone = mic
  const draw = (id: string) => {
    const shape = { id, typeName: 'shape', type: 'draw', props: {} }
    listen!({ changes: { added: { [id]: shape }, updated: {}, removed: {} } })
  }
  const cases: { change: () => void; sends: number }[] = [
    { change: () => {}, sends: 1 },
    { change: () => { auto.chat = second }, sends: 1 },
    { change: () => { auto.chat = { ...first }; auto.microphone = null }, sends: 1 },
    { change: () => { auto.microphone = microphone() }, sends: 1 },
    { change: () => {}, sends: 2 },
    { change: () => auto.dispose(), sends: 2 },
  ]
  try {
    for (const [index, one] of cases.entries()) {
      auto.chat = first; auto.microphone = mic
      draw(createShapeId(`shape-${index}`))
      now += 5000
      judge!()
      one.change()
      await microtasks_drain()
      expect(seen.length).toBe(one.sends)
    }
  } finally {
    auto.dispose()
  }
})

test('a stopped take goes only after the board has its first piece', async () => {
  const board = Promise.withResolvers<boolean>()
  const held: { id: string; board_ready: Promise<boolean> }[] = []
  const take = {
    phase: { get: () => 'idle' }, held: { get: () => held }, sends_itself: false,
    sent: (ids: readonly string[]) => {
      for (const id of ids) held.splice(held.findIndex((one) => one.id === id), 1)
    },
  }
  let judge: (() => void) | undefined
  const auto = new AutoSend('default', {
    editor: { store: { listen: () => () => {} } }, take,
  } as never, {
    ear: { tap: () => () => {}, heard: () => null, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => 0,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const asides: string[] = []
  auto.chat = {
    free: true, agents: [], lane: null, voice: null,
    aside: async (text) => { asides.push(text); return { kind: 'sent' } },
  }
  const tick = async () => { judge!(); await microtasks_drain() }
  const add = (id: string, board_ready: Promise<boolean>) => held.push({ id, board_ready })
  try {
    const first = crypto.randomUUID()
    add(first, board.promise)
    await tick()
    expect(asides).toEqual([])

    board.resolve(true)
    await tick()
    expect(asides).toEqual([takes_text([first])])

    const failed = crypto.randomUUID()
    add(failed, Promise.resolve(false))
    await tick()
    expect(asides).toEqual([takes_text([first])])
    expect(held.map((one) => one.id)).toContain(failed)

    const last = crypto.randomUUID()
    add(last, Promise.resolve(true))
    await tick()
    expect(asides).toEqual([takes_text([first]), takes_text([last])])
  } finally {
    board.resolve(false)
    auto.dispose()
  }
})

function talking_globals() {
  const track = Object.assign(new EventTarget(), { readyState: 'live', stop: () => {} })
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  class Recorder {
    static isTypeSupported = () => true
    onstop?: () => void
    start() {}
    stop() { this.onstop?.() }
  }
  const requests = [Promise.resolve(stream as unknown as MediaStream)]
  const denied = () => Promise.reject(new DOMException('', 'NotAllowedError'))
  const put = (name: string, value: unknown): (() => void) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    return () => {
      if (prior) Object.defineProperty(globalThis, name, prior)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
  const undos = [
    put('document', new EventTarget()),
    put('window', Object.assign(new EventTarget(), { isSecureContext: true })),
    put('MediaRecorder', Recorder),
    put('navigator', {
      audioSession: { type: 'auto' },
      mediaDevices: { getUserMedia: () => requests.shift() ?? denied() },
    }),
  ]
  const fetch_before = globalThis.fetch
  globalThis.fetch = Object.assign(async () => new Response(null), {
    preconnect: fetch_before.preconnect,
  }) as typeof fetch
  return () => { globalThis.fetch = fetch_before; undos.forEach((undo) => undo()) }
}

test('an auto-sent take stops, whichever tool it was begun with', async () => {
  const modules = await Promise.all([
    import('../simulation/virtual_time'), import('./chat_scope'),
    import('./lasso'), import('./talk_take'), import('./voice_record'),
  ])
  const [{ VirtualTime, microtasks_drain }, { chat_scope }, { Lasso }, { TalkTake }, voice] =
    modules
  const time = new VirtualTime()
  const scope = chat_scope('default', time)
  const restore = talking_globals()
  let tool = 'select'
  const editor = {
    getCurrentToolId: () => tool,
    setCurrentTool: (next: string) => { tool = next },
    selectNone: () => {},
    run: (run: () => void) => run(),
    getCurrentPageId: () => 'page:test',
    store: { listen: () => () => {} },
  } as never
  const take = new TalkTake('default', scope)
  const lasso = new Lasso()
  lasso.bind_take(take)
  let judge: (() => void) | undefined
  const heard: Heard = { quiet: 3, speaking: false, done: 0.9, words: 'said' }
  const auto = new AutoSend('default', { editor, take }, {
    ear: { tap: () => () => {}, heard: () => heard, forget: () => {} },
    signal: () => scope.signal,
    elapsed_ms: () => time.elapsed_ms(),
    every: (_ms, run) => { judge = run; return () => {} },
  })
  auto.chat = { free: true, agents: [], lane: null, voice: null, aside: went_aside }
  try {
    lasso.toggle(editor)
    await microtasks_drain()
    judge!()
    await microtasks_drain()
    expect(take.phase.get()).toBe('idle')
  } finally {
    auto.dispose()
    take.dispose()
    scope.close()
    await voice.microphone_taken(time).catch(() => undefined)
    restore()
  }
})

test('a page out of sight sends nothing, and when seen again it goes', async () => {
  let hidden = false
  const page = new EventTarget()
  Object.defineProperties(page, { hidden: { get: () => hidden, configurable: true } })
  const was = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true })
  type Change = { added: object; updated: object; removed: object }
  let listen: ((event: { changes: Change }) => void) | undefined
  let heard: Heard | null = { quiet: 3, speaking: false, done: 0.9, words: 'said' }
  const shapes = new Map<string, object>()
  const editor = {
    store: { listen: (run: typeof listen) => { listen = run; return () => {} } },
    getShape: (id: string) => shapes.get(id),
    isShapeHidden: () => false,
    getShapeGeometry: () => ({ vertices: [] }),
    getShapePageTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    getShapePageBounds: () => undefined,
    inputs: { getIsDragging: () => false },
    isIn: () => false,
  }
  let now = 0
  let judge: (() => void) | undefined
  const take = { phase: { get: () => 'idle' }, held: { get: () => [] }, sends_itself: false }
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => heard, forget: () => { heard = null } },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const sends: boolean[] = []
  const texts: string[] = []
  auto.microphone = {
    send: () => { sends.push(true); auto.microphone = null },
    restart: () => {}, close: () => {}, keep: async () => false,
  }
  auto.chat = {
    free: true, agents: [], lane: null, voice: null,
    aside: async (text) => { texts.push(text); return { kind: 'sent' as const } },
  }
  const tick = async () => { judge!(); await microtasks_drain() }
  try {
    hidden = true
    now = 5000
    await tick()
    expect(sends).toEqual([])
    expect(texts).toEqual([])
    hidden = false
    await tick()
    expect(sends).toHaveLength(1)
    const stroke = createShapeId('out-of-sight')
    const shape = { id: stroke, typeName: 'shape', type: 'draw', props: {} }
    shapes.set(stroke, shape)
    listen!({ changes: { added: { [stroke]: shape }, updated: {}, removed: {} } })
    now = 9000
    hidden = true
    await tick()
    expect(texts).toEqual([])

    hidden = false
    await tick()
    expect(texts).toHaveLength(1)
    expect(sends).toHaveLength(1)
  } finally {
    auto.dispose()
    if (was) Object.defineProperty(globalThis, 'document', was)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('a drawing too large to name or picture leaves the queue for later strokes', async () => {
  const { Box } = await import('tldraw')
  const later = createShapeId('later')
  const records = new Map<string, object>()
  const bounds = new Map<string, InstanceType<typeof Box>>()
  type Change = { added: Record<string, object>; updated: object; removed: object }
  let listen: ((event: { changes: Change }) => void) | undefined
  const editor = {
    store: { listen: (run: typeof listen) => { listen = run; return () => {} } },
    getShape: (id: string) => records.get(id),
    isShapeHidden: () => false,
    getShapeGeometry: () => ({ vertices: [] }),
    getShapePageTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    getShapePageBounds: (id: string) => bounds.get(id),
    getViewportScreenBounds: () => new Box(0, 0, 1920, 1080),
    pageToScreen: (point: { x: number; y: number }) => point,
    inputs: { getIsDragging: () => false },
    isIn: () => false,
  }
  const take = { phase: { get: () => 'idle' }, sends_itself: false }
  let now = 0
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => null, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: () => () => {},
  })
  const sent: string[][] = []
  const failed: unknown[] = []
  auto.chat = {
    free: true, agents: [], lane: null, voice: null,
    aside: async (_text, selection) => {
      sent.push([...(selection?.ids ?? [])])
      return { kind: 'sent' }
    },
  }
  const stroke = (length: number) =>
    Array.from({ length }, (_, i) => ({ x: i / 2, y: Math.sin(i / 12) * 40, z: 0.5 }))
  const draw = (id: string, box: InstanceType<typeof Box>, points: object[]) => {
    const shape = { id, typeName: 'shape', type: 'draw', props: { segments: [{ points }] } }
    records.set(id, shape)
    bounds.set(id, box)
    listen!({ changes: { added: { [id]: shape }, updated: {}, removed: {} } })
  }
  const tick = async () => {
    try {
      await (auto as unknown as { judge(): Promise<void> }).judge()
    } catch (error) { failed.push(error) }
    await microtasks_drain()
  }
  try {
    draw(createShapeId('oversized'), new Box(0, 0, 1600, 800), stroke(400))
    now = 5000
    await tick()
    now = 9000
    await tick()
    expect(failed).toEqual([])
    expect(sent).toEqual([])
    draw(later, new Box(0, 0, 20, 20), stroke(6))
    now = 14_000
    await tick()
    expect(failed).toEqual([])
    expect(sent).toEqual([[later]])
  } finally {
    auto.dispose()
  }
})

test('a take keeps to the chat it was recorded in, not one shown meanwhile', async () => {
  let phase = 'idle'
  let heard: Heard | null = null
  const held: { id: string }[] = []
  const take = {
    phase: { get: () => phase },
    mode: { get: () => 'sketch' as const },
    held: { get: () => held },
    sends_itself: false,
    start: () => { phase = 'running' },
    stop: () => {
      if (phase === 'idle') return
      phase = 'idle'
      held.push({ id: crypto.randomUUID() })
    },
    sent: (ids: readonly string[]) => {
      for (const id of ids) held.splice(held.findIndex((one) => one.id === id), 1)
    },
  }
  const editor = { store: { listen: () => () => {} } }
  let judge: (() => void) | undefined
  let now = 0
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => heard, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const moss: string[] = []
  const pip: string[] = []
  const at = (chat_id: string, lane: string | null, into: string[]) => ({
    free: true, agents: [], lane, voice: null, chat_id,
    aside: async (text: string) => { into.push(text); return { kind: 'sent' as const } },
  })
  const tick = async (ms = 4000) => { now += ms; judge!(); await microtasks_drain() }
  try {
    auto.chat = at('chat-moss', 'Moss', moss)
    phase = 'running'
    heard = { quiet: 0, speaking: true, done: null, words: 'said' }
    await tick()

    auto.chat = at('chat-pip', 'Pip', pip)
    heard = { quiet: 3, speaking: false, done: 0.9, words: 'said' }
    await tick()
    expect(pip).toEqual([])

    take.stop()
    const stopped = held[0]!.id
    await tick()
    expect(pip).toEqual([])

    auto.chat = at('chat-moss', 'Moss', moss)
    await tick()
    expect(moss).toEqual([takes_text([stopped])])
    expect(pip).toEqual([])

    phase = 'running'
    heard = { quiet: 0, speaking: true, done: null, words: 'more' }
    auto.chat = at('chat-room', null, moss)
    await tick()
    auto.chat = at('chat-room', 'Moss', moss)
    heard = { quiet: 3, speaking: false, done: 0.9, words: 'more' }
    await tick()
    expect(moss).toHaveLength(2)
    expect(moss[1]).toMatch(/^Talked while sketching: take /)
    expect(pip).toEqual([])
  } finally {
    auto.dispose()
  }
})

test('a drawing belongs to the chat it was drawn in, as that chat changes lane', async () => {
  const shapes = new Map<string, object>()
  type Change = { added: Record<string, object>; updated: object; removed: object }
  let listen: ((event: { changes: Change }) => void) | undefined
  const editor = {
    store: { listen: (run: typeof listen) => { listen = run; return () => {} } },
    getShape: (id: string) => shapes.get(id),
    isShapeHidden: () => false,
    getShapeGeometry: () => ({ vertices: [] }),
    getShapePageTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    getShapePageBounds: () => undefined,
    inputs: { getIsDragging: () => false },
    isIn: () => false,
  }
  const take = { phase: { get: () => 'idle' }, sends_itself: false }
  let now = 0
  let judge: (() => void) | undefined
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => null, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const sent = { moss: [] as string[][], pip: [] as string[][] }
  const chat = (chat_id: string, lane: string, into: string[][]) => ({
    free: true, agents: [], lane, voice: null, chat_id,
    aside: async (_text: string, selection?: { ids: readonly string[] }) => {
      into.push([...(selection?.ids ?? [])])
      return { kind: 'sent' as const }
    },
  })
  const tick = async (at: number) => { now = at; judge!(); await microtasks_drain() }
  const draw = (id: string) => {
    const shape = { id, typeName: 'shape', type: 'draw', props: {} }
    shapes.set(id, shape)
    listen!({ changes: { added: { [id]: shape }, updated: {}, removed: {} } })
  }
  const first = createShapeId('first')
  const second = createShapeId('second')
  const before = createShapeId('before')
  try {
    draw(before)
    auto.chat = chat('chat-moss', 'Moss', sent.moss)
    await tick(5000)
    expect(sent.moss).toEqual([[before]])

    draw(first)
    await tick(5500)
    auto.chat = chat('chat-pip', 'Pip', sent.pip)
    await tick(9000)
    expect(sent.pip).toEqual([])

    draw(second)
    await tick(14_000)
    expect(sent.pip).toEqual([[second]])
    expect(sent.moss).toEqual([[before]])

    auto.chat = chat('chat-moss', 'Fern', sent.moss)
    await tick(19_000)
    expect(sent.moss).toEqual([[before], [first]])
    expect(sent.pip).toEqual([[second]])
  } finally {
    auto.dispose()
  }
})
test('a take held before auto-send attaches goes to its recorded chat', async () => {
  const [{ VirtualTime }, { chat_scope }, { TalkTake }] = await Promise.all([
    import('../simulation/virtual_time'), import('./chat_scope'), import('./talk_take'),
  ])
  const time = new VirtualTime()
  const scope = chat_scope('default', time)
  const restore = talking_globals()
  const listeners: ((event: unknown) => void)[] = []
  const editor = {
    getCurrentPageId: () => 'page:test', getAncestorPageId: () => 'page:test', isIn: () => false,
    inputs: { getIsDragging: () => false },
    store: { listen: (run: (event: unknown) => void) => { listeners.push(run); return () => {} } },
  }
  const take = new TalkTake('default', scope)
  const drain = async (n = 10) => { for (let i = 0; i < n; i += 1) await microtasks_drain() }
  const attach = (chat_id: string, into: string[], free: boolean) => {
    let judge: (() => void) | undefined
    const auto = new AutoSend('default', { editor, take } as never, {
      ear: { tap: () => () => {}, heard: () => null, forget: () => {} },
      signal: () => scope.signal, elapsed_ms: () => time.elapsed_ms(),
      every: (_ms, run) => { judge = run; return () => {} },
    })
    auto.chat = {
      free, agents: [], lane: null, voice: null, chat_id,
      aside: async (text) => { into.push(`${chat_id}:${text}`); return { kind: 'sent' as const } },
    }
    return { auto, judge: () => judge?.() }
  }
  try {
    take.chat_here('chat-a', null)
    take.start(editor as never, 'sketch')
    await drain()
    const shape = { id: 'shape:1', typeName: 'shape', type: 'geo', props: {} }
    const changes = { added: { 'shape:1': shape }, updated: {}, removed: {} }
    for (const run of listeners) run({ changes })
    take.stop()
    await drain(20)
    expect(take.held.get()).toHaveLength(1)
    const id = take.held.get()[0]!.id
    const sent: string[] = []
    const first = attach('chat-b', sent, true)
    first.judge()
    await drain()
    expect(sent).toEqual([])
    first.auto.dispose()
    const second = attach('chat-a', sent, true)
    time.advance(100)
    second.judge()
    await drain()
    expect(sent).toEqual([`chat-a:${takes_text([id])}`])
    expect(take.held.get()).toHaveLength(0)
    second.auto.dispose()
  } finally {
    take.dispose()
    scope.close()
    restore()
  }
})

test('a microphone opened after a long rest records on, until it is itself quiet', async () => {
  let now = 0
  let judge: (() => void) | undefined
  const auto = new AutoSend('default', null, {
    ear: { tap: () => () => {}, heard: () => null, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const restarts: number[] = []
  auto.chat = { free: true, agents: [], lane: null, voice: null, aside: went_aside }
  const tick = async (at_ms: number) => { now = at_ms; judge!(); await microtasks_drain() }
  try {
    await tick(60_000)
    auto.microphone = {
      send: () => {}, close: () => {}, keep: async () => false,
      restart: () => { restarts.push(now) },
    }
    await tick(60_100)
    await tick(75_000)
    expect(restarts).toEqual([])
    await tick(75_200)
    expect(restarts).toEqual([75_200])

    auto.pause()
    auto.microphone = null
    now = 120_000
    auto.microphone = {
      send: () => {}, close: () => {}, keep: async () => false,
      restart: () => { restarts.push(now) },
    }
    auto.resume()
    await tick(120_100)
    expect(restarts).toEqual([75_200])
  } finally {
    auto.dispose()
  }
})

test('a held recording survives a look at another chat and goes first on return', async () => {
  let phase = 'idle'
  const held: { id: string; board_ready: Promise<boolean> }[] = []
  const take = {
    phase: { get: () => phase },
    held: { get: () => held },
    sends_itself: false,
    start: () => { phase = 'running' },
    stop: () => {
      if (phase !== 'running') return
      phase = 'idle'
      held.push({ id: crypto.randomUUID(), board_ready: Promise.resolve(true) })
    },
    sent: (ids: readonly string[]) => {
      for (const id of ids) {
        const at = held.findIndex((one) => one.id === id)
        if (at >= 0) held.splice(at, 1)
      }
    },
  }
  const editor = { store: { listen: () => () => {} } }
  let heard: Heard | null = null
  let now = 0
  let judge: (() => void) | undefined
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => heard, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const went: string[] = []
  type Line = NonNullable<AutoSend['chat']>
  const line = (chat_id: string, lane: string): { -readonly [K in keyof Line]: Line[K] } => ({
    free: true,
    agents: [],
    lane,
    voice: null,
    chat_id,
    aside: async () => { went.push(`aside:${chat_id}`); return { kind: 'sent' as const } },
  })
  const a = line('chat-a', 'Moss')
  const b = line('chat-b', 'Pip')
  auto.chat = a
  auto.microphone = {
    send: () => {},
    restart: () => {},
    close: () => { auto.microphone = null },
    keep: async () => {
      auto.microphone = null
      a.voice = () => { went.push('voice'); a.voice = null }
      return true
    },
  }
  const tick = async () => { now += 100; judge!(); await microtasks_drain() }
  try {
    heard = { quiet: 0, speaking: true, done: null, words: '' }
    await tick()
    take.start()
    heard = { quiet: 3, speaking: false, done: 0.9, words: 'said' }
    await tick()
    auto.chat = b
    await tick()
    auto.chat = a
    await tick()
    expect(went).toContain('voice')
  } finally {
    auto.dispose()
  }
})

test('a kept recording whose chat becomes busy during capture still goes', async () => {
  let phase = 'idle'
  let heard: Heard | null = null
  let now = 0
  let judge: (() => void) | undefined
  const take = {
    phase: { get: () => phase },
    held: { get: () => [] as { id: string }[] },
    sends_itself: false,
    start: () => { phase = 'running' },
    stop: () => { phase = 'idle' },
    sent: () => {},
  }
  const editor = { store: { listen: () => () => {} } }
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => heard, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const went: string[] = []
  let busy = false
  type Line = NonNullable<AutoSend['chat']>
  const chat: { -readonly [K in keyof Line]: Line[K] } = {
    free: true,
    agents: [],
    lane: 'Moss',
    voice: null,
    chat_id: 'chat-a',
    aside: async () => ({ kind: 'sent' as const }),
  }
  const voice = () => {
    if (busy) return
    went.push('voice')
    chat.voice = null
  }
  auto.chat = chat
  auto.microphone = {
    send: () => {},
    restart: () => {},
    close: () => {},
    keep: async () => {
      auto.microphone = null
      chat.voice = voice
      chat.voice_key = 'key'
      return 'key'
    },
  }
  const tick = async (ms: number) => { now += ms; judge!(); await microtasks_drain() }
  try {
    heard = { quiet: 0, speaking: true, done: null, words: '' }
    await tick(0)
    take.start()
    heard = { quiet: 3, speaking: false, done: 0.9, words: 'said' }
    await tick(100)
    heard = null
    now = 200
    judge!()
    busy = true
    auto.chat = { ...chat, free: false }
    await microtasks_drain()
    busy = false
    auto.chat = { ...chat, free: true }
    phase = 'idle'
    await tick(100)
    expect(went).toContain('voice')
  } finally {
    auto.dispose()
  }
})

test('a drawing sent while a quiet recording is open does not delay restart', async () => {
  const shapes = new Map<string, object>()
  type Change = { added: Record<string, object>; updated: object; removed: object }
  let listen: ((event: { changes: Change }) => void) | undefined
  const editor = {
    store: { listen: (run: typeof listen) => { listen = run; return () => {} } },
    getShape: (id: string) => shapes.get(id),
    isShapeHidden: () => false,
    getShapeGeometry: () => ({ vertices: [] }),
    getShapePageTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    getShapePageBounds: () => undefined,
    inputs: { getIsDragging: () => false },
    isIn: () => false,
  }
  const take = { phase: { get: () => 'idle' }, sends_itself: false }
  let now = 0
  let judge: (() => void) | undefined
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => null, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const went: string[][] = []
  auto.chat = {
    free: true,
    agents: [],
    lane: null,
    voice: null,
    chat_id: 'chat-a',
    aside: async (_text, selection) => {
      went.push([...(selection?.ids ?? [])])
      return { kind: 'sent' as const }
    },
  }
  const restarts: number[] = []
  auto.microphone = {
    send: () => {},
    close: () => {},
    keep: async () => false,
    restart: () => { restarts.push(now) },
  }
  const draw = (id: string) => {
    const shape = { id, typeName: 'shape', type: 'draw', props: {} }
    shapes.set(id, shape)
    listen!({ changes: { added: { [id]: shape }, updated: {}, removed: {} } })
  }
  const tick = async (at: number) => { now = at; judge!(); await microtasks_drain() }
  const stroke = createShapeId('stroke')
  try {
    await tick(0)
    await tick(100)
    now = 8000
    draw(stroke)
    await tick(11_000)
    expect(went).toEqual([[stroke]])
    await tick(16_000)
    expect(restarts).toEqual([16_000])
  } finally {
    auto.dispose()
  }
})

test('a kept recording follows its chat when the lane changes', async () => {
  let phase = 'idle'
  const held: { id: string }[] = []
  const take = {
    phase: { get: () => phase },
    held: { get: () => held },
    sends_itself: false,
    stop: () => {
      if (phase === 'running') held.push({ id: crypto.randomUUID() })
      phase = 'idle'
    },
    sent: () => {},
  }
  const editor = { store: { listen: () => () => {} } }
  let now = 0
  let judge: (() => void) | undefined
  let heard: Heard | null = null
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => heard, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const went: string[] = []
  const line = (lane: string | null, voice: (() => void) | null) => ({
    free: true, agents: [], lane, voice, chat_id: 'chat-a',
    aside: async () => ({ kind: 'sent' as const }),
  })
  const tick = async () => {
    now += 100
    judge!()
    await microtasks_drain()
  }
  const kept = Promise.withResolvers<boolean>()
  auto.microphone = {
    send: () => {}, restart: () => {}, close: () => {}, keep: () => kept.promise,
  }
  try {
    auto.chat = line(null, null)
    heard = { quiet: 0, speaking: true, done: null, words: '' }
    await tick()
    phase = 'running'
    heard = null
    await tick()
    auto.chat = line('Moss', () => went.push('voice'))
    kept.resolve(true)
    await microtasks_drain()
    auto.microphone = null
    await tick()
    await tick()
    expect(went).toEqual(['voice'])
  } finally {
    auto.dispose()
  }
})

test('a stopped take retries after its chat is busy while waiting', async () => {
  let phase = 'running'
  const held: { id: string; board_ready: Promise<boolean> }[] = []
  const take = {
    phase: { get: () => phase },
    held: { get: () => held },
    sends_itself: false,
    stop: () => {},
    sent: (ids: readonly string[]) => {
      for (const id of ids) {
        const at = held.findIndex((one) => one.id === id)
        if (at >= 0) held.splice(at, 1)
      }
    },
  }
  const editor = { store: { listen: () => () => {} } }
  let now = 0
  let judge: (() => void) | undefined
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => null, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  let busy = false
  const line = (free: boolean) => ({
    free, agents: [], lane: null, voice: null, chat_id: 'chat-a',
    aside: async () => busy
      ? { kind: 'refused' as const, message: 'The last message is still being sent.' }
      : { kind: 'sent' as const },
  })
  auto.chat = line(true)
  const ready = Promise.withResolvers<boolean>()
  const id = crypto.randomUUID()
  const tick = async () => {
    now += 100
    judge!()
    await microtasks_drain()
  }
  try {
    await tick()
    phase = 'idle'
    held.push({ id, board_ready: ready.promise })
    await tick()
    busy = true
    auto.chat = line(false)
    ready.resolve(true)
    await microtasks_drain()
    busy = false
    auto.chat = line(true)
    await tick()
    await tick()
    expect(held).toEqual([])
  } finally {
    auto.dispose()
  }
})

test('a spoken recording retries after its chat turns busy during capture', async () => {
  const { Box } = await import('tldraw')
  const shapes = new Map<string, object>()
  const bounds = new Map<string, object>()
  type Change = { added: Record<string, object>; updated: object; removed: object }
  let listen: ((event: { changes: Change }) => void) | undefined
  const editor = {
    store: { listen: (run: typeof listen) => { listen = run; return () => {} } },
    getShape: (id: string) => shapes.get(id),
    isShapeHidden: () => false,
    getShapeGeometry: () => ({ vertices: [], isClosed: false }),
    getShapePageTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    getShapePageBounds: (id: string) => bounds.get(id),
    getViewportScreenBounds: () => new Box(0, 0, 1000, 1000),
    pageToScreen: (point: { x: number; y: number }) => point,
    inputs: { getIsDragging: () => false },
    isIn: () => false,
  }
  const take = { phase: { get: () => 'idle' }, held: { get: () => [] }, sends_itself: false }
  let heard: Heard | null = { quiet: 3, speaking: false, done: 0.9, words: 'said' }
  let now = 0
  let judge: (() => void) | undefined
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => heard, forget: () => { heard = null } },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  const sent: string[] = []
  const line = (free: boolean) => ({
    free, agents: [], lane: null, voice: null, chat_id: 'chat-a',
    aside: async () => ({ kind: 'sent' as const }),
  })
  auto.chat = line(true)
  auto.microphone = {
    send: () => {
      auto.microphone = null
      if (auto.chat?.free) sent.push('voice')
    },
    restart: () => {}, close: () => {}, keep: async () => false,
  }
  const shape_id = 'shape:stroke'
  const shape = { id: shape_id, typeName: 'shape', type: 'draw', props: { segments: [] } }
  shapes.set(shape_id, shape)
  bounds.set(shape_id, new Box(0, 0, 20, 20))
  listen!({ changes: { added: { [shape_id]: shape }, updated: {}, removed: {} } })
  const tick = async () => {
    now += 100
    judge!()
    await microtasks_drain()
  }
  try {
    now = 5000
    queueMicrotask(() => { auto.chat = line(false) })
    judge!()
    await microtasks_drain()
    auto.chat = line(true)
    await tick()
    await tick()
    expect(sent).toEqual(['voice'])
  } finally {
    auto.dispose()
  }
})

test('a new recording takes over a take begun moments earlier', async () => {
  let phase = 'idle'
  const held: { id: string }[] = []
  const events: string[] = []
  const take = {
    phase: { get: () => phase },
    held: { get: () => held },
    sends_itself: false,
    start: () => { phase = 'running' },
    stop: () => {
      events.push('stopped take')
      if (phase === 'running') held.push({ id: crypto.randomUUID() })
      phase = 'idle'
    },
    sent: () => {},
  }
  const editor = { store: { listen: () => () => {} } }
  let now = 0
  let judge: (() => void) | undefined
  const auto = new AutoSend('default', { editor, take } as never, {
    ear: { tap: () => () => {}, heard: () => null, forget: () => {} },
    signal: () => new AbortController().signal,
    elapsed_ms: () => now,
    every: (_ms, run) => { judge = run; return () => {} },
  })
  auto.chat = {
    free: true, agents: [], lane: null, voice: null, chat_id: 'chat-a',
    aside: async () => ({ kind: 'sent' as const }),
  }
  const tick = async (ms: number) => {
    now += ms
    judge!()
    await microtasks_drain()
  }
  try {
    take.start()
    await tick(100)
    auto.microphone = {
      send: () => {}, restart: () => {}, keep: async () => false,
      close: () => { events.push('closed recording'); auto.microphone = null },
    }
    await tick(500)
    expect(events).toEqual(['stopped take'])
  } finally {
    auto.dispose()
  }
})
