import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { Options } from './commands'
import { whiteboard } from './whiteboard_commands'

const session = '0123456789abcdef'
const key = '01890f3c-8b1a-7def-8000-000000000000'
const event_id = '01890f3c-8b1a-7def-8000-000000000001'
const temp_dirs: string[] = []
const prior_data_dir = process.env.BOARD_DATA_DIR

function temp_dir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  temp_dirs.push(dir)
  return dir
}

type MockBoard = {
  readonly port: number
  readonly requests: { path: string; body: string }[]
  readonly close: () => Promise<void>
}

async function mock_board(): Promise<MockBoard> {
  const requests: { path: string; body: string }[] = []
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/api/status') {
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: process.pid, port, session, native_only: true,
      }))
      return
    }
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      requests.push({ path: url.pathname, body })
      res.end(JSON.stringify({ key, session, answer_seq: 1, event: event_id, state: 'updated' }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  return {
    port,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

function opts(extra: Record<string, unknown>): Options {
  return {
    message: undefined,
    out: null,
    file: null,
    session: null,
    name: null,
    port: null,
    terminal: false,
    no_open: false,
    ...extra,
  } as unknown as Options
}

afterEach(() => {
  if (prior_data_dir === undefined) delete process.env.BOARD_DATA_DIR
  else process.env.BOARD_DATA_DIR = prior_data_dir
  while (temp_dirs.length > 0) fs.rmSync(temp_dirs.pop()!, { recursive: true, force: true })
})

test('message-file refuses secret files, symlinks to secrets, and the binding file', async () => {
  const base = temp_dir('message-secret-')
  const data = path.join(base, 'data')
  const binding = path.join(base, 'custom-cred-file')
  const board = await mock_board()
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({
      pid: process.pid, port: board.port,
    }))
    fs.writeFileSync(binding, JSON.stringify({
      session, owner: 'agent', token: 'a'.repeat(64),
    }), { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data

    const write = (rel: string, text: string) => {
      const target = path.join(base, rel)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, text, { mode: 0o600 })
      return target
    }
    const env = write('.env', 'YINK_API_TOKEN=do-not-share\n')
    const ssh = write('.ssh/id_ed25519', 'PRIVATE KEY\n')
    const ssh_upper = write('.SSH/config', 'Host secret\n')
    const pem = write('certs/site.pem', 'PEM SECRET\n')
    const link_env = path.join(base, 'notes.txt')
    fs.symlinkSync(env, link_env)
    const link_binding = path.join(base, 'also-notes.txt')
    fs.symlinkSync(binding, link_binding)

    for (const bad of [env, ssh, ssh_upper, pem, link_env, binding, link_binding, '']) {
      const say = await whiteboard('whiteboard-say', opts({
        binding, 'message-file': bad, 'idempotency-key': key,
      }))
      expect(say).toMatchObject({ kind: 'failure', code: 'usage_error' })
    }

    const ask = await whiteboard('whiteboard-ask', opts({
      binding, to: 'Reed', 'message-file': env, 'idempotency-key': key,
    }))
    const ack = await whiteboard('whiteboard-ack', opts({
      binding, event: event_id, state: 'updated', 'message-file': link_env,
    }))
    const draw = await whiteboard('whiteboard-draw', opts({
      binding, 'message-file': env,
    }))
    expect(ask).toMatchObject({ kind: 'failure', code: 'usage_error' })
    expect(ack).toMatchObject({ kind: 'failure', code: 'usage_error' })
    expect(draw).toMatchObject({ kind: 'failure', code: 'usage_error' })
    expect(board.requests).toEqual([])

    const ok = write('reply.md', 'Hello board\n')
    const ok_link = path.join(base, 'reply-link.md')
    fs.symlinkSync(ok, ok_link)
    const sent = await whiteboard('whiteboard-say', opts({
      binding, 'message-file': ok_link, 'idempotency-key': key,
    }))
    expect(sent).toMatchObject({ kind: 'success', code: 'message_sent' })
    expect(board.requests).toHaveLength(1)
    expect(JSON.parse(board.requests[0]!.body)).toEqual({ key, message: 'Hello board' })
  } finally {
    await board.close()
  }
})

test('whiteboard-ask --wait 1 polls through its window and --wait 0 returns once', async () => {
  const base = temp_dir('ask-wait-')
  const data = path.join(base, 'data')
  const binding = path.join(base, 'board.binding')
  let polls = 0
  let answer_at_poll = 2
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/api/status') {
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: process.pid, port, session, native_only: true,
      }))
      return
    }
    if (url.pathname === '/api/whiteboard/ask') {
      polls += 1
      const answered = polls >= answer_at_poll
      res.end(JSON.stringify({
        session, event: event_id, to: 'Reed',
        state: answered ? 'updated' : 'queued',
        ...(answered ? { answer: 'Done.' } : { status: 'Checking.' }),
      }))
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    fs.writeFileSync(binding, JSON.stringify({
      session, owner: 'agent', token: 'a'.repeat(64),
    }), { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data

    const got = await whiteboard('whiteboard-ask', opts({ binding, event: event_id, wait: '1' }))
    expect(got).toMatchObject({
      kind: 'success', code: 'asked_answered', data: { event: event_id, answer: 'Done.' },
    })
    expect(polls).toBe(2)

    polls = 0
    answer_at_poll = 99
    const immediate = await whiteboard(
      'whiteboard-ask', opts({ binding, event: event_id, wait: '0' }),
    )
    expect(immediate).toMatchObject({ kind: 'success', code: 'asked_waiting' })
    expect(polls).toBe(1)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('an ask whose reply is lost or cut says the board may already have it', async () => {
  const base = temp_dir('ask-lost-')
  const data = path.join(base, 'data')
  const binding = path.join(base, 'board.binding')
  const asked: string[] = []
  let mode: 'cut' | 'gone' | 'refused' = 'cut'
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    if (url.pathname === '/api/status') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: process.pid, port, session, native_only: true,
      }))
      return
    }
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      asked.push(body)
      if (mode === 'refused') {
        res.statusCode = 409
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ code: 'waiting_on_you', message: 'Answer it first.' }))
        return
      }
      if (mode === 'gone') {
        res.destroy()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"session":')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    fs.writeFileSync(binding, JSON.stringify({
      session, owner: 'agent', token: 'a'.repeat(64),
    }), { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data

    for (const lost of ['cut', 'gone'] as const) {
      mode = lost
      const outcome = await whiteboard('whiteboard-ask', opts({
        binding, to: 'Reed', message: 'Do the thing', 'idempotency-key': key,
      }))
      expect(outcome).toMatchObject({ kind: 'failure' })
      const said = JSON.stringify(outcome)
      expect(said).toMatch(/confirm|saved/i)
      expect(said).toMatch(/same .*key|exact text/i)
      expect(said).not.toMatch(/not answering/i)
    }

    mode = 'refused'
    const refused = await whiteboard('whiteboard-ask', opts({
      binding, to: 'Reed', message: 'Do the thing', 'idempotency-key': key,
    }))
    expect(refused).toMatchObject({ kind: 'failure', code: 'waiting_on_you' })
    expect(asked).toHaveLength(3)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('a lost takeover reply says the takeover may already be saved', async () => {
  const base = temp_dir('attach-lost-')
  const data = path.join(base, 'data')
  const out = path.join(base, 'new.binding')
  let port = 0
  let attach_status = 200
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    if (url.pathname === '/api/status') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: process.pid, port, session: null,
        native_only: true, protocol: 4,
      }))
      return
    }
    if (url.pathname === '/api/whiteboard/attach' && attach_status === 200) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"session":')
      return
    }
    res.statusCode = attach_status
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(
      attach_status === 200
        ? { session, owner: 'NewOwner', token: 'b'.repeat(64) }
        : { code: 'assignment_changed', message: 'Inspect the assignment again.' },
    ))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    fs.writeFileSync(path.join(data, 'whiteboard.key'), 'a'.repeat(64), { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data

    const cut = await whiteboard('whiteboard-attach', opts({
      target: session, owner: 'NewOwner', revision: 'a'.repeat(64), out,
    }))
    expect(cut).toMatchObject({ kind: 'failure', code: 'save_unconfirmed' })
    const said = JSON.stringify(cut)
    expect(said).toMatch(/may already be saved/i)
    expect(said).toMatch(/whiteboard-inspect/i)
    expect(said).toMatch(/before trying again/i)

    attach_status = 409
    const refused = await whiteboard('whiteboard-attach', opts({
      target: session, owner: 'NewOwner', revision: 'a'.repeat(64), out,
    }))
    expect(refused).toMatchObject({ kind: 'failure', code: 'assignment_changed' })
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('a picture kept before its reply is lost says the save may be on the board', async () => {
  const base = temp_dir('picture-lost-')
  const data = path.join(base, 'data')
  const binding = path.join(base, 'board.binding')
  const file = path.join(base, 'dot.png')
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQ' +
    'DwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  fs.writeFileSync(file, Buffer.from(png, 'base64'))
  const hash = 'a'.repeat(64)
  let mode: 'cut' | 'gone' | 'whole' = 'cut'
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    if (url.pathname === '/api/status') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: process.pid, port, session, native_only: true,
      }))
      return
    }
    req.resume()
    req.on('end', () => {
      if (mode === 'gone') return res.destroy()
      res.writeHead(200, { 'content-type': 'application/json' })
      if (mode === 'cut') return res.end('{"session":')
      res.end(JSON.stringify({
        session, hash, asset_id: `asset:${hash}`, width: 1, height: 1, bytes: 68,
      }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    fs.writeFileSync(binding, JSON.stringify({
      session, owner: 'agent', token: 'a'.repeat(64),
    }), { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data

    for (const lost of ['cut', 'gone'] as const) {
      mode = lost
      const outcome = await whiteboard('whiteboard-picture', opts({ binding, file }))
      expect(outcome).toMatchObject({ kind: 'failure', code: 'save_unconfirmed' })
      expect(JSON.stringify(outcome)).toMatch(/check.*before/i)
    }
    mode = 'whole'
    const outcome = await whiteboard('whiteboard-picture', opts({ binding, file }))
    expect(outcome).toMatchObject({ kind: 'success', code: 'picture_kept' })
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('a link or member the board saved is reported when its binding write fails', async () => {
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const base = temp_dir('link-member-binding-fail-')
  const data = path.join(base, 'data')
  const link_dir = path.join(base, 'links')
  const link_out = path.join(link_dir, 'linked.binding')
  const member_dir = path.join(base, 'members')
  const member_out = path.join(member_dir, 'joined.binding')
  const token = 'a'.repeat(64)
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    if (url.pathname === '/api/status') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: process.pid, port, session: null,
        native_only: true, protocol: whiteboard_protocol,
        draw_url: `http://localhost:${port}/s/${session}`,
        stage_url: `http://localhost:${port}/`,
        stage_connected: true,
      }))
      return
    }
    req.resume()
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (url.pathname === '/api/whiteboard/link') {
        fs.rmSync(link_dir, { recursive: true, force: true })
        fs.writeFileSync(link_dir, 'not a folder')
        res.end(JSON.stringify({
          protocol: whiteboard_protocol, session, owner: 'linkOwner', token, native: true,
        }))
        return
      }
      if (url.pathname === '/api/whiteboard/members') {
        fs.rmSync(member_dir, { recursive: true, force: true })
        fs.writeFileSync(member_dir, 'not a folder')
        res.end(JSON.stringify({ session, owner: 'm-0123456789abcdef-1', token }))
        return
      }
      res.statusCode = 404
      res.end('{}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  try {
    fs.mkdirSync(link_dir, { recursive: true, mode: 0o700 })
    fs.mkdirSync(member_dir, { recursive: true, mode: 0o700 })
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    fs.writeFileSync(path.join(data, 'whiteboard.key'), token, { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data

    const linked = await whiteboard('whiteboard-link', opts({
      owner: 'linkOwner', out: link_out, protocol: String(whiteboard_protocol),
    }))
    expect(linked).toMatchObject({ kind: 'failure', code: 'binding_install_failed' })
    expect(JSON.stringify(linked)).toMatch(new RegExp(`${session}.*session-list`))

    const joined = await whiteboard('whiteboard-join', opts({
      session, label: 'Reed', member: 'm-0123456789abcdef-1', out: member_out,
      protocol: whiteboard_protocol,
    }))
    expect(joined).toMatchObject({ kind: 'failure', code: 'binding_install_failed' })
    expect(JSON.stringify(joined)).toMatch(new RegExp(`${session}.*whiteboard-members`))
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('an ack whose request never reached a stopped board is not running', async () => {
  const base = temp_dir('ack-stopped-')
  const data = path.join(base, 'data')
  const binding = path.join(base, 'board.binding')
  fs.mkdirSync(data)
  fs.writeFileSync(binding, JSON.stringify({
    session, owner: 'agent', token: 'a'.repeat(64),
  }), { mode: 0o600 })
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    if (url.pathname === '/api/status') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: process.pid, port, session, native_only: true,
      }))
      res.on('finish', () => {
        server.close()
        server.closeAllConnections()
      })
      return
    }
    res.statusCode = 500
    res.end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
  process.env.BOARD_DATA_DIR = data
  try {
    const child = Bun.spawn([
      process.execPath,
      path.join(import.meta.dir, 'main.ts'),
      'whiteboard-ack', '--binding', binding, '--event', event_id, '--stream', '--json',
    ], {
      env: { ...process.env, BOARD_DATA_DIR: data },
      stdin: new TextEncoder().encode('All done.'),
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const out = await new Response(child.stdout).text()
    const code = await child.exited
    const printed = JSON.parse(out.trim().split('\n').at(-1)!) as Record<string, unknown>
    expect(code).toBe(2)
    expect(printed).toMatchObject({ status: 'failure', code: 'not_running' })
  } finally {
    server.closeAllConnections()
  }
})

test('whiteboard-show refuses to publish its own binding file', async () => {
  const base = temp_dir('show-binding-')
  const data = path.join(base, 'data')
  const binding = path.join(base, 'cred.json')
  const board = await mock_board()
  try {
    fs.mkdirSync(data)
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({
      pid: process.pid, port: board.port,
    }))
    fs.writeFileSync(binding, JSON.stringify({
      session, owner: 'agent', token: 'a'.repeat(64),
    }), { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data

    const outcome = await whiteboard('whiteboard-show', opts({ binding, file: binding }))

    expect(outcome).toMatchObject({ kind: 'failure', code: 'usage_error' })
    expect(board.requests).toEqual([])
  } finally {
    await board.close()
  }
})

test('whiteboard-ack --stream refuses invalid UTF-8 on stdin', async () => {
  const base = temp_dir('stream-utf8-')
  const data = path.join(base, 'data')
  const binding = path.join(base, 'board.binding')
  const updated: unknown[] = []
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/api/status') {
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: process.pid, port, session, native_only: true,
      }))
      return
    }
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      const parsed = JSON.parse(body) as Record<string, unknown>
      if (parsed.state === 'updated') updated.push(parsed.message)
      res.end(JSON.stringify({ session, event: event_id, state: parsed.state }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  try {
    fs.mkdirSync(data)
    fs.writeFileSync(binding, JSON.stringify({
      session, owner: 'agent', token: 'a'.repeat(64),
    }), { mode: 0o600 })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    const child = Bun.spawn([
      process.execPath,
      path.join(import.meta.dir, 'main.ts'),
      'whiteboard-ack', '--binding', binding, '--event', event_id, '--stream', '--json',
    ], {
      env: { ...process.env, BOARD_DATA_DIR: data },
      stdin: new Uint8Array([0xff, 0xfe, 0x41]),
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const out = await new Response(child.stdout).text()
    await child.exited
    const printed = JSON.parse(out.trim().split('\n').at(-1)!) as Record<string, unknown>
    expect(printed).toMatchObject({ status: 'failure', code: 'usage_error' })
    expect(updated).toEqual([])
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('whiteboard-ack --stream refuses heard, said and at instead of dropping them', async () => {
  const base = temp_dir('stream-extra-')
  const data = path.join(base, 'data')
  const binding = path.join(base, 'board.binding')
  const board = await mock_board()
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({
      pid: process.pid, port: board.port,
    }))
    fs.writeFileSync(binding, JSON.stringify({
      session, owner: 'agent', token: 'a'.repeat(64),
    }), { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data

    const extras = [
      { heard: 'the words heard' },
      { said: 'still thinking' },
      { at: 'shape:a' },
    ]
    for (const extra of extras) {
      const outcome = await whiteboard('whiteboard-ack', opts({
        binding, event: event_id, stream: true, ...extra,
      }))
      expect(outcome).toMatchObject({ kind: 'failure', code: 'usage_error' })
    }
    expect(board.requests).toEqual([])
  } finally {
    await board.close()
  }
})

test('whiteboard-ack --stream refuses empty acknowledgement flags', async () => {
  const base = temp_dir('stream-empty-extra-')
  const data = path.join(base, 'data')
  const binding = path.join(base, 'board.binding')
  const board = await mock_board()
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({
      pid: process.pid, port: board.port,
    }))
    fs.writeFileSync(binding, JSON.stringify({
      session, owner: 'agent', token: 'a'.repeat(64),
    }), { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data

    for (const flag of ['heard', 'said', 'at', 'message', 'draft', 'state']) {
      const child = Bun.spawn([
        process.execPath,
        path.join(import.meta.dir, 'main.ts'),
        'whiteboard-ack', '--binding', binding, '--event', event_id, '--stream',
        `--${flag}`, '', '--json',
      ], {
        env: { ...process.env, BOARD_DATA_DIR: data },
        stdin: new TextEncoder().encode('The complete answer.'),
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const out = await new Response(child.stdout).text()
      await child.exited
      const printed = JSON.parse(out.trim().split('\n').at(-1)!) as Record<string, unknown>
      expect(printed).toMatchObject({ status: 'failure', code: 'usage_error' })
    }
    expect(board.requests).toEqual([])
  } finally {
    await board.close()
  }
})

test('whiteboard-crop reports a saved crop when the folder sync keeps failing', async () => {
  const base = temp_dir('crop-fsync-')
  const data = path.join(base, 'data')
  const binding = path.join(base, 'board.binding')
  const out = path.join(base, 'crop.png')
  const bytes = Buffer.from('cropped picture bytes')
  const sha256 = new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/api/status') {
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: process.pid, port, session, native_only: true,
      }))
      return
    }
    res.writeHead(200, {
      'content-type': 'image/png',
      'content-length': String(bytes.length),
      'x-crop-sha256': sha256,
    })
    res.end(bytes)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  try {
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    fs.writeFileSync(binding, JSON.stringify({
      session, owner: 'agent', token: 'a'.repeat(64),
    }), { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data
    const real = fs.fsyncSync
    let syncs = 0
    fs.fsyncSync = ((fd: number) => {
      if (fs.fstatSync(fd).isDirectory()) {
        syncs += 1
        throw Object.assign(new Error('storage failure'), { code: 'EIO' })
      }
      return real(fd)
    }) as typeof fs.fsyncSync
    let saved
    try {
      saved = await whiteboard('whiteboard-crop', opts({ binding, event: event_id, out }))
    } finally {
      fs.fsyncSync = real
    }
    expect(syncs).toBeGreaterThan(0)
    expect(saved).toMatchObject({ kind: 'success', code: 'crop_saved' })
    expect(fs.readFileSync(out, 'utf8')).toBe(bytes.toString('utf8'))
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
