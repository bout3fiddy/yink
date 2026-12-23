import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { use_swipe_check } from './swipe_check'

type Handlers = ReturnType<typeof use_swipe_check>['handlers']
type Point = readonly [x: number, ms: number]

// Use the actual handlers. With motion off, the decision is observable in the lift itself.
const previous = new Map<string, PropertyDescriptor | undefined>()
beforeEach(() => {
  const page = {
    document: { documentElement: {} },
    getComputedStyle: () => ({ getPropertyValue: () => '0ms' }),
    requestAnimationFrame: () => { throw new Error('motion is off') },
    cancelAnimationFrame: () => {},
  }
  for (const [name, value] of Object.entries(page)) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true })
  }
})
afterEach(() => {
  for (const [name, was] of previous) {
    if (was) Object.defineProperty(globalThis, name, was)
    else Reflect.deleteProperty(globalThis, name)
  }
})

function line(can = true) {
  let handlers: Handlers
  let checked = 0
  const part = () => {
    const style = { setProperty() {} }
    return { current: { style, offsetWidth: 240 } as unknown as HTMLElement }
  }
  function Row() {
    const parts = { row: part(), action: part() }
    handlers = use_swipe_check(can, () => checked++, parts).handlers
    return null
  }
  renderToStaticMarkup(createElement(Row))
  const target = { setPointerCapture() {} }
  const pointer = (type: string, clientX: number, timeStamp: number) => ({
    type, clientX, timeStamp, pointerId: 7, pointerType: 'touch', button: 0,
    currentTarget: target, clientY: 10,
  }) as unknown as Parameters<Handlers['onPointerDown']>[0]

  return (moves: readonly Point[], lift_ms: number, cancel = false) => {
    handlers.onPointerDown(pointer('pointerdown', 0, 0))
    for (const [x, ms] of moves) handlers.onPointerMove(pointer('pointermove', x, ms))
    const x = moves.at(-1)![0]
    if (cancel) handlers.onPointerCancel(pointer('pointercancel', x, lift_ms))
    else handlers.onPointerUp(pointer('pointerup', x, lift_ms))
    return checked
  }
}

test('the line moves on a flick past half, or stays checked at the full pull', () => {
  expect(line()([[44, 16]], 16)).toBe(0)
  expect(line()([[45, 16]], 16)).toBe(1)
  expect(line()([[60, 16]], 95)).toBe(1)
  expect(line()([[60, 16]], 96)).toBe(0)
  expect(line()([[60, 16]], 1016)).toBe(0)
  expect(line()([[87, 16]], 1016)).toBe(0)
  expect(line()([[88, 16]], 1016)).toBe(1)
  expect(line()([[110, 30], [90, 40]], 42)).toBe(0)
  expect(line(false)([[100, 16]], 16)).toBe(0)
  expect(line()([[100, 16]], 16, true)).toBe(0)
})

// The last measured displacement is divided by elapsed time through lift (at least 8 ms).
// Compare strictly above 0.6 px/ms, or strictly above -0.3 once past the line.
test('the time up to lift counts at both speed boundaries', () => {
  expect(line()([[48, 16]], 80)).toBe(0)
  expect(line()([[48, 16]], 79)).toBe(1)
  expect(line()([[100, 16], [94, 24]], 36)).toBe(0)
  expect(line()([[100, 16], [94, 24]], 37)).toBe(1)
  expect(line()([[50, 16], [54, 17]], 18)).toBe(0)
})

test('the same last movement and lift give the same answer after different approaches', () => {
  for (const first of [8, 16, 200]) {
    const release = line()
    expect(release([[60, first], [64, first + 200]], first + 214)).toBe(0)
    // The same row can still be checked by a fresh flick after resting.
    expect(release([[60, first], [64, first + 200], [80, first + 216]], first + 222)).toBe(1)
  }
})

test('a small finger wobble under swipe slop does not swallow the tap click', () => {
  let handlers!: Handlers
  const part = () => ({ current: { style: { setProperty() {} }, offsetWidth: 240 } as never })
  function Row() {
    handlers = use_swipe_check(true, () => {}, { row: part(), action: part() }).handlers
    return null
  }
  renderToStaticMarkup(createElement(Row))
  let captured = 0
  const target = { setPointerCapture() { captured++ } }
  const ptr = (type: string, clientX: number, timeStamp: number) => ({
    type, clientX, timeStamp, pointerId: 9, pointerType: 'touch', button: 0,
    currentTarget: target, clientY: 10,
  }) as unknown as Parameters<Handlers['onPointerDown']>[0]

  handlers.onPointerDown(ptr('pointerdown', 0, 0))
  handlers.onPointerMove(ptr('pointermove', 8, 16))
  handlers.onPointerUp(ptr('pointerup', 8, 32))
  let blocked = false
  handlers.onClickCapture({
    stopPropagation() { blocked = true },
    preventDefault() { blocked = true },
  } as unknown as Parameters<Handlers['onClickCapture']>[0])
  expect(captured).toBe(0)
  expect(blocked).toBe(false)
})

test('with motion off, a riding action follows the edge on every pull', () => {
  let handlers!: Handlers
  const row = {
    current: { style: { transform: '' }, offsetWidth: 240 } as unknown as HTMLElement,
  }
  const action_style = { transform: '', opacity: '', setProperty() {} }
  const action = { current: { style: action_style } as unknown as HTMLElement }
  function Row() {
    handlers = use_swipe_check(true, () => {}, { row, action }).handlers
    return null
  }
  renderToStaticMarkup(createElement(Row))
  const target = { setPointerCapture() {} }
  const pointer = (type: string, clientX: number, timeStamp: number) => ({
    type,
    clientX,
    timeStamp,
    pointerId: 7,
    pointerType: 'touch',
    button: 0,
    currentTarget: target,
    clientY: 10,
  }) as unknown as Parameters<Handlers['onPointerDown']>[0]

  handlers.onPointerDown(pointer('pointerdown', 0, 0))
  handlers.onPointerMove(pointer('pointermove', 100, 16))
  expect(action_style.transform).toBe('translate3d(68px, 0, 0) scale(1)')
  handlers.onPointerMove(pointer('pointermove', 140, 32))
  expect(action_style.transform).toBe('translate3d(108px, 0, 0) scale(1)')
})
