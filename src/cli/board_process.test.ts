// A board started from a checkout with uncommitted sources says so in its log, and still starts.

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { run_sync } from '../runtime/runtime'
import { port_from_env, sources_uncommitted, sources_warning } from './board_process'

function git(root: string, ...args: string[]) {
  const done = run_sync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd: root,
  })
  expect(done.exit_code).toBe(0)
}

test('uncommitted changes under src/ are named, and nothing else is', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sources-'))
  try {
    git(root, 'init', '-q')
    fs.mkdirSync(path.join(root, 'src'))
    fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'one\n')
    fs.writeFileSync(path.join(root, 'notes.md'), 'one\n')
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'first')
    expect(sources_uncommitted(root)).toEqual([])

    // A change to a file outside src/ is not the board's to run.
    fs.writeFileSync(path.join(root, 'notes.md'), 'two\n')
    expect(sources_uncommitted(root)).toEqual([])

    fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'two\n')
    fs.writeFileSync(path.join(root, 'src', 'b.ts'), 'new\n')
    expect(sources_uncommitted(root).sort()).toEqual(['src/a.ts', 'src/b.ts'])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }

  // A folder that is no checkout names nothing.
  expect(sources_uncommitted(os.tmpdir())).toEqual([])
})

test('the warning is loud, names a few files, and is absent for a clean tree', () => {
  expect(sources_warning([], '/repo')).toBeNull()

  const one = sources_warning(['src/a.ts'], '/repo')!
  expect(one.startsWith('WARNING: this board runs /repo with 1 uncommitted change under')).toBe(
    true,
  )
  expect(one).toContain('    src/a.ts')

  const many = Array.from({ length: 13 }, (_, i) => `src/f${i}.ts`)
  const told = sources_warning(many, '/repo')!
  expect(told).toContain('13 uncommitted changes')
  expect(told).toContain('    src/f9.ts')
  expect(told).not.toContain('src/f10.ts')
  expect(told).toContain('    and 3 more')
})

test('port_from_env reads a valid configured port and ignores invalid values', () => {
  expect(port_from_env({})).toBeNull()
  expect(port_from_env({ YINK_PORT: '8137' })).toBe(8137)
  expect(port_from_env({ TLDRAW_SYNC_PORT: '9000', YINK_PORT: '8137' })).toBe(9000)
  expect(port_from_env({ TLDRAW_SYNC_PORT: '0' })).toBeNull()
  expect(port_from_env({ TLDRAW_SYNC_PORT: '70000' })).toBeNull()
  expect(port_from_env({ TLDRAW_SYNC_PORT: 'abc' })).toBeNull()
})

test('a refused spawn is a failure result, not an assertion', async () => {
  const { server_spawn } = await import('./board_process')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spawn-'))
  const saved = process.execPath
  try {
    process.execPath = path.join(root, 'no-such-bun')
    const spawned = server_spawn(49152, root)
    expect(spawned.ok).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 20))
  } finally {
    process.execPath = saved
    fs.rmSync(root, { recursive: true, force: true })
  }
})
