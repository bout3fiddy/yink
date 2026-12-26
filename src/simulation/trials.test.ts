import { expect, test } from 'bun:test'
import { empty_tally, paired, sample_id, total_of } from './trials'
import type { Break } from './yink/instrument'

test('paired trials use distinct places and do not depend on worker completion order', () => {
  const places = [1, 2, 3, 4]
  const sample = (seeds: number[]) =>
    paired(places, new Map(places.map((at) => [at, seeds])), 37, 4, 2)
  const one = sample([9, 8, 7, 9])
  expect(one).toEqual(sample([7, 8, 9]))
  expect(new Set(one.map(({ at }) => at)).size).toBe(4)
  for (const { seeds } of one) expect(new Set(seeds).size).toBe(2)
  expect(places).toEqual([1, 2, 3, 4])
  expect(() => paired(places, new Map(), 37, 5, 2)).toThrow()
  expect(paired([1], new Map(), 37, 1, 2)).toEqual([{ at: 1, seeds: [] }])
})

test('two packs can number the same break differently, but another seed changes the sample', () => {
  const a: Break = { file: 'a', line: 12, kind: 'statement left out', text: 'save()', statement: 1 }
  const b: Break = { ...a, file: 'b' }
  const id = sample_id([a, b], [0, 1], [{ at: 0, seeds: [3] }], 80)
  expect(sample_id([b, a], [1, 0], [{ at: 1, seeds: [3] }], 80)).toBe(id)
  expect(sample_id([a, b], [0, 1], [{ at: 0, seeds: [5] }], 80)).not.toBe(id)
  expect(sample_id([a, b], [0, 1], [{ at: 0, seeds: [3] }], 30)).not.toBe(id)
  expect(sample_id([a, a], [0, 1], [{ at: 1, seeds: [3] }], 80)).not.toBe(id)
})

test('timeouts and trials left at the deadline stay in the denominator', () => {
  const kinds = [
    { ...empty_tally(), noticed: 2, unfinished: 1 },
    { ...empty_tally(), missed: 1, idle: 1, unmet: 1 },
  ]
  expect(total_of(kinds, 8)).toEqual({
    noticed: 2, missed: 1, idle: 1, unmet: 1, unfinished: 1, unstarted: 2,
  })
  expect(() => total_of(kinds, 5)).toThrow()
})
