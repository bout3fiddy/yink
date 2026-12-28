import { expect, test } from 'bun:test'
import { pull_listen } from './pull'

function pull_harness(way: 1 | -1) {
  const listeners = new Map<string, EventListener>()
  const style = new Map<string, string>()
  const attrs = new Map<string, string>()
  const node = {
    addEventListener(type: string, listener: EventListener) {
      listeners.set(type, listener)
    },
    removeEventListener(type: string, listener: EventListener) {
      if (listeners.get(type) === listener) listeners.delete(type)
    },
    setPointerCapture() {},
    setAttribute(name: string, value: string) {
      attrs.set(name, value)
    },
    removeAttribute(name: string) {
      attrs.delete(name)
    },
    style: {
      setProperty(name: string, value: string) {
        style.set(name, value)
      },
      removeProperty(name: string) {
        style.delete(name)
      },
    },
  } as unknown as HTMLElement
  let away = 0
  const stop = pull_listen(node, way, () => (away += 1), () => false)
  const pointer = (type: string, x: number, timeStamp: number, y = 100) =>
    listeners.get(type)!({
      clientX: x,
      clientY: y,
      isPrimary: true,
      pointerType: 'touch',
      pointerId: 1,
      button: 0,
      timeStamp,
    } as unknown as Event)
  return { pointer, away: () => away, style, attrs, stop }
}

test('a quick single-move flick across the slop dismisses the drawer', () => {
  const left = pull_harness(-1)
  left.pointer('pointerdown', 100, 0)
  // 50 px in 20 ms (2.5 px/ms) crosses the 10 px slop in one coalesced move.
  left.pointer('pointermove', 50, 20)
  left.pointer('pointerup', 50, 20)
  expect(left.away()).toBe(1)
  left.stop()

  const right = pull_harness(1)
  right.pointer('pointerdown', 100, 0)
  right.pointer('pointermove', 150, 20)
  right.pointer('pointerup', 150, 20)
  expect(right.away()).toBe(1)
  right.stop()
})

test('a slow single-move drag past the slop springs back instead of dismissing', () => {
  const left = pull_harness(-1)
  left.pointer('pointerdown', 100, 0)
  // 40 px over 400 ms (0.1 px/ms) is below both pull_far_px and pull_fast_px_per_ms.
  left.pointer('pointermove', 60, 400)
  left.pointer('pointerup', 60, 400)
  expect(left.away()).toBe(0)
  expect(left.attrs.has('data-pulling')).toBe(false)
  expect(left.style.has('--pull')).toBe(false)
  left.stop()
})

function pull_page_harness(way: 1 | -1) {
  const saved = { window: globalThis.window, document: globalThis.document }
  const page = Object.assign(new EventTarget(), { parent: null as unknown })
  page.parent = page
  globalThis.window = page as Window & typeof globalThis
  globalThis.document = new EventTarget() as unknown as Document
  const listeners = new Map<string, EventListener>()
  const style = new Map<string, string>()
  const attrs = new Map<string, string>()
  const node = {
    addEventListener(type: string, listener: EventListener) {
      listeners.set(type, listener)
    },
    removeEventListener(type: string, listener: EventListener) {
      if (listeners.get(type) === listener) listeners.delete(type)
    },
    setPointerCapture() {},
    setAttribute(name: string, value: string) {
      attrs.set(name, value)
    },
    removeAttribute(name: string) {
      attrs.delete(name)
    },
    style: {
      setProperty(name: string, value: string) {
        style.set(name, value)
      },
      removeProperty(name: string) {
        style.delete(name)
      },
    },
  } as unknown as HTMLElement
  let away = 0
  const stop = pull_listen(node, way, () => (away += 1), () => false)
  const pointer = (type: string, id: number, x: number, timeStamp: number) =>
    listeners.get(type)!({
      clientX: x,
      clientY: 100,
      isPrimary: true,
      pointerType: 'touch',
      pointerId: id,
      button: 0,
      timeStamp,
    } as unknown as Event)
  return {
    page,
    pointer,
    away: () => away,
    style,
    attrs,
    stop() {
      stop()
      globalThis.window = saved.window
      globalThis.document = saved.document
    },
  }
}

test('a pull is released when the page loses focus', () => {
  const pull = pull_page_harness(-1)
  try {
    pull.pointer('pointerdown', 1, 100, 0)
    pull.pointer('pointermove', 1, 50, 20)
    expect(pull.attrs.get('data-pulling')).toBe('true')
    expect(pull.style.get('--pull')).toBe('-40px')
    pull.page.dispatchEvent(new Event('blur'))
    expect(pull.attrs.has('data-pulling')).toBe(false)
    expect(pull.style.has('--pull')).toBe(false)
    pull.pointer('pointerdown', 2, 100, 1000)
    pull.pointer('pointermove', 2, 40, 1020)
    expect(pull.attrs.get('data-pulling')).toBe('true')
    expect(pull.style.get('--pull')).toBe('-50px')
    expect(pull.away()).toBe(0)
  } finally {
    pull.stop()
  }
})
