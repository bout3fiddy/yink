import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listen_hosted } from './whiteboard_listen'

test('a hosted listener with a missing transcriber keeps listening', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'listener-gone-')))
  const saved = process.env.BOARD_DATA_DIR
  process.env.BOARD_DATA_DIR = path.join(dir, 'no-board')
  const binding = path.join(dir, 'agent.binding')

  try {
    fs.writeFileSync(
      binding,
      JSON.stringify({ session: '0123456789abcdef', owner: 'reviewer', token: '0'.repeat(64) }),
      { mode: 0o600 },
    )
    const logs: string[] = []
    const missing = path.join(dir, 'removed-release', 'tools', 'hear.py')
    const listener = listen_hosted(binding, missing, false, () => {}, undefined, (line) => {
      logs.push(line)
    })
    expect(await listener.ended).toBe('board_gone')
    expect(logs.some((line) => line.includes(missing) && line.includes('unavailable'))).toBe(true)
  } finally {
    if (saved === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = saved
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, 10_000)

import { spool_claim_stale_ms, spool_open, spool_put, spool_take } from './listen_spool'

test('a file from an earlier boot or the wall-clock version does not hold the spool', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-spool-'))
  const id = crypto.randomUUID()
  const uptime_stamp = new Date(Math.floor(os.uptime() * 1000) + spool_claim_stale_ms * 2)
  const open = spool_open(directory)!
  try {
    open()
    const beat = path.join(directory, 'listening')
    fs.writeFileSync(beat, `${process.pid}\n`, { mode: 0o600 })
    fs.utimesSync(beat, uptime_stamp, uptime_stamp)
    const opened = spool_open(directory)
    expect(opened).not.toBeNull()
    opened?.()

    const line = JSON.stringify({ id, created_at_ms: 10, text: 'left' })
    spool_put(directory, line)
    const held = spool_take(directory)!
    expect(held.line).toBe(line)
    const claim = path.join(directory, 'claims', `${id}.claim`)
    fs.utimesSync(claim, uptime_stamp, uptime_stamp)
    const second = spool_take(directory)
    expect(second?.line).toBe(line)
    second?.release()

    const third = spool_take(directory)
    expect(third?.line).toBe(line)
    fs.writeFileSync(claim, 'not a claim\n', { mode: 0o600 })
    fs.utimesSync(claim, new Date(), new Date())
    const lock = path.join(directory, 'claims', `${id}.reclaim-corrupt`)
    fs.writeFileSync(lock, 'not a pid\n', { mode: 0o600 })
    fs.utimesSync(lock, new Date(), new Date())
    const fourth = spool_take(directory)
    expect(fourth?.line).toBe(line)
    fourth?.release()
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

import { BoardEvents } from '../server/board_events'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { request_frame, stream_path } from '../shared/request_stream'
import { stream_session, stream_socket } from './whiteboard_listen'

test('a detached listener drains an accepted line before ending', async () => {
  const binding = { session: '0123456789abcdef', owner: 'reviewer', token: '0'.repeat(64) }
  const events = BoardEvents.open(new SimulatedDisk())
  const queued = events.queue(
    'sketch_notify',
    'b'.repeat(16),
    1,
    '00000000-0000-7000-8000-000000000001',
    {
      request_id: '00000000-0000-7000-8000-000000000002',
      text: 'Hello.',
      include_sketch: false,
    },
  )
  expect(typeof queued).not.toBe('string')
  const frame = request_frame(binding.session, binding.owner, events.stream_next(new Set())!)
  let detach = () => {}
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, srv) {
      if (srv.upgrade(request)) return
      return new Response(null, { status: 400 })
    },
    websocket: {
      open(ws) {
        ws.send(frame)
        detach = () => ws.close(4403)
      },
      message() {},
    },
  })
  const socket = stream_socket(`ws://127.0.0.1:${server.port}${stream_path}`, {})
  const controller = new AbortController()
  const filling = Promise.withResolvers<string>()
  const filling_started = Promise.withResolvers<void>()
  const writing = Promise.withResolvers<void>()
  let finish = () => {}
  let settled = false
  const run = stream_session(
    socket,
    binding,
    controller.signal,
    (_line, done) => {
      finish = () => done()
      writing.resolve()
    },
    (line) => {
      detach()
      filling_started.resolve()
      return filling.promise.then(() => line)
    },
  )
  try {
    const outcome = run.then((value) => ((settled = true), value))
    await filling_started.promise
    await Bun.sleep(700)
    expect(settled).toBe(false)
    filling.resolve('line\n')
    await writing.promise
    await Bun.sleep(700)
    expect(settled).toBe(false)
    finish()
    expect(await outcome).toBe('binding_rejected')
  } finally {
    filling.resolve('line\n')
    finish()
    void server.stop(true)
  }
}, 10_000)

import { BoardRegistry } from '../server/board_registry'
import { server_start, static_files_load } from '../server/http'
import { pairing_create } from '../server/pairing'
import { disk_open, session_storage } from '../server/storage'
import { machine_key } from '../server/whiteboard_keys'
import { time_real } from '../shared/time'

