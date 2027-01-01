import { expect, test } from 'bun:test'
import { camera_y_kept } from './canvas_middle'
import { sheet_after, sheet_half_top, sheet_raised_by } from './chat_sheet'
import { pull_fast_px_per_ms } from './pull'

const height = 700
const half = height * sheet_half_top

test('let go still, a sheet goes to the nearer rest', () => {
  expect(sheet_after(0, height, 0)).toBe('full')
  expect(sheet_after(half / 2 - 1, height, 0)).toBe('full')
  expect(sheet_after(half / 2 + 1, height, 0)).toBe('half')
  expect(sheet_after(half, height, 0)).toBe('half')
  expect(sheet_after(half + 40, height, 0)).toBe('half')
})

test('flung, a sheet goes the way it was flung', () => {
  expect(sheet_after(half - 20, height, -pull_fast_px_per_ms)).toBe('full')
  expect(sheet_after(20, height, pull_fast_px_per_ms)).toBe('half')
})

test('pulled far or fast enough below halfway, the chat is put away', () => {
  expect(sheet_after(half + 96, height, 0)).toBe('away')
  expect(sheet_after(half + 20, height, pull_fast_px_per_ms)).toBe('away')
  expect(sheet_after(half + 8, height, pull_fast_px_per_ms)).toBe('half')
  expect(sheet_after(half - 20, height, pull_fast_px_per_ms)).toBe('half')
})

test('a finger drawn up more than sideways raises the sheet, told by its first move', () => {
  expect(sheet_raised_by(0, 0)).toBe(null)
  expect(sheet_raised_by(0, -1)).toBe(true)
  expect(sheet_raised_by(3, -8)).toBe(true)
  expect(sheet_raised_by(-3, -8)).toBe(true)
  expect(sheet_raised_by(0, 6)).toBe(false)
  expect(sheet_raised_by(8, -3)).toBe(false)
  expect(sheet_raised_by(-5, -5)).toBe(false)
  expect(sheet_raised_by(4, 0)).toBe(false)
})

test('a canvas that loses height at its foot keeps its middle', () => {
  const y = camera_y_kept(0, 700, 378, 1)
  expect((350 + y) * 1).toBe(378 / 2)
  const z = 2
  const y2 = camera_y_kept(-100, 700, 378, z)
  const middle = (700 / 2) / z - -100
  expect((middle + y2) * z).toBeCloseTo(378 / 2)
  expect(camera_y_kept(5, 400, 400, 1)).toBe(5)
})

async function pull_sheet() {
  const win = new Window({ url: 'http://localhost/' })
  const values: Record<string, unknown> = {
    window: win, document: win.document, navigator: win.navigator,
    HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, Event: win.Event,
    IS_REACT_ACT_ENVIRONMENT: true, getComputedStyle: win.getComputedStyle,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  }
  const saved = Object.entries(values).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  const rect = (y: number): DOMRect =>
    ({ top: y, height: 432, toJSON() { return {} } }) as DOMRect
  const board = win.document.createElement('div')
  board.className = 'board'
  const drawer = win.document.createElement('div')
  drawer.className = 'drawer'
  const host = win.document.createElement('div')
  board.appendChild(drawer)
  drawer.appendChild(host)
  win.document.body.appendChild(board)
  Object.assign(board, { getBoundingClientRect: () => rect(0) })
  Object.assign(drawer, {
    getBoundingClientRect: () => rect(drawer.style.top === '' ? 368 : Number(drawer.style.top)),
    setPointerCapture() {},
  })
  const root = createRoot(host as unknown as Element)
  await act(async () => {
    root.render(
      createElement(SheetEdge, { rest: 'half', rest_set() {}, controls: 'c', close() {} }),
    )
  })
  const send = (type: string, id: number, y: number, at: number) => {
    const event = new win.Event(type, { bubbles: true, cancelable: true })
    Object.defineProperties(event, {
      pointerId: { value: id }, pointerType: { value: 'touch' }, isPrimary: { value: true },
      button: { value: 0 }, clientX: { value: 100 }, clientY: { value: y },
      timeStamp: { value: at },
    })
    drawer.dispatchEvent(event as never)
  }
  return { win, drawer, send, close: () => act(async () => {
    await root.unmount()
    for (const [key, prior] of saved.reverse()) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
    win.close()
  }) }
}

