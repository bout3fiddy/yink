import { expect, test } from 'bun:test'
import { chosen_of, chosen_read, decide, reach_min, share_of, type Chosen } from './gate'
import type { FoundIn, Share, Tried } from './reach'
import { Findings } from './world/findings'
import { slot_kind } from './world/slots'

// Ten statements, of which so many are reached, from the first on.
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
    // The longest comes first, so that none begins as the others are done.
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

test('a repeated seed counts once, even in two shares', () => {
  const first = found('wrong field', [7])
  expect(both([first], [first]).red).toBe(false)
  expect(both([first], [found('wrong field', [7, 9])]).red).toBe(true)
})

test('an explained occurrence cannot hide another with the same key after a restart', () => {
  const first = {
    check: 'a check', key: 'an effect', words: 'a message', detail: 'explained',
    at_ms: 10, step: 1, known: 'old cause',
  }
  const fresh = { ...first, detail: 'unexplained', known: null, at_ms: 20, step: 2 }
  for (const order of [[first, fresh], [fresh, first]]) {
    const seen = new Findings()
    for (const one of order) seen.add(one)
    expect(seen.list).toEqual([fresh])
    expect(seen.add({ ...fresh, at_ms: 30 })).toBeNull()
  }
})

test('the gate says which comparisons have too few distinct seeds, including zero', () => {
  const first = share(2, { compared: { drawing: [7, 9], restart: [7] } })
  const next = share(2, { compared: { drawing: [11], restart: [7] } })
  const result = decide([first, next], 4, reach_min)
  expect(result.red).toBe(false)
  expect(result.lines.join('\n')).toContain('drawing 3')
  expect(result.lines.join('\n')).toContain('restart 1')
  expect(result.lines.join('\n')).toContain('agent answer 0')
  expect(result.lines.join('\n')).toContain('prompt limit 0')
  expect(result.lines.join('\n')).toContain('require --explore')
  const few = result.lines.find((line) => line.startsWith('Too few seeds'))
    ?.split(': ')[1]?.slice(0, -1).split(', ')
  expect(few).toContain('restart')
  expect(few).not.toContain('drawing')
})

test('two objects losing the same field get one key, different fields stay separate', () => {
  const lost = (seed: number, id: string, field: string) =>
    [found(slot_kind(`record ${id} ${field}`), [seed])]
  const a = '01234567-aaaa-7111-bbbb-222222222222'
  const b = '12345678-bbbb-7222-aaaa-111111111111'
  const one = lost(3, a, 'name')
  expect(one[0]!.key).toBe('record … name')
  expect(both(one, lost(5, b, 'name')).red).toBe(true)
  expect(both(one, lost(5, b, 'other')).red).toBe(false)
  expect(both(one, lost(3, b, 'name')).red).toBe(false)
  expect(slot_kind('board name default')).toBe(slot_kind('board name 0123456789abcdef'))
  expect(slot_kind('default_model')).toBe('default_model')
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

test('too little reached or a share that is missing makes it red', () => {
  expect(decide([share(200, {}, 8)], 200, reach_min).red).toBe(false)
  expect(decide([share(200, {}, 7)], 200, reach_min).red).toBe(true)
  expect(decide([share(100)], 200, reach_min).red).toBe(true)
  expect(decide([], 200, reach_min).red).toBe(true)
  // Together they reach what none reaches alone.
  const [low, high] = [[15, 0], [240, 3]].map((bytes) => Buffer.from(bytes).toString('base64'))
  const parts = [share(100, { reached: low! }), share(100, { reached: high! })]
  expect(decide(parts, 200, 1).red).toBe(false)
  expect(() => decide([share(100), share(100, { source: 'b' })], 200, 0)).toThrow()
})
