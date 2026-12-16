import { test, expect } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  chromium_workers, controls, gate_match, needs_ffmpeg, project_match, shard_plan, webkit_journeys,
} from './gate_shards'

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

test('one Chromium machine gives the long frames and timing checks room', () => {
  const groups = Array.from({ length: 6 }, (_, i) =>
    gate_match('chromium', [], (i + 1) + '/6', false))
  const widths = groups.map(chromium_workers)
  expect(widths.sort()).toEqual([2, 3, 3, 3, 3, 3])
  const quiet = groups.find((files) => chromium_workers(files) === 2)!
  expect(quiet.some(needs_ffmpeg)).toBe(false)
  for (const name of ['picture', 'board_pose', 'todos', 'chat_latency', 'ink_cadence']) {
    expect(quiet).toContain('**/tests/' + name + '.e2e.ts')
  }
  expect(chromium_workers(['nested/PICTURE.E2E.ts'])).toBe(2)
})

test('every journey using a codec keeps ffmpeg, including optional speech decoding', () => {
  const files = readdirSync('tests', { recursive: true, encoding: 'utf8' })
  for (const file of files.filter((name) => /\.e2e\.ts$/i.test(name))) {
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
  const paths = files.filter((file) => /\.e2e\.ts$/i.test(file))
  for (const pattern of webkit_journeys) {
    expect(pattern).toMatch(/^\*\*\/\w+\.e2e\.ts$/)
    expect(paths).toContain(pattern.slice(3))
  }
  for (const engine of ['chromium', 'webkit'] as const) {
    const count = engine === 'chromium' ? 6 : 3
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
  for (const engine of ['chromium', 'webkit'] as const) {
    const count = engine === 'chromium' ? 6 : 3
    const plan = shard_plan(paths, engine, count)
    expect(plan).toEqual(shard_plan([...paths].reverse(), engine, count))
    expect(plan.flatMap((group) => group.files).sort()).toEqual([...paths].sort())
    const times = plan.map((group) => group.seconds)
    expect(Math.max(...times) - Math.min(...times)).toBeLessThanOrEqual(20)
  }
})
