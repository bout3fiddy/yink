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
