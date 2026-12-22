import { expect, test } from 'bun:test'
import {
  ask_width_clamp,
  ask_width_max_px,
  ask_width_min_px,
} from './ask_resize'

test('ask_width_clamp bounds width between min and max and rounds', () => {
  expect(ask_width_clamp(100, ask_width_max_px)).toBe(ask_width_min_px)
  expect(ask_width_clamp(999, ask_width_max_px)).toBe(ask_width_max_px)
  expect(ask_width_clamp(460.4, ask_width_max_px)).toBe(460)
  expect(ask_width_clamp(600, 500)).toBe(500)
})
