import { expect, test } from 'bun:test'
import { listening_key } from '../shared/board_chat'
import { initial_member } from '../shared/board_member'
import { all_sleeping, presence_valid } from './agent_presence'
import { answer_seen, chat_reader, reads_merge_remote, reads_stored } from './chat_state'

type Ask = NonNullable<Parameters<typeof chat_reader>[3]>

async function in_sight(run: () => Promise<void>) {
  const page = { document: { hidden: false }, setTimeout, clearTimeout }
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: page })

  try {
    await run()
  } finally {
    if (before) Object.defineProperty(globalThis, 'window', before)
    else Reflect.deleteProperty(globalThis, 'window')
  }
}

test('a board with no agent is read, also when its first read is ended to ask again', async () => {
  await in_sight(async () => {
    let asked = 0
    let items_shown = 0
    const chat = { items: [], changes_count: 1, answers_count: 0, messages: [] }
    const answer = { ...chat, agents: [], listening: [] }

    const ask = ((_session, _since, gone) => {
      asked += 1

      if (asked > 1) return Promise.resolve(answer)

      return new Promise((done) => gone.addEventListener('abort', () => done(null)))
    }) as Ask
    const reader = chat_reader('0123456789abcdef', false, () => (items_shown += 1), ask)
    reader.run()
    reader.run()
    reader.run()
    await Bun.sleep(150)
    expect([asked, items_shown]).toEqual([2, 1])

    await Bun.sleep(150)
    expect(asked).toBe(2)
    reader.stop()
  })
})

test('who is connected is shown when only that changes, and asked again at once', async () => {
  await in_sight(async () => {
    const chat = {
      changes_count: 1, answers_count: 0, messages: [], agents: [],
      members: [initial_member], crew: ['Agent'],
    }
    const answers = [
      { ...chat, items: [], listening: [] },
      { ...chat, items: null, listening: ['Agent'] },
      { ...chat, items: null, listening: ['Agent'], sleeping: ['Agent'] },
      { ...chat, items: null, listening: ['Agent'] },
      { ...chat, items: null, listening: ['Agent'] },
    ]
    let asked = 0
    const shown: string[] = []
    const heres: (string | undefined)[] = []
    const rosters: (string | undefined)[] = []

    const ask = ((_session, _since, gone, here, roster) => {
      asked += 1
      heres.push(here)
      rosters.push(roster)
      const answer = answers.shift()

      if (answer) return Promise.resolve(answer)

      return new Promise((done) => gone.addEventListener('abort', () => done(null)))
    }) as Ask
    const reader = chat_reader('0123456789abcdef', true, (chat) => {
      shown.push(all_sleeping(chat) ? 'sleep' : chat.listening.join())
    }, ask)
    reader.run()
    await Bun.sleep(400)

    expect(shown).toEqual(['', 'Agent', 'sleep', 'Agent'])
    expect(asked).toBe(5)

    const awake = listening_key(['Agent'])
    const asleep = listening_key(['Agent'], ['Agent'])
    expect(asleep).not.toBe(awake)
    expect(heres).toEqual([undefined, listening_key([]), awake, asleep, awake])
    const member = listening_key(['initial'])
    expect(rosters).toEqual([undefined, member, member, member, member])
    reader.stop()
  })
})

test('a board sleeps only when every connected agent sleeps', () => {
  const listening = ['A', 'B']
  expect(all_sleeping({ listening: [] })).toBe(false)
  expect(all_sleeping({ listening, sleeping: ['A'] })).toBe(false)
  expect(all_sleeping({ listening, sleeping: listening })).toBe(true)
  expect(presence_valid({ listening })).toBe(true)
  expect(presence_valid({ listening, sleeping: ['C'] })).toBe(false)
  expect(presence_valid({ listening, sleeping: ['A', 'A'] })).toBe(false)
})

test('closing a restarting reader retires its late result and its next poll', async () => {
  await in_sight(async () => {
    let count = 0
    let shown = 0
    const reply = Promise.withResolvers<Awaited<ReturnType<Ask>>>()
    const ask: Ask = () => {
      count++
      return reply.promise
    }
    const reader = chat_reader('0123456789abcdef', true, () => (shown += 1), ask)
    reader.run()
    reader.run()
    reader.stop()
    reply.resolve({ denied: true, startable: [], starting: 'Fern' })
    await reply.promise
    await Promise.resolve()
    reader.run()
    expect([count, shown]).toEqual([1, 0])
  })
})

