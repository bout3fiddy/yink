import { expect, test } from 'bun:test'
import { feedback, nearby } from './gate_feedback'
import { quick_files } from './gate_unit'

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
  expect(result.deferred).toBe(13)
  expect(result.controls).toBe(false)
  expect(result.tests).toContain('src/tiger_style.test.ts')
  expect(result.tests).toContain('src/client/type.test.ts')
  for (const file of quick_files) expect(result.tests).toContain(file)
  const core = feedback([], new Map())
  expect(core.tests.length).toBe(quick_files.length + 2)
  expect(core.extra).toEqual([])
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
