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
import { project_create } from './project_commands'
import type { Options } from './commands'

test('a project created before its answer is lost is reported unconfirmed', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'project-lost-')))
  const static_dir = path.join(root, 'static')
  const data_dir = path.join(root, 'data')
  fs.mkdirSync(static_dir)
  fs.mkdirSync(data_dir)
  const page = '<!doctype html><html><title>Board</title></html>'
  fs.writeFileSync(path.join(static_dir, 'index.html'), page)
  const prior = process.env.BOARD_DATA_DIR
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const server = await server_start({
    registry, port: 0, hostname: '127.0.0.1',
    static_files: static_files_load(static_dir),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => { throw error },
  })
  let proxy: http.Server | undefined
  try {
    let proxy_port = 0
    proxy = http.createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(req.headers)) {
        if (value === undefined || name === 'host' || name === 'content-length') continue
        headers[name] = Array.isArray(value) ? value.join(', ') : value
      }
      const response = await fetch(`http://127.0.0.1:${server.port}${req.url}`, {
        method: req.method, headers,
        body: req.method === 'GET' ? undefined : Buffer.concat(chunks),
      })
      const text = await response.text()
      if (req.method === 'POST' &&
        new URL(req.url!, 'http://localhost').pathname === '/api/projects') {
        res.destroy()
        return
      }
      const parsed = JSON.parse(text) as Record<string, unknown>
      if (parsed.app === 'tldraw-sync') parsed.port = proxy_port
      res.writeHead(response.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(parsed))
    })
    await new Promise<void>((resolve) => proxy!.listen(0, '127.0.0.1', resolve))
    proxy_port = (proxy.address() as { port: number }).port
    fs.writeFileSync(path.join(data_dir, 'server.json'),
      JSON.stringify({ pid: process.pid, port: proxy_port }))
    process.env.BOARD_DATA_DIR = data_dir
    const outcome = await project_create({ name: 'Work' } as Options)
    expect(registry.projects().map((project) => project.name)).toEqual(['Work'])
    expect(outcome.kind).toBe('failure')
    const said = outcome.kind === 'failure' ? outcome : null
    expect(said?.code).toMatch(/unconfirmed$/)
    expect(said?.message).not.toContain('not running')
    expect(said?.next_action).not.toMatchObject({ action: 'run', command: 'yink start' })
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    if (proxy) await new Promise<void>((resolve) => proxy!.close(() => resolve()))
    server.stop(true)
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a project created before its answer is cut short is reported unconfirmed', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'project-cut-')))
  const static_dir = path.join(root, 'static')
  const data_dir = path.join(root, 'data')
  fs.mkdirSync(static_dir)
  fs.mkdirSync(data_dir)
  fs.writeFileSync(path.join(static_dir, 'index.html'), '<!doctype html><html></html>')
  const prior = process.env.BOARD_DATA_DIR
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const server = await server_start({
    registry, port: 0, hostname: '127.0.0.1',
    static_files: static_files_load(static_dir),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => { throw error },
  })
  let proxy: http.Server | undefined
  try {
    let proxy_port = 0
    proxy = http.createServer(async (req, res) => {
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
      if (req.method === 'POST' &&
        new URL(req.url!, 'http://localhost').pathname === '/api/projects') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(text.slice(0, Math.max(1, Math.floor(text.length / 2))))
        return
      }
      const parsed = JSON.parse(text) as Record<string, unknown>
      if (parsed.app === 'tldraw-sync') parsed.port = proxy_port
      res.writeHead(answer.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(parsed))
    })
    await new Promise<void>((resolve) => proxy!.listen(0, '127.0.0.1', resolve))
    proxy_port = (proxy.address() as { port: number }).port
    fs.writeFileSync(path.join(data_dir, 'server.json'),
      JSON.stringify({ pid: process.pid, port: proxy_port }))
    process.env.BOARD_DATA_DIR = data_dir
    let outcome: Awaited<ReturnType<typeof project_create>> | null = null
    try {
      outcome = await project_create({ name: 'Work' } as Options)
    } catch {
      outcome = null
    }
    expect(registry.projects().map((project) => project.name)).toEqual(['Work'])
    expect(outcome?.kind).toBe('failure')
    const said = outcome?.kind === 'failure' ? outcome : null
    expect(said?.code).toBe('save_unconfirmed')
    expect(said?.message).not.toContain('not running')
    expect(said?.next_action).toMatchObject({ action: 'ask_human' })
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    if (proxy) await new Promise<void>((resolve) => proxy!.close(() => resolve()))
    server.stop(true)
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})