test('a chat read on Home survives local reload and an older sync from another device', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const kept = new Map<string, string>()
  const localStorage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
  }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage } })
  try {
    const lanes = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`chat-${i}`, 34]))
    reads_merge_remote('default', { all: 0, lanes })
    answer_seen('default', 33, 'earlier')
    const expected = { all: 0, lanes: { ...lanes, earlier: 33 } }
    expect(reads_stored('default')).toEqual(expected)
    reads_merge_remote('default', { all: 0, lanes: { earlier: 12, other: 35 } })
    expect(reads_stored('default').lanes).toEqual({ ...expected.lanes, other: 35 })
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('a refused yes from Home leaves its words in the chat field', async () => {
  const { yes_from_afar } = await import('./chat_state')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const { slot_get, slot_release } = await import('./composer_slots')
  const session = 'abcdabcdabcdabcd'
  const answer_id = '11111111-1111-7111-8111-111111111111'
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
    get length() { return values.size },
    key: (index: number) => [...values.keys()][index] ?? null,
  }
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const fetch_before = globalThis.fetch
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: storage, sessionStorage: storage },
  })
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  let posts = 0
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input)
    if (url.startsWith('/api/status')) {
      return json({ protocol: whiteboard_protocol, session, pages: true })
    }
    if (url.includes('/api/whiteboard/chat')) {
      return json({
        protocol: whiteboard_protocol,
        session,
        changes_count: 1,
        answers_count: 1,
        items: [{
          id: answer_id, request_id: '00000000-0001-7000-8000-000000000000',
          kind: 'sketch_notify', include_sketch: false, text: 'Can you check?',
          sketch_hash: null, shapes_count: null, created_at_ms: 1, state: 'updated',
          status: null, reply: 'Shall I proceed?', answer_seq: 1, answered_at_ms: 2,
          canvas_revision: null,
        }],
        messages: [], asked: [], listening: ['Moss'], crew: ['Moss'],
        members: [{ id: 'm-0000000000000001-1', label: 'Moss' }],
      })
    }
    if (url.includes('event/v2')) {
      posts += 1
      return json({ message: 'The agent queue is full.' }, 409)
    }
    throw new Error('unexpected fetch ' + url)
  }) as typeof fetch
  try {
    const outcome = await yes_from_afar(session, answer_id + ':answer', 'Moss')
    expect(outcome.kind).toBe('refused')
    expect(posts).toBe(1)
    const slot = slot_get(session, undefined)
    const kept =
      slot.view.draft.pending?.text ?? slot.view.returned?.send.text ?? slot.view.draft.text
    slot_release(slot)
    expect(kept).toContain('Shall I proceed?')
  } finally {
    globalThis.fetch = fetch_before
    if (before) Object.defineProperty(globalThis, 'window', before)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('a take refused on Retry still waits after a reload', async () => {
  const state = await import('./chat_state')
  expect(typeof state.aside_settle).toBe('function')
  if (typeof state.aside_settle !== 'function') return
  const { draft_empty } = await import('./chat_delivery')
  const { slot_get, slot_keep, slot_release } = await import('./composer_slots')
  const { event_kinds } = await import('../shared/whiteboard')
  const { takes_text } = await import('../shared/take')
  const session = '1234567890abcdef'
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
    get length() { return values.size },
    key: (index: number) => [...values.keys()][index] ?? null,
  }
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: storage, sessionStorage: storage },
  })
  try {
    const request: import('./chat_delivery').Send = {
      kind: event_kinds[0],
      request_id: '00000000-0000-7000-8000-000000000000',
      include_sketch: false,
      text: takes_text([crypto.randomUUID()]),
    }
    const slot = slot_get(session, undefined)
    slot_keep(slot, { ...draft_empty, text: 'typed meanwhile', pending: request, aside: true })
    state.aside_settle({
      slot,
      props: {
        session, online: true, linked: true, editor: null,
        chat: { refresh: () => {} },
      },
    }, request, { ok: false, message: 'The agent queue is full.' })
    expect(slot.view.draft.pending).toEqual(request)
    expect(slot.view.draft.text).toBe('typed meanwhile')
    expect(slot.view.doubt).toBe('The agent queue is full.')
    slot_release(slot)
    const reopened = slot_get(session, undefined)
    expect(reopened.view.draft.pending).toEqual(request)
    expect(reopened.view.draft.text).toBe('typed meanwhile')
    slot_release(reopened)
  } finally {
    if (before) Object.defineProperty(globalThis, 'window', before)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('an older follow copy does not replace unconfirmed words after reload', async () => {
  const { draft_empty } = await import('./chat_delivery')
  const { draft_remote_apply, slot_get, slot_keep, slot_release } = await import('./composer_slots')
  const { follow_apply, follow_empty } = await import('../shared/follow_state')
  const { FollowHub } = await import('./follow_client')
  type RemoteDraft = import('./follow_client').RemoteDraft
  const session = 'feedfeedfeedfeed'
  const values = new Map<string, string>()
  const tabs = new Map<string, string>([['tldraw-sync.follow.writer', 'tab_test_writer']])
  const storage = (kept: Map<string, string>) => ({
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    get length() { return kept.size },
    key: (index: number) => [...kept.keys()][index] ?? null,
  })
  const previous = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
  }
  const fetch_before = globalThis.fetch
  const document = Object.assign(new EventTarget(), { hidden: false })
  const window = Object.assign(new EventTarget(), {
    document, localStorage: storage(values), sessionStorage: storage(tabs),
    setTimeout, clearTimeout,
  })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
  let server = follow_apply(follow_empty(), {
    kind: 'draft', board: session, text: 'two', writer: 'tab_test_writer',
  }).state
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const applied = follow_apply(server, JSON.parse(String(init.body)))
      if (applied.changed) server = applied.state
      return Response.json({ state: server })
    }
    return Response.json(server)
  }) as typeof fetch
  const apply = ({ board, chat, text }: RemoteDraft, initial: boolean) =>
    draft_remote_apply(board, chat, text, initial)
  const next = new FollowHub()
  try {
    const slot = slot_get(session, undefined)
    slot_keep(slot, { ...draft_empty, text: 'one\n\ntwo' }, {}, false)
    slot_release(slot)
    next.on_draft(apply)
    next.enable(true)
    await follow_until(() => next.latest() !== null)
    expect(slot_get(session, undefined).view.draft.text).toBe('one\n\ntwo')

    server = follow_apply(server, {
      kind: 'draft', board: session, text: 'three', writer: 'tab_other_writer',
    }).state
    const later = new FollowHub()
    later.on_draft(apply)
    later.enable(true)
    await follow_until(() => later.latest() !== null)
    expect(slot_get(session, undefined).view.draft.text).toBe('three')
    later.enable(false)
  } finally {
    next.enable(false)
    slot_release(slot_get(session, undefined))
    globalThis.fetch = fetch_before
    if (previous.window) Object.defineProperty(globalThis, 'window', previous.window)
    else Reflect.deleteProperty(globalThis, 'window')
    if (previous.document) Object.defineProperty(globalThis, 'document', previous.document)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

async function follow_until(done: () => boolean) {
  for (let turn = 0; turn < 200 && !done(); turn += 1) await Bun.sleep(2)
}

test('a board with no agent is asked again until its question is answered', async () => {
  await in_sight(async () => {
    const chat = { items: [], changes_count: 1, answers_count: 0, messages: [] }
    const answers: unknown[] = [null, { ...chat, agents: [], listening: [] }]
    let asked = 0
    let shown = 0
    const ask = ((_session: string) => {
      asked += 1
      return Promise.resolve(answers.shift() ?? null)
    }) as Ask
    const reader = chat_reader('0123456789abcdef', false, () => (shown += 1), ask)
    reader.run()
    await Bun.sleep(120)
    expect([asked, shown]).toEqual([1, 0])
    await Bun.sleep(1600)
    expect([asked, shown]).toEqual([2, 1])
    reader.stop()
  })
})

function draft_browser_install() {
  const doc: any = Object.assign(new EventTarget(), { hidden: false })
  const node = (tag: string): any => Object.assign(new EventTarget(), { nodeType: 1,
    tagName: tag.toUpperCase(), nodeName: tag.toUpperCase(), ownerDocument: doc,
    childNodes: [], style: {} })
  doc.createElement = node
  const store = (kept: Map<string, string>) => ({ getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key) })
  const entries: Record<string, unknown> = {
    document: doc, IS_REACT_ACT_ENVIRONMENT: true, HTMLElement: class {}, Element: class {},
    window: Object.assign(new EventTarget(), {
      document: doc, localStorage: store(new Map()), sessionStorage: store(new Map()),
      location: { protocol: 'https:', host: 'x' }, setTimeout, clearTimeout,
      HTMLIFrameElement: class {},
    }),
  }
  for (const [key, value] of Object.entries(entries))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  return { node, restore: () => {
    for (const key of Object.keys(entries)) Reflect.deleteProperty(globalThis, key)
  } }
}

