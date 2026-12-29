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
