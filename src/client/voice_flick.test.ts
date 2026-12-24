import { expect, test } from 'bun:test'
import { button_at, flicked } from './voice_flick'
import { spoken_text } from './chat_voice'

test('a pull records when it went far enough, or was flicked', () => {
  expect(flicked(-44, 0)).toBe(true)
  expect(flicked(-43, 0)).toBe(false)
  expect(flicked(-12, -0.3)).toBe(true)
  // Too short to be meant, or going back the way it came.
  expect(flicked(-11, -3)).toBe(false)
  expect(flicked(-30, 0.8)).toBe(false)
  expect(flicked(60, 2)).toBe(false)
})

test('past either end the button gives less and less, and lies flatter against it', () => {
  expect(button_at(-120, 240)).toEqual({ x: -120, flat: 0 })
  const [near, far] = [button_at(-250, 240), button_at(-400, 240)]
  expect(near.x).toBeLessThan(-240)
  expect(far.x).toBeLessThan(near.x)
  expect(far.x).toBeGreaterThan(-252)
  expect(far.flat).toBeGreaterThan(near.flat)
  expect(button_at(400, 240).x).toBeLessThan(12)
})

test('how long it has been is said in minutes and seconds', () => {
  expect([0, 9.9, 60, 119.6].map(spoken_text)).toEqual(['0:00', '0:09', '1:00', '1:59'])
})

test('reduced motion: lifting a hold settles the button and announces home', async () => {
  const names = [
    'document',
    'getComputedStyle',
    'HTMLElement',
    'requestAnimationFrame',
    'cancelAnimationFrame',
  ] as const
  const prior = names.map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { documentElement: {} },
  })
  Object.defineProperty(globalThis, 'getComputedStyle', {
    configurable: true,
    value: () => ({ getPropertyValue: () => '0ms' }),
  })
  Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class {} })
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: () => 0,
  })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: () => {},
  })
  try {
    const { Flick } = await import('./voice_flick')
    const flick = new Flick({
      button: { current: { removeAttribute() {} } },
      pill: { current: null },
    } as never)
    let rested = 0
    flick.rested = () => {
      rested++
    }
    flick.down({ pointerId: 1, clientX: 300, timeStamp: 0 } as never)
    flick.sure()
    flick.held()
    const before = rested
    flick.up({ pointerId: 1, clientX: 300, timeStamp: 400 } as never)
    flick.go_home()
    expect({ size: flick.size.at, peek: flick.peek.at, announced: rested > before }).toEqual({
      size: 1,
      peek: 0,
      announced: true,
    })
  } finally {
    for (const [name, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})
