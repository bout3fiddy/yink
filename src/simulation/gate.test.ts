import { expect, test } from 'bun:test'
import {
  chosen_of, chosen_read, decide, reach_min, share_of, unended_of, work_s_of, type Chosen,
} from './gate'
import type { FoundIn, Share, Tried } from './reach'

const share = (count: number, more: Partial<Share> = {}, reached = 9): Share => ({
  count, steps: 80, found: [], not_simulated: [], releases_old: [], source: 'a',
  statements: 10, reached: Buffer.from([255, 3].map((byte, at) =>
    byte & (2 ** Math.max(0, reached - at * 8) - 1))).toString('base64'),
  ...more,
})
const found = (key: string, seeds: number[], more: Partial<FoundIn> = {}): FoundIn =>
  ({ check: 'a check', key, words: `It is ${key}.`, known: null, seeds, ...more })
const both = (one: FoundIn[], other: FoundIn[]) =>
  decide([share(100, { found: one }), share(100, { found: other })], 200, reach_min)

test('the shares make every run once, and none works much longer than another', () => {
  const chosen: Chosen = Array.from({ length: 40 }, (_, at) => [at + 7, 1 + at * 13 % 20])
  const work_s = new Map(chosen)
  for (const count of [1, 3, 4, 7]) {
    const shares = Array.from({ length: count }, (_, at) => share_of(at + 1, count, chosen))
    expect(shares.flat().sort((a, b) => a - b)).toEqual(chosen.map(([seed]) => seed))
    const takes = shares.map((seeds) => seeds.reduce((sum, seed) => sum + work_s.get(seed)!, 0))
    expect(Math.max(...takes) - Math.min(...takes)).toBeLessThanOrEqual(20)
    for (const [first, ...rest] of shares) {
      for (const seed of rest) expect(work_s.get(seed)!).toBeLessThanOrEqual(work_s.get(first!)!)
    }
  }
  expect(() => share_of(4, 3, chosen)).toThrow()
  expect(new Set(chosen_read().map(([seed]) => seed)).size).toBe(chosen_read().length)
})

test('the runs that add the most for their time are chosen, as long as there is time', () => {
  const tried = (seed: number, work_s: number, bits: number): Tried =>
    ({ seed, work_ms: work_s * 1000, reached: Buffer.from([bits]).toString('base64') })
  const all = [tried(1, 4, 0b1111), tried(2, 1, 0b11), tried(3, 2, 0b110011), tried(4, 1, 0b11)]
  expect(chosen_of(all, 100).map(([seed]) => seed)).toEqual([2, 3, 1, 4])
  expect(chosen_of(all, 3)).toEqual([[2, 1], [3, 2]])
  expect(chosen_of([], 3)).toEqual([])
  expect(work_s_of(all, [[1, 9], [3, 9]])).toBe(6)
  expect(() => work_s_of(all, [[1, 9], [5, 9]])).toThrow()
})

test('a run that did not end is chosen no more, nor is one that comes near its limit', () => {
  const tried = (seed: number, work_s: number, bits: number): Tried =>
    ({ seed, work_ms: work_s * 1000, reached: Buffer.from([bits]).toString('base64') })
  const all = [tried(1, 61, 0b11111111), tried(2, 60, 0b11), tried(3, 2, 0b100)]
  expect(chosen_of(all, 1000).map(([seed]) => seed)).toEqual([3, 2])
  const without_end = unended_of([found('a run does not end', [5]), found('odd', [7])])
  expect(work_s_of(all, [[3, 9], [5, 40]], without_end)).toBe(42)
  expect(() => work_s_of(all, [[3, 9], [7, 40]], without_end)).toThrow()
})

test('what is new and comes in two runs makes it red, also when two shares have one each', () => {
  expect(both([], []).red).toBe(false)
  const once = both([found('odd', [7])], [])
  expect(once.red).toBe(false)
  expect(once.lines).toContain('  in 1 of 200 runs: bun src/simulation/main.ts --seed 7')
  const more = both([found('odd', [7]), found('other', [7])], [found('third', [103])])
  expect(more.lines).toContain('It is odd. (and 1 more)')
  expect(more.lines).toContain('It is third.')
  expect(both([found('odd', [7])], [found('odd', [103])]).red).toBe(true)
  expect(both([found('odd', [7, 9])], []).red).toBe(true)
  expect(both([found('odd', [7])], [found('other', [103])]).red).toBe(false)
  expect(both([found('odd', [7, 9], { known: 'told before' })], []).red).toBe(false)
})

test('of much that is found the most frequent stands last, with what decides', () => {
  const many = Array.from({ length: 9 }, (_, at) => found(`fault ${at}`, [1, 2]))
  const { lines } = both([...many, found('everywhere', [1, 2, 3])], [])
  expect(lines.slice(-15)).toContain('It is everywhere.')
  expect(lines.filter((line) => line.startsWith('It is'))).toHaveLength(10)
})

test('two runs that fail by themselves make it red, whatever the reasons', () => {
  const lost = found('a run does not end', [7])
  const threw = (seed: number) =>
    found('the simulation itself: a step', [seed], { check: 'the simulation itself' })
  expect(both([lost], []).red).toBe(false)
  expect(both([lost], [threw(103)]).red).toBe(true)
  expect(both([lost, threw(7)], []).red).toBe(false)
})

test('what the simulation cannot do yet is said once, and does not make it red', () => {
  const shares = [['a door'], ['a door', 'a bell'], []].map((not_simulated) =>
    share(100, { not_simulated }))
  const { red, lines } = decide(shares, 300, reach_min)
  expect(red).toBe(false)
  expect(lines).toContain('Not simulated yet: a bell; a door.')
})

test('too little reached is a warning, and stops nothing', () => {
  const enough = decide([share(200, {}, 8)], 200, reach_min)
  expect([enough.red, enough.warning]).toEqual([false, null])
  const { red, warning, lines } = decide([share(200, {}, 7)], 200, reach_min)
  expect(red).toBe(false)
  expect(warning).toContain('less than 78.0 %')
  expect(lines).toContain(warning!)
  expect(lines.some((line) => line.includes('gate.ts choose'))).toBe(true)
  expect(lines.at(-1)).toBe('Nothing new was found in more than one run.')
  const fault = [found('odd', [7, 9])]
  expect(decide([share(200, { found: fault }, 7)], 200, reach_min).red).toBe(true)
})

test('a share that is missing makes it red, and says nothing of what the others reach', () => {
  const missing = decide([share(100, {}, 1)], 200, reach_min)
  expect([missing.red, missing.warning]).toEqual([true, null])
  expect(decide([], 200, reach_min).red).toBe(true)
  const [low, high] = [[15, 0], [240, 3]].map((bytes) => Buffer.from(bytes).toString('base64'))
  const parts = [share(100, { reached: low! }), share(100, { reached: high! })]
  expect(decide(parts, 200, 1).warning).toBe(null)
  expect(decide(parts, 200, 1.1).warning).not.toBe(null)
  expect(() => decide([share(100), share(100, { source: 'b' })], 200, 0)).toThrow()
})
