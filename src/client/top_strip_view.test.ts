import { expect, test } from 'bun:test'
import { act, createElement, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import { ChatAttachment, use_attachment } from './chat_attachment'
import type { ChatProps } from './chat_pane'
import { TopStrip, use_strip } from './top_strip_view'

const board = '0123456789abcdef'
const chat = {
  role: 'draw',
  composer: {
    selection: undefined, crop: undefined, pending: null, preview: undefined, readable: true,
    busy: false, voice: undefined, film: { choose() {} }, attach() {}, picture_add() {},
  },
  composer_props: { editor: undefined, session: board, linked: true },
} as unknown as ChatProps
const Attach = (props: ChatProps) =>
  createElement(ChatAttachment, { ...props, attachment: use_attachment(props) })
function Page() {
  const toggle = useRef<HTMLButtonElement>(null)
  const strip = use_strip(board, false, toggle)
  const row = createElement(TopStrip, {
    board, toggle, open: strip.open, title: 'Notes', project: null, rail: 'board-rail',
    onUnfold: strip.unfold, onBoards: () => {}, onPlace: () => {},
  })
  return createElement(
    'div', null, createElement('div', { className: 'headline' }, row), createElement(Attach, chat),
  )
}
function browser_install() {
  const win = new Window({ url: `http://localhost/s/${board}` })
  const values: Record<string, unknown> = {
    window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement,
    Element: win.Element, Node: win.Node, KeyboardEvent: win.KeyboardEvent, Event: win.Event,
    getComputedStyle: win.getComputedStyle.bind(win), IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (fn: () => void) => (fn(), 0), cancelAnimationFrame: () => {},
  }
  const saved = Object.entries(values).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  return () => {
    win.close()
    for (const [key, prior] of saved)
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
  }
}
test('Escape in an open menu or dialog keeps the open top strip open', async () => {
  const restore = browser_install()
  const box = document.body.appendChild(document.createElement('div'))
  const root = createRoot(box as unknown as Element)
  const click = (selector: string) =>
    act(async () => (document.querySelector(selector) as unknown as HTMLElement).click())
  const escape = () =>
    act(async () =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    )
  try {
    await act(async () => root.render(createElement(Page)))
    await click('[aria-label="Menu"]')
    await click('[aria-label="Add attachment"]')
    expect(document.querySelector('[role="menu"]')).not.toBeNull()
    await escape()
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(document.querySelector('.headline [aria-label="Boards"]')).not.toBeNull()
    const dialog = document.createElement('dialog')
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); dialog.close() })
    document.body.appendChild(dialog).showModal()
    await escape()
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    expect(dialog.open).toBe(false)
    expect(document.querySelector('.headline [aria-label="Boards"]')).not.toBeNull()
  } finally {
    await act(async () => root.unmount())
    restore()
  }
})
