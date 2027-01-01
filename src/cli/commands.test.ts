import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fetch_drawing, type Options } from './commands'

const temp_dirs: string[] = []
const prior_data_dir = process.env.BOARD_DATA_DIR

function temp_dir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  temp_dirs.push(dir)
  return dir
}

async function mock_board(session: string): Promise<{ port: number; close: () => Promise<void> }> {
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    if (url.pathname === '/api/status') {
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          app: 'tldraw-sync',
          pid: process.pid,
          port,
          session,
          native_only: true,
          session_name: 'Test',
          draw_url: `http://localhost:${port}`,
          stage_url: `http://localhost:${port}/stage`,
          protocol: 1,
          generation: 1,
          shapes_count: 1,
          agent_revision: 0,
          pen_connected: false,
          stage_connected: false,
        }),
      )
      return
    }
    if (url.pathname === '/api/drawing.png') {
      res.setHeader('x-document-hash', 'a'.repeat(16))
      res.end('picture')
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  return {
    port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

afterEach(() => {
  if (prior_data_dir === undefined) delete process.env.BOARD_DATA_DIR
  else process.env.BOARD_DATA_DIR = prior_data_dir
  while (temp_dirs.length > 0) fs.rmSync(temp_dirs.pop()!, { recursive: true, force: true })
})

test('fetch never writes through a link at the partial path or default output folder', async () => {
  const base = temp_dir('fetch-link-')
  const data = path.join(base, 'data')
  const session = '0123456789abcdef'
  const board = await mock_board(session)
  try {
    fs.mkdirSync(data, { recursive: true })
    const state = JSON.stringify({ pid: process.pid, port: board.port })
    fs.writeFileSync(path.join(data, 'server.json'), state)
    process.env.BOARD_DATA_DIR = data

    const victim = path.join(base, 'victim.txt')
    const out = path.join(base, 'drawing.png')
    fs.writeFileSync(victim, 'private')
    fs.symlinkSync(victim, `${out}.${process.pid}.partial`)

    const saved = await fetch_drawing({ session, out, no_open: true } as Options)
    expect(saved).toMatchObject({ kind: 'success', code: 'image_saved' })
    expect(fs.readFileSync(victim, 'utf8')).toBe('private')
    expect(fs.lstatSync(out).isSymbolicLink()).toBe(false)
    expect(fs.readFileSync(out, 'utf8')).toBe('picture')

    const output_root = path.join(base, 'tldraw-sync')
    const escape_dir = path.join(base, 'escape')
    fs.mkdirSync(path.join(output_root, 'sessions'), { recursive: true })
    fs.mkdirSync(escape_dir, { recursive: true })
    fs.symlinkSync(escape_dir, path.join(output_root, 'sessions', session))

    const refused = await fetch_drawing(
      { session, out: null, no_open: true } as Options,
      output_root,
    )
    expect(refused).toMatchObject({ kind: 'failure', code: 'image_not_saved' })
    expect(fs.existsSync(path.join(escape_dir, 'drawing.png'))).toBe(false)
  } finally {
    await board.close()
  }
})

test('status names a live stuck board process instead of denying it is running', async () => {
  const { process_is_board } = await import('../server/server_state')
  const { status } = await import('./commands')
  const root = temp_dir('status-stuck-')
  const data = path.join(root, 'data')
  fs.mkdirSync(data)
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
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: child.pid, port, protocol: 4, session: 'default',
        draw_url: `http://localhost:${port}/`, stage_url: `http://localhost:${port}/stage`,
        stage_connected: false,
      }))
      return
    }
    req.socket.destroy()
  })
  try {
    for (let tries = 0; tries < 200 && !process_is_board(child.pid); tries++) await Bun.sleep(10)
    expect(process_is_board(child.pid)).toBe(true)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as { port: number }).port
    fs.writeFileSync(
      path.join(data, 'server.json'),
      JSON.stringify({ pid: child.pid, port }),
      { mode: 0o600 },
    )
    fs.writeFileSync(path.join(data, 'whiteboard.key'), 'a'.repeat(64), { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data
    const outcome = await status({ session: null } as Options, async () => null)
    expect(outcome).toMatchObject({
      kind: 'failure',
      code: 'not_responding',
      next_action: { action: 'ask_human' },
    })
    if (outcome.kind === 'failure') expect(outcome.message).toContain(String(child.pid))
  } finally {
    child.kill()
    await child.exited
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

function dead_process_id(): number {
  for (let pid = 999_000; pid < 1_000_000; pid += 1) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return pid
    }
  }
  throw new Error('no dead process id was found')
}