test('settling a waiting request keeps newer field words from another device', async () => {
  const { use_board_chat } = await import('./chat_state')
  const { draft_empty } = await import('./chat_delivery')
  const { slot_get, slot_keep, slot_release } = await import('./composer_slots')
  const { follow_hub } = await import('./follow_client')
  const { follow_apply, follow_empty } = await import('../shared/follow_state')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const session = 'abcdabcdabcdabcd'
  const env = draft_browser_install()
  const request_id = '00000000-0000-7000-8000-000000000000'
  let server = follow_apply(follow_empty(), { kind: 'draft', board: session,
    text: 'newer words', writer: 'tab_device_b' }).state
  const fetch_before = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/api/whiteboard/chat')) {
      return Response.json({
        protocol: whiteboard_protocol, session, changes_count: 1, answers_count: 0,
        items: [{ id: '11111111-1111-4111-8111-111111111111', request_id, kind: 'sketch_notify',
          include_sketch: false, text: 'Yes', sketch_hash: null, shapes_count: null,
          created_at_ms: 1, state: 'queued', status: null, reply: null, answer_seq: null,
          answered_at_ms: null, canvas_revision: null }],
        messages: [], asked: [], listening: [], crew: ['Agent'],
        members: [{ id: 'm-0000000000000001-1', label: 'Agent' }],
      })
    }
    if (init?.method !== 'POST') return Response.json({})
    const applied = follow_apply(server, JSON.parse(String(init.body)))
    if (applied.changed) server = applied.state
    return Response.json({})
  }) as typeof fetch
  const slot = slot_get(session, undefined)
  const pending = { kind: 'sketch_notify' as const, request_id, include_sketch: false, text: 'Yes' }
  slot_keep(slot, { ...draft_empty, aside: true, pending }, {}, false)
  const root = createRoot(env.node('DIV'))
  try {
    follow_hub.enable(true)
    await act(async () => root.render(createElement(function Page() {
      use_board_chat({ session, linked: true, online: true, editor: null, viewing: true }, 'board')
      return null
    })))
    for (let turn = 0; turn < 200 && slot.view.draft.pending !== null; turn += 1)
      await act(async () => Bun.sleep(2))
    expect(slot.view.draft.pending).toBe(null)
    expect(Object.values(server.drafts)[0]?.text).toBe('newer words')
  } finally {
    await act(async () => root.unmount())
    follow_hub.enable(false)
    slot_release(slot)
    globalThis.fetch = fetch_before
    env.restore()
  }
})

test('an unconfirmed send does not overwrite newer words from another device', async () => {
  const { use_board_chat } = await import('./chat_state')
  const { draft_empty } = await import('./chat_delivery')
  const { slot_get, slot_keep, slot_release } = await import('./composer_slots')
  const { follow_hub } = await import('./follow_client')
  const { follow_apply, follow_empty } = await import('../shared/follow_state')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const session = 'abcdabcdabcdabcd'
  const env = draft_browser_install()
  const release = Promise.withResolvers<void>()
  let server = follow_apply(follow_empty(), {
    kind: 'draft', board: session, text: 'newer words', writer: 'tab_device_b',
  }).state
  const fetch_before = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/status')) return Response.json({
      protocol: whiteboard_protocol, session, pages: true,
    })
    if (url.includes('/api/whiteboard/chat')) return Response.json({
      protocol: whiteboard_protocol, session, changes_count: 1, answers_count: 0,
      items: [], messages: [], asked: [], listening: [], crew: ['Agent'],
      members: [{ id: 'm-0000000000000001-1', label: 'Agent' }],
    })
    if (url.includes('/api/whiteboard/event/v2')) {
      await release.promise
      return Response.json({ message: 'Connection lost' }, { status: 500 })
    }
    if (url.includes('/api/follow') && init?.method !== 'POST') return Response.json(server)
    if (init?.method === 'POST') {
      const applied = follow_apply(server, JSON.parse(String(init.body)))
      if (applied.changed) server = applied.state
      return Response.json({ state: server })
    }
    return Response.json({})
  }) as typeof fetch
  const slot = slot_get(session, undefined)
  slot_keep(slot, { ...draft_empty, text: 'older words' }, {}, false)
  let board: ReturnType<typeof use_board_chat> | null = null
  function Page() {
    board = use_board_chat(
      { session, linked: true, online: true, editor: null, viewing: true }, 'board')
    return null
  }
  const root = createRoot(env.node('DIV'))
  const settle = () => act(async () => Bun.sleep(40))
  try {
    await act(async () => root.render(createElement(Page)))
    await settle()
    await act(async () => board!.composer.send())
    follow_hub.enable(true)
    for (let turn = 0; turn < 200 && !follow_hub.latest()?.drafts[session]; turn += 1)
      await act(async () => Bun.sleep(2))
    release.resolve()
    await settle()
    await Bun.sleep(50)
    expect(slot.view.draft.text).toBe('')
    expect(slot.view.draft.pending).not.toBeNull()
    expect(server.drafts[session]?.text).toBe('newer words')
  } finally {
    await act(async () => root.unmount())
    follow_hub.enable(false)
    slot_release(slot)
    globalThis.fetch = fetch_before
    env.restore()
  }
})

