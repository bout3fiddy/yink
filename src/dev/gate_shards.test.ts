import { test, expect } from 'bun:test'
import { readdirSync } from 'node:fs'
import { shard_plan } from './gate_shards'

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