test('fetch sweeps dead drawing partial while keeping a live one', async () => {
  const base = temp_dir('fetch-orphan-')
  const data = path.join(base, 'data')
  const session = '0123456789abcdef'
  const board = await mock_board(session)
  const keeper = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  })
  try {
    fs.mkdirSync(data, { recursive: true })
    const state = JSON.stringify({ pid: process.pid, port: board.port })
    fs.writeFileSync(path.join(data, 'server.json'), state)
    process.env.BOARD_DATA_DIR = data
    const output_root = path.join(base, 'out')
    const folder = path.join(output_root, 'sessions', session)
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    const drawing = path.join(folder, 'drawing.png')
    const orphan = `${drawing}.${dead_process_id()}.partial`
    const live = `${drawing}.${keeper.pid}.partial`
    fs.writeFileSync(orphan, 'stale', { mode: 0o600 })
    fs.writeFileSync(live, 'live', { mode: 0o600 })
    const saved = await fetch_drawing(
      { session, out: null, no_open: true } as Options,
      output_root,
    )
    expect(saved).toMatchObject({ kind: 'success', code: 'image_saved' })
    expect(fs.existsSync(orphan)).toBe(false)
    expect(fs.existsSync(live)).toBe(true)
    expect(fs.readFileSync(drawing, 'utf8')).toBe('picture')
  } finally {
    keeper.kill()
    await keeper.exited
    await board.close()
  }
})

test('a fetched drawing is kept when the folder sync fails', async () => {
  const base = temp_dir('fetch-sync-')
  const data = path.join(base, 'data')
  const session = '0123456789abcdef'
  const board = await mock_board(session)
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(
      path.join(data, 'server.json'),
      JSON.stringify({ pid: process.pid, port: board.port }),
    )
    process.env.BOARD_DATA_DIR = data

    const out = path.join(base, 'drawing.png')
    const real = fs.fsyncSync
    let failed = false
    fs.fsyncSync = ((fd: number) => {
      if (!failed && fs.fstatSync(fd).isDirectory()) {
        failed = true
        throw Object.assign(new Error('transient storage failure'), { code: 'EIO' })
      }
      return real(fd)
    }) as typeof real
    try {
      const saved = await fetch_drawing({ session, out, no_open: true } as Options)
      expect(saved).toMatchObject({ kind: 'success', code: 'image_saved' })
      expect(fs.readFileSync(out, 'utf8')).toBe('picture')
    } finally {
      fs.fsyncSync = real
    }
  } finally {
    await board.close()
  }
})

test('a drawing save to a long but legal new file name succeeds', async () => {
  const base = temp_dir('fetch-long-')
  const data = path.join(base, 'data')
  const session = '0123456789abcdef'
  const board = await mock_board(session)
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(
      path.join(data, 'server.json'),
      JSON.stringify({ pid: process.pid, port: board.port }),
    )
    process.env.BOARD_DATA_DIR = data
    const out = path.join(base, `${'a'.repeat(249)}.png`)
    const saved = await fetch_drawing({ session, out, no_open: true } as Options)
    expect(saved).toMatchObject({ kind: 'success', code: 'image_saved' })
    expect(fs.readFileSync(out, 'utf8')).toBe('picture')
  } finally {
    await board.close()
  }
})
