import { expect, test } from 'bun:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from '../server/board_registry'
import { server_start, static_files_load } from '../server/http'
import { pairing_create } from '../server/pairing'
import { session_create, session_rename } from './session_commands'
import type { Options } from './commands'

async function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'session-cli-')))
  fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><html><body></body></html>')
  const time = { ...time_real }
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  time.now_ms = () => 0.5
  const made = registry.create('Restored', undefined, null, 'person')
  time.now_ms = time_real.now_ms
  const session = made.kind === 'created' ? made.session.id : ''
  const server = await server_start({
    registry, port: 0, hostname: '127.0.0.1', static_files: static_files_load(root),
    pairing: pairing_create('test.local', 5173), on_fatal: (error) => { throw error },
  })
  let port = 0
  let renames = 0
  const proxy = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const body = req.method === 'GET' ? undefined : Buffer.concat(chunks)
    const answer = await fetch(`http://127.0.0.1:${server.port}${req.url}`,
      { method: req.method, body, headers: { 'content-type': 'application/json' } })
    const text = await answer.text()
    const pathname = new URL(req.url!, 'http://localhost').pathname
    const cut = req.method === 'POST' && pathname === '/api/sessions'
    const partial = req.method === 'POST' && pathname === '/api/sessions/rename' && ++renames > 1
    if (cut || partial) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(partial ? JSON.stringify({ session: { id: session } })
        : text.slice(0, Math.max(1, text.length >> 1)))
      return
    }
    const parsed = JSON.parse(text) as Record<string, unknown>
    if (parsed.app === 'tldraw-sync') parsed.port = port
    res.writeHead(answer.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(parsed))
  })
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  port = (proxy.address() as { port: number }).port
  fs.writeFileSync(path.join(root, 'server.json'), JSON.stringify({ pid: process.pid, port }))
  const prior = process.env.BOARD_DATA_DIR
  process.env.BOARD_DATA_DIR = root
  const done = async () => {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    await new Promise<void>((resolve) => proxy.close(() => resolve()))
    server.stop(true)
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
  return { session, done }
}

const outcome_of = (run: () => Promise<unknown>): Promise<unknown> => run().catch(() => null)

test('a session write with an incomplete 200 answer says the save is unconfirmed', async () => {
  const { session, done } = await setup()
  try {
    const renamed = await outcome_of(() => session_rename({ session, name: 'Mine' } as Options))
    expect(renamed).toMatchObject({ kind: 'success', code: 'session_renamed' })
    const partial = await outcome_of(() => session_rename({ session, name: 'Work' } as Options))
    const cut = await outcome_of(() => session_create({ name: 'New' } as Options))
    for (const said of [partial, cut])
      expect(said).toMatchObject({ kind: 'failure', code: 'save_unconfirmed' })
  } finally {
    await done()
  }
})


test('session-list names a live stuck board process instead of not running', async () => {
  const { process_is_board } = await import('../server/server_state')
  const { session_list } = await import('./session_commands')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'session-stuck-')))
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
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    if (!status_answered && pathname === '/api/status') {
      status_answered = true
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: child.pid, port, protocol: 4, session: null,
        draw_url: `http://localhost:${port}/`, stage_url: `http://localhost:${port}/stage`,
        stage_connected: false,
      }))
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
    process.env.BOARD_DATA_DIR = data_dir
    const outcome = await session_list()
    expect(outcome).toMatchObject({
      kind: 'failure',
      code: 'not_responding',
      next_action: { action: 'ask_human' },
    })
    if (outcome.kind === 'failure') expect(outcome.message).toContain(String(child.pid))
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

test('a failed board creation with a bad project points to a project step', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'session-project-cli-')))
  fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><html><body></body></html>')
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    static_files: static_files_load(root),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  const prior = process.env.BOARD_DATA_DIR
  try {
    fs.writeFileSync(path.join(root, 'server.json'), JSON.stringify({
      pid: process.pid, port: server.port,
    }))
    process.env.BOARD_DATA_DIR = root
    for (const project of ['not-a-project', '0000000000000000']) {
      const outcome = await session_create({ project, name: null } as Options)
      expect(outcome.kind).toBe('failure')
      if (outcome.kind !== 'failure') continue
      expect(outcome.next_action).toMatchObject({
        action: 'retry', command: 'yink project-list --json',
      })
    }
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    server.stop(true)
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('todo and workflow commands use the not-running exit code', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'not-running-todo-')))
  fs.mkdirSync(path.join(root, 'data'), { mode: 0o700 })
  try {
    for (const command of ['todo-list', 'workflow-list']) {
      const child = Bun.spawn(
        [process.execPath, path.join(import.meta.dir, 'main.ts'), command, '--json'],
        {
          cwd: path.resolve(import.meta.dir, '..', '..'),
          env: {
            ...process.env,
            HOME: root,
            XDG_CONFIG_HOME: path.join(root, 'config'),
            BOARD_DATA_DIR: path.join(root, 'data'),
          },
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
        },
      )
      const stdout = await new Response(child.stdout).text()
      const exit_code = await child.exited
      const printed = JSON.parse(stdout) as Record<string, unknown>
      expect(printed).toMatchObject({
        status: 'failure',
        code: 'not_running',
        next_action: { action: 'run', command: 'yink start' },
      })
      expect(printed.exit_code).toBe(2)
      expect(exit_code).toBe(2)
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('session and project names carrying the machine key are refused', async () => {
  const { session, done } = await setup()
  const key = 'c'.repeat(64)
  try {
    fs.writeFileSync(path.join(process.env.BOARD_DATA_DIR!, 'whiteboard.key'), key, {
      mode: 0o600,
    })
    const created = await session_create({ name: key } as Options)
    const renamed = await session_rename({ session, name: key } as Options)
    const { project_create } = await import('./project_commands')
    const project = await project_create({ name: key } as Options)
    for (const outcome of [created, renamed, project]) {
      expect(outcome).toMatchObject({ kind: 'failure', code: 'usage_error' })
    }
    const empty = null as unknown as import('../server/board_registry').BoardRegistry
    const { session_create_route, session_rename_route } = await import('../server/http_sessions')
    const { projects_route } = await import('../server/http_projects')
    const request = (path: string, body: unknown) => {
      const text = JSON.stringify(body)
      return new Request(`http://127.0.0.1${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': String(text.length) },
        body: text,
      })
    }
    const direct_created = await session_create_route(request('/api/sessions', {
      name: key,
    }), empty, key)
    const direct_renamed = await session_rename_route(request('/api/sessions/rename', {
      session, name: key,
    }), empty, key)
    const direct_project = await projects_route(request('/api/projects', {
      name: key,
    }), empty, key)
    for (const response of [direct_created, direct_renamed, direct_project]) {
      expect(response.status).toBe(400)
    }
    expect(await session_rename({ session, name: 'Plans' } as Options)).toMatchObject({
      kind: 'success', code: 'session_renamed',
    })
    expect(await project_create({ name: 'Personal' } as Options)).toMatchObject({
      kind: 'success', code: 'project_created',
    })
  } finally {
    await done()
  }
})
