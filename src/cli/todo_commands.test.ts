import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from '../server/board_registry'
import { server_start, static_files_load } from '../server/http'
import { pairing_create } from '../server/pairing'
import type { Options } from './commands'
import { todo_add, todo_list } from './todo_commands'

const machine_key = 'a'.repeat(64)
let cleanup: (() => Promise<void>) | null = null

async function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'todo-cli-')))
  const statics = path.join(root, 'static')
  const data_dir = path.join(root, 'data')
  fs.mkdirSync(statics)
  fs.mkdirSync(data_dir)
  fs.writeFileSync(
    path.join(statics, 'index.html'),
    '<!doctype html><html><title>Board</title></html>',
  )
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const server = await server_start({
    registry, port: 0, hostname: '127.0.0.1', machine_key,
    static_files: static_files_load(statics), pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => { throw error },
  })
  fs.writeFileSync(
    path.join(data_dir, 'server.json'),
    JSON.stringify({ pid: process.pid, port: server.port }),
  )
  fs.writeFileSync(path.join(data_dir, 'whiteboard.key'), machine_key, { mode: 0o600 })
  const prior = process.env.BOARD_DATA_DIR
  process.env.BOARD_DATA_DIR = data_dir
  cleanup = async () => {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    server.stop(true)
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

const opts = (fields: Partial<Options>): Options => fields as Options

test('an empty binding path in todo-add is refused, not treated as the person', async () => {
  await setup()
  const event = 'aaaaaaaa-0000-0000-0000-000000000001'
  for (const fields of [
    { binding: '', title: 'Agent task', note: 'Do the steps.', 'requested-by': event },
    { binding: '', title: 'Agent task without steps' },
  ]) {
    const outcome = await todo_add(opts(fields))
    expect(outcome.kind).toBe('failure')
  }
  const listed = await todo_list(opts({}))
  expect(listed.kind === 'success' ? (listed.data.items as unknown[]).length : -1).toBe(0)
})

test('a gone or malformed binding file fails as one invalid_binding outcome', async () => {
  const { todo_suggest } = await import('./todo_commands')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'todo-binding-')))
  try {
    const gone = path.join(root, 'gone.binding')
    const malformed = path.join(root, 'malformed.binding')
    fs.writeFileSync(malformed, 'not json', { mode: 0o600 })
    for (const binding of [gone, malformed]) {
      const outcome = await todo_suggest(
        opts({ binding, title: 'Agent task', note: 'Open the page and check it.' }),
      )
      expect(outcome.kind).toBe('failure')
      if (outcome.kind === 'failure') {
        expect(outcome.code).toBe('invalid_binding')
        expect(outcome.message.endsWith('.')).toBe(true)
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

async function todo_unconfirmed_setup() {
  const { createServer } = await import('node:http')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'todo-cut-')))
  const statics = path.join(root, 'static')
  const data_dir = path.join(root, 'data')
  fs.mkdirSync(statics)
  fs.mkdirSync(data_dir)
  fs.writeFileSync(path.join(statics, 'index.html'), '<!doctype html><html></html>')
  const prior = process.env.BOARD_DATA_DIR
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const server = await server_start({
    registry, port: 0, hostname: '127.0.0.1', machine_key,
    static_files: static_files_load(statics), pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => { throw error },
  })
  const proxy = createServer(async (req, res) => {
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
    const text = await answer.text()
    const pathname = new URL(req.url!, 'http://localhost').pathname
    if (req.method === 'POST' && pathname === '/api/todos') {
      if (Buffer.concat(chunks).toString().includes('Second')) {
        res.writeHead(503, { 'content-type': 'application/json' })
        res.end('{"code":"storage_fa')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(text.slice(0, Math.max(1, Math.floor(text.length / 2))))
      return
    }
    const parsed = JSON.parse(text) as Record<string, unknown>
    if (parsed.app === 'tldraw-sync') parsed.port = (proxy.address() as { port: number }).port
    res.writeHead(answer.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(parsed))
  })
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  const port = (proxy.address() as { port: number }).port
  fs.writeFileSync(
    path.join(data_dir, 'server.json'),
    JSON.stringify({ pid: process.pid, port }),
  )
  fs.writeFileSync(path.join(data_dir, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data_dir
  return { registry, root, prior, server, proxy }
}

test('a to-do add whose reply is cut short or uncertain says save unconfirmed', async () => {
  const { registry, root, prior, server, proxy } = await todo_unconfirmed_setup()
  try {
    const outcome = await todo_add(opts({ title: 'Review notes' }))
    const second = await todo_add(opts({ title: 'Second note' }))
    expect(registry.todos.read(Date.now()).items.map((item) => item.title).sort()).toEqual([
      'Review notes',
      'Second note',
    ])
    for (const said of [outcome, second]) {
      expect(said).toMatchObject({ kind: 'failure', code: 'save_unconfirmed' })
      expect(said).toMatchObject({ next_action: { action: 'ask_human' } })
    }
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    await new Promise<void>((resolve) => proxy.close(() => resolve()))
    server.stop(true)
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('todo-suggest does not echo a malformed binding file contents', async () => {
  const { todo_suggest } = await import('./todo_commands')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'todo-secret-')))
  try {
    const secret = 'f'.repeat(64)
    const binding = path.join(root, 'board.binding')
    fs.writeFileSync(
      binding,
      `{"session":"0123456789abcdef","owner":"agent","token":${secret}}`,
      { mode: 0o600 },
    )
    const outcome = await todo_suggest(
      opts({ binding, title: 'Agent task', note: 'Open the page and check it.' }),
    )
    expect(outcome.kind).toBe('failure')
    if (outcome.kind === 'failure') expect(outcome.code).toBe('invalid_binding')
    expect(JSON.stringify(outcome)).not.toContain(secret)
    expect(JSON.stringify(outcome)).not.toMatch(/JSON Parse error/i)
    const plain = fs.readFileSync(binding, 'utf-8')
    expect(plain).toContain(secret)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('todo-list names a live stuck board process instead of a missing board', async () => {
  const { createServer } = await import('node:http')
  const { process_is_board } = await import('../server/server_state')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'todo-stuck-')))
  const data_dir = path.join(root, 'data')
  fs.mkdirSync(data_dir)
  const script = path.join(root, 'yink.mjs')
  fs.writeFileSync(script, 'setInterval(() => {}, 1000)\n')
  const child = Bun.spawn([process.execPath, script, 'serve'], {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  })
  let status_answered = false
  let port = 0
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    if (!status_answered && pathname === '/api/status') {
      status_answered = true
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ app: 'tldraw-sync', pid: child.pid, port, session: null }))
      return
    }
    req.socket.destroy()
  })
  const prior = process.env.BOARD_DATA_DIR
  try {
    for (let tries = 0; tries < 200 && !process_is_board(child.pid); tries++) await Bun.sleep(10)
    expect(process_is_board(child.pid)).toBe(true)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as { port: number }).port
    fs.writeFileSync(
      path.join(data_dir, 'server.json'),
      JSON.stringify({ pid: child.pid, port }),
      { mode: 0o600 },
    )
    fs.writeFileSync(path.join(data_dir, 'whiteboard.key'), machine_key, { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data_dir
    const outcome = await todo_list(opts({}))
    expect(outcome.kind).toBe('failure')
    if (outcome.kind === 'failure') {
      expect(outcome.code).toBe('not_responding')
      expect(outcome.message).toContain(String(child.pid))
      expect(outcome.next_action).toMatchObject({ action: 'ask_human' })
      expect(JSON.stringify(outcome.next_action)).toMatch(/stop/i)
    }
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    child.kill()
    await child.exited
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(root, { recursive: true, force: true })
  }
})


