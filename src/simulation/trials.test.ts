import { expect, test } from 'bun:test'
import {
  empty_tally, freeze, paired, read_plan, replayed, sample_id, seeds_for, total_of,
} from './trials'
import { differences, type Difference } from './world/trace'
import { marked, type Break } from './yink/instrument'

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

test('changing the generator keeps all sites and redraws only from newly eligible runs', () => {
  const met = new Map([[1, [9, 8, 7]], [2, [8]]])
  const first = paired([1, 2, 3], met, 7, 3, 2)
  const sites = first.map(({ at }) => at)
  expect(seeds_for(sites, met, 7, 2)).toEqual(first)
  met.delete(2)
  met.set(3, [9, 9])
  const next = seeds_for(sites, met, 7, 2)
  expect(next.map(({ at }) => at)).toEqual(sites)
  expect(next.find(({ at }) => at === 1)).toEqual(first.find(({ at }) => at === 1))
  expect(next.find(({ at }) => at === 2)?.seeds).toEqual([])
  expect(next.find(({ at }) => at === 3)?.seeds).toEqual([9])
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

test('a change outside the chosen sites also changes the product identifier', () => {
  const product = (files: string[], value = 1) => {
    const marks = marked(true, (file) => file.startsWith('app/'))
    for (const file of files) marks.instrument(file, file === 'app/a' ? 'save()' : `send(${value})`)
    return marks.source_id()
  }
  const one = product(['app/a', 'app/b'])
  expect(product(['app/b', 'simulation', 'app/a'])).toBe(one)
  expect(product(['app/a', 'app/b'], 2)).not.toBe(one)
})

test('a saved plan keeps the original choices and empty trials when file numbers move', () => {
  const a: Break = { file: 'a', line: 12, kind: 'statement left out', text: 'save()', statement: 1 }
  const b: Break = { ...a, file: 'b' }
  const first = [{ at: 0, seeds: [8, 4] }, { at: 1, seeds: [] }]
  const plan = freeze([a, b], [0, 1], first, 'one', 4, 80, 5)
  const saved = read_plan(JSON.stringify(plan), 5)
  const replay = replayed(saved, [b, a], [1, 0], 'one')
  expect(replay).toEqual([{ at: 1, seeds: [8, 4] }, { at: 0, seeds: [] }])
  expect(sample_id([b, a], [1, 0], replay, saved.steps)).toBe(plan.id)
  expect(() => replayed(saved, [a, b], [0, 1], 'two')).toThrow()
  expect(() => replayed(saved, [b, a], [0, 1], 'one')).toThrow()
  expect(() => replayed(saved, [a], [0], 'one')).toThrow()
  expect(() => replayed({ ...saved, steps: 81 }, [a, b], [0, 1], 'one')).toThrow()
})

test('a plan rejects repeated places, repeated runs and seeds outside its control pool', () => {
  const plan = { format: 1, source: 'one', id: 'id', from: 4, steps: 80, pool: 5 }
  const choose = { position: 0, seeds: [4] }
  const load = (choices: unknown[]) => read_plan(JSON.stringify({ ...plan, choices }), 5)
  expect(() => load([choose, choose])).toThrow()
  expect(() => load([])).toThrow()
  expect(() => load([null])).toThrow()
  for (const seeds of [[5, 5], [3], [9], [4.5], ['4'], null]) {
    expect(() => load([{ position: 0, seeds }])).toThrow()
  }
  expect(() => read_plan(JSON.stringify({ ...plan, choices: [choose] }), 6)).toThrow()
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

test('a missed change names the seed that showed it and the earliest differing snapshot', () => {
  const first = { told: 'one', shown: 'one' }
  const next = { told: 'two', shown: 'two' }
  const original = { ...next, kept: 'same', steps: [first, next] }
  const seen: Difference[] = []
  differences(seen, 1, original, original)
  expect(seen).toEqual([])
  const changed = { ...next, told: 'other' }
  differences(seen, 2, original, { ...original, ...changed, steps: [first, changed] })
  differences(seen, 3, original, {
    ...original, told: 'other', shown: 'different', kept: 'missing', steps: [first],
  })
  expect(seen).toEqual([
    { part: 'told', seed: 2, before_step: 2 },
    { part: 'shown', seed: 3, before_step: 2 },
    { part: 'kept', seed: 3, before_step: null },
  ])
})
