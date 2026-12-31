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

    fs.writeFileSync(path.join(root, 'notes.md'), 'two\n')
    expect(sources_uncommitted(root)).toEqual([])

    fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'two\n')
    fs.writeFileSync(path.join(root, 'src', 'b.ts'), 'new\n')
    expect(sources_uncommitted(root).sort()).toEqual(['src/a.ts', 'src/b.ts'])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }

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

test('server.log is never written through a link or a replaced parent', async () => {
  const { log_file, log_tail, server_spawn } = await import('./board_process')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spawn-log-link-'))
  const saved = process.execPath
  const data = path.join(root, 'data')
  const outside = path.join(root, 'outside.txt')
  try {
    fs.mkdirSync(data)
    process.execPath = path.join(root, 'no-such-bun')
    for (const linked of ['symlink', 'hardlink']) {
      fs.writeFileSync(outside, 'precious\n')
      if (linked === 'symlink') fs.symlinkSync(outside, log_file(data))
      else fs.linkSync(outside, log_file(data))
      expect(server_spawn(49152, data).ok).toBe(false)
      expect(fs.readFileSync(outside, 'utf8')).toBe('precious\n')
      expect(log_tail(data)).toBe('')
      fs.rmSync(log_file(data))
    }

    const first = path.join(root, 'first')
    const second = path.join(root, 'second')
    fs.mkdirSync(first)
    fs.mkdirSync(second)
    const nested = path.join(root, 'nested')
    fs.symlinkSync(first, nested)
    const moved = path.join(nested, 'data')
    expect(server_spawn(49152, moved).ok).toBe(false)
    fs.rmSync(nested)
    fs.symlinkSync(second, nested)
    fs.mkdirSync(path.join(second, 'data'))
    fs.writeFileSync(outside, 'precious\n')
    fs.symlinkSync(outside, path.join(second, 'data', 'server.log'))
    expect(server_spawn(49152, moved).ok).toBe(false)
    expect(fs.readFileSync(outside, 'utf8')).toBe('precious\n')

    const own = server_spawn(49152, data)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(own.ok).toBe(false)
    expect(fs.lstatSync(log_file(data)).isFile()).toBe(true)
    fs.writeFileSync(log_file(data), `${'x'.repeat(70 * 1024)}\nlast reason\n`)
    expect(log_tail(data).split('\n').at(-1)).toBe('last reason')

    const real = path.join(root, 'real-data')
    const linked_data = path.join(root, 'linked-data')
    fs.mkdirSync(real)
    fs.symlinkSync(real, linked_data)
    expect(server_spawn(49152, linked_data).ok).toBe(false)
    expect(fs.lstatSync(log_file(real)).isFile()).toBe(true)
  } finally {
    process.execPath = saved
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a linked data folder keeps the board log from being read or truncated outside', async () => {
  const { log_tail, server_spawn } = await import('./board_process')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spawn-log-linked-'))
  const saved = process.execPath
  try {
    const outside = path.join(root, 'outside')
    const data = path.join(root, 'data')
    fs.mkdirSync(outside)
    const log = path.join(outside, 'server.log')
    fs.writeFileSync(log, 'precious outside line\n', { mode: 0o600 })
    fs.symlinkSync(outside, data, 'dir')

    expect(log_tail(data)).toBe('')

    process.execPath = path.join(root, 'no-such-bun')
    expect(server_spawn(49152, data).ok).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fs.readFileSync(log, 'utf8')).toBe('precious outside line\n')
  } finally {
    process.execPath = saved
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an empty BOARD_DATA_DIR uses the install data folder', async () => {
  const { data_directory, home_root } = await import('./board_process')
  const saved = process.env.BOARD_DATA_DIR
  const here = process.cwd()
  try {
    delete process.env.BOARD_DATA_DIR
    const expected = path.join(home_root, 'data')
    expect(data_directory()).toBe(expected)
    process.env.BOARD_DATA_DIR = ''
    process.chdir('/')
    expect(data_directory()).toBe(expected)
    process.env.BOARD_DATA_DIR = path.join(here, 'custom')
    expect(data_directory()).toBe(path.join(here, 'custom'))
  } finally {
    process.chdir(here)
    if (saved === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = saved
  }
})