test('a kept chat shows no question in a chat left out of the panel', async () => {
  const { chat_kept } = await import('./chat_state')
  const { thread_entries } = await import('./chat_thread')
  const { chat_rooms, lane_entries, reads_none } = await import('./chat_lanes')
  type Asked = import('../shared/board_chat').AskedItem
  const reviewer = { id: 'm-00000000000000ab-2', label: 'Reviewer' }
  const builder = { id: 'm-00000000000000ab-1', label: 'Builder' }
  const chat = {
    items: [], messages: [], asked: [] as Asked[],
    agents: ['Builder', 'Reviewer'], listening: ['Builder', 'Reviewer'],
    answers_count: 0, denied: false, startable: [], starting: null,
    crew: ['Builder', 'Reviewer'], members: [builder, reviewer],
    thinking: {}, gauges: {},
  }
  const of = (lines: readonly Asked[], chats: readonly string[]) => {
    const kept = chat_kept({ ...chat, asked: lines }, chats)
    return thread_entries([], [], 0, [], kept.members, kept.asked)
  }
  const asked: Asked = {
    id: '00000009-0000-4000-8000-000000000000', by: 'Reviewer', to: 'Builder',
    text: "Builder's private question", state: 'queued', reply: null,
    created_at_ms: 1, answered_at_ms: null, prior_answers: 0,
    by_chat: reviewer.id, to_chat: builder.id,
  }
  const entries = of([asked], [reviewer.id])
  expect(lane_entries(entries, 'Reviewer', reads_none).map((e) => e.text)).toEqual([
    "Builder's private question",
  ])
  expect(chat_rooms(entries, [reviewer], reads_none).map((r) => r.lane)).toEqual(['Reviewer'])
  expect(lane_entries(entries, builder.id, reads_none)).toEqual([])
  const both = of([asked], [reviewer.id, builder.id])
  expect(chat_rooms(both, [builder, reviewer], reads_none).map((r) => r.lane).sort()).toEqual([
    'Builder', 'Reviewer',
  ])
  const afar: Asked = {
    id: '0000000a-0000-4000-8000-000000000000', by: 'Reviewer', to: 'Builder',
    text: 'From afar: is the gap 48?', state: 'queued', reply: null,
    created_at_ms: 2, answered_at_ms: null, prior_answers: 0,
    from: 'Elsewhere', to_chat: builder.id,
  }
  const out = of([afar], [reviewer.id])
  expect(chat_rooms(out, [reviewer], reads_none).map((r) => r.lane)).toEqual(['Reviewer'])
  expect(lane_entries(out, 'Builder', reads_none)).toEqual([])
  const shown = of([afar], [reviewer.id, builder.id])
  expect(shown.map((e) => e.type)).toEqual(['asked'])
  expect(lane_entries(shown, 'Builder', reads_none)).toHaveLength(1)
})

test('a confirmed aside reply keeps words typed while it was uncertain', async () => {
  const { use_board_chat } = await import('./chat_state')
  const { slot_get, slot_release } = await import('./composer_slots')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const session = 'abcdabcdabcdabcd'
  const env = draft_browser_install()
  const fetch_before = globalThis.fetch
  let events = 0
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/status')) {
      return Response.json({ protocol: whiteboard_protocol, session, pages: true })
    }
    if (url.includes('/api/whiteboard/chat')) {
      return Response.json({
        protocol: whiteboard_protocol, session, changes_count: 1, answers_count: 0,
        items: [], messages: [], asked: [], listening: [], crew: ['Agent'],
        members: [{ id: 'm-0000000000000001-1', label: 'Agent' }],
      })
    }
    if (url.includes('event/v2')) {
      events += 1
      if (events === 1) return Response.json({ message: 'Connection lost' }, { status: 500 })
      const send = JSON.parse(String(init?.body))
      return Response.json({ ...send, id: 'event-1', sketch_hash: 'abc', state: 'queued',
        created_at_ms: 1 })
    }
    return Response.json({})
  }) as typeof fetch
  let board: ReturnType<typeof use_board_chat> | null = null
  function Page() {
    board = use_board_chat(
      { session, linked: true, online: true, editor: null, viewing: true }, 'board')
    return null
  }
  const root = createRoot(env.node('DIV'))
  const reply = 'Ship it? Yes'
  try {
    await act(async () => root.render(createElement(Page)))
    await act(async () => Bun.sleep(20))
    let kind = ''
    await act(async () => { kind = (await board!.composer.say('Ship it?', 'Yes')).kind })
    expect(kind).toBe('waiting')
    const slot = slot_get(session, undefined)
    await act(async () => { board!.composer.change(reply) })
    expect(slot.view.draft.text).toBe(reply)
    await act(async () => { board!.composer.retry() })
    for (let turn = 0; turn < 200 && slot.view.draft.pending !== null; turn += 1)
      await act(async () => Bun.sleep(2))
    expect(slot.view.draft.pending).toBeNull()
    expect(slot.view.draft.text).toBe(reply)
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = fetch_before
    slot_release(slot_get(session, undefined))
    env.restore()
  }
})

test('a settling Yes keeps newer field words from another device', async () => {
  const { aside_settle } = await import('./chat_state')
  const { draft_empty } = await import('./chat_delivery')
  const slots = await import('./composer_slots')
  const { follow_hub } = await import('./follow_client')
  const { follow_apply, follow_draft_key, follow_empty } = await import('../shared/follow_state')
  const { event_kinds } = await import('../shared/whiteboard')
  const session = 'abcdabcdabcdabcd'
  const chat = 'm-0123456789abcdef-1'
  const request: import('./chat_delivery').Send = {
    kind: event_kinds[0], request_id: '00000000-0000-7000-8000-000000000000',
    include_sketch: false, text: 'Yes', yes_lines: { at: 0, text: 'Yes' },
  }
  const env = draft_browser_install()
  const fetch_before = globalThis.fetch
  const key = follow_draft_key(session, chat)
  let server = follow_apply(follow_hub.latest() ?? follow_empty(), {
    kind: 'draft', board: session, chat, text: 'Yes later', writer: 'tab_device_b',
  }).state
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json(server)
    const applied = follow_apply(server, JSON.parse(String(init.body)))
    if (applied.changed) server = applied.state
    return Response.json({ state: server })
  }) as typeof fetch
  const stop = follow_hub.on_draft(({ board, chat, text }, initial) =>
    slots.draft_remote_apply(board, chat, text, initial),
  )
  const slot = slots.slot_get(session, chat)
  try {
    slots.slot_keep(slot, {
      ...draft_empty, chat, text: 'Yes', yes_field: 'Yes', pending: request, aside: true,
    }, {}, false)
    slots.slot_set(slot, { busy: true })
    follow_hub.enable(true)
    for (let turn = 0; turn < 200 && follow_hub.latest()?.drafts[key]?.text !== 'Yes later';
      turn += 1) await Bun.sleep(2)
    expect(slot.view.draft.text).toBe('Yes')
    aside_settle({
      slot,
      props: { session, online: true, linked: true, editor: null, chat: { refresh: () => {} } },
    }, request, {
      ok: true,
      receipt: { id: 'event-1', state: 'queued', created_at_ms: 1, sketch_hash: '0'.repeat(64) },
    })
    for (let turn = 0; turn < 100 && server.drafts[key]?.text !== ''; turn += 1)
      await Bun.sleep(5)
    expect(slot.view.draft.text).toBe('')
    expect(server.drafts[key]?.text).toBe('Yes later')
  } finally {
    stop()
    follow_hub.enable(false)
    slots.slot_set(slot, { busy: false })
    slots.slot_release(slot)
    globalThis.fetch = fetch_before
    env.restore()
  }
})