test('a malformed todo binding asks to check the binding path', async () => {
  const { todo_suggest } = await import('./todo_commands')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'todo-binding-')))
  try {
    const binding = path.join(root, 'board.binding')
    fs.writeFileSync(binding, 'not json', { mode: 0o600 })
    const outcome = await todo_suggest(
      opts({ binding, title: 'Agent task', note: 'Open the page and check it.' }),
    )
    expect(outcome).toMatchObject({
      kind: 'failure',
      code: 'invalid_binding',
      next_action: {
        action: 'ask_human',
        message: 'Check the binding path and use a private binding file.',
      },
    })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('todo commands refuse the machine key in titles and notes', async () => {
  await setup()
  const { todo_suggest } = await import('./todo_commands')
  const encoded = Buffer.from(machine_key, 'hex').toString('base64url')
  for (const secret of [machine_key, encoded]) {
    const title = await todo_add(opts({ title: `Check ${secret}` }))
    expect(title).toMatchObject({ kind: 'failure', code: 'usage_error' })
    const note = await todo_add(opts({ title: 'Check', note: `Use ${secret}` }))
    expect(note).toMatchObject({ kind: 'failure', code: 'usage_error' })
    const suggest = await todo_suggest(
      opts({ binding: '/nonexistent/binding', title: 'Check', note: `Use ${secret}` }),
    )
    expect(suggest).toMatchObject({ kind: 'failure', code: 'usage_error' })
  }
  const digest = '503a2bc21fa9ed8a3882cee637e6ee780040a45259d460022c216cdce998cdbf'
  const safe = await todo_add(opts({ title: 'Verify', note: `Compare SHA-256 ${digest}` }))
  expect(safe.kind).toBe('success')
  const listed = await todo_list(opts({}))
  expect(listed.kind === 'success' ? (listed.data.items as unknown[]).length : -1).toBe(1)
})