test('a body pull is released when the window loses focus', async () => {
  const sheet = await pull_sheet()
  try {
    await sheet.send('pointerdown', 1, 400, 0)
    await sheet.send('pointermove', 1, 350, 50)
    expect(sheet.drawer.getAttribute('data-pulling')).toBe('true')
    await act(async () => { sheet.win.dispatchEvent(new sheet.win.Event('blur')) })
    expect(sheet.drawer.getAttribute('data-pulling')).toBeNull()
    expect(sheet.drawer.style.top).toBe('')
    await sheet.send('pointerdown', 2, 400, 1000)
    await sheet.send('pointermove', 2, 300, 1050)
    expect(sheet.drawer.style.top).toBe('268px')
  } finally {
    await sheet.close()
  }
})

import { Window } from 'happy-dom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { SheetEdge } from './chat_sheet'

async function grip_at(rest_start: 'half' | 'full') {
  const { useState } = await import('react')
  const win = new Window({ url: 'http://localhost/' })
  const values: Record<string, unknown> = {
    window: win, document: win.document, navigator: win.navigator,
    HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, Event: win.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
    getComputedStyle: win.getComputedStyle,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  }
  const saved = Object.entries(values).map(([key, value]) => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    return [key, prior] as const
  })
  const rect = (y: number): DOMRect =>
    ({ top: y, height: 432, toJSON() { return {} } }) as DOMRect
  const board = win.document.createElement('div')
  board.className = 'board'
  const drawer = win.document.createElement('div')
  drawer.className = 'drawer'
  const host = win.document.createElement('div')
  board.appendChild(drawer)
  drawer.appendChild(host)
  win.document.body.appendChild(board)
  Object.assign(board, { getBoundingClientRect: () => rect(0) })
  Object.assign(drawer, {
    getBoundingClientRect: () => rect(drawer.style.top === '' ? 198 : Number(drawer.style.top)),
    setPointerCapture() {},
    releasePointerCapture() {},
  })
  function Host() {
    const [rest, rest_set] = useState<'half' | 'full'>(rest_start)
    return createElement(SheetEdge, { rest, rest_set, controls: 'c', close() {} })
  }
  const root = createRoot(host as unknown as Element)
  await act(async () => {
    root.render(createElement(Host))
  })
  const grip = host.querySelector('.sheet-edge') as unknown as HTMLElement
  Object.assign(grip, { setPointerCapture() {}, releasePointerCapture() {} })
  const send = (type: string, x: number, y: number, at: number) => {
    const event = new win.Event(type, { bubbles: true, cancelable: true })
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      pointerType: { value: 'touch' },
      isPrimary: { value: true },
      button: { value: 0 },
      buttons: { value: 1 },
      clientX: { value: x },
      clientY: { value: y },
      timeStamp: { value: at },
    })
    grip.dispatchEvent(event as never)
  }
  const close = () => act(async () => {
    await root.unmount()
    for (const [key, prior] of saved.reverse()) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
    win.close()
  })
  return { grip, send, close }
}

test('a sideways swipe across the grip leaves the sheet at its rest', async () => {
  const sheet = await grip_at('half')
  try {
    await act(async () => {
      sheet.send('pointerdown', 100, 400, 0)
      sheet.send('pointermove', 160, 400, 16)
      sheet.send('pointerup', 160, 400, 32)
    })
    expect(sheet.grip.getAttribute('aria-valuenow')).toBe('54')
    await act(async () => {
      sheet.send('pointerdown', 100, 400, 40)
      sheet.send('pointerup', 100, 400, 64)
    })
    expect(sheet.grip.getAttribute('aria-valuenow')).toBe('100')
  } finally {
    await sheet.close()
  }
})
