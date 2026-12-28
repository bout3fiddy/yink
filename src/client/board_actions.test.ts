import { expect, test } from 'bun:test'
import { act, createElement, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import { BoardActions } from './board_actions'
import { RailOpenContext } from './home_place'
import { InviteSheet } from './multiplayer_owner'

const invite = { code: 'abc', expires_ms: 60_000, url: 'http://10.0.0.5:1234/?guest=abc' }

function Harness() {
  const [invite_open, invite_open_set] = useState(false), [row, row_set] = useState(true)
  const link = useRef<HTMLAnchorElement>(null), toggle = useRef<HTMLButtonElement>(null)
  const extra = [{ icon: null, label: 'Invite', disabled: false, run: () => invite_open_set(true) }]
  const opener = { toggle, rail: 'board-rail', open: false, narrow: true, waiting: 0, onOpen() {} }
  return createElement(RailOpenContext.Provider, { value: opener },
    createElement('div', null,
      createElement('button', { ref: toggle }, 'Boards'),
      row && createElement(BoardActions, {
        session: { id: '0123456789abcdef', name: 'Plans', named_by: 'person', created_at_ms: 1 },
        extra, open: true, onOpen() {}, link, onRename() {}, onRemove() {},
        onError() {}, onExtra: () => row_set(false),
        children: createElement('a', { href: '#plans', ref: link }, 'Plans'),
      }),
      invite_open && createElement(InviteSheet, {
        board_title: 'Plans', invite, knocks: [], guests: [], error: null,
        onCreate() {}, onAdmit() {}, onDeny() {}, onKick() {}, onEndRoom() {},
        onClose: () => invite_open_set(false),
      }),
    ),
  )
}

test('closing the invite from the board menu returns the keyboard to the rail button', async () => {
  const win = new Window({ url: 'http://localhost/' })
  const values: Record<string, unknown> = {
    window: win, document: win.document, navigator: win.navigator, Node: win.Node,
    HTMLElement: win.HTMLElement, Element: win.Element, IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: win.ResizeObserver, getComputedStyle: win.getComputedStyle,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (n: number) => clearTimeout(n),
  }
  const saved = Object.keys(values).map((key) =>
    [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  const proto = win.HTMLDialogElement.prototype as unknown as { showModal(): void }
  const { showModal: show } = proto
  proto.showModal = function (this: HTMLElement) {
    show.call(this)
    ;(this.querySelector('button') ?? this).focus()
  }
  const doc = win.document as unknown as Document
  const root = createRoot(doc.body.appendChild(doc.createElement('div')) as unknown as Element)
  const found = (text: string) => [...doc.querySelectorAll('button')]
    .find((one) => one.textContent?.includes(text))!
  try {
    await act(async () => root.render(createElement(Harness)))
    const item = found('Invite')
    item.focus()
    await act(async () => item.click())
    const done = found('Done')
    await act(async () => done.click())
    for (let i = 0; i < 20 && doc.querySelector('dialog') !== null; i += 1)
      await act(async () => new Promise((resolve) => setTimeout(resolve, 5)))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5)))
    expect(doc.activeElement).toBe(found('Boards'))
  } finally {
    await act(async () => root.unmount())
    win.close()
    for (const [key, prior] of saved)
      prior ? Object.defineProperty(globalThis, key, prior)
        : Reflect.deleteProperty(globalThis, key)
  }
})