test('a refused retry does not overwrite newer field words from another device', async () => {
  const { use_board_chat } = await import('./chat_state')
  const { draft_empty, send_prepare } = await import('./chat_delivery')
  const { slot_get, slot_keep, slot_release } = await import('./composer_slots')
  const { follow_hub } = await import('./follow_client')
  const { follow_apply, follow_empty } = await import('../shared/follow_state')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const session = 'abcdabcdabcdabcd'
  const env = draft_browser_install()
  let server = follow_apply(follow_empty(), {
    kind: 'draft', board: session, text: 'newer words', writer: 'tab_device_b',
  }).state
  const fetch_before = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/status')) {
      return Response.json({ protocol: whiteboard_protocol, session, pages: true })
    }
    if (url.includes('/api/whiteboard/chat')) {
      return Response.json({
        protocol: whiteboard_protocol, session, changes_count: 1, answers_count: 0,
        items: [], messages: [], asked: [], listening: [], crew: ['Agent'],
        members: [{ id: 'm-0000000000000001-1', label: 'Agent' }],
      })
    }
    if (url.includes('/api/whiteboard/event/v2')) {
      return Response.json({ message: 'The agent queue is full.' }, { status: 409 })
    }
    if (url.includes('/api/follow') && init?.method !== 'POST') return Response.json(server)
    if (init?.method === 'POST') {
      const applied = follow_apply(server, JSON.parse(String(init.body)))
      if (applied.changed) server = applied.state
      return Response.json({ state: server })
    }
    return Response.json({})
  }) as typeof fetch
  const slot = slot_get(session, undefined)
  slot_keep(slot, { ...draft_empty, pending: send_prepare('first') }, {}, false)
  let board: ReturnType<typeof use_board_chat> | null = null
  function Page() {
    board = use_board_chat(
      { session, linked: true, online: true, editor: null, viewing: true }, 'board')
    return null
  }
  const root = createRoot(env.node('DIV'))
  try {
    await act(async () => root.render(createElement(Page)))
    follow_hub.enable(true)
    for (let turn = 0; turn < 200 && follow_hub.latest()?.drafts[session]?.text !== 'newer words';
      turn += 1) await act(async () => Bun.sleep(2))
    await act(async () => board!.composer.retry())
    for (let turn = 0; turn < 100 && server.drafts[session]?.text !== 'first'; turn += 1)
      await Bun.sleep(5)
    expect(slot.view.draft.text).toBe('first')
    expect(server.drafts[session]?.text).toBe('newer words')
  } finally {
    await act(async () => root.unmount())
    follow_hub.enable(false)
    slot_release(slot)
    globalThis.fetch = fetch_before
    env.restore()
  }
})

test('a confirmed Yes removes only the reply marked here', async () => {
  const { aside_settle } = await import('./chat_state')
  const { draft_empty, send_prepare } = await import('./chat_delivery')
  const { draft_remote_apply, slot_get, slot_keep, slot_release } =
    await import('./composer_slots')
  type Draft = import('./chat_delivery').Draft
  type Slot = import('./composer_slots').Slot
  const session = 'abcdabcdabcdabcd'
  const env = draft_browser_install()
  const reply = 'Ship it? Yes'
  const request = { ...send_prepare(reply), yes_lines: { at: 0, text: reply } }
  const outcome = {
    ok: true,
    receipt: { id: 'event-1', state: 'queued', created_at_ms: 1, sketch_hash: 'a'.repeat(16) },
  } as const
  const props = {
    session, online: true, linked: true, editor: null, chat: { refresh: () => {} },
  }
  const waiting = (draft: Draft): Draft => ({ ...draft, pending: request, aside: true })
  const settle = (slot: Slot) => {
    aside_settle({ slot, props }, request, outcome)
    const text = slot.view.draft.text
    slot_release(slot)
    return text
  }
  const with_remote = (start: Partial<Draft>, text: string) => {
    const slot = slot_get(session, undefined)
    slot_keep(slot, { ...draft_empty, ...start })
    draft_remote_apply(session, null, text)
    slot_keep(slot, waiting(slot.view.draft))
    return settle(slot)
  }
  const words = `${reply}\n\nfrom another device`
  try {
    expect(with_remote({}, reply)).toBe(reply)
    expect(with_remote({}, words)).toBe(words)

    const auto = slot_get(session, undefined)
    slot_keep(auto, { ...draft_empty, text: reply, yes_field: reply })
    slot_keep(auto, waiting(auto.view.draft))
    expect(settle(auto)).toBe('')

    const same = slot_get(session, undefined)
    slot_keep(same, { ...draft_empty, text: reply, yes_field: reply })
    draft_remote_apply(session, null, reply)
    slot_keep(same, waiting(same.view.draft))
    expect(settle(same)).toBe(reply)

    const replaced = slot_get(session, undefined)
    slot_keep(replaced, { ...draft_empty, text: reply, yes_field: reply })
    draft_remote_apply(session, null, words)
    expect(replaced.view.draft.yes_field).toBeNull()
    slot_keep(replaced, waiting(replaced.view.draft))
    expect(settle(replaced)).toBe(words)
  } finally {
    slot_release(slot_get(session, undefined))
    env.restore()
  }
})

