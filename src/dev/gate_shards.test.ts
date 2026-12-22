import { test, expect } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  controls, gate_match, needs_ffmpeg, project_match, shard_plan, webkit_journeys,
} from './gate_shards'

// Project, machines and installations of ffmpeg.
const layouts = [['chromium', 10, 3], ['chromium', 12, 3], ['webkit', 5, 2]] as const

test('preserve case, nesting and literal filenames across the browser shards', () => {
  const files = ['next/Phone.E2E.ts', 'phone.e2e.ts', 'part[1].e2e.ts', 'part1.e2e.ts']
  for (const engine of ['chromium', 'webkit'] as const) {
    const patterns = engine === 'chromium' ? ['**/*.e2e.ts'] : webkit_journeys
    const expected = engine === 'chromium' ? files : files.slice(0, 2)
    const matches = ['1/2', '2/2'].flatMap((group) =>
      project_match(engine, patterns, group, files))
    expect(matches).toHaveLength(expected.length)
    for (const file of files) {
      const count = matches.filter((pattern) =>
        pattern instanceof RegExp && pattern.test(resolve('tests', file))).length
      expect(count, file).toBe(Number(expected.includes(file)))
    }
  }
  expect(needs_ffmpeg('nested/VOICE.E2E.ts')).toBe(true)
})

test.each([10, 12])('one of %i Chromium machines runs the controls, then its other files', (n) => {
  const first: string[] = []
  for (let i = 1; i <= n; i++) {
    const group = i + '/' + n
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
  for (const file of files.filter((name) => /\.e2e\.ts$/i.test(name))) {
    const source = readFileSync('tests/' + file, 'utf8')
    if (/ffmpeg|direct_board\.ts|fixtures\/real_media/.test(source)) {
      expect(needs_ffmpeg(file), file).toBe(true)
    }
  }
  for (const [engine, count, installs] of layouts) {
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
  const paths = files.filter((file) => /\.e2e\.ts$/i.test(file))
  for (const pattern of webkit_journeys) {
    expect(pattern).toMatch(/^\*\*\/\w+\.e2e\.ts$/)
    expect(paths).toContain(pattern.slice(3))
  }
  for (const [engine, count] of layouts) {
    const patterns = engine === 'chromium' ? ['**/*.e2e.ts'] : webkit_journeys
    const expected = engine === 'chromium' ? paths : paths.filter((path) =>
      patterns.includes('**/' + path.split('/').pop()!.toLowerCase()))
    const groups = Array.from({ length: count }, (_, n) =>
      gate_match(engine, patterns, (n + 1) + '/' + count))
    expect(groups.flat().sort()).toEqual(expected.map((name) => '**/tests/' + name).sort())
  }
})

test('every journey is assigned once, regardless of directory order and new files', () => {
  const files = readdirSync('tests', { recursive: true, encoding: 'utf8' })
  const paths = files.filter((file) => /\.e2e\.ts$/i.test(file))
  paths.push('new/future.e2e.ts')
  for (const [engine, count] of layouts) {
    const plan = shard_plan(paths, engine, count)
    expect(plan).toEqual(shard_plan([...paths].reverse(), engine, count))
    expect(plan.flatMap((group) => group.files).sort()).toEqual([...paths].sort())
    const times = plan.map((group) => group.seconds)
    expect(Math.max(...times) - Math.min(...times)).toBeLessThanOrEqual(20)
  }
  const webkit = shard_plan(
    paths.filter((file) => webkit_journeys.includes('**/' + file.split('/').pop()!.toLowerCase())),
    'webkit',
    5,
  )
  expect(webkit[4]!.files.some(needs_ffmpeg)).toBe(false)
  expect(webkit[4]!.files.length).toBeGreaterThan(0)
})
