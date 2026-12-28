import { expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import { BottomSheet } from './bottom_sheet'

function install() {
  const win = new Window({ url: 'http://localhost/' })
  const values: Record<string, unknown> = {
    window: win, document: win.document, navigator: win.navigator,
    HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node,
    Event: win.Event, KeyboardEvent: win.KeyboardEvent,
    IS_REACT_ACT_ENVIRONMENT: true, getComputedStyle: win.getComputedStyle,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (n: number) => clearTimeout(n),
  }
  const saved = Object.entries(values).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  return () => {
    for (const [key, prior] of [...saved].reverse()) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
    win.close()
  }
}

function overlay(role: string) {
  const node = document.createElement('div')
  node.setAttribute('role', role)
  const key = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    document.removeEventListener('keydown', key, true)
    node.remove()
  }
  document.addEventListener('keydown', key, true)
  document.body.appendChild(node)
  return node
}

test('Escape closes an open menu or dialog over the sheet, then the sheet', async () => {
  const restore = install()
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box as unknown as Element)
  let closes = 0
  const press = (target: Element) => act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
  })
  try {
    await act(async () => {
      root.render(createElement(BottomSheet, {
        open: true, name: 'ask', title: 'Request', line: null,
        close: () => { closes += 1 }, children: createElement('p', null, 'Body'),
      }))
    })
    const sheet = box.querySelector('.bottom-sheet')!
    for (const role of ['menu', 'dialog']) {
      await press(overlay(role).parentElement!)
      expect(document.querySelector(`[role="${role}"]`)).toBeNull()
      expect(closes).toBe(0)
    }
    await press(sheet)
    expect(closes).toBe(1)
  } finally {
    await act(async () => root.unmount())
    restore()
  }
})

test('a sheet head pull ends when the window loses focus', async () => {
  const restore = install()
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box as unknown as Element)
  const send = (type: string, id: number, y: number, at: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperties(event, {
      pointerId: { value: id }, pointerType: { value: 'touch' }, isPrimary: { value: true },
      button: { value: 0 }, clientX: { value: 100 }, clientY: { value: y },
      timeStamp: { value: at },
    })
    box.querySelector('.bottom-sheet__head')!.dispatchEvent(event)
  }
  try {
    await act(async () => {
      root.render(createElement(BottomSheet, {
        open: true, name: 'test', title: 'Title', line: null, close() {},
        children: createElement('p', null, 'Body'),
      }))
    })
    const sheet = box.querySelector('.bottom-sheet') as HTMLElement
    await act(async () => send('pointerdown', 1, 100, 0))
    await act(async () => send('pointermove', 1, 200, 50))
    expect(sheet.getAttribute('data-pulling')).toBe('true')
    expect(sheet.style.getPropertyValue('--pull')).toBe('90px')
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(sheet.getAttribute('data-pulling')).toBeNull()
    expect(sheet.style.getPropertyValue('--pull')).toBe('')
    await act(async () => send('pointerdown', 2, 100, 1000))
    await act(async () => send('pointermove', 2, 150, 1050))
    expect(sheet.getAttribute('data-pulling')).toBe('true')
    expect(sheet.style.getPropertyValue('--pull')).toBe('40px')
  } finally {
    await act(async () => root.unmount())
    restore()
  }
})
