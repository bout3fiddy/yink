import { afterAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { block_label_length_max } from '../shared/board_block'
import type { Options } from './commands'
import { help_commands, help_top } from './help'
import { directives } from './whiteboard_directives'
import {
  lines_range,
  secret_named,
  show_label,
  show_rows,
  show_source,
} from './whiteboard_show'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'show-test-')))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const written = (name: string, content: string | Uint8Array) => {
  const file = path.join(root, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}
const source = (file: string | null, flags: Partial<Options> = {}) =>
  show_source({ file, ...flags } as Options, root)

test('a range is from-to or one line, counted from 1', () => {
  expect(lines_range('12-40')).toEqual({ from: 12, to: 40 })
  expect(lines_range('7')).toEqual({ from: 7, to: 7 })
  expect(lines_range(' 3-3 ')).toEqual({ from: 3, to: 3 })

  for (const flag of ['', '0', '0-4', '5-4', '-4', '4-', 'a-b', '1-2-3', '1.5', '123456789']) {
    expect(lines_range(flag)).toBeNull()
  }
})

test('a secret is known by its name or its folder', () => {
  for (const file of [
    '.env',
    'app/.env.local',
    '/tmp/pih/board.binding',
    'server.KEY',
    'certs/site.pem',
    '/Users/a/.ssh/config',
    '/Users/a/.SSH/config',
    '/Users/a/.ssh/id_ed25519.pub',
    'backup/id_rsa',
    'id_rsa.old',
    '/Users/a/.aws/credentials',
    '/Users/a/.AWS/credentials',
    '.gnupg/pubring.kbx',
  ]) {
    expect(secret_named(file)).toBe(true)
  }

  for (const file of ['src/env.ts', 'keys.ts', 'binding.json', 'docs/ssh.md', 'pem.txt', 'a.env']) {
    expect(secret_named(file)).toBe(false)
  }
})

test('the head names a path from the working folder, and never one outside it', () => {
  expect(show_label('src/shared/addressed.ts', '/repo')).toBe('src/shared/addressed.ts')
  expect(show_label('/repo/src/a.ts', '/repo')).toBe('src/a.ts')
  expect(show_label('./a.ts', '/repo')).toBe('a.ts')
  expect(show_label('/Users/someone/notes/plan.txt', '/repo')).toBe('plan.txt')
  expect(show_label('../sibling/a.ts', '/repo')).toBe('a.ts')

  const long = show_label(`${'d/'.repeat(100)}a.ts`, '/repo')
  expect(long.length).toBe(block_label_length_max)
  expect(long.endsWith('/d/a.ts')).toBe(true)
})

test('a file range is taken with its language, label and first line', () => {
  const file = written('src/tool.ts', 'const a = 1\n\tconst b = 2 \nconst c = 3\n')
  expect(source(file, { lines: '2-3' })).toEqual({
    lines: ['  const b = 2', 'const c = 3'],
    block: { language: 'ts', label: 'src/tool.ts', first: 2, rows: null },
  })
  expect(source(file, { language: 'Python' })).toMatchObject({ block: { language: 'python' } })
  expect(source(written('notes.md', '# Notes\n'))).toMatchObject({
    lines: ['# Notes'],
    block: { language: null, label: 'notes.md', first: 1 },
  })
})

test('a long range is seen through a window of 24 lines unless --rows says otherwise', () => {
  expect(show_rows(undefined, 24)).toBeNull()
  expect(show_rows(undefined, 25)).toBe(24)
  expect(show_rows(undefined, 1000)).toBe(24)
  expect(show_rows('0', 1000)).toBeNull()
  expect(show_rows('40', 1000)).toBe(40)
  expect(show_rows('40', 40)).toBeNull()
  expect(show_rows('40', 12)).toBeNull()
  expect(show_rows('4', 5)).toBe(4)
  expect(show_rows('60', 61)).toBe(60)

  for (const flag of ['3', '61', '-4', '12.5', 'all', '', ' 24', '1000']) {
    expect(show_rows(flag, 100)).toContain('--rows')
  }

  const long = written('long.ts', 'const a = 1\n'.repeat(60))
  const rows = (flags: Partial<Options>) => {
    const taken = source(long, flags)
    return typeof taken === 'string' ? taken : [taken.lines.length, taken.block.rows]
  }
  expect(rows({})).toEqual([60, 24])
  expect(rows({ rows: '10' })).toEqual([60, 10])
  expect(rows({ rows: '0' })).toEqual([60, null])
  expect(rows({ lines: '1-24' })).toEqual([24, null])
  expect(rows({ lines: '10-40', rows: '30' })).toEqual([31, 30])
  expect(rows({ rows: '2' })).toContain('--rows as 4 to 60')
})

test('what may not be shown is refused with its rule, before anything is read', () => {
  const file = written('ok.ts', 'const a = 1\n')
  expect(source(null)).toContain('--file')
  expect(source(file, { lines: '4-2' })).toContain('--lines')
  expect(source(file, { lines: '9' })).toContain('past its end')
  expect(source(file, { language: 'cobol' })).toContain('--language is one of')
  expect(source(path.join(root, 'missing.ts'))).toContain('not a regular file')
  expect(source(root)).toContain('not a regular file')
  expect(source(written('.env.local', 'TOKEN=1\n'))).toContain('named as a secret')
  expect(source(written('.ssh/config', 'Host a\n'))).toContain('named as a secret')
  expect(source(written('nul.txt', new Uint8Array([97, 0, 98, 10])))).toContain('NUL')
  expect(source(written('latin.txt', new Uint8Array([0xe9, 0x0a])))).toContain('not UTF-8')
  expect(source(written('long.txt', 'x\n'.repeat(2001)))).toContain('2000 lines')
  expect(source(written('wide.txt', 'x'.repeat(256 * 1024)))).toContain('bytes')

  const wide = `${'const total = count + 1 // a line of code'.repeat(5)}\n`
  const big = written('big.ts', wide.repeat(1500))
  const told = String(source(big))
  expect(told).toMatch(/^Not shown: a block's words are stored in at most \d+ bytes\./)
  const fit = /Lines 1-(\d+) fit/.exec(told)![1]!
  expect(source(big, { lines: `1-${fit}` })).toMatchObject({ block: { first: 1, rows: 24 } })
  expect(Number(fit)).toBeGreaterThan(900)
  expect(source(big, { lines: `${Number(fit) + 1}-1500` })).toMatchObject({ block: { rows: 24 } })

  const thousand = written('thousand.ts', wide.slice(-42).repeat(1000))
  expect(source(thousand)).toMatchObject({ block: { first: 1, rows: 24 } })

  const link = path.join(root, 'settings.txt')
  fs.symlinkSync(path.join(root, '.env.local'), link)
  expect(source(link)).toContain('named as a secret')
})

test('agents are told the command: in the help, with an example, and in the directives', () => {
  const help = help_commands['whiteboard-show']
  expect(help).toContain('--file src/shared/addressed.ts')
  expect(help).toContain('--lines 12-40')
  expect(help).toContain('block_shown')
  expect(help).toContain('--rows 40')
  expect(help).toContain('window of that many')
  expect(help).toContain('--rows 0 shows them all')
  expect(help).toContain('.env*')
  expect(help_top).toContain('whiteboard-show')

  const workflow = directives('/tmp/b').data as {
    argv: Record<string, string[]>
    capabilities: { argv: string }[]
  }
  expect(workflow.argv.show).toContain('whiteboard-show')
  expect(workflow.capabilities.some((capability) => capability.argv === 'show')).toBe(true)
})

test('a shown block whose reply is lost says the save is unconfirmed', async () => {
  const http = await import('node:http')
  const { time_real } = await import('../shared/time')
  const { registry_environment_simulated } = await import('../simulation/simulated_registry')
  const { BoardRegistry } = await import('../server/board_registry')
  const { server_start, static_files_load } = await import('../server/http')
  const { pairing_create } = await import('../server/pairing')
  const { scene_fetch } = await import('./native_commands')
  const { show_block } = await import('./whiteboard_show')
  const key = 'a'.repeat(64)
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'show-lost-')))
  const statics = path.join(dir, 'static')
  fs.mkdirSync(statics)
  fs.writeFileSync(path.join(statics, 'index.html'), '<!doctype html><html></html>')
  const file = written('note.txt', 'const answer = 42\n')
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const server = await server_start({
    registry, port: 0, hostname: '127.0.0.1', machine_key: key,
    static_files: static_files_load(statics), pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => { throw error },
  })
  const created = registry.create('Board')
  if (created.kind !== 'created') throw Error('no board')
  const session = created.session.id
  const joined = registry.change_members(key, session, 'Agent')
  if (typeof joined === 'string' || joined.member === null) throw Error('no member')
  const binding = {
    session,
    owner: joined.member.id,
    token: registry.credential(key, session, joined.member.id),
  }
  const proxy = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined || name === 'host' || name === 'content-length') continue
      headers[name] = Array.isArray(value) ? value.join(', ') : value
    }
    const answer = await fetch(`http://127.0.0.1:${server.port}${req.url}`, {
      method: req.method, headers,
      body: req.method === 'GET' ? undefined : Buffer.concat(chunks),
    })
    const pathname = new URL(req.url!, 'http://localhost').pathname
    if (req.method === 'POST' && pathname === '/api/whiteboard/native/edit') {
      res.destroy()
      return
    }
    res.writeHead(answer.status, { 'content-type': 'application/json' })
    res.end(await answer.text())
  })
  try {
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
    const port = (proxy.address() as { port: number }).port
    const outcome = await show_block(port, binding, { file } as Options)
    const after = await scene_fetch(server.port, binding)
    expect('kind' in after).toBe(false)
    if ('kind' in after) return
    expect(
      after.records.some((record) => record.typeName === 'shape' && record.type === 'text'),
    ).toBe(true)
    expect(outcome).toMatchObject({ kind: 'failure', code: 'save_unconfirmed' })
    expect(outcome).toMatchObject({ next_action: { action: 'ask_human' } })
  } finally {
    await new Promise<void>((resolve) => proxy.close(() => resolve()))
    server.stop(true)
    registry.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a shown file whose name has control characters is refused', () => {
  for (const name of ['bad\nname.txt', 'bad\tname.txt', 'bad\u2028name.txt']) {
    const file = written(name, 'hello\n')
    const shown = source(file)
    expect(typeof shown).toBe('string')
    expect(String(shown)).toContain('Not shown')
  }
  expect(source(written('plain.txt', 'hello\n'))).toMatchObject({ block: { label: 'plain.txt' } })
})

