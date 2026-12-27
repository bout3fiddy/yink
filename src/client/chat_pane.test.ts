import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import { whiteboard_protocol } from '../shared/whiteboard'
import { ChatPane } from './chat_pane'
import { use_board_chat } from './chat_state'

const moss = { id: 'm-aaaaaaaaaaaaaaaa-1', label: 'Moss' }
const session = '0123456789abcdef'
function install_browser(win: Window) {
  const values: Record<string, unknown> = {
    window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement,
    Element: win.Element, Node: win.Node, ResizeObserver: win.ResizeObserver,
    MutationObserver: win.MutationObserver, getComputedStyle: win.getComputedStyle,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (n: number) => clearTimeout(n), IS_REACT_ACT_ENVIRONMENT: true,
  }
  return Object.entries(values).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
}

function Harness({ present }: { present: boolean }) {
  const talk = use_board_chat(
    { session, linked: present, online: true, editor: null, viewing: true }, 'board',
  )
  return createElement(ChatPane, {
    role: 'draw', title: 'Plans', linked: present, online: true, ...talk, onOpenCanvas() {},
  })
}

test('an answer offers no pressable questions once its asking agent has left', async () => {
  const win = new Window({ url: 'http://localhost/' })
  const saved = install_browser(win)
  const fetch_before = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/whiteboard/chat') && !url.includes('since=')) {
      return Response.json({
        protocol: whiteboard_protocol, session, changes_count: 1, answers_count: 1,
        listening: ['Moss'], startable: ['Moss'], messages: [], asked: [],
        items: [{
          id: '11111111-1111-7111-8111-111111111111',
          request_id: '00000000-0001-7000-8000-000000000000',
          kind: 'sketch_notify', include_sketch: false, text: 'Draw it', sketch_hash: null,
          shapes_count: null, created_at_ms: 1, state: 'updated', status: null,
          reply: 'Done.\n\nAsks:\n1. Shall I proceed?', answer_seq: 1, answered_at_ms: 2,
          canvas_revision: null, claim: moss,
        }],
      })
    }
    if (url.includes('/api/features')) return Response.json({ features: { yes_thumbs: true } })
    if (url.includes('/api/status')) return Response.json({
      session, linked: false, protocol: whiteboard_protocol, pages: true,
    })
    return Response.json({ protocol: whiteboard_protocol, session, items: null })
  }) as typeof fetch
  const box = win.document.createElement('div')
  const root = createRoot(box as unknown as Element)
  try {
    await act(async () => root.render(createElement(Harness, { present: false })))
    await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
    const thumbs = [...box.querySelectorAll('button')].filter(
      (one) => !one.disabled && /^(Yes|No):/.test(one.getAttribute('aria-label') ?? ''),
    )
    expect(box.textContent).toContain('Shall I proceed?')
    expect(thumbs.length).toBe(0)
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