test('a send refused after a split returns its words and refusal to the chat', async () => {
  const { use_board_chat } = await import('./chat_state')
  const { slot_get, slot_release } = await import('./composer_slots')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const session = 'abcdabcdabcdabcd'
  const moss = { id: 'm-1fd877e005778aba-1', label: 'Moss' }
  const pip = { id: 'm-1fd877e005778aba-2', label: 'Pip' }
  const env = draft_browser_install()
  let split = false
  const gates: ReturnType<typeof Promise.withResolvers<Response>>[] = []
  const fetch_before = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/status'))
      return Response.json({ protocol: whiteboard_protocol, session, pages: true })
    if (url.includes('/api/whiteboard/chat')) return Response.json({
      protocol: whiteboard_protocol, session, changes_count: 1, answers_count: 0,
      items: [], messages: [], asked: [], listening: [],
      crew: split ? ['Moss', 'Pip'] : ['Moss'], members: split ? [moss, pip] : [moss],
    })
    if (url.includes('event/v2')) {
      const body = JSON.parse(String(init?.body))
      const gate = Promise.withResolvers<Response>()
      gates.push(gate)
      return gate.promise.then((response) => response.status === 200
        ? Response.json({ ...body, id: 'event-2', sketch_hash: 'abc',
            state: 'queued', created_at_ms: 1 })
        : response)
    }
    return Response.json({})
  }) as typeof fetch
  let board: ReturnType<typeof use_board_chat> | null = null
  function Page() {
    board = use_board_chat(
      { session, linked: true, online: true, editor: null, viewing: true }, 'board')
    return null
  }
  const root = createRoot(env.node('DIV'))
  try {
    await act(async () => root.render(createElement(Page)))
    await act(async () => Bun.sleep(20))
    await act(async () => { board!.composer.change('hello') })
    await act(async () => { board!.composer.send() })
    split = true
    await act(async () => { board!.chat.refresh() })
    for (let turn = 0; turn < 100 && board!.composer.at !== moss.id; turn += 1)
      await act(async () => Bun.sleep(20))
    expect(board!.composer.at).toBe(moss.id)
    await act(async () => { board!.composer.change('another') })
    await act(async () => { board!.composer.send() })
    for (let turn = 0; turn < 100 && gates.length < 2; turn += 1)
      await act(async () => Bun.sleep(20))
    await act(async () => {
      gates[0]!.resolve(Response.json({ message: 'The agent queue is full.' }, { status: 409 }))
      await Bun.sleep(20)
    })
    expect(slot_get(session, moss.id).view.draft.text).toBe('another')
    await act(async () => { gates[1]!.resolve(Response.json({})); await Bun.sleep(40) })
    expect(slot_get(session, moss.id).view.draft.text).toBe('hello')
    expect(slot_get(session, moss.id).view.refusal).toBe('The agent queue is full.')
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = fetch_before
    for (const at of [undefined, moss.id, pip.id]) slot_release(slot_get(session, at))
    env.restore()
  }
})

test('a kept workflow chat with no selected chats leaves unread answers alone', async () => {
  const state = await import('./chat_state')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const session = 'fedcba987654321c'
  const bob = { id: 'm-00000000000000cc-1', label: 'Bob' }
  const env = draft_browser_install()
  window.localStorage.setItem(state.read_key(session), '2')
  const fetch_before = globalThis.fetch
  const full = {
    protocol: whiteboard_protocol, session, changes_count: 1, answers_count: 5,
    items: [{
      id: '00000005-0000-4000-8000-000000000000',
      request_id: '00000005-0000-7000-8000-000000000000', kind: 'sketch_notify',
      include_sketch: false, text: 'Job five', sketch_hash: null, shapes_count: null,
      created_at_ms: 5000, state: 'updated', status: null, reply: 'Done five.',
      answer_seq: 5, answered_at_ms: 5001, canvas_revision: null, claim: bob,
    }],
    messages: [], asked: [], listening: ['Bob'], crew: ['Bob'], members: [bob],
    agents: ['Bob'], startable: [],
  }
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/whiteboard/chat') && !url.includes('since=')) {
      return Response.json(full)
    }
    if (url.includes('/api/whiteboard/chat')) return Response.json({ ...full, items: null })
    return Response.json({})
  }) as typeof fetch
  let board: ReturnType<typeof state.use_board_chat> | null = null
  let items: unknown = null
  function Page() {
    board = state.use_board_chat(
      { session, linked: true, online: true, editor: null, viewing: true, chats: [] },
      'sheet',
    )
    items = board.chat.items
    return null
  }
  const root = createRoot(env.node('DIV'))
  try {
    await act(async () => root.render(createElement(Page)))
    for (let turn = 0; turn < 100 && items === null; turn += 1) {
      await act(async () => Bun.sleep(2))
    }
    await act(async () => Bun.sleep(20))
    expect(state.reads_stored(session).all).toBe(2)
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = fetch_before
    env.restore()
  }
})

