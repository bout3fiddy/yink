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

test('what was heard survives a dropped ack and the board keeps it', async () => {
  const { createServer } = await import('node:http')
  const { request_frame, request_line } = await import('../shared/request_stream')
  const { whiteboard_path } = await import('../shared/whiteboard')
  const { ear_open } = await import('./listen_ear')
  const { registry, session, binding, board, server, port } = await ear_board()
  const controller = new AbortController()
  let drop = true
  let proxy_port = 0
  const proxy = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const body = Buffer.concat(chunks)
    if (drop && body.toString('utf8').includes('"heard"')) {
      drop = false
      req.socket.destroy()
      return
    }
    const upstream = await fetch(`http://127.0.0.1:${port}${req.url}`, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      ...(req.method === 'GET' ? {} : { body }),
    })
    res.statusCode = upstream.status
    upstream.headers.forEach((value, name) => res.setHeader(name, value))
    res.end(Buffer.from(await upstream.arrayBuffer()))
  })
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  const address = proxy.address()
  if (address === null || typeof address === 'string') throw Error('no port')
  proxy_port = address.port
  const audio = Buffer.from('1a45dfa3' + '01'.repeat(64), 'hex').toString('base64')
  const body = JSON.stringify({
    voice: { session, type: 'audio/webm', seconds: 2.5, audio },
    kind: 'sketch_notify',
    include_sketch: false,
    request_id: '00000000-0000-7100-8000-000000000001',
  })
  const url = `http://127.0.0.1:${port}${whiteboard_path}event/voice?session=${session}`
  const reply = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  })
  const sent = (await reply.json()) as { id: string }
  const event = board.events.stream_next(new Set())!
  const line = request_line(request_frame(session, binding.owner, event), binding)!
  try {
    const ear = ear_open(binding, proxy_port, async () => 'kept words', controller.signal)
    const heard = JSON.parse(await ear(line)) as { transcript?: string }
    expect(heard.transcript).toBe('kept words')
    expect(board.events.outstanding().find((item) => item.id === sent.id)?.heard).toBe('kept words')
  } finally {
    controller.abort()
    await new Promise<void>((resolve) => proxy.close(() => resolve()))
    server.stop(true)
    registry.close()
  }
})

test('a listener sweeps recordings a killed listener left in the temporary folder', async () => {
  const { request_frame, request_line } = await import('../shared/request_stream')
  const { ear_open } = await import('./listen_ear')
  const { session, binding, board, registry, server, port } = await ear_board()
  const ears = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ear-left-behind-')))
  const came = process.env.TMPDIR
  const controller = new AbortController()
  const ended = Bun.spawn(['true'])
  await ended.exited

  try {
    process.env.TMPDIR = ears
    const killed = path.join(ears, `board-ear-${session}-${ended.pid}-000001`)
    const held = path.join(ears, `board-ear-${session}-${process.pid}-000002`)
    const talk = path.join(ears, `board-take-${session}-000003`)
    for (const folder of [killed, held, talk]) {
      fs.mkdirSync(folder, { mode: 0o700 })
      fs.writeFileSync(path.join(folder, 'clip.webm'), 'bytes', { mode: 0o600 })
    }

    const audio = Buffer.from('1a45dfa3' + '01'.repeat(64), 'hex').toString('base64')
    const body = JSON.stringify({
      voice: { session, type: 'audio/webm', seconds: 2.5, audio },
      kind: 'sketch_notify',
      include_sketch: false,
      request_id: '00000000-0000-7100-8000-000000000002',
    })
    const at = `http://127.0.0.1:${port}/api/whiteboard/event/voice?session=${session}`
    const reply = await fetch(at, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': `${body.length}` },
      body,
    })
    expect(reply.status).toBe(200)
    const event = board.events.stream_next(new Set())!
    const line = request_line(request_frame(session, binding.owner, event), binding)!
    const ear = ear_open(binding, port, async () => 'kept words', controller.signal)
    const heard = JSON.parse(await ear(line)) as { transcript?: string }

    expect(heard.transcript).toBe('kept words')
    expect(fs.existsSync(killed)).toBe(false)
    expect(fs.existsSync(path.join(held, 'clip.webm'))).toBe(true)
    expect(fs.existsSync(path.join(talk, 'clip.webm'))).toBe(true)
  } finally {
    controller.abort()
    server.stop(true)
    registry.close()
    if (came === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = came
    fs.rmSync(ears, { recursive: true, force: true })
  }
})

