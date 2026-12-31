import { expect, test } from 'bun:test'
import { edit_tests, feedback, local_commands, nearby } from './gate_feedback'
import { quick_files } from './gate_unit'

test('typecheck code before pushing, keep the browser local to affected', () => {
  const types = ['typecheck']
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
    ['src/simulation/simulation.test.ts', "import './prng'"],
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
  expect(result.deferred).toEqual(['src/cli/cli.test.ts', 'src/simulation/simulation.test.ts'])
  expect(result.journeys).toEqual(['tests/voice.e2e.ts', 'tests/talk.e2e.ts'])
})

test('an edit runs its own test and the one beside it, however large, then a few nearby', () => {
  const sources = new Map([
    ['src/server/wake.ts', ''],
    ['src/server/wake.test.ts', "import './wake'"],
    ['src/server/wake.symbiote.test.ts', "import './wake'"],
    ['src/server/board.test.ts', "import './wake'"],
    ['src/tiger_style.test.ts', "import './server/wake'"],
    ['tests/wake.e2e.ts', "import '../src/server/wake'"],
  ])
  for (let i = 0; i < 10; i++) {
    sources.set('src/client/near' + i + '.test.ts', "import '../server/wake'")
  }
  const changed = ['src/server/wake.ts', 'src/server/wake.symbiote.test.ts']
  const tests = edit_tests(changed, sources)
  expect(tests.slice(0, 2).sort()).toEqual([
    'src/server/wake.symbiote.test.ts', 'src/server/wake.test.ts',
  ])
  expect(tests).toHaveLength(10)
  expect(tests.slice(2).every((file) => file.startsWith('src/client/near'))).toBe(true)
  expect(edit_tests(['README.md'], sources)).toEqual([])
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
