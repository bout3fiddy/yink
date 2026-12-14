import { test, expect } from 'bun:test'
import { readdirSync } from 'node:fs'
import { gate_match, shard_plan, webkit_journeys } from './gate_shards'

test('the gate covers the exact Playwright project on each engine, with no stale paths', () => {
  const files = readdirSync('tests', { recursive: true, encoding: 'utf8' })
  const paths = files.filter((file) => file.endsWith('.e2e.ts'))
  for (const engine of ['chromium', 'webkit'] as const) {
    const count = engine === 'chromium' ? 6 : 3
    const patterns = engine === 'chromium' ? ['**/*.e2e.ts'] : webkit_journeys
    const expected = engine === 'chromium' ? paths : patterns.map((glob) => glob.slice(3))
    const groups = Array.from({ length: count }, (_, n) =>
      gate_match(engine, patterns, (n + 1) + '/' + count))
    expect(groups.flat().sort()).toEqual(expected.map((name) => '**/tests/' + name).sort())
  }
})

test('every journey is assigned once, regardless of directory order and new files', () => {
  const files = readdirSync('tests', { recursive: true, encoding: 'utf8' })
  const paths = files.filter((file) => file.endsWith('.e2e.ts'))
  paths.push('new/future.e2e.ts')
  for (const engine of ['chromium', 'webkit'] as const) {
    const count = engine === 'chromium' ? 6 : 3
    const plan = shard_plan(paths, engine, count)
    expect(plan).toEqual(shard_plan([...paths].reverse(), engine, count))
    expect(plan.flatMap((group) => group.files).sort()).toEqual([...paths].sort())
    const times = plan.map((group) => group.seconds)
    expect(Math.max(...times) - Math.min(...times)).toBeLessThanOrEqual(20)
  }
})