test('a transcriber whose output outlives it is reported at the deadline', async () => {
  const { hearer_each, transcriber_timeout_ms } = await import('./listen_ear')
  const { grant_open } = await import('../server/grant')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ear-deadline-'))
  try {
    const pid_file = path.join(dir, 'held.pid')
    const script = path.join(dir, 'hold.sh')
    fs.writeFileSync(script, `#!/bin/sh\nsleep 30 &\necho $! > '${pid_file}'\nexit 0\n`, {
      mode: 0o755,
    })
    const audio = path.join(dir, 'clip.webm')
    fs.writeFileSync(audio, 'bytes')
    const time = new VirtualTime()
    const owner = grant_open({ kind: 'worker', id: 'ear-deadline', time })
    let settled = false
    const heard = hearer_each(script, owner)(audio).then((words) => {
      settled = true
      return words
    })
    const until = Date.now() + 2_000
    while (!fs.existsSync(pid_file) && Date.now() < until) await Bun.sleep(5)
    await Bun.sleep(80)
    time.advance(transcriber_timeout_ms + 1_000)
    await Bun.sleep(20)
    expect(settled).toBe(true)
    expect(await heard).toBeNull()
    try {
      const pid = Number(fs.readFileSync(pid_file, 'utf8').trim())
      if (Number.isInteger(pid) && pid > 0) process.kill(pid, 'SIGKILL')
    } catch {}
    owner.end()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a staying transcriber is reported and replaced at the deadline', async () => {
  const { hearer_staying, transcriber_timeout_ms } = await import('./listen_ear')
  const { grant_open } = await import('../server/grant')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ear-stay-deadline-'))
  try {
    const pid_file = path.join(dir, 'held.pids')
    const script = path.join(dir, 'hold.sh')
    fs.writeFileSync(script, `#!/bin/sh\nsleep 30 &\necho $! >> '${pid_file}'\nexit 0\n`, {
      mode: 0o755,
    })
    const audio = path.join(dir, 'clip.webm')
    fs.writeFileSync(audio, 'bytes')
    const time = new VirtualTime()
    const owner = grant_open({ kind: 'worker', id: 'ear-stay-deadline', time })
    let settled = false
    const heard = hearer_staying(script, owner, 60_000)(audio).then((words) => {
      settled = true
      return words
    })
    const until = Date.now() + 2_000
    while (!fs.existsSync(pid_file) && Date.now() < until) await Bun.sleep(5)
    await Bun.sleep(80)
    time.advance(transcriber_timeout_ms + 1_000)
    await Bun.sleep(20)
    expect(settled).toBe(true)
    expect(await heard).toBeNull()
    try {
      for (const line of fs.readFileSync(pid_file, 'utf8').split('\n')) {
        const pid = Number(line.trim())
        if (Number.isInteger(pid) && pid > 0) process.kill(pid, 'SIGKILL')
      }
    } catch {}
    owner.end()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a voice request without words is heard even while it moves to working', async () => {
  const { request_frame, request_line } = await import('../shared/request_stream')
  const { ear_open } = await import('./listen_ear')
  const { binding_headers } = await import('./whiteboard_scope')
  const { session, binding, board, server, registry, port } = await ear_board()
  const controller = new AbortController()
  const audio = Buffer.from('1a45dfa3' + '01'.repeat(64), 'hex').toString('base64')
  const base = `http://127.0.0.1:${port}/api/whiteboard`
  const ack = (id: string, state: string) =>
    fetch(`${base}/ack?session=${session}`, {
      method: 'POST',
      headers: { ...binding_headers(binding), 'content-type': 'application/json' },
      body: JSON.stringify({ event: id, state }),
    })
  const send = async (request_id: string) => {
    const voice = { session, type: 'audio/webm', seconds: 2.5, audio }
    const body = JSON.stringify({ voice, kind: 'sketch_notify', include_sketch: false, request_id })
    const reply = await fetch(`${base}/event/voice?session=${session}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': `${body.length}` },
      body,
    })
    expect(reply.status).toBe(200)
    return (await reply.json()) as { id: string }
  }
  const line_of = () =>
    request_line(
      request_frame(session, binding.owner, board.events.stream_next(new Set())!),
      binding,
    )!
  const heard_of = (id: string) =>
    board.events.outstanding().find((item) => item.id === id)?.heard
  try {
    const working = await send('00000000-0000-7100-8000-000000000003')
    board.events.stream_next(new Set())
    expect((await ack(working.id, 'received')).status).toBe(200)
    expect((await ack(working.id, 'working')).status).toBe(200)
    const ear = ear_open(binding, port, async () => 'kept words', controller.signal)
    const heard = JSON.parse(await ear(line_of())) as { state: string; transcript?: string }
    expect(heard.transcript).toBe('kept words')
    expect(heard.state).toBe('working')
    expect(heard_of(working.id)).toBe('kept words')
    expect((await ack(working.id, 'updated')).status).toBe(200)

    const racing = await send('00000000-0000-7100-8000-000000000004')
    board.events.stream_next(new Set())
    expect((await ack(racing.id, 'received')).status).toBe(200)
    const racingLine = line_of()
    const racingEar = ear_open(
      binding,
      port,
      async () => {
        expect((await ack(racing.id, 'working')).status).toBe(200)
        return 'kept while racing'
      },
      controller.signal,
    )
    const raced = JSON.parse(await racingEar(racingLine)) as { state: string; transcript?: string }
    expect(raced.transcript).toBe('kept while racing')
    expect(raced.state).toBe('working')
    expect(heard_of(racing.id)).toBe('kept while racing')
  } finally {
    controller.abort()
    server.stop(true)
    registry.close()
  }
})

test('a transcriber transcript carrying the machine key is not sent or shown', async () => {
  const { ear_open } = await import('./listen_ear')
  const { createServer } = await import('node:http')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ear-secret-')))
  const prior = process.env.BOARD_DATA_DIR
  const key = 'c'.repeat(64)
  const audio = Buffer.from('webm-audio')
  const told: string[] = []
  let port = 0
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    if (url.pathname.startsWith('/api/whiteboard/voice')) {
      res.writeHead(200, {
        'content-type': 'audio/webm',
        'content-length': String(audio.length),
        'x-voice-sha256': new Bun.CryptoHasher('sha256').update(audio).digest('hex'),
      })
      res.end(audio)
      return
    }
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      told.push(body)
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({}))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  try {
    const data = path.join(root, 'data')
    fs.mkdirSync(data, { mode: 0o700 })
    fs.writeFileSync(path.join(data, 'whiteboard.key'), key, { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data
    const session = '0123456789abcdef'
    const binding = { session, owner: 'agent', token: 'a'.repeat(64) }
    const ear = ear_open(binding, port, async () => key, new AbortController().signal)
    const line = await ear(`${JSON.stringify({
      id: '01890f3c-8b1a-7def-8000-000000000001', state: 'queued',
      voice: { type: 'audio/webm' },
    })}\n`)
    expect(told.join('\n')).not.toContain(key)
    expect(JSON.parse(line).transcript).toBeUndefined()
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('early hearing survives a temporary folder it cannot use', async () => {
  const { voice_early_hear } = await import('./listen_ear')
  const binding = { session: '0123456789abcdef', owner: 'reviewer', token: '0'.repeat(64) }
  const controller = new AbortController()
  const served = Promise.withResolvers<void>()
  const blocker = path.join(os.tmpdir(), `blocked-early-${process.pid}-${Date.now()}`)
  fs.writeFileSync(blocker, 'not a folder')
  const came = process.env.TMPDIR
  let requests = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      requests += 1
      if (requests === 1) {
        served.resolve()
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: {
            'content-type': 'audio/webm',
            'x-voice-draft': '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55',
            'x-voice-pieces': '1',
          },
        })
      }
      return new Promise<Response>(() => {})
    },
  })
  process.env.TMPDIR = blocker
  try {
    const outcome = voice_early_hear(binding, server.port!, async () => 'words', controller.signal)
      .then(
        () => 'resolved',
        (error: unknown) => `rejected:${(error as Error).name}`,
      )
    await served.promise
    await Bun.sleep(100)
    controller.abort()
    expect(await Promise.race([outcome, Bun.sleep(2000).then(() => 'timeout')])).toBe('resolved')
  } finally {
    controller.abort()
    if (came === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = came
    server.stop(true)
    fs.rmSync(blocker, { force: true })
  }
})