test('project-list and session-move name a live stuck board process', async () => {
  const { createServer } = await import('node:http')
  const { process_is_board } = await import('../server/server_state')
  const { project_list, session_move } = await import('./project_commands')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'project-stuck-')))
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
    const listed = await project_list()
    expect(listed).toMatchObject({
      kind: 'failure',
      code: 'not_responding',
      next_action: { action: 'ask_human' },
    })
    if (listed.kind === 'failure') expect(listed.message).toContain(String(child.pid))
    status_answered = false
    const moved = await session_move({
      session: '0123456789abcdef', loose: true,
    } as Options)
    expect(moved).toMatchObject({
      kind: 'failure',
      code: 'not_responding',
      next_action: { action: 'ask_human' },
    })
    if (moved.kind === 'failure') expect(moved.message).toContain(String(child.pid))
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

test('list filters reject malformed project and board ids', async () => {
  const { todo_add, todo_list } = await import('./todo_commands')
  const { workflow_command, workflow_list } = await import('./workflow_commands')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'list-filter-')))
  const statics = path.join(root, 'static')
  const data_dir = path.join(root, 'data')
  fs.mkdirSync(statics)
  fs.mkdirSync(data_dir)
  fs.writeFileSync(path.join(statics, 'index.html'), '<!doctype html><html></html>')
  const machine_key = 'a'.repeat(64)
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const server = await server_start({
    registry, port: 0, hostname: '127.0.0.1', machine_key,
    static_files: static_files_load(statics), pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => { throw error },
  })
  const prior = process.env.BOARD_DATA_DIR
  try {
    fs.writeFileSync(
      path.join(data_dir, 'server.json'),
      JSON.stringify({ pid: process.pid, port: server.port }),
      { mode: 0o600 },
    )
    fs.writeFileSync(path.join(data_dir, 'whiteboard.key'), machine_key, { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data_dir
    const added = await todo_add({ binding: undefined, title: 'Review notes' } as Options)
    expect(added.kind).toBe('success')
    const workflow = await workflow_command('workflow-add', {
      binding: undefined, board: 'default', name: 'Tidy', recipe: 'Sort the notes.',
    } as Options)
    expect(workflow.kind).toBe('success')
    const all_todos = await todo_list({} as Options)
    expect(all_todos.kind === 'success' && (all_todos.data.items as unknown[]).length).toBe(1)
    const all_workflows = await workflow_list({
      binding: undefined, board: undefined,
    } as Options)
    expect(all_workflows.kind === 'success' &&
      (all_workflows.data.workflows as unknown[]).length).toBe(1)
    const todos = await todo_list({ project: 'not-a-project' } as Options)
    expect(todos.kind).toBe('failure')
    const empty_todos = await todo_list({ project: '' } as Options)
    expect(empty_todos.kind).toBe('failure')
    const workflows = await workflow_list({
      binding: undefined, board: 'not-a-board',
    } as Options)
    expect(workflows.kind).toBe('failure')
    const empty_workflows = await workflow_list({
      binding: undefined, board: '',
    } as Options)
    expect(empty_workflows.kind).toBe('failure')
    const valid_todos = await todo_list({ project: '0123456789abcdef' } as Options)
    expect(valid_todos.kind).toBe('success')
    const valid_workflows = await workflow_list({
      binding: undefined, board: 'default',
    } as Options)
    expect(valid_workflows.kind).toBe('success')
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    server.stop(true)
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('project-list keeps the saved order of ungrouped boards', async () => {
  const { project_list } = await import('./project_commands')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'project-order-')))
  const static_dir = path.join(root, 'static')
  const data_dir = path.join(root, 'data')
  fs.mkdirSync(static_dir)
  fs.mkdirSync(data_dir)
  fs.writeFileSync(path.join(static_dir, 'index.html'), '<!doctype html><html></html>')
  const prior = process.env.BOARD_DATA_DIR
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const server = await server_start({
    registry, port: 0, hostname: '127.0.0.1',
    static_files: static_files_load(static_dir),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => { throw error },
  })
  try {
    const create = (name: string) => {
      const made = registry.create(name)
      if (made.kind !== 'created') throw Error(made.kind)
      return made.session.id
    }
    const one = create('One')
    const two = create('Two')
    const three = create('Three')
    const order = [one, 'default', three, two]
    const ordered = await fetch(`http://127.0.0.1:${server.port}/api/sessions/order`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: null, boards: order }),
    })
    expect(ordered.status).toBe(200)
    fs.writeFileSync(
      path.join(data_dir, 'server.json'),
      JSON.stringify({ pid: process.pid, port: server.port }),
    )
    process.env.BOARD_DATA_DIR = data_dir
    const outcome = await project_list()
    expect(outcome.kind).toBe('success')
    if (outcome.kind === 'success') expect(outcome.data.loose).toEqual(order)
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    server.stop(true)
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
