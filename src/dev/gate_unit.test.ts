import { expect, test } from 'bun:test'
import { unit_groups } from './gate_unit'

test('every test belongs to one process, including tests in new directories', () => {
  const files = [
    'src/cli/cli.test.ts', 'tests/guards.test.ts', 'src/client/chat_message.test.tsx',
    'src/server/direct_simulation.test.ts', 'new/code.spec.js', 'test/new_test.mjs',
  ]
  const all = [...files, 'tests/pages.e2e.ts', 'src/server/http_latest.ts', 'tools/test.py']
  const [cli, rest] = unit_groups(all)
  expect(cli).toEqual(files.slice(0, 2).map((file) => './' + file))
  expect(rest).toEqual(files.slice(2).map((file) => './' + file))
})
