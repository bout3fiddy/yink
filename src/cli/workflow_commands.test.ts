import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Workflow } from '../shared/workflows'
import { workflow_list } from './workflow_commands'
import type { Options } from './commands'

const original_directory = process.env.BOARD_DATA_DIR
const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
  if (original_directory === undefined) delete process.env.BOARD_DATA_DIR
  else process.env.BOARD_DATA_DIR = original_directory
})

async function list_with(workflows: readonly Workflow[]) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-list-')))
  process.env.BOARD_DATA_DIR = directory
  fs.writeFileSync(path.join(directory, 'whiteboard.key'), 'local-key', { mode: 0o600 })
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/api/status') {
        return Response.json({
          app: 'tldraw-sync',
          pid: process.pid,
          port: Number(url.port),
          protocol: 4,
          session: null,
          draw_url: 'http://127.0.0.1/',
          stage_url: 'http://127.0.0.1/',
          stage_connected: false,
        })
      }
      if (url.pathname === '/api/workflows') {
        return Response.json({ version: 0, cursor: 0, workflows, runs: [] })
      }
      return new Response(null, { status: 404 })
    },
  })
  cleanups.push(() => {
    server.stop(true)
    fs.rmSync(directory, { recursive: true, force: true })
  })
  fs.writeFileSync(
    path.join(directory, 'server.json'),
    JSON.stringify({ pid: process.pid, port: server.port }),
  )
  return await workflow_list({ board: undefined, binding: undefined } as Options)
}

const workflow: Workflow = {
  id: '0123456789abcdef',
  name: 'Tidy the notes',
  board: 'default',
  recipe: 'Sort the notes.',
  schedule: null,
  created_at_ms: 0,
}

test('the list header names one workflow as one workflow and many as many', async () => {
  const one = await list_with([workflow])
  expect(one.kind).toBe('success')
  if (one.kind === 'success') expect(one.human.split('\n')[0]).toBe('1 workflow:')
  const many = await list_with([workflow, { ...workflow, id: 'fedcba9876543210' }])
  expect(many.kind).toBe('success')
  if (many.kind === 'success') expect(many.human.split('\n')[0]).toBe('2 workflows:')
  const none = await list_with([])
  expect(none.kind).toBe('success')
  if (none.kind === 'success') expect(none.human.split('\n')[0]).toBe('0 workflows:')
})

test('a write answer that does not show what was saved says to check what was kept', async () => {
  const setup = (fail: 'cut' | 'storage' | 'generation') => {
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-write-')))
    process.env.BOARD_DATA_DIR = directory
    fs.writeFileSync(path.join(directory, 'whiteboard.key'), 'local-key', { mode: 0o600 })
    const refusal = (status: number, code: string) => Response.json(
      {
        code,
        message: status === 412 ? 'Reload the board or refresh its host binding.' : 'Broken.',
      },
      { status },
    )
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === '/api/status') {
          return Response.json({
            app: 'tldraw-sync', pid: process.pid, protocol: 4, port: Number(url.port),
            session: null, stage_connected: false,
            draw_url: 'http://127.0.0.1/', stage_url: 'http://127.0.0.1/',
          })
        }
        if (request.method === 'GET') {
          return Response.json({ version: 0, cursor: 0, workflows: [workflow], runs: [] })
        }
        if (fail === 'generation') return refusal(412, 'generation_changed')
        if (fail === 'storage') return refusal(503, 'storage_failure')
        return new Response('{"work',
          { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })
    cleanups.push(() => {
      server.stop(true)
      fs.rmSync(directory, { recursive: true, force: true })
    })
    fs.writeFileSync(path.join(directory, 'server.json'),
      JSON.stringify({ pid: process.pid, port: server.port }))
  }
  const { workflow_command } = await import('./workflow_commands')
  const writes = [
    ['workflow-add', { board: 'default', name: 'Tidy', recipe: 'Sort.' }],
    ['workflow-change', { id: workflow.id, recipe: 'Sort.' }],
    ['workflow-play', { id: workflow.id }],
    ['workflow-stop', { run: workflow.id }],
    ['workflow-done', { id: workflow.id, why: 'Finished.' }],
    ['workflow-remove', { id: workflow.id }],
  ] as const
  const modes = [
    ['cut', 'save_unconfirmed'],
    ['storage', 'save_unconfirmed'],
    ['generation', 'generation_changed'],
  ] as const
  for (const [fail, said] of modes) {
    setup(fail)
    for (const [command, options] of writes) {
      let outcome = null
      try {
        outcome = await workflow_command(command, { binding: undefined, ...options } as Options)
      } catch {
        outcome = null
      }
      expect(outcome).toMatchObject({ kind: 'failure', code: said })
      if (said === 'save_unconfirmed' && outcome?.kind === 'failure') {
        expect(outcome.next_action).toMatchObject({ action: 'ask_human' })
      }
    }
  }
})

