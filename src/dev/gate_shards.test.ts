import { test, expect } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { controls, gate_match, needs_ffmpeg, shard_plan, webkit_journeys } from './gate_shards'

test('one Chromium machine runs the controls first and then every other file it owns', () => {
  const first: string[] = []
  for (let i = 1; i <= 6; i++) {
    const group = i + '/6'
    const all = gate_match('chromium', [], group, false)
    if (!all.includes(controls)) continue
    expect(all.some(needs_ffmpeg)).toBe(false)
    const remaining = gate_match('chromium', [], group, true)
    first.push(controls)
    expect([controls, ...remaining].sort()).toEqual(all.sort())
  }
  expect(first).toEqual(['**/tests/components.e2e.ts'])
  expect(webkit_journeys).toContain('**/components.e2e.ts')
})

test('every journey using a codec keeps ffmpeg, including optional speech decoding', () => {
  const files = readdirSync('tests', { recursive: true, encoding: 'utf8' })
  for (const file of files.filter((name) => name.endsWith('.e2e.ts'))) {
    const source = readFileSync('tests/' + file, 'utf8')
    if (/ffmpeg|direct_board\.ts|fixtures\/real_media/.test(source)) {
      expect(needs_ffmpeg(file), file).toBe(true)
    }
  }
  for (const [engine, count, installs] of [['chromium', 6, 2], ['webkit', 3, 1]] as const) {
    const groups = Array.from({ length: count }, (_, n) =>
      gate_match(engine, webkit_journeys, (n + 1) + '/' + count))
    expect(groups.filter((files) => files.some(needs_ffmpeg))).toHaveLength(installs)
    const installed = groups.filter((files) => files.some(needs_ffmpeg)).flat()
    expect(installed).toContain('**/tests/real_setup.e2e.ts')
    if (engine === 'chromium') expect(installed).toContain('**/tests/talk.e2e.ts')
  }
})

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