test('a file path carrying the machine key is refused as a block label', () => {
  const prior = process.env.BOARD_DATA_DIR
  const data = path.join(root, 'secret-data')
  const key = 'd'.repeat(64)
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const direct = written(`${key}.txt`, 'Hello board\n')
    expect(typeof source(direct)).toBe('string')
    const secret = Buffer.from(key).toString('base64')
    const split = written(path.join(secret.slice(0, 44), `${secret.slice(44)}.txt`), 'Hello')
    expect(typeof source(split)).toBe('string')
    const plain = written('notes.txt', 'Hello board\n')
    expect(typeof source(plain)).toBe('object')
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
  }
})

test('a binding record split across a file name and its text is refused', () => {
  const prior = process.env.BOARD_DATA_DIR
  const data = path.join(root, 'split-data')
  fs.mkdirSync(data, { mode: 0o700 })
  fs.writeFileSync(path.join(data, 'whiteboard.key'), 'c'.repeat(64), { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data
  try {
    const record = Buffer.from(JSON.stringify({
      session: '0123456789abcdef', owner: 'reviewer', token: 'd'.repeat(64),
    })).toString('base64')
    const split = written(record.slice(0, 60), `${record.slice(60)}\n`)
    expect(typeof source(split)).toBe('string')
    expect(String(source(split))).toContain('binding file')
    const plain = JSON.stringify({
      session: '0123456789abcdef', owner: 'reviewer', token: 'd'.repeat(64),
    })
    const marked = written(plain.slice(0, 40), `\u0007${plain.slice(40)}\n`)
    expect(typeof source(marked)).toBe('string')
    expect(String(source(marked))).toContain('binding file')
    const prose = written('split-prose.txt', 'a plain note about the board\n')
    expect(typeof source(prose)).toBe('object')
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
  }
})