test('a hosted listener warns and hears again when its transcriber changes', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'listener-hear-')))
  const saved = process.env.BOARD_DATA_DIR
  const disk = disk_open(root)
  const registry = BoardRegistry.open({
    time: time_real, disk, ...session_storage(root),
    id_create: () => crypto.randomUUID().replaceAll('-', '').slice(0, 16),
  })
  const key = machine_key(disk)
  fs.writeFileSync(path.join(root, 'index.html'), '<html></html>')
  const server = await server_start({
    registry, machine_key: key, port: 0, hostname: '127.0.0.1',
    static_files: static_files_load(root), pairing: pairing_create('localhost', 5173),
    on_fatal: (error) => { throw error },
  })
  const origin = `http://127.0.0.1:${server.port}`
  const state = { pid: process.pid, port: server.port }
  fs.writeFileSync(path.join(root, 'server.json'), JSON.stringify(state))
  const linked = registry.link('owner')
  if (linked.kind !== 'created') throw Error('link refused')
  const session = linked.session.id
  const binding = { session, owner: 'owner', token: registry.credential(key, session, 'owner') }
  const transcriber = path.join(root, 'hear.sh')
  const script = '#!/bin/sh\nwhile read -r file; do echo "heard now"; done\n'
  fs.writeFileSync(transcriber, script, { mode: 0o755 })
  const file = path.join(root, 'agent.binding')
  fs.writeFileSync(file, JSON.stringify(binding), { mode: 0o600 })
  process.env.BOARD_DATA_DIR = root
  const lines: Record<string, unknown>[] = []
  const logs: string[] = []
  const each = (line: string) => lines.push(JSON.parse(line) as Record<string, unknown>)
  const listener = listen_hosted(file, transcriber, false, each, undefined, (l) => logs.push(l))
  const voice = async () => {
    const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 3)])
    const voice = { session, type: 'audio/webm', seconds: 2.5, audio: audio.toString('base64') }
    const body = {
      voice, kind: 'sketch_notify', include_sketch: false, request_id: Bun.randomUUIDv7(),
    }
    const response = await fetch(`${origin}/api/whiteboard/event/voice?session=${session}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    expect(response.status).toBe(200)
    return response.json() as Promise<{ id: string }>
  }
  const wait = async (id: string) => {
    for (let i = 0; i < 200 && !lines.some((line) => line.id === id); i += 1) await Bun.sleep(25)
    return lines.find((line) => line.id === id)
  }
  try {
    fs.rmSync(transcriber)
    const silent = await voice()
    expect((await wait(silent.id))?.transcript).toBeUndefined()
    expect(logs.some((l) => l.includes(transcriber) && l.includes('unavailable'))).toBe(true)
    fs.writeFileSync(transcriber, script, { mode: 0o755 })
    const spoken = await voice()
    expect((await wait(spoken.id))?.transcript).toBe('heard now')
  } finally {
    listener.stop()
    await listener.ended
    void server.stop(true)
    registry.close()
    if (saved === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = saved
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 15_000)

import { spawn } from 'node:child_process'

test('a repeated shutdown signal leaves the accepted line delivered', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-signal-waiter-'))
  const close = spool_open(directory)!
  const line = JSON.stringify({
    id: crypto.randomUUID(),
    created_at_ms: 10,
    text: 'x'.repeat(200_000),
  })
  spool_put(directory, line)
  const fifo = path.join(directory, 'out.fifo')
  const made = Bun.spawnSync(['mkfifo', fifo])
  if (made.exitCode !== 0) throw Error('mkfifo failed')
  const hold = fs.openSync(fifo, fs.constants.O_RDWR)
  const read_fd = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
  const child = spawn(
    process.execPath,
    ['src/cli/main.ts', 'whiteboard-next', '--spool', directory],
    { stdio: ['ignore', hold, 'ignore'] },
  )
  const exited = new Promise<number | null>((resolve) => child.once('close', resolve))
  let hold_open = true
  try {
    const claims = path.join(directory, 'claims')
    for (let tries = 0; tries < 200 && fs.readdirSync(claims).length === 0; tries += 1) {
      await Bun.sleep(25)
    }
    expect(fs.readdirSync(claims).length).toBeGreaterThan(0)
    child.kill('SIGTERM')
    await Bun.sleep(100)
    expect(child.exitCode).toBeNull()
    expect(child.signalCode).toBeNull()
    child.kill('SIGTERM')
    await Bun.sleep(100)
    fs.closeSync(hold)
    hold_open = false
    const chunks: Buffer[] = []
    for (;;) {
      const buffer = Buffer.alloc(65536)
      try {
        const count = fs.readSync(read_fd, buffer, 0, buffer.length, null)
        if (count === 0) break
        chunks.push(buffer.subarray(0, count))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') throw error
        if (child.exitCode !== null || child.signalCode !== null) break
        await Bun.sleep(10)
      }
    }
    expect(Buffer.concat(chunks).toString('utf8')).toBe(line)
    expect(await exited).toBe(0)
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
    if (hold_open) fs.closeSync(hold)
    fs.closeSync(read_fd)
    close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
}, 15_000)

test('whiteboard-listen reports why its binding cannot be read and how to fix it', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'listen-binding-')))
  const missing = path.join(dir, 'gone.binding')
  const malformed = path.join(dir, 'malformed.binding')
  fs.writeFileSync(malformed, 'not json', { mode: 0o600 })

  try {
    for (const [file, cause] of [
      [missing, /no such|ENOENT|missing/i],
      [malformed, /not valid JSON|not JSON/i],
    ] as const) {
      const result = Bun.spawnSync(
        [process.execPath, 'src/cli/main.ts', 'whiteboard-listen', '--binding', file, '--jsonl'],
        { stdout: 'pipe', stderr: 'pipe' },
      )
      expect(result.exitCode).toBe(1)
      const stderr = new TextDecoder().decode(result.stderr)
      expect(stderr).toMatch(/invalid_binding/)
      expect(stderr).toMatch(cause)
      expect(stderr).toMatch(/Check the binding path/)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('SIGTERM ends a listener whose downstream output is stalled', async () => {
  const binding = { session: '0123456789abcdef', owner: 'reviewer', token: '0'.repeat(64) }
  const events = BoardEvents.open(new SimulatedDisk())
  const queued = events.queue(
    'sketch_notify',
    'b'.repeat(16),
    1,
    '00000000-0000-7000-8000-000000000001',
    { request_id: '00000000-0000-7000-8000-000000000002', text: 'Hello.', include_sketch: false },
  )
  expect(typeof queued).not.toBe('string')
  const frame = request_frame(binding.session, binding.owner, events.stream_next(new Set())!)
  const socket = {
    readyState: 1,
    send() {},
    close() {},
    onopen: null,
    onerror: null,
    onclose: null,
    onmessage: null,
  } as unknown as WebSocket
  const controller = new AbortController()
  const writing = Promise.withResolvers<void>()
  const ended = stream_session(socket, binding, controller.signal, () => {
    writing.resolve()
  })
  ;(socket as unknown as { onopen: () => void }).onopen()
  ;(socket as unknown as { onmessage: (event: { data: string }) => void }).onmessage({
    data: frame,
  })
  await writing.promise
  controller.abort()
  const outcome = await Promise.race([
    ended.then((value) => `settled:${value}`),
    new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 0)),
  ])
  expect(outcome).toBe('settled:stopped')
})

function streaming_voice_board(
  early_hit: { promise: Promise<void>; resolve: () => void },
  routes: { whiteboard: string; stream: string; protocol: number },
) {
  const binding = { session: '0123456789abcdef', owner: 'reviewer', token: '0'.repeat(64) }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, srv) {
      const url = new URL(request.url)
      if (url.pathname === '/api/status') {
        return Response.json({
          app: 'tldraw-sync',
          port: srv.port,
          pid: process.pid,
          protocol: routes.protocol,
          session: null,
        })
      }
      if (url.pathname === `${routes.whiteboard}binding`) {
        return Response.json({ session: binding.session, owner: binding.owner, sleep: false })
      }
      if (url.pathname === `${routes.whiteboard}voice/hear`) {
        early_hit.resolve()
        const body = new ReadableStream<Uint8Array>({
          start(stream) {
            stream.enqueue(new Uint8Array([1, 2, 3]))
          },
        })
        return new Response(body, {
          headers: {
            'content-type': 'audio/webm',
            'x-voice-draft': '00000000-0000-4000-8000-000000000001',
            'x-voice-pieces': '1',
          },
        })
      }
      if (url.pathname === `${routes.whiteboard}take/hear`) {
        return new Response(null, { status: 404 })
      }
      if (url.pathname === routes.stream && srv.upgrade(request)) return
      return new Response(null, { status: 404 })
    },
    websocket: {
      open() {},
      message() {},
    },
  })
  return { server, binding }
}

test('stopping a hosted listener during a streaming voice body ends cleanly', async () => {
  const { stream_path } = await import('../shared/request_stream')
  const { whiteboard_path, whiteboard_protocol } = await import('../shared/whiteboard')
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'listener-hear-abort-')))
  const saved = process.env.BOARD_DATA_DIR
  process.env.BOARD_DATA_DIR = dir
  const early_hit = Promise.withResolvers<void>()
  const { server, binding } = streaming_voice_board(early_hit, {
    whiteboard: whiteboard_path,
    stream: stream_path,
    protocol: whiteboard_protocol,
  })
  const binding_file = path.join(dir, 'agent.binding')
  try {
    fs.writeFileSync(binding_file, JSON.stringify(binding), { mode: 0o600 })
    fs.writeFileSync(
      path.join(dir, 'server.json'),
      JSON.stringify({ pid: process.pid, port: server.port }),
      { mode: 0o600 },
    )
    const listener = listen_hosted(binding_file, '/nonexistent/hear-program', false, () => {})
    await early_hit.promise
    await Bun.sleep(100)
    listener.stop()
    let outcome = ''
    try {
      outcome = await listener.ended
    } catch (error) {
      outcome = error instanceof Error ? error.name : String(error)
    }
    expect(outcome).toBe('')
  } finally {
    if (saved === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = saved
    await server.stop(true)
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, 10_000)
