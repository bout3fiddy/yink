import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { hearer_staying } from './listen_ear'
import { listen_retry, type StreamResult } from './listen_retry'

test('hearer_staying starts lazily, reuses while warm, sheds when idle, and restarts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ear-shed-'))
  const starts = path.join(dir, 'starts')
  const script = path.join(dir, 'hear.sh')
  const audio = path.join(dir, 'clip.webm')
  fs.writeFileSync(audio, 'bytes')
  fs.writeFileSync(
    script,
    [
      '#!/bin/sh',
      `echo started >> ${starts}`,
      'count=0',
      'while read -r file; do',
      '  count=$((count + 1))',
      '  echo "heard $count"',
      'done',
    ].join('\n'),
    { mode: 0o755 },
  )
  const controller = new AbortController()

  try {
    const hear = hearer_staying(script, controller.signal, 150)
    await Bun.sleep(80)
    expect(fs.existsSync(starts)).toBe(false)

    expect(await hear(audio)).toBe('heard 1')
    expect(await hear(audio)).toBe('heard 2')
    expect(fs.readFileSync(starts, 'utf8')).toBe('started\n')

    // Quiet longer than idle_ms sheds the child; the next recording starts a fresh one.
    await Bun.sleep(250)
    expect(await hear(audio)).toBe('heard 1')
    expect(fs.readFileSync(starts, 'utf8')).toBe('started\nstarted\n')
  } finally {
    controller.abort()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a slow-exiting shed transcriber does not cancel a newly started recording', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ear-race-'))
  const script = path.join(dir, 'hear.sh')
  const audio = path.join(dir, 'clip.webm')
  fs.writeFileSync(audio, 'bytes')
  fs.writeFileSync(
    script,
    [
      '#!/bin/sh',
      'trap "sleep 0.2; exit 0" TERM',
      'while read -r file; do',
      '  sleep 0.1',
      '  echo "heard ok"',
      'done',
    ].join('\n'),
    { mode: 0o755 },
  )
  const controller = new AbortController()

  try {
    const hear = hearer_staying(script, controller.signal, 80)
    expect(await hear(audio)).toBe('heard ok')
    await Bun.sleep(110)
    expect(await hear(audio)).toBe('heard ok')
  } finally {
    controller.abort()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('listen_retry gives up once the daemon stays absent past its grace window', async () => {
  let clock = 1000
  const seq: StreamResult[] = [
    'daemon_absent',
    'daemon_absent',
    'retry_after_healthy',
    'daemon_absent',
    'daemon_absent',
    'daemon_absent',
  ]
  let i = 0
  const result = await listen_retry(
    new AbortController().signal,
    async () => seq[i++] ?? 'daemon_absent',
    async (ms) => {
      clock += ms
    },
    () => 0,
    300,
    () => clock,
  )
  expect(result).toBe('daemon_gone')
  expect(i).toBeGreaterThanOrEqual(5)
})

async function ear_board() {
  const { whiteboard_route } = await import('../server/http_whiteboard')
  const { BoardRegistry } = await import('../server/board_registry')
  const { registry_environment_simulated } = await import('../simulation/simulated_registry')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  const owner = 'ear-test'
  const key = '1'.repeat(64)
  const link = registry.link(owner)
  if (link.kind !== 'created') throw Error('No test board')
  const session = link.session.id
  const binding = { session, owner, token: registry.credential(key, session, owner) }
  const lookup = registry.board(session)
  if (lookup.kind !== 'board') throw Error('No test room')
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) =>
      whiteboard_route(request, registry, session, key, true).catch(
        () => new Response(null, { status: 503 }),
      ),
  })
  const port = server.port
  if (port === undefined) throw Error('No listening port')
  return { env, registry, session, key, binding, board: lookup.board, server, port }
}

test('a transcript reaches the agent only when the board kept it', async () => {
  const { request_frame, request_line } = await import('../shared/request_stream')
  const { ear_open } = await import('./listen_ear')
  const { env, registry, session, binding, board, server, port } = await ear_board()
  const disk = env.disks.get(session)!
  const controller = new AbortController()
  const audio = Buffer.from('1a45dfa3' + '01'.repeat(64), 'hex').toString('base64')
  const body = JSON.stringify({
    voice: { session, type: 'audio/webm', seconds: 2.5, audio },
    kind: 'sketch_notify',
    include_sketch: false,
    request_id: '00000000-0000-7100-8000-000000000001',
  })
  const headers = { 'content-type': 'application/json', 'content-length': `${body.length}` }
  const url = `http://127.0.0.1:${port}/api/whiteboard/event/voice?session=${session}`
  const reply = await fetch(url, { method: 'POST', headers, body })
  const sent = (await reply.json()) as { id: string }
  const event = board.events.stream_next(new Set())!
  const line = request_line(request_frame(session, binding.owner, event), binding)!
  const kept = () => board.events.outstanding().find((item) => item.id === sent.id)?.heard

  try {
    const failing = ear_open(
      binding,
      port,
      async () => {
        disk.write_fault_armed = true
        return 'lost words'
      },
      controller.signal,
    )
    const lost = JSON.parse(await failing(line)) as { transcript?: string }
    expect(lost.transcript).toBeUndefined()
    expect(kept()).toBeUndefined()

    const healthy = ear_open(binding, port, async () => 'kept words', controller.signal)
    const heard = JSON.parse(await healthy(line)) as { transcript?: string }
    expect(heard.transcript).toBe('kept words')
    expect(kept()).toBe('kept words')
  } finally {
    controller.abort()
    server.stop(true)
    registry.close()
  }
})