test('a cut 200 board reply is an invalid response failure', async () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-cut-')))
  process.env.BOARD_DATA_DIR = directory
  fs.writeFileSync(path.join(directory, 'whiteboard.key'), 'local-key', { mode: 0o600 })
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/api/status') {
        return Response.json({
          app: 'tldraw-sync', pid: process.pid, port: Number(url.port), protocol: 4,
          session: null, draw_url: 'http://127.0.0.1/', stage_url: 'http://127.0.0.1/',
          stage_connected: false,
        })
      }
      return new Response('{"version":0,"workflows":', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  cleanups.push(() => {
    server.stop(true)
    fs.rmSync(directory, { recursive: true, force: true })
  })
  fs.writeFileSync(path.join(directory, 'server.json'),
    JSON.stringify({ pid: process.pid, port: server.port }))
  const { workflow_command } = await import('./workflow_commands')
  const { todo_list } = await import('./todo_commands')
  const outcome_of = async (run: () => Promise<unknown>) => {
    try {
      return await run()
    } catch (error) {
      return error
    }
  }
  const list = await outcome_of(() =>
    workflow_list({ board: undefined, binding: undefined } as Options))
  expect(list).toMatchObject({ kind: 'failure', code: 'invalid_response' })
  const change = await outcome_of(() => workflow_command('workflow-change', {
    binding: undefined, id: workflow.id, recipe: 'Sort.',
  } as Options))
  expect(change).toMatchObject({ kind: 'failure', code: 'invalid_response' })
  const todos = await outcome_of(() => todo_list({ project: undefined } as Options))
  expect(todos).toMatchObject({ kind: 'failure', code: 'invalid_response' })
})

test('serve names a live board process that holds the folder without answering', async () => {
  const net = await import('node:net')
  const { process_is_board } = await import('../server/server_state')
  const { board_find } = await import('./board_client')
  const { serve } = await import('./commands')
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'serve-stuck-')))
  const script = path.join(directory, 'yink.mjs')
  fs.writeFileSync(script, 'setInterval(() => {}, 1000)\n', { mode: 0o600 })
  const child = Bun.spawn([process.execPath, script, 'serve'], {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  })
  const server = net.createServer((socket) => socket.destroy())
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  cleanups.push(() => {
    child.kill()
    server.close()
    fs.rmSync(directory, { recursive: true, force: true })
  })
  for (let tries = 0; tries < 200 && !process_is_board(child.pid); tries++) await Bun.sleep(10)
  fs.writeFileSync(
    path.join(directory, 'server.json'),
    JSON.stringify({ pid: child.pid, port }),
    { mode: 0o600 },
  )
  process.env.BOARD_DATA_DIR = directory
  expect((await board_find(directory)).kind).toBe('not_responding')
  const outcome = await serve({ binding: undefined } as Options)
  expect(outcome).toMatchObject({
    kind: 'failure',
    code: 'not_responding',
    next_action: {
      action: 'ask_human',
      message: `Stop process ${child.pid}, then run yink start.`,
    },
  })
  if (outcome.kind === 'failure') expect(outcome.message).toContain(String(child.pid))
})

test('changing a workflow that is gone says the workflow does not exist', async () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-gone-')))
  process.env.BOARD_DATA_DIR = directory
  fs.writeFileSync(path.join(directory, 'whiteboard.key'), 'local-key', { mode: 0o600 })
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/api/status') {
        return Response.json({
          app: 'tldraw-sync',
          pid: process.pid,
          port: Number(url.port),
          protocol: 4,
          session: null,
          draw_url: 'http://127.0.0.1/',
          stage_url: 'http://127.0.0.1/',
          stage_connected: false,
        })
      }
      if (request.method === 'GET' && url.pathname === '/api/workflows') {
        return Response.json({ version: 0, cursor: 0, workflows: [], runs: [] })
      }
      return new Response(null, { status: 404 })
    },
  })
  cleanups.push(() => {
    server.stop(true)
    fs.rmSync(directory, { recursive: true, force: true })
  })
  fs.writeFileSync(
    path.join(directory, 'server.json'),
    JSON.stringify({ pid: process.pid, port: server.port }),
  )
  const { workflow_command } = await import('./workflow_commands')
  for (const change of [{ thinking: 'high' }, { schedule: 'on' }]) {
    const outcome = await workflow_command('workflow-change', {
      binding: undefined,
      name: null,
      id: '0123456789abcdef',
      ...change,
    } as Options)
    expect(outcome).toMatchObject({ kind: 'failure', code: 'not_found' })
  }
})

