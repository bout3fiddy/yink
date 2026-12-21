import { expect, test } from 'bun:test'
import { keyboard_drawn, keyboard_monitor, keyboard_open } from './screen_keyboard'

test('keyboards survive zoom and toolbar motion, rotation starts a new baseline', () => {
  const seen = keyboard_monitor()
  expect(seen({ width: 400, height: 900, scale: 1 })).toBe('clear')
  expect(seen({ width: 400, height: 751, scale: 1 })).toBe('clear')
  expect(seen({ width: 400, height: 750, scale: 1 })).toBe('drawn')
  expect(seen({ width: 200, height: 330, scale: 2 })).toBe('drawn')
  expect(seen({ width: 900, height: 400, scale: 1 })).toBe('clear')
  expect(seen({ width: 900, height: 470, scale: 1 })).toBe('clear')
  expect(seen({ width: 900, height: 300, scale: 1 })).toBe('drawn')
})

test('keyboard_open detects shifted iOS keyboards and preserves zoomed keyboard_drawn', () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const view = { offsetTop: 0, height: 844, width: 391, scale: 1 }
  let coarse = false
  const win = {
    innerHeight: 844,
    visualViewport: view,
    matchMedia: () => ({ matches: coarse }),
  }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win })

  try {
    expect(keyboard_open()).toBe(false)

    // Shifted upward to the keyboard's top edge (offsetTop + height === innerHeight) or beyond.
    view.height = 544
    view.offsetTop = 300
    expect(keyboard_open()).toBe(true)
    view.offsetTop = 305
    expect(keyboard_open()).toBe(true)

    // Zoomed while open still detects keyboard_open and (on coarse pointers) keyboard_drawn.
    coarse = true
    view.width = 391
    view.height = 844
    view.offsetTop = 0
    view.scale = 1
    expect(keyboard_drawn()).toBe(false)
    view.width = 195.5
    view.height = 272
    view.offsetTop = 300
    view.scale = 2
    expect(keyboard_open()).toBe(true)
    expect(keyboard_drawn()).toBe(true)

    // Closed with leftover offsetTop is clear.
    view.width = 391
    view.height = 844
    view.offsetTop = 64
    view.scale = 1
    expect(keyboard_open()).toBe(false)
    expect(keyboard_drawn()).toBe(false)
  } finally {
    if (before) Object.defineProperty(globalThis, 'window', before)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
