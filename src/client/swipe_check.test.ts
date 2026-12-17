import { expect, test } from 'bun:test'
import { action_at, lets_go, rubber } from './swipe_check'

test('a pull the wrong way gives less the further it goes, never past its most', () => {
  expect(rubber(0, 24)).toBe(0)
  expect(rubber(-40, 24)).toBeLessThan(0)
  expect(Math.abs(rubber(-400, 24))).toBeLessThan(24)
  expect(Math.abs(rubber(-80, 24))).toBeGreaterThan(Math.abs(rubber(-40, 24)))
})

test('the action stands mid-gap, then rides the edge', () => {
  expect(action_at(60, false)).toBe(30)
  expect(action_at(200, true)).toBe(200 - 10 - 22)
  expect(action_at(20, true)).toBe(30)
})

test('a let go checks past the line or on a flick, never pulled back', () => {
  expect(lets_go(90, 0, true)).toBe(true)
  expect(lets_go(30, 0, false)).toBe(false)
  expect(lets_go(50, 1, false)).toBe(true)
  expect(lets_go(30, 1, false)).toBe(false)
  expect(lets_go(120, -0.5, true)).toBe(false)
})