test('invalid workflow keys name their format and valid keys still work', async () => {
  const { time_real } = await import('../shared/time')
  const { registry_environment_simulated } = await import('../simulation/simulated_registry')
  const { BoardRegistry } = await import('../server/board_registry')
  const { server_start, static_files_load } = await import('../server/http')
  const { pairing_create } = await import('../server/pairing')
  const { workflow_command } = await import('./workflow_commands')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-key-')))
  const statics = path.join(root, 'static')
  const data_dir = path.join(root, 'data')
  for (const dir of [statics, data_dir]) fs.mkdirSync(dir)
  fs.writeFileSync(path.join(statics, 'index.html'), '<!doctype html><html></html>')
  const machine_key = 'a'.repeat(64)
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const linked = registry.link('test-owner')
  if (linked.kind !== 'created') throw new Error(linked.kind)
  const server = await server_start({
    registry, port: 0, hostname: '127.0.0.1', machine_key,
    static_files: static_files_load(statics), pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => { throw error },
  })
  fs.writeFileSync(
    path.join(data_dir, 'server.json'), JSON.stringify({ pid: process.pid, port: server.port }),
  )
  fs.writeFileSync(path.join(data_dir, 'whiteboard.key'), machine_key, { mode: 0o600 })
  process.env.BOARD_DATA_DIR = data_dir
  cleanups.push(() => {
    server.stop(true)
    registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  })
  const post = async (body: Record<string, unknown>) => {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/workflows`, {
      method: 'POST', body: JSON.stringify(body),
      headers: { authorization: `Bearer ${machine_key}`, 'content-type': 'application/json' },
    })
    return await response.json() as { code?: string; message?: string }
  }
  const add_options = {
    binding: undefined, board: linked.session.id, name: 'Tidy', recipe: 'Sort the notes.',
  }
  for (const key of ['', 'bad key!', 'a'.repeat(65)]) {
    const add = await workflow_command('workflow-add', { ...add_options, key } as Options)
    expect(add).toMatchObject({ kind: 'failure', code: 'usage_error' })
    if (add.kind === 'failure') expect(add.message).toContain('1 to 64')
    const play = await workflow_command('workflow-play', {
      binding: undefined, id: '0123456789abcdef', key,
    } as Options)
    expect(play).toMatchObject({ kind: 'failure', code: 'usage_error' })
    if (play.kind === 'failure') expect(play.message).toContain('1 to 64')
  }
  const bad_add = await post({
    action: 'add', ...add_options, request_id: 'bad key!',
  })
  expect(bad_add).toMatchObject({ code: 'invalid_request_id' })
  expect(bad_add.message).toContain('1 to 64')
  const added = await workflow_command('workflow-add', {
    ...add_options, key: '_'.repeat(64),
  } as Options)
  expect(added).toMatchObject({ kind: 'success', code: 'workflow_added' })
  const workflow_id = added.kind === 'success' ? (added.data.workflow as { id: string }).id : ''
  const bad_play = await post({ action: 'play', id: workflow_id, key: 'a'.repeat(65) })
  expect(bad_play).toMatchObject({ code: 'invalid_key' })
  expect(bad_play.message).toContain('1 to 64')
})

test('a bad workflow binding file fails as invalid_binding with a fix', async () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-binding-')))
  process.env.BOARD_DATA_DIR = directory
  const malformed = path.join(directory, 'malformed.binding')
  const missing = path.join(directory, 'missing.binding')
  fs.writeFileSync(malformed, 'not json', { mode: 0o600 })
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/api/status') {
        return Response.json({
          app: 'tldraw-sync', pid: process.pid, port: Number(url.port), protocol: 4,
          session: null, draw_url: 'http://127.0.0.1/', stage_url: 'http://127.0.0.1/',
          stage_connected: false,
        })
      }
      return Response.json({ version: 0, cursor: 0, workflows: [], runs: [] })
    },
  })
  cleanups.push(() => {
    server.stop(true)
    fs.rmSync(directory, { recursive: true, force: true })
  })
  fs.writeFileSync(
    path.join(directory, 'server.json'),
    JSON.stringify({ pid: process.pid, port: server.port }),
  )
  for (const binding of [malformed, missing]) {
    const outcome = await workflow_list({ binding, board: undefined } as Options)
    expect(outcome.kind).toBe('failure')
    if (outcome.kind === 'failure') {
      expect(outcome.code).toBe('invalid_binding')
      expect(outcome.next_action).toMatchObject({ action: 'ask_human' })
    }
  }
})


test('workflow commands name a live stuck board process instead of not running', async () => {
  const { createServer } = await import('node:http')
  const { process_is_board } = await import('../server/server_state')
  const { workflow_command } = await import('./workflow_commands')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-stuck-')))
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
        draw_url: 'http://127.0.0.1/', stage_url: 'http://127.0.0.1/',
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
    fs.writeFileSync(path.join(data_dir, 'whiteboard.key'), 'a'.repeat(64), { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data_dir
    const listed = await workflow_list({ board: undefined, binding: undefined } as Options)
    expect(listed).toMatchObject({
      kind: 'failure',
      code: 'not_responding',
      next_action: { action: 'ask_human' },
    })
    if (listed.kind === 'failure') expect(listed.message).toContain(String(child.pid))
    status_answered = false
    const changed = await workflow_command('workflow-change', {
      binding: undefined, name: null, id: workflow.id, recipe: 'Sort.',
    } as Options)
    expect(changed).toMatchObject({
      kind: 'failure',
      code: 'not_responding',
      next_action: { action: 'ask_human' },
    })
    if (changed.kind === 'failure') expect(changed.message).toContain(String(child.pid))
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

test('absent workflow or run id on writes points to workflow list', async () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-absent-')))
  fs.writeFileSync(path.join(directory, 'whiteboard.key'), 'local-key', { mode: 0o600 })
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/api/status') {
        const port = Number(url.port)
        return Response.json({
          app: 'tldraw-sync',
          pid: process.pid,
          port,
          protocol: 4,
          session: null,
          draw_url: `http://127.0.0.1:${port}/`,
          stage_url: `http://127.0.0.1:${port}/`,
          stage_connected: false,
        })
      }
      if (url.pathname !== '/api/workflows') return new Response(null, { status: 404 })
      const body = (await request.json()) as { action?: string }
      const message = body.action === 'stop'
        ? 'No such run on this board.'
        : 'No such workflow on this board.'
      return Response.json({ code: 'not_found', message }, { status: 404 })
    },
  })
  cleanups.push(() => {
    server.stop(true)
    fs.rmSync(directory, { recursive: true, force: true })
  })
  process.env.BOARD_DATA_DIR = directory
  fs.writeFileSync(
    path.join(directory, 'server.json'),
    JSON.stringify({ pid: process.pid, port: server.port }),
  )
  const { workflow_command } = await import('./workflow_commands')
  const absent = '0000000000000000'
  const cases: [Parameters<typeof workflow_command>[0], Partial<Options>][] = [
    ['workflow-play', { id: absent }],
    ['workflow-stop', { run: absent }],
    ['workflow-done', { id: absent, why: 'Finished.' }],
    ['workflow-remove', { id: absent }],
  ]
  for (const [command, options] of cases) {
    const outcome = await workflow_command(command, { binding: undefined, ...options } as Options)
    expect(outcome).toMatchObject({
      kind: 'failure',
      code: 'not_found',
      next_action: { action: 'retry', command: 'yink workflow-list --json' },
    })
  }
})

test('drawing text keeps subdivision flags and refuses hidden tag text', async () => {
  const { port_text_valid } = await import('./drawer_port')
  const tags = (...points: number[]) => String.fromCodePoint(...points)
  const flags = [
    tags(0x1f3f4, 0xe0067, 0xe0062, 0xe0065, 0xe006e, 0xe0067, 0xe007f),
    tags(0x1f3f4, 0xe0067, 0xe0062, 0xe0073, 0xe0063, 0xe0074, 0xe007f),
    tags(0x1f3f4, 0xe0067, 0xe0062, 0xe0077, 0xe006c, 0xe0073, 0xe007f),
  ]
  for (const flag of flags) {
    expect(port_text_valid(`Draw the flag ${flag} here`)).toBe(true)
  }
  expect(port_text_valid(`Draw the hidden ${flags[0]}${tags(0xe0061)} here`)).toBe(false)
  expect(port_text_valid(`Draw ${tags(0x1f600, 0xe0069, 0xe0067)} now`)).toBe(false)
  expect(port_text_valid(`Draw ${tags(0xe0067, 0xe0062)} now`)).toBe(false)
})
