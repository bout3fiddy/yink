import { afterEach, beforeEach, expect, jest, test } from 'bun:test'
import { hold_ms, hold_sure_ms, PressHold } from './press_hold'

const at = (x: number, y = 0, pointerId = 1) => ({ pointerId, clientX: x, clientY: y, button: 0 })
const click = { detail: 1 }

function button() {
  const seen: string[] = []
  const state = { able: true }
  const press = new PressHold(() => ({
    able: () => state.able,
    sure: () => seen.push('sure'),
    held: () => seen.push('held'),
    let_go: () => seen.push('let go'),
  }))
  return { press, seen, state }
}

beforeEach(() => void jest.useFakeTimers())
afterEach(() => void jest.useRealTimers())

test('a tap is only a tap: nothing is got ready, and its click acts', () => {
  const { press, seen } = button()
  press.down(at(10))
  jest.advanceTimersByTime(hold_sure_ms - 1)
  press.end()
  jest.advanceTimersByTime(hold_ms * 2)
  expect(seen).toEqual([])
  expect(press.tapped(click)).toBe(true)
})

test('a hold is sure, then held, and its click is no tap; the next press is', () => {
  const { press, seen } = button()
  press.down(at(10))
  jest.advanceTimersByTime(hold_sure_ms)
  expect(seen).toEqual(['sure'])
  jest.advanceTimersByTime(hold_ms - hold_sure_ms)
  expect(seen).toEqual(['sure', 'held'])
  press.end()
  expect(press.tapped(click)).toBe(false)
  press.down(at(10))
  press.end()
  expect(press.tapped(click)).toBe(true)
  expect(seen).toEqual(['sure', 'held'])
})

test('lifted between, it is let go and is still a tap', () => {
  const { press, seen } = button()
  press.down(at(10))
  jest.advanceTimersByTime(hold_ms - 1)
  press.end()
  jest.advanceTimersByTime(hold_ms)
  expect(seen).toEqual(['sure', 'let go'])
  expect(press.tapped(click)).toBe(true)
})

test('slid away it is let go; a small tremble and another finger are not a slide', () => {
  const { press, seen } = button()
  press.down(at(10))
  jest.advanceTimersByTime(hold_sure_ms)
  press.move(at(20))
  press.move(at(400, 0, 2))
  press.down(at(400, 0, 2))
  expect(seen).toEqual(['sure'])
  press.move(at(40))
  expect(seen).toEqual(['sure', 'let go'])
  jest.advanceTimersByTime(hold_ms)
  expect(seen).toEqual(['sure', 'let go'])
})

test('where it may not be held every press is a tap, and keys always tap', () => {
  const { press, seen, state } = button()
  press.down(at(10))
  jest.advanceTimersByTime(hold_ms)
  press.end()

  expect(press.tapped({ detail: 0 })).toBe(true)
  state.able = false
  press.down(at(10))
  jest.advanceTimersByTime(hold_ms * 2)
  press.end()
  expect(press.tapped(click)).toBe(true)
  expect(seen).toEqual(['sure', 'held'])
})

test('a different finger lifting cannot release the held button', () => {
  const { press, seen } = button()
  press.down(at(10))
  jest.advanceTimersByTime(hold_sure_ms)
  press.end(at(10, 0, 2))
  jest.advanceTimersByTime(hold_ms)
  expect(seen).toEqual(['sure', 'held'])
  expect(press.tapped(click)).toBeFalse()
})

test('a hold is let go when the window loses the focus, and never held', async () => {
  const { Window } = require('happy-dom') as typeof import('happy-dom')
  const react = require('react') as typeof import('react')
  const { act } = react
  const { createRoot } = require('react-dom/client') as typeof import('react-dom/client')
  const { use_press_hold } = require('./press_hold') as typeof import('./press_hold')
  const win = new Window({ url: 'http://localhost/' })
  const keys = [
    'window', 'document', 'HTMLElement', 'Node', 'Event', 'getComputedStyle',
    'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT',
  ]
  const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  const gives: Record<string, unknown> = {
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    Event: win.Event,
    getComputedStyle: win.getComputedStyle,
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  for (const key of keys)
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: gives[key],
    })

  const seen: string[] = []
  const got: { events?: ReturnType<typeof use_press_hold>['events'] } = {}
  function Harness() {
    const hold = use_press_hold({
      able: () => true,
      sure: () => seen.push('sure'),
      held: () => seen.push('held'),
      let_go: () => seen.push('let go'),
    })
    got.events = hold.events
    return react.createElement('button')
  }
  const box = win.document.createElement('div')
  win.document.body.appendChild(box)
  const root = createRoot(box as unknown as Element)
  await act(async () => root.render(react.createElement(Harness)))

  got!.events?.onPointerDown({ pointerId: 1, clientX: 10, clientY: 10, button: 0 } as never)
  await act(async () => {
    win.dispatchEvent(new win.Event('blur'))
  })
  jest.advanceTimersByTime(hold_ms * 2)
  expect(seen).toEqual([])

  await act(async () => {
    win.dispatchEvent(new win.Event('focus'))
  })
  got!.events?.onPointerDown({ pointerId: 2, clientX: 10, clientY: 10, button: 0 } as never)
  jest.advanceTimersByTime(hold_ms)
  expect(seen).toEqual(['sure', 'held'])
  got!.events?.onPointerUp({ pointerId: 2 } as never)

  await act(async () => root.unmount())
  for (const [key, prior] of saved.reverse()) {
    if (prior) Object.defineProperty(globalThis, key, prior)
    else Reflect.deleteProperty(globalThis, key)
  }
  win.close()
})

test('a non-primary finger does nothing, and a primary finger still holds', () => {
  const { press, seen } = button()
  press.down({ ...at(10, 0, 2), isPrimary: false })
  jest.advanceTimersByTime(hold_ms * 2)
  expect(seen).toEqual([])
  press.end()
  expect(press.tapped(click)).toBe(true)
  press.down({ ...at(10, 0, 3), isPrimary: true })
  jest.advanceTimersByTime(hold_ms)
  expect(seen).toEqual(['sure', 'held'])
})
