import { expect, test } from 'bun:test'
import { board_speed_needed, gate_scope } from './gate_scope'
import { quick_files, unit_groups } from './gate_unit'

test('words and the gate’s own scripts ask for the unit tests alone', () => {
  expect(gate_scope(['AGENTS.md'])).toBe('unit')
  expect(gate_scope(['docs/specs/a.md', 'src/dev/gate.ts', 'site/notes.md'])).toBe('unit')
})

test('the landing page and the docs ask for the site’s journey', () => {
  expect(gate_scope(['site/index.html'])).toBe('site')
  expect(gate_scope(['src/docs/pages/cli.ts', 'README.md', 'tests/site.e2e.ts'])).toBe('site')
  expect(gate_scope(['src/site/worker.ts', 'wrangler.jsonc'])).toBe('site')
})

test('anything else, anything unknown, and nothing at all ask for everything', () => {
  expect(gate_scope(['src/client/chat.ts'])).toBe('full')
  expect(gate_scope(['site/index.html', 'src/server/board.ts'])).toBe('full')
  expect(gate_scope(['tests/phone.e2e.ts'])).toBe('full')
  expect(gate_scope(['.github/workflows/gate.yml'])).toBe('full')
  expect(gate_scope(['package.json'])).toBe('full')
  expect(gate_scope(['brand_new/thing.ts'])).toBe('full')
  expect(gate_scope([])).toBe('full')
})

test('only app inputs require a speed comparison on branches', () => {
  expect(board_speed_needed([])).toBe(true)
  expect(board_speed_needed(['tests/phone.e2e.ts', 'src/client/board.test.ts'])).toBe(false)
  expect(board_speed_needed(['site/index.html', 'src/dev/gate.ts'])).toBe(false)
  for (const file of ['src/server/http.ts', 'src/client/page.tsx', 'src/shared/held.ts',
    'src/relay/peer.ts', 'vite.config.ts', 'public/sw.js', 'bun.lock']) {
    expect(board_speed_needed(['README.md', file])).toBe(true)
  }
})

test('every test belongs to one process, including tests in new directories', () => {
  const files = [
    'src/cli/cli.test.ts', 'tests/guards.test.ts', 'src/client/chat_message.test.tsx',
    'src/server/direct_simulation.test.ts', 'new/code.spec.js', 'test/new_test.mjs',
  ]
  const all = [...files, 'tests/pages.e2e.ts', 'src/server/http_latest.ts', 'tools/test.py']
  const groups = unit_groups(all)
  expect(groups.flat().sort()).toEqual(files.map((file) => './' + file).sort())
  expect(groups[0]).toEqual(['./src/cli/cli.test.ts'])
  expect(groups[1]).toEqual(['./tests/guards.test.ts'])
  expect(groups[2]).toEqual(['./src/server/direct_simulation.test.ts'])
})

test('the first result moves tests forward exactly once, including new files in the rest', () => {
  const files = [...quick_files, 'tests/new.test.ts', 'src/client/another.spec.ts', 'main.ts']
  const full = unit_groups(files).flat().sort()
  const early = quick_files.map((file) => './' + file)
  const rest = unit_groups(files, 'remaining').flat()
  expect([...early, ...rest].sort()).toEqual(full)
  expect(rest).toEqual(['./tests/new.test.ts', './src/client/another.spec.ts'])
  expect(early).toContain('./tests/transitions.test.ts')
  expect(early).toContain('./tests/services.test.ts')
  expect(() => unit_groups(files.slice(1), 'remaining')).toThrow('Missing')
})
