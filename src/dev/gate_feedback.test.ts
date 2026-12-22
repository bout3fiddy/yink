import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { feedback, local_commands, nearby, sim_stage } from './gate_feedback'
import { quick_files } from './gate_unit'
import { with_sim_queue } from './sim_queue'

test('typecheck code before pushing, keep the browser local to affected', () => {
  const types = ['typecheck', '--incremental', '--tsBuildInfoFile', 'tmp/gate.tsbuildinfo']
  const code = ['src/client/chat_delivery.test.ts', 'README.md']
  expect(local_commands(code, true, true)).toEqual([types, ['quick:controls']])
  expect(local_commands(code, true, false)).toEqual([types])
  expect(local_commands(['bun.lock'], false, true)).toEqual([types])
  expect(local_commands([], false, true)).toEqual([types])
  expect(local_commands(['README.md'], false, true)).toEqual([])
})

test('changed tests run first, then direct and indirect users without cycles or duplicates', () => {
  const sources = new Map([
    ['src/shared/a.ts', "import './b'"],
    ['src/shared/b.ts', "import './a'"],
    ['src/client/start.tsx', "export const start = () => import('../shared/a')"],
    ['src/client/panel.test.tsx', "import './start'; import '../shared/b'"],
    ['src/shared/a.test.ts', "import './a'"],
    ['src/shared/changed.test.ts', ''],
    ['src/shared/other.test.ts', ''],
  ])
  const changed = ['src/shared/a.ts', 'src/shared/changed.test.ts', 'src/shared/a.ts']
  expect(nearby(changed, sources)).toEqual([
    'src/shared/changed.test.ts', 'src/shared/a.test.ts', 'src/client/panel.test.tsx',
  ])
  expect(nearby(['src/client/start.tsx'], sources)).toEqual(['src/client/panel.test.tsx'])
  sources.set('src/shared/broken.ts', 'const x = ;')
  expect(() => nearby(changed, sources)).toThrow('src/shared/broken.ts')
})

test('local work stays small on shared changes, and style and quick checks never drop', () => {
  const changes = ['src/shared/a.ts']
  const sources = new Map([['src/shared/a.ts', '']])
  for (let i = 0; i < 21; i++) sources.set('src/client/t' + i + '.test.ts', "import '../shared/a'")
  const result = feedback(changes, sources)
  expect(result.extra).toHaveLength(8)
  expect(result.deferred).toHaveLength(13)
  expect([...result.extra, ...result.deferred]).toEqual(nearby(changes, sources))
  expect(result.controls).toBe(false)
  expect(result.tests).toContain('src/tiger_style.test.ts')
  expect(result.tests).toContain('src/client/type.test.ts')
  for (const file of quick_files) expect(result.tests).toContain(file)
  const core = feedback([], new Map())
  expect(core.tests.length).toBe(quick_files.length + 2)
  expect(core.extra).toEqual([])
})

test('earlier edits cannot displace the tests of the latest edit on a large branch', () => {
  const earlier = 'src/shared/old.ts'
  const latest = 'src/shared/new.ts'
  const sources = new Map([[earlier, ''], [latest, '']])
  for (const stem of ['old', 'new']) {
    for (let i = 0; i < 10; i++) {
      sources.set('src/client/' + stem + i + '.test.ts', "import '../shared/" + stem + "'")
    }
  }
  const changed = [earlier, latest]
  const original = feedback(changed, sources)
  const alone = feedback([latest], sources)
  const together = feedback(changed, sources, [latest])
  expect(together.extra).toEqual([...original.extra, ...alone.extra])
  expect(together.extra).toHaveLength(16)
  expect(together.deferred).toHaveLength(4)
  expect(feedback(changed, sources, [earlier, earlier])).toEqual(original)
  expect(feedback(changed, sources, ['src/cli/unrelated.ts'])).toEqual(original)
})

test('small boundary checks run locally while costly units and journeys stay visible', () => {
  const sources = new Map([
    ['src/simulation/prng.ts', ''],
    ['src/simulation/agent_hosts.test.ts', "import './prng'"],
    ['src/simulation/prng.test.ts', "import './prng'"],
    ['src/server/crop_images.test.ts', ''],
    ['src/cli/cli.test.ts', ''],
    ['src/cli/board_map.test.ts', ''],
    ['vite.config.ts', ''],
    ['tests/latency_transform.ts', "import '../vite.config'"],
    ['tests/latency_labels.test.ts', "import './latency_transform'"],
    ['tests/microphone_fake.ts', ''],
    ['tests/talk.e2e.ts', "import './microphone_fake'"],
    ['tests/voice.e2e.ts', ''],
    ['tests/phone.e2e.ts', ''],
  ])
  const result = feedback([
    'src/simulation/prng.ts', 'src/cli/board_map.test.ts', 'src/server/crop_images.test.ts',
    'src/cli/cli.test.ts', 'vite.config.ts', 'tests/microphone_fake.ts', 'tests/voice.e2e.ts',
  ], sources)
  expect(result.extra).toEqual([
    'src/docs/build.test.ts', 'src/cli/board_map.test.ts', 'src/server/crop_images.test.ts',
    'src/simulation/prng.test.ts', 'tests/latency_labels.test.ts',
  ])
  expect(result.deferred).toEqual(['src/cli/cli.test.ts', 'src/simulation/agent_hosts.test.ts'])
  expect(result.journeys).toEqual(['tests/voice.e2e.ts', 'tests/talk.e2e.ts'])
})

test('cover file readers and controls even without a direct import', () => {
  for (const file of ['src/cli/help.ts', 'src/docs/pages/agents.html', 'site/index.html']) {
    expect(feedback([file], new Map()).tests).toContain('src/docs/build.test.ts')
  }
  for (const file of ['src/client/view.css', 'src/client/app.tsx', 'tests/components.e2e.ts']) {
    expect(feedback([file], new Map()).controls).toBe(true)
  }
  const sources = new Map([['src/client/gesture.test.ts', '']])
  const result = feedback([...sources.keys()], sources)
  expect(result.tests.filter((file) => file.endsWith('gesture.test.ts'))).toHaveLength(1)
})

test('local simulation stage runs only when simulation inputs change', () => {
  expect(sim_stage(['README.md', 'src/client/chat.tsx', 'tests/phone.e2e.ts'], true)).toBe('none')
  expect(sim_stage(['README.md', 'src/client/chat.tsx'], false)).toBe('none')
  expect(sim_stage(['src/server/http.test.ts'], false)).toBe('none')
  expect(sim_stage(['src/server/board.ts'], true)).toBe('unit')
  expect(sim_stage(['src/server/board.ts'], false)).toBe('full')
  expect(sim_stage(['src/simulation/simulation.test.ts'], false)).toBe('full')
  expect(sim_stage(['src/client/native_history.ts'], true)).toBe('unit')
})

test('local simulation queue recovers a dead owner and releases cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-queue-'))
  const lock = join(dir, 'lock')
  const saved = process.env.CI
  delete process.env.CI
  try {
    mkdirSync(lock)
    writeFileSync(join(lock, 'owner'), JSON.stringify({ pid: 999_999_999, cwd: dir }))
    const ran = await with_sim_queue(async () => 'ok', lock)
    expect(ran).toBe('ok')
  } finally {
    if (saved !== undefined) process.env.CI = saved
    rmSync(dir, { recursive: true, force: true })
  }
})
