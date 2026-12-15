import { expect, test } from 'bun:test'
import { keyboard_monitor } from './screen_keyboard'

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
