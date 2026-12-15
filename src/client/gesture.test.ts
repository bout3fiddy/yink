import { expect, test } from 'bun:test'
import { holding, join, lift, type Gesture } from './gesture'

const press = { pointer: 1 }

test('pinching takes the hold, pan or selection and consumes each lift once', () => {
  for (const phase of ['press', 'pan', 'select'] as const) {
    for (const first of [1, 2]) {
      const both = join({ phase, press }, 2)
      expect(both.phase).toBe('pinch')
      expect(holding(both, press)).toBeFalse()
      expect(lift(both, 99)).toBe(both)
      const rest = lift(both, first)
      expect(rest.phase).toBe('draining')
      expect(lift(rest, first)).toBe(rest)
      expect(lift(rest, 3 - first)).toEqual({ phase: 'free' })
    }
  }
})

test('a control takes one pointer while the canvas sees both touches', () => {
  const mixed = join({ phase: 'pan', press })
  expect(mixed.phase).toBe('pinch')
  expect(lift(mixed, 1)).toEqual({ phase: 'free' })
})

test('a third finger, a missing lift, and pointer reuse never rearm the old hold', () => {
  const first: Gesture<typeof press> = { phase: 'press', press }
  expect(holding(first, press)).toBeTrue()
  const three = join(join(first, 2), 3)
  expect(lift(three, 2).phase).toBe('pinch')
  const next = { phase: 'press', press: { pointer: 1 } } as const
  expect(holding(next, press)).toBeFalse()
  expect(holding(next, next.press)).toBeTrue()
})
