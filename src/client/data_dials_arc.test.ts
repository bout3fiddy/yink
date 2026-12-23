import { expect, test } from 'bun:test'
import { dial_arcs, dial_steps_max } from './data_dials_arc'

test('a whole dial has a track and, when anything is left, what fills it', () => {
  expect(dial_arcs(100, 40, 0, 0)).toHaveLength(1)
  const [track, fill] = dial_arcs(100, 40, 0.5, 0)
  expect(track!.full).toBe(false)
  expect(fill!.full).toBe(true)
  // Half of the ring ends straight above the middle.
  expect(fill!.path).toEndWith('50.00 10.00')
  expect(dial_arcs(100, 40, 7, 0)[1]!.path).toBe(track!.path)
  expect(dial_arcs(100, 40, Number.NaN, 0)).toHaveLength(1)
})

test('a dial in steps fills as many as are left', () => {
  const arcs = dial_arcs(100, 40, 0.9, 10)
  expect(arcs).toHaveLength(10)
  expect(arcs.filter((each) => each.full)).toHaveLength(9)
  expect(arcs.at(-1)!.full).toBe(false)
  expect(dial_arcs(100, 40, 1, 500)).toHaveLength(dial_steps_max)
})
