import { expect, jest, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import type { Workflow } from '../shared/workflows'
import { WorkflowChat } from './workflow_chat'
const board = '0123456789abcdef'
const workflow = {
  id: '1111111111111111', name: 'Release check', board, recipe: 'Check.', schedule: null,
  created_at_ms: 1, chats: [],
} as Workflow
const typed = { current: () => false }
function install() {
  jest.useFakeTimers()
  const win = new Window({ url: 'http://localhost/' })
  win.setTimeout = setTimeout as never
  win.clearTimeout = clearTimeout as never
  const values: Record<string, unknown> = {
    window: win, document: win.document, navigator: win.navigator,
    HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node,
    Event: win.Event, MouseEvent: win.MouseEvent, KeyboardEvent: win.KeyboardEvent,
    PointerEvent: win.PointerEvent, CustomEvent: win.CustomEvent, DOMRect: win.DOMRect,
    ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver,
    IntersectionObserver: win.IntersectionObserver, IS_REACT_ACT_ENVIRONMENT: true,
    getComputedStyle: win.getComputedStyle,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (n: number) => clearTimeout(n),
  }
  const saved = Object.entries(values).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  return {
    win,
    restore() {
      for (const [key, prior] of [...saved].reverse()) {
        if (prior) Object.defineProperty(globalThis, key, prior)
        else Reflect.deleteProperty(globalThis, key)
      }
      jest.useRealTimers()
    },
  }
}
function Harness({ open }: { open: boolean }) {
  const sheet = { open, line: null, close() {}, pull: true, away() {} }
  return createElement(WorkflowChat, {
    workflow, why: { kind: 'edit' }, sheet, back() {}, open_board() {}, typed,
  })
}
test('a closed workflow chat stops asking the board for its status', async () => {
  const env = install()
  const fetch_before = globalThis.fetch
  let status_calls = 0
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).startsWith('/api/status')) return new Response('', { status: 500 })
    status_calls += 1
    return Response.json({ session: board, linked: true })
  }) as typeof fetch
  const box = env.win.document.createElement('div')
  env.win.document.body.appendChild(box)
  const root = createRoot(box as unknown as Element)
  const settle = () => act(async () => { for (let n = 8; n > 0; n -= 1) await Promise.resolve() })
  try {
    await act(async () => root.render(createElement(Harness, { open: true })))
    await settle()
    expect(box.querySelector('[data-sheet="workflow-chat"]')).not.toBeNull()
    expect(status_calls).toBeGreaterThan(0)
    const before = status_calls
    await act(async () => root.render(createElement(Harness, { open: false })))
    await settle()
    await act(async () => { jest.advanceTimersByTime(2000) })
    await settle()
    expect(status_calls).toBe(before)
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = fetch_before
    env.restore()
  }
})