test('a departed chat still names the agents that are here', async () => {
  const { Window } = await import('happy-dom')
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const { lane_key } = await import('./agent_open')
  const { ChatPane } = await import('./chat_pane')
  const { use_board_chat } = await import('./chat_state')
  const session = '0123456789abcdef', ash = 'm-00000000000000ab-9'
  const moss = { id: 'm-00000000000000ab-1', label: 'Moss' }
  const next = { id: 'm-00000000000000ab-2', label: 'Next683' }
  const win = new Window({ url: 'http://localhost/' })
  const globals: Record<string, unknown> = { window: win, document: win.document,
    navigator: win.navigator, HTMLElement: win.HTMLElement, Element: win.Element,
    Node: win.Node, ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver,
    getComputedStyle: win.getComputedStyle, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (n: number) => clearTimeout(n) }
  const saved = Object.entries(globals).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  const fetch_before = globalThis.fetch
  win.localStorage.setItem(lane_key(session), ash)
  const base = { protocol: whiteboard_protocol, session, changes_count: 1, answers_count: 1,
    listening: ['Moss'], crew: ['Moss', 'Next683'], agents: ['Moss', 'Next683'],
    members: [moss, next], startable: ['Claude'], thinking: {}, gauges: {} }
  const item = { id: '11111111-1111-7111-8111-111111111111',
    request_id: '00000000-0001-7000-8000-000000000000', kind: 'sketch_notify',
    include_sketch: false, text: 'Draw a plan', sketch_hash: null, shapes_count: null,
    created_at_ms: 1, state: 'updated', status: null, reply: 'Plan is drawn.', answer_seq: 1,
    answered_at_ms: 2, canvas_revision: null, claim: { id: ash, label: 'Ash' } }
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/whiteboard/chat')) {
      return Response.json(url.includes('since=')
        ? { ...base, items: null, messages: [], asked: [] }
        : { ...base, items: [item], messages: [], asked: [] })
    }
    if (url.includes('/api/features')) return Response.json({ features: {} })
    if (url.includes('/api/status')) {
      return Response.json({ session, linked: true, protocol: whiteboard_protocol, pages: true })
    }
    return Response.json({ protocol: whiteboard_protocol, session, items: null })
  }) as typeof fetch
  function Page() {
    const talk = use_board_chat(
      { session, linked: true, online: true, editor: null, viewing: true }, 'board')
    return createElement(ChatPane, {
      role: 'draw', title: 'Plans', linked: true, online: true, ...talk, onOpenCanvas() {} })
  }
  const box = win.document.createElement('div')
  win.document.body.appendChild(box)
  const root = createRoot(box as unknown as Element)
  try {
    await act(async () => root.render(createElement(Page)))
    await act(async () => { await new Promise((done) => setTimeout(done, 40)) })
    expect(box.textContent).toContain('Ash has left this chat')
    expect(box.textContent).toContain('Moss')
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = fetch_before
    win.close()
    for (const [key, prior] of [...saved].reverse()) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('a confirmed request does not return after the chat journal evicts it', async () => {
  const { use_board_chat } = await import('./chat_state')
  const { thread_entries } = await import('./chat_thread')
  const { slot_get, slot_release } = await import('./composer_slots')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const session = 'abcdabcdabcdabcd', event_id = '11111111-1111-4111-8111-111111111111'
  const env = draft_browser_install()
  const state = {
    request_id: '', changes_count: 1,
    items: [] as import('../shared/board_chat').ChatItem[],
  }
  const fetch_before = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/status')) {
      return Response.json({ protocol: whiteboard_protocol, session, pages: true })
    }
    if (url.includes('/api/whiteboard/chat')) return Response.json({
      protocol: whiteboard_protocol, session, changes_count: state.changes_count,
      answers_count: 0, items: state.items, messages: [], asked: [],
      listening: [], crew: ['Agent'], members: [initial_member] })
    if (url.includes('/api/whiteboard/event/v2')) {
      const sent = JSON.parse(String(init?.body))
      state.request_id = sent.request_id
      return Response.json({ id: event_id, kind: sent.kind, request_id: state.request_id,
        text: sent.text, include_sketch: false, sketch_hash: '0123456789abcdef',
        created_at_ms: 1, state: 'queued' })
    }
    return Response.json({})
  }) as typeof fetch
  let board: ReturnType<typeof use_board_chat> | null = null
  function Page() {
    board = use_board_chat(
      { session, linked: true, online: true, editor: null, viewing: true }, 'board')
    return null
  }
  const root = createRoot(env.node('DIV'))
  const settle = () => act(async () => Bun.sleep(10))
  const locals = () => thread_entries(state.items, board!.composer.locals, null).length
  try {
    await act(async () => root.render(createElement(Page)))
    await settle()
    await act(async () => {
      expect((await board!.composer.aside('once', undefined, () => {})).kind).toBe('sent')
    })
    expect(locals()).toBe(1)
    state.changes_count += 1
    state.items = [{
      id: event_id, request_id: state.request_id, kind: 'sketch_notify',
      include_sketch: false, text: 'once', sketch_hash: null, shapes_count: null,
      created_at_ms: 1, state: 'queued', status: null, reply: null, answer_seq: null,
      answered_at_ms: null, canvas_revision: null,
    }]
    await act(async () => board!.chat.refresh())
    await settle()
    expect(locals()).toBe(1)
    state.changes_count += 1
    state.items = []
    await act(async () => board!.chat.refresh())
    await settle()
    expect(locals()).toBe(0)
  } finally {
    await act(async () => root.unmount())
    slot_release(slot_get(session, undefined))
    globalThis.fetch = fetch_before
    env.restore()
  }
})

test('a refused retry keeps a selection when a later voice was recorded', async () => {
  const { request_handed_back } = await import('./chat_state')
  const { draft_empty, send_prepare } = await import('./chat_delivery')
  const session = 'abcdabcdabcdabcd'
  const selection = { session, ids: ['shape:a'], hash: 'a'.repeat(16) }
  const voice = {
    session, type: 'audio/webm' as const, seconds: 1, audio: btoa('\x1a\x45\xdf\xa3'),
  }
  const request = { ...send_prepare('look'), selection }
  const field = { ...draft_empty, pending: request, voice }
  expect(request_handed_back(field, request, 'look')).toBeNull()
})

test('a carry into a busy chat keeps the words and stays in the chat', async () => {
  const { use_board_chat } = await import('./chat_state')
  const { slot_get, slot_release } = await import('./composer_slots')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const session = '0123456789abcdef'
  const moss = { id: 'm-00000000000000ab-1', label: 'Moss' }
  const pip = { id: 'm-00000000000000ab-2', label: 'Pip' }
  const base = { protocol: whiteboard_protocol, session, changes_count: 1, answers_count: 0,
    items: [], messages: [], asked: [], listening: ['Moss', 'Pip'], crew: ['Moss', 'Pip'],
    agents: ['Moss', 'Pip'], members: [moss, pip], startable: [], thinking: {}, gauges: {} }
  const gate = Promise.withResolvers<Response>()
  const env = draft_browser_install()
  const fetch_before = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/whiteboard/chat')) return Response.json(base)
    if (url.includes('/api/status')) return Response.json({
      session, linked: true, protocol: whiteboard_protocol, pages: true,
    })
    if (url.includes('event/v2')) return gate.promise
    return Response.json({})
  }) as typeof fetch
  let talk: ReturnType<typeof use_board_chat> | null = null
  function Page() {
    talk = use_board_chat(
      { session, linked: true, online: true, editor: null, viewing: true }, 'board')
    return null
  }
  const root = createRoot(env.node('DIV'))
  try {
    await act(async () => root.render(createElement(Page)))
    await act(async () => Bun.sleep(30))
    await act(async () => talk!.lane_set('Pip'))
    await act(async () => { talk!.composer.change('busy'); talk!.composer.send() })
    for (let turn = 0; turn < 100 && !slot_get(session, pip.id).view.busy; turn += 1)
      await act(async () => Bun.sleep(2))
    expect(slot_get(session, pip.id).view.busy).toBe(true)
    await act(async () => talk!.lane_set('Moss'))
    let carried: unknown = true
    await act(async () => { carried = talk!.composer.carry('Pip', 'hello') })
    expect(carried).toBe(false)
    expect(slot_get(session, moss.id).view.draft.text).toBe('')
    expect(talk!.lane).toBe('Moss')
  } finally {
    gate.resolve(Response.json({ message: 'The agent queue is full.' }, { status: 409 }))
    await act(async () => root.unmount())
    slot_release(slot_get(session, moss.id))
    slot_release(slot_get(session, pip.id))
    globalThis.fetch = fetch_before
    env.restore()
  }
})

