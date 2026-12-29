import { expect, test } from 'bun:test'
import { byte_range } from './http_canvas_video'

test('a suffix range past a safe integer still asks for the whole file', () => {
  expect(byte_range('bytes=-100', 100)).toEqual({ first: 0, last: 99 })
  expect(byte_range('bytes=-9007199254740991', 100)).toEqual({ first: 0, last: 99 })
  expect(byte_range('bytes=-9007199254740992', 100)).toEqual({ first: 0, last: 99 })
  expect(byte_range('bytes=-999999999999999999999', 100)).toEqual({ first: 0, last: 99 })
  expect(byte_range('bytes=-00000000000000000000100', 100)).toEqual({ first: 0, last: 99 })
  expect(byte_range('bytes=-0', 100)).toBe('unsatisfiable')
  expect(byte_range('bytes=-000', 100)).toBe('unsatisfiable')
  expect(byte_range('bytes=-30', 100)).toEqual({ first: 70, last: 99 })
})
