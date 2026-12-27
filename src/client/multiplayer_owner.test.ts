import { expect, test } from 'bun:test'
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import { GuestsLine, InviteSheet } from './multiplayer_owner'
import { PeopleComposer } from './people_chat'
function Harness() {
  const [open, open_set] = useState(false)
  const guest = { id: 'guest-1', name: 'Sam', admitted_ms: 1, expires_ms: 2 }
  const sheet = {
    board_title: 'Plans',
    invite: {
      code: '12345678', url: 'https://board.example/s/0123456789abcdef?guest=12345678',
      expires_ms: Date.now() + 60_000,
    },
    knocks: [], guests: [guest], error: null,
    onCreate: () => {}, onAdmit: () => {}, onDeny: () => {}, onKick: () => {}, onEndRoom: () => {},
    onClose: () => open_set(false),
  }
  return createElement(
    'div', null,
    createElement(PeopleComposer, {
      hint: 'Message Sam', label: 'Message to people', send: async () => null,
    }),
    createElement('button', { onClick: () => open_set(true) }, 'Elsewhere'),
    createElement(GuestsLine, {
      guests: [guest], knocks: [], onManage: () => open_set(true), onAdmit: () => {},
    }),
    open && createElement(InviteSheet, sheet),
  )
}
const press = async (page: Window['document'], words: string) => {
  const button = [...page.querySelectorAll('button')].find((one) => one.textContent === words)!
  await act(async () => {
    button.focus()
    button.click()
  })
}

test('closing Invite from Manage returns the people words to the keyboard', async () => {
  const win = new Window({ url: 'https://board.example/' })
  const values: Record<string, unknown> = {
    window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement,
    Element: win.Element, Node: win.Node, ResizeObserver: win.ResizeObserver,
    getComputedStyle: win.getComputedStyle, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  }
  const saved = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  const box = win.document.createElement('div')
  win.document.body.appendChild(box)
  const root = createRoot(box as unknown as Element)
  try {
    await act(async () => root.render(createElement(Harness)))
    const field = box.querySelector('.chat__field') as unknown as HTMLElement
    field.textContent = 'Half-written words'
    await act(async () => {
      field.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event)
      field.focus()
    })
    await press(win.document, 'Manage')
    await press(win.document, 'Done')
    expect(field.textContent).toBe('Half-written words')
    expect(win.document.activeElement as unknown).toBe(field)
    await act(async () => field.blur())
    await press(win.document, 'Elsewhere')
    await press(win.document, 'Done')
    expect(win.document.activeElement as unknown).not.toBe(field)
  } finally {
    await act(async () => root.unmount())
    win.close()
    for (const [key, prior] of [...saved].reverse())
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
  }
})