async function aside_refusal_keeps_recording(
  slot: import('./composer_slots').Slot,
  session: string,
) {
  const { aside_settle } = await import('./chat_state')
  const { draft_empty, send_prepare } = await import('./chat_delivery')
  const { slot_keep } = await import('./composer_slots')
  const voice = {
    session, type: 'audio/webm' as const, seconds: 2, audio: 'AA==', peaks: [10, 20],
  }
  const strip = { seconds: 2, levels: [50, 60, 0, 70], pauses: [2] }
  const request = send_prepare('Ship it? Yes')
  slot_keep(slot, { ...draft_empty, voice, strip, pending: request, aside: true })
  aside_settle({
    slot,
    props: { session, online: true, linked: true, editor: null, chat: { refresh: () => {} } },
  }, request, { ok: false, message: 'The agent queue is full.' })
  expect(slot.view.draft.strip).toEqual(strip)
}

test('a refused aside keeps its selection, picture and recording ready again', async () => {
  const { use_board_chat } = await import('./chat_state')
  const { slot_get, slot_release } = await import('./composer_slots')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const session = 'abcdabcdabcdabcd'
  const selection = { session, ids: ['shape:a'], hash: 'a'.repeat(16) }
  const crop = { session, png: 'AA', width: 1, height: 1 }
  const env = draft_browser_install()
  let events = 0
  const fetch_before = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/status')) {
      return Response.json({ protocol: whiteboard_protocol, session, pages: true })
    }
    if (url.includes('/api/whiteboard/chat')) return Response.json({
      protocol: whiteboard_protocol, session, changes_count: 1, answers_count: 0,
      items: [], messages: [], asked: [], listening: [], crew: ['Agent'],
      members: [initial_member] })
    if (url.includes('/api/whiteboard/event/')) {
      events += 1
      return Response.json(
        { message: events === 1 ? 'Connection lost' : 'The agent queue is full.' },
        { status: events === 1 ? 500 : 409 },
      )
    }
    return Response.json({})
  }) as typeof fetch
  let board: ReturnType<typeof use_board_chat> | null = null
  function Page() {
    board = use_board_chat(
      { session, linked: true, online: true, editor: null, viewing: true }, 'board')
    return null
  }
  const root = createRoot(env.node('DIV'))
  try {
    await act(async () => root.render(createElement(Page)))
    await act(async () => Bun.sleep(20))
    let kind = ''
    await act(async () => {
      kind = (await board!.composer.aside('', selection, () => undefined)).kind
    })
    expect(kind).toBe('waiting')
    const slot = slot_get(session, undefined)
    await act(async () => { board!.composer.retry() })
    for (let turn = 0; turn < 200 && slot.view.draft.pending !== null; turn += 1)
      await act(async () => Bun.sleep(2))
    expect(slot.view.draft.pending).toBeNull()
    expect(slot.view.draft.selection).toEqual(selection)
    expect(slot.view.returned?.message).toBe('The agent queue is full.')
    await act(async () => { board!.composer.attach({ selection: undefined, preview: undefined }) })
    events = 2
    await act(async () => {
      kind = (await board!.composer.aside('', undefined, () => undefined, crop)).kind
    })
    expect(kind).toBe('refused')
    expect(slot.view.draft.pending).toBeNull()
    expect(slot.view.draft.crop).toEqual(crop)
    await act(async () => { await aside_refusal_keeps_recording(slot, session) })
  } finally {
    await act(async () => root.unmount())
    slot_release(slot_get(session, undefined))
    globalThis.fetch = fetch_before
    env.restore()
  }
})

test('a refused held Yes reply is sent once from the restored field', async () => {
  const { use_board_chat } = await import('./chat_state')
  const { slot_get, slot_release } = await import('./composer_slots')
  const { yes_hold } = await import('./chat_yes')
  const { yes_reply } = await import('../shared/answer_yes')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const session = 'dcdcdcdcdcdcdcdc'
  const moss = { id: 'm-0000000000000001-1', label: 'Moss' }
  const asks = [{ text: 'Alpha' }, { text: 'Beta' }]
  const picks = [0, 1]
  const reply = yes_reply(asks, picks)
  const env = draft_browser_install()
  const sent: string[] = []
  const fetch_before = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/status')) {
      return Response.json({ protocol: whiteboard_protocol, session, pages: true })
    }
    if (url.includes('/api/whiteboard/chat')) {
      return Response.json({
        protocol: whiteboard_protocol, session, changes_count: 2, answers_count: 1,
        items: [], asked: [], listening: ['Moss'], crew: ['Moss'], agents: ['Moss'],
        members: [moss],
        messages: [{
          author: moss, text: 'asks:\n1. Alpha\n2. Beta', answer_seq: 1, created_at_ms: 1,
        }],
      })
    }
    if (url.includes('/api/whiteboard/event')) {
      const body = JSON.parse(String(init?.body)) as { text?: string }
      if (body.text !== undefined) sent.push(body.text)
      return Response.json({ message: 'The agent queue is full.' }, { status: 409 })
    }
    return Response.json({})
  }) as typeof fetch
  let board: ReturnType<typeof use_board_chat> | null = null
  function Page() {
    board = use_board_chat(
      { session, linked: true, online: true, editor: null, viewing: true }, 'board')
    return null
  }
  const root = createRoot(env.node('DIV'))
  try {
    await act(async () => root.render(createElement(Page)))
    await act(async () => Bun.sleep(40))
    const open = {
      key: 'agent:1', asks, by: moss.label, row: 'agent:1', aside: false, passed: false,
    }
    yes_hold(session, open, picks)
    let kind = ''
    await act(async () => { kind = (await board!.composer.yes(open, picks)).kind })
    expect(kind).toBe('refused')
    expect(slot_get(session, undefined).view.draft.text).toBe(reply)
    await act(async () => { board!.composer.send() })
    for (let turn = 0; turn < 200 && sent.length < 2; turn += 1) {
      await act(async () => Bun.sleep(2))
    }
    expect(sent[1]).toBe(reply)
  } finally {
    await act(async () => root.unmount())
    slot_release(slot_get(session, undefined))
    globalThis.fetch = fetch_before
    env.restore()
  }
})
