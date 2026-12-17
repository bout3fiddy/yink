import { afterEach, beforeEach, expect, test } from 'bun:test'
import { ear } from './auto_ear'

const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
beforeEach(() => {
  const window = { setInterval: () => 1, clearInterval: () => undefined }
  Object.defineProperty(globalThis, 'window', { value: window, configurable: true })
})
afterEach(() => {
  if (before) Object.defineProperty(globalThis, 'window', before)
  else Reflect.deleteProperty(globalThis, 'window')
})

// A sheet opened over a board and closed again: what was said in it is not the board's to send.
test('a chat closed over another takes what was said in it along', () => {
  const [loud, quiet] = [Array<number>(20).fill(0.6), Array<number>(40).fill(0.01)]
  const shut_board = ear.open('board')
  const untap_board = ear.tap({} as MediaStream, () => true, [...loud])
  const shut_sheet = ear.open('sheet')
  const untap_sheet = ear.tap({} as MediaStream, () => true, [...loud, ...quiet])
  expect(ear.heard()).toMatchObject({ speaking: false })

  untap_sheet()
  shut_sheet()
  expect(ear.heard()).toBeNull()

  untap_board()
  shut_board()
})
