import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import { whiteboard_protocol } from '../shared/whiteboard'
import type { ChatResponse } from '../shared/board_chat'
import type { Ask } from '../shared/board_asks'
import { AskSheet } from './ask_sheet'

const board = '0123456789abcdef'
const sage = { id: 'm-aaaaaaaaaaaaaaaa-1', label: 'Sage' }
const fennel = { id: 'm-bbbbbbbbbbbbbbbb-2', label: 'Fennel', chat: sage.id }
const id = '11111111-1111-7111-8111-111111111111'

test('an ask agent sharing its chat is not shown as gone', async () => {
  const win = new Window({ url: 'http://localhost/' })
  const values = {
    window: win, document: win.document, navigator: win.navigator,
    HTMLElement: win.HTMLElement, Element: win.Element, IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: win.ResizeObserver, getComputedStyle: win.getComputedStyle,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (n: number) => clearTimeout(n),
  }
  const saved = Object.entries(values).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  const fetch_before = globalThis.fetch
  const chat = {
    protocol: whiteboard_protocol, session: board, changes_count: 1, answers_count: 1,
    items: [{
      id, request_id: '00000000-0001-7000-8000-000000000000', kind: 'sketch_notify',
      include_sketch: false, text: 'Hello', sketch_hash: null, shapes_count: null,
      created_at_ms: 1, state: 'updated', status: null, reply: 'Done.', answer_seq: 1,
      answered_at_ms: 2, canvas_revision: null, claim: fennel,
    }],
    messages: [], asked: [], agents: ['Sage', 'Fennel'], listening: ['Sage', 'Fennel'],
    crew: ['Sage', 'Fennel'], members: [sage, fennel],
  } as ChatResponse
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    String(input).includes('/api/whiteboard/chat')
      ? Response.json(chat)
      : String(input).startsWith('/api/features')
        ? Response.json({ features: { ask_reply: true } })
        : Response.json({ session: board, linked: true })
  ) as typeof fetch
  const ask: Ask = {
    board, id, title: 'Do the thing', state: 'check', who: 'Fennel', page: null,
    page_name: null, at_ms: 1, ended_ms: 2, seq: 1, chat: sage.id,
  }
  const box = win.document.createElement('div')
  const root = createRoot(box as unknown as Element)
  try {
    await act(async () => {
      root.render(createElement(AskSheet, {
        ask, asks: [ask],
        list: [{ id: board, name: 'Plans', named_by: 'person', created_at_ms: 1 }],
        untickable: () => false, onOpen() {}, onTick() {}, onChoose() {},
      }))
    })
    await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
    expect(box.textContent).not.toContain('has left this chat')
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

const visual = '```visual\n' + JSON.stringify({ root: 'a', elements: { a: { type: 'Ask',
  props: { ask: 'Go live?' } } } }) + '\n```'
type Claim = { id: string; label: string; chat: string }
function again_fetch(case_now: () => { session: string; claim?: Claim }, posts: string[]) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { claim, session } = case_now()
    const several = session === '1123456789abcdef'
    if (String(input).includes('/api/whiteboard/chat')) return Response.json({
      protocol: whiteboard_protocol, session, changes_count: 1, answers_count: 1,
      items: [{ id, request_id: '00000000-0001-7000-8000-000000000000', kind: 'sketch_notify',
        created_at_ms: 1, state: 'updated', status: null, answer_seq: 1, answered_at_ms: 2,
        text: 'Hello', include_sketch: false, reply: `Done.\n\n${visual}`, sketch_hash: null,
        shapes_count: null, canvas_revision: null,
        ...(claim !== undefined && { claim }) }],
      messages: [], asked: [], agents: several ? ['Sage', 'Tan'] : ['Sage'],
      listening: several ? ['Sage', 'Tan'] : ['Sage'], crew: several ? ['Sage', 'Tan'] : ['Sage'],
      members: several ? [sage, { id: 'm-eeeeeeeeeeeeeeee-5', label: 'Tan' }] : [sage],
    })
    if (String(input).startsWith('/api/features')) return Response.json({ features: {
      ask_reply: true, yes_thumbs: true, chat_visuals: true, chat_builds: true } })
    if (String(input).includes('/api/whiteboard/event/v2')) {
      posts.push(String(init?.body ?? ''))
      return Response.json({ id, state: 'updated', created_at_ms: 3 })
    }
    return Response.json({ session, linked: true, protocol: whiteboard_protocol, pages: true })
  }) as typeof fetch
}
// A visual in an answer sends by the sheet only while the agent the chat says has the ask is in
// it: one gone, one unclaimed among several, and one like-named late, none send.
test('a visual answer sends only while the ask agent is in the chat', async () => {
  let state: { session: string; claim?: Claim } = { session: board }
  const posts: string[] = []
  const fetch_stored = globalThis.fetch
  const win = new Window({ url: 'http://localhost/' })
  const values = {
    fetch: fetch_stored, window: win, document: win.document, navigator: win.navigator,
    HTMLElement: win.HTMLElement, Element: win.Element, IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: win.ResizeObserver, getComputedStyle: win.getComputedStyle,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (n: number) => clearTimeout(n),
  }
  const saved = Object.entries(values).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  }).reverse()
  globalThis.fetch = again_fetch(() => state, posts)
  try {
    for (const each of [
      { session: board, claim: fennel, who: 'Fennel' }, { session: '1123456789abcdef', who: null },
      { session: '2123456789abcdef', claim: { id: 'm-dddddddddddddddd-4', label: 'Sage',
        chat: sage.id } as Claim, who: 'Sage' },
      { session: '2223456789abcdef', claim: sage, who: 'Sage' },
    ] as readonly { session: string; who: string | null; claim?: Claim }[]) {
      state = { session: each.session, claim: 'claim' in each ? each.claim : undefined }
      const box = win.document.createElement('div')
      const root = createRoot(box as unknown as Element)
      const ask: Ask = { board: each.session, id, title: 'Do the thing', state: 'check',
        who: each.who, page: null, page_name: null, at_ms: 1, ended_ms: 2, seq: 1, chat: fennel.id }
      await act(async () => {
        root.render(createElement(AskSheet, { ask, asks: [ask],
          list: [{ id: each.session, name: 'Plans', named_by: 'person', created_at_ms: 1 }],
          untickable: () => false, onOpen() {}, onTick() {}, onChoose() {} }))
      })
      await act(async () => { await new Promise((done) => setTimeout(done, 120)) })
      const yes = box.querySelector('button[aria-label^="Yes:"]') as HTMLButtonElement | null
      if (yes !== null) await act(async () => { yes.click() })
      await act(async () => { await new Promise((done) => setTimeout(done, 120)) })
      expect(posts).toEqual(each.claim === sage ? [expect.stringContaining('Go live? Yes')] : [])
      if (each.who === 'Fennel') expect(box.textContent).toContain('has left this chat')
      await act(async () => { root.unmount() })
    }
  } finally {
    for (const [key, prior] of saved) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('a reopened ask sheet shows the answer its questions were given', async () => {
  const win = new Window({ url: 'http://localhost/' })
  const values = {
    window: win, document: win.document, navigator: win.navigator,
    HTMLElement: win.HTMLElement, Element: win.Element, IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: win.ResizeObserver, getComputedStyle: win.getComputedStyle,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (n: number) => clearTimeout(n),
  }
  const saved = Object.entries(values).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  const fetch_before = globalThis.fetch
  const question = 'Should I add a legend?'
  const answered = {
    id: '22222222-2222-7222-8222-222222222222', request_id: null, kind: 'sketch_notify',
    include_sketch: false, text: `${question} No`, sketch_hash: null, shapes_count: null,
    created_at_ms: 3, state: 'updated', status: null, reply: null, answer_seq: null,
    answered_at_ms: null, canvas_revision: null, claim: sage, prior_answers: 1,
  }
  const chat = {
    protocol: whiteboard_protocol, session: board, changes_count: 2, answers_count: 1,
    items: [{
      id, request_id: null, kind: 'sketch_notify', include_sketch: false, text: 'Hello',
      sketch_hash: null, shapes_count: null, created_at_ms: 1, state: 'updated', status: null,
      reply: `Done.\n\nAsks:\n1. ${question}`, answer_seq: 1, answered_at_ms: 2,
      canvas_revision: null, claim: sage,
    }, answered],
    messages: [], asked: [], agents: ['Moss'], listening: ['Moss'], crew: ['Moss'],
    members: [{ id: 'm-cccccccccccccccc-3', label: 'Moss' }],
  } as ChatResponse
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('/api/whiteboard/chat')) return Response.json(chat)
    if (String(input).startsWith('/api/features')) {
      return Response.json({ features: { ask_reply: true, yes_thumbs: true } })
    }
    return Response.json({ session: board, linked: true })
  }) as typeof fetch
  const ask: Ask = {
    board, id, title: 'Do the thing', state: 'check', who: 'Sage', who_id: sage.id,
    page: null, page_name: null, at_ms: 1, ended_ms: 2, seq: 1, chat: null,
  }
  const box = win.document.createElement('div')
  const root = createRoot(box as unknown as Element)
  try {
    await act(async () => {
      root.render(createElement(AskSheet, {
        ask, asks: [ask],
        list: [{ id: board, name: 'Plans', named_by: 'person', created_at_ms: 1 }],
        untickable: () => false, onOpen() {}, onTick() {}, onChoose() {},
      }))
    })
    await act(async () => { await new Promise((r) => setTimeout(r, 80)) })
    const line = box.querySelector('.yes__line')
    expect(line?.textContent).toContain(question)
    const labels = [...(line?.querySelectorAll('[aria-label]') ?? [])]
      .map((part) => part.getAttribute('aria-label') ?? '')
    expect(labels).toContain('No')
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
