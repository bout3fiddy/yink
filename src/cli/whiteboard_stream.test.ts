import { expect, test } from 'bun:test'
import { reply_size_bytes_max, type Binding } from '../shared/whiteboard'
import { failure } from './output'
import { answer_stream } from './whiteboard_stream'

const binding: Binding = { session: '0123456789abcdef', owner: 'reviewer', token: '0'.repeat(64) }
const event = '01234567-89ab-7cde-8000-000000000000'
const next = { action: 'ask_human', message: 'Start the board.' } as const
const refused = failure('not_running', 'The board is not answering.', next)

async function piped(chunks: string[]) {
  let read = 0
  const input = (async function* () {
    for (const chunk of chunks) {
      read += 1
      yield chunk
    }
  })()
  return { outcome: await answer_stream(1, binding, event, () => refused, input), read: () => read }
}

test('a pipe is read no further once it is too long to be an answer', async () => {
  const { outcome, read } = await piped(Array(128).fill('x'.repeat(1024)))
  expect(read()).toBe(reply_size_bytes_max / 1024 + 1)
  expect(outcome).toMatchObject({ code: 'usage_error' })
})

test('a pipe of wide letters is read no more than bytes allow', async () => {
  const { outcome, read } = await piped(Array(128).fill('\u20ac'.repeat(1024)))
  expect(read()).toBe(Math.floor(reply_size_bytes_max / 3072) + 1)
  expect(outcome).toMatchObject({ code: 'usage_error' })
})

test('blank lines after a full answer do not make it too long', async () => {
  const { outcome, read } = await piped(['x'.repeat(reply_size_bytes_max), '\n\n', '\n'])
  expect(read()).toBe(3)
  expect(outcome).toBe(refused)
})

test('leading and trailing blank lines around a full answer still fit', async () => {
  const { outcome, read } = await piped(['  \n', 'x'.repeat(reply_size_bytes_max), '\n\n'])
  expect(read()).toBe(3)
  expect(outcome).toBe(refused)
})

test('a pipe of pure padding stops once raw bytes exceed the stream bound', async () => {
  const { outcome, read } = await piped(Array(256).fill(' '.repeat(reply_size_bytes_max)))
  expect(read()).toBe(3)
  expect(outcome).toMatchObject({ code: 'usage_error' })
})

test('excessive padding after a prefix is refused instead of truncating later words', async () => {
  const { outcome, read } = await piped(['hello', ' '.repeat(reply_size_bytes_max * 2), 'world'])
  expect(read()).toBe(2)
  expect(outcome).toMatchObject({ code: 'usage_error' })
})

import { BoardEvents } from '../server/board_events'
import { SimulatedDisk } from '../simulation/simulated_disk'
import type { EventState } from '../shared/whiteboard'

test('a streamed answer survives one storage refusal of its receipt', async () => {
  const session = '0123456789abcdef'
  const events = BoardEvents.open(new SimulatedDisk())
  const queued = events.queue(
    'sketch_notify',
    'a'.repeat(16),
    1,
    '1'.repeat(36),
    { request_id: '00000000-0000-7000-8000-000000000001', text: 'Answer this.' },
  )
  if (typeof queued === 'string') throw new Error(queued)
  events.poll()
  let posts = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.json() as { state: EventState; message?: string; draft?: string }
      posts += 1
      if (posts === 1) return Response.json({ code: 'storage_failure' }, { status: 503 })
      const answered = { revision: 0, now_ms: posts + 1 }
      const result = events.ack(
        queued.id,
        body.state,
        body.message,
        answered,
        undefined,
        body.draft,
      )
      if (result === 'missing') return Response.json({ code: 'unknown_event' }, { status: 404 })
      if (result === 'transition') {
        return Response.json({ code: 'invalid_transition' }, { status: 409 })
      }
      return Response.json({ session, event: result.id, state: result.state })
    },
  })
  try {
    const input = (async function* () { yield 'The complete answer.' })()
    const outcome = await answer_stream(server.port!, binding, queued.id, () => refused, input)
    expect(outcome).toMatchObject({ kind: 'success', code: 'acknowledged' })
    expect(events.chat().events.find((one) => one.id === queued.id)).toMatchObject({
      state: 'updated', message: 'The complete answer.',
    })
  } finally {
    server.stop(true)
  }
})

import net from 'node:net'

test('an answer saved while its reply was cut or lost asks what to check', async () => {
  const fresh = () => {
    const events = BoardEvents.open(new SimulatedDisk())
    const queued = events.queue('sketch_notify', 'b'.repeat(16), 2, '2'.repeat(36), {
      request_id: '00000000-0000-7000-8000-000000000002', text: 'Answer this one.',
    })
    if (typeof queued === 'string') throw new Error(queued)
    events.poll()
    return { events, queued }
  }
  const first = fresh()
  let posts = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { events, queued } = first
      const body = await request.json() as { state: EventState; message?: string;
        draft?: string }
      posts += 1
      const answered = { revision: 0, now_ms: posts }
      const result = events.ack(queued.id, body.state, body.message, answered,
        undefined, body.draft)
      if (result === 'missing') return Response.json({ code: 'unknown_event' }, { status: 404 })
      if (result === 'transition') {
        return Response.json({ code: 'invalid_transition' }, { status: 409 })
      }
      if (body.state === 'updated') return new Response('{"session":', { status: 200 })
      return Response.json({ session: binding.session, event: result.id, state: result.state })
    },
  })

  try {
    const input = (async function* () { yield 'The complete answer.' })()
    const outcome = await answer_stream(server.port!, binding, first.queued.id,
      () => refused, input)
    expect(outcome).toMatchObject({ kind: 'failure', code: 'save_unconfirmed' })
    expect(JSON.stringify(outcome)).toMatch(/whiteboard-poll .*before trying again/)
    expect(first.events.chat().events.find((one) => one.id === first.queued.id)).toMatchObject({
      state: 'updated', message: 'The complete answer.',
    })
  } finally {
    server.stop(true)
  }

  const second = fresh()
  let clock = 1
  for (const state of ['received', 'working', 'updated'] as const) {
    const message = state === 'updated' ? 'The complete answer.' : undefined
    const saved = second.events.ack(second.queued.id, state, message,
      { revision: 0, now_ms: (clock += 1) })
    if (typeof saved === 'string') throw new Error(saved)
  }
  const dead = net.createServer((socket) => socket.once('data', () => socket.destroy()))
  await new Promise<void>((listening) => dead.listen(0, '127.0.0.1', listening))
  const port = (dead.address() as net.AddressInfo).port
  try {
    const input = (async function* () { yield 'The complete answer.' })()
    const outcome = await answer_stream(port, binding, second.queued.id, () => refused, input)
    expect(outcome).toMatchObject({ kind: 'failure', code: 'save_unconfirmed' })
  } finally {
    dead.close()
  }
})

import http from 'node:http'
import { ack_delivery } from './whiteboard_stream'

async function refusedThenClosed(run: (port: number) => Promise<unknown>) {
  let updates = 0
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        state: EventState; event: string
      }
      response.setHeader('content-type', 'application/json')
      if (body.state === 'updated') {
        updates += 1
        response.setHeader('connection', 'close')
        response.writeHead(503)
        response.end(JSON.stringify({ code: 'storage_failure' }), () => server.close())
        return
      }
      response.writeHead(200)
      response.end(JSON.stringify({
        session: binding.session, event: body.event, state: body.state,
      }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as net.AddressInfo).port
  try {
    return { outcome: await run(port), updates }
  } finally {
    server.close()
  }
}

test('an answer refused then cut off from its retry stays unconfirmed', async () => {
  const { outcome, updates } = await refusedThenClosed((port) => {
    const input = (async function* () { yield 'The complete answer.' })()
    return answer_stream(port, binding, event, () => refused, input)
  })
  expect(updates).toBe(1)
  expect(outcome).toMatchObject({ kind: 'failure', code: 'save_unconfirmed' })
})

test('a refused acknowledgement marks its retried delivery as sent', async () => {
  const body = JSON.stringify({ event, state: 'updated', message: 'The complete answer.' })
  const { outcome, updates } = await refusedThenClosed((port) =>
    ack_delivery(port, '/api/whiteboard/ack?protocol=2', body, {}),
  )
  expect(updates).toBe(1)
  expect(outcome).toMatchObject({ kind: 'unreachable', sent: true })
})

test('a refused preview write does not stop the final streamed answer', async () => {
  let draft_posts = 0
  let final_message: string | undefined
  const third = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.json() as {
        state: EventState
        event: string
        message?: string
        draft?: string
      }
      if (body.state === 'working' && body.draft !== undefined) {
        draft_posts += 1
        if (draft_posts === 3) third.resolve()
        return Response.json({ code: 'storage_failure' }, { status: 503 })
      }
      if (body.state === 'updated') final_message = body.message
      return Response.json({
        session: binding.session, event: body.event, state: body.state,
      })
    },
  })
  try {
    const input = (async function* () {
      yield 'First part.'
      await third.promise
      yield ' Second part.'
    })()
    const outcome = await answer_stream(server.port!, binding, event, () => refused, input)
    expect(draft_posts).toBe(3)
    expect(outcome).toMatchObject({ kind: 'success', code: 'acknowledged' })
    expect(final_message).toBe('First part. Second part.')
  } finally {
    server.stop(true)
  }
})

test('a refused working mark does not discard the streamed answer', async () => {
  let final_message: string | undefined
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.json() as {
        state: EventState
        event: string
        message?: string
      }
      if (body.state === 'working') {
        return Response.json({ code: 'storage_failure' }, { status: 503 })
      }
      if (body.state === 'updated') final_message = body.message
      return Response.json({
        session: binding.session, event: body.event, state: body.state,
      })
    },
  })
  try {
    const input = (async function* () {
      yield 'The complete answer.'
    })()
    const outcome = await answer_stream(server.port!, binding, event, () => refused, input)
    expect(outcome).toMatchObject({ kind: 'success', code: 'acknowledged' })
    expect(final_message).toBe('The complete answer.')
  } finally {
    server.stop(true)
  }
})

test('a refused received mark does not discard a working request answer', async () => {
  let final_message: string | undefined
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.json() as {
        state: EventState
        event: string
        message?: string
      }
      if (body.state === 'received') {
        return Response.json({ code: 'storage_failure' }, { status: 503 })
      }
      if (body.state === 'updated') final_message = body.message
      return Response.json({
        session: binding.session, event: body.event, state: body.state,
      })
    },
  })
  try {
    const input = (async function* () {
      yield 'The handed-off answer.'
    })()
    const outcome = await answer_stream(server.port!, binding, event, () => refused, input)
    expect(outcome).toMatchObject({ kind: 'success', code: 'acknowledged' })
    expect(final_message).toBe('The handed-off answer.')
  } finally {
    server.stop(true)
  }
})

import { StorageError } from '../server/storage'

test('a streamed answer is saved once storage recovers during its received step', async () => {
  const disk = new SimulatedDisk()
  const events = BoardEvents.open(disk)
  const queued = events.queue('sketch_notify', 'a'.repeat(16), 1, '1'.repeat(36), {
    request_id: '00000000-0000-7000-8000-000000000001', text: 'Answer this.',
  })
  if (typeof queued === 'string') throw new Error(queued)
  events.poll()
  const write = disk.journal_write.bind(disk)
  let faults = 3
  disk.journal_write = (state, bytes, approval) => {
    if (faults > 0) {
      faults -= 1
      throw new StorageError('Could not write the board journal.')
    }
    return write(state, bytes, approval)
  }
  let clock = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.json() as { state: EventState; message?: string; draft?: string }
      try {
        const result = events.ack(
          queued.id,
          body.state,
          body.message,
          { revision: 0, now_ms: (clock += 1) },
          undefined,
          body.draft,
        )
        if (result === 'missing') return Response.json({ code: 'unknown_event' }, { status: 404 })
        if (result === 'transition') {
          return Response.json({ code: 'invalid_transition' }, { status: 409 })
        }
        return Response.json({ session: binding.session, event: result.id, state: result.state })
      } catch (error) {
        if (error instanceof StorageError) {
          return Response.json({ code: 'storage_failure', message: error.message }, { status: 503 })
        }
        throw error
      }
    },
  })
  try {
    const input = (async function* () { yield 'The complete answer.' })()
    const outcome = await answer_stream(server.port!, binding, queued.id, () => refused, input)
    expect(outcome).toMatchObject({ kind: 'success', code: 'acknowledged' })
    expect(events.chat().events.find((one) => one.id === queued.id)).toMatchObject({
      state: 'updated', message: 'The complete answer.',
    })
  } finally {
    server.stop(true)
  }
})

import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from '../server/board_registry'
import { whiteboard_route } from '../server/http_whiteboard'
import { whiteboard_protocol } from '../shared/whiteboard'

test('a working ack with full valid draft and said text is accepted', async () => {
  const key = '2'.repeat(64)
  const event_id = '00000000-0000-7000-8000-000000000001'
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  try {
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw Error(linked.kind)
    const session = linked.session.id
    const lookup = registry.board(session)
    if (lookup.kind !== 'board') throw Error(lookup.kind)
    const queued = lookup.board.events.queue('sketch_notify', 'a'.repeat(16), 1, event_id, {
      request_id: event_id, text: 'Answer this.',
    })
    if (typeof queued === 'string') throw Error(queued)
    lookup.board.events.poll()
    const token = registry.credential(key, session, 'owner')
    const ack = (state: string, data: Record<string, unknown> = {}) => {
      const body = JSON.stringify({ event: event_id, state, ...data })
      const request = new Request(
        `http://mac.local/api/whiteboard/ack?protocol=${whiteboard_protocol}&session=${session}`,
        {
          method: 'POST',
          body,
          headers: {
            authorization: `Bearer ${token}`,
            'x-board-owner': 'owner',
            'content-type': 'application/json',
            'content-length': String(Buffer.byteLength(body)),
          },
        },
      )
      return whiteboard_route(request, registry, session, key, true)
    }
    expect((await ack('received')).status).toBe(200)
    const statement = '"'.repeat(reply_size_bytes_max)
    const response = await ack('working', { draft: statement, said: statement })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ session, event: event_id, state: 'working' })
  } finally {
    registry.close()
  }
})

test('whiteboard-ack --message-file refuses a copied binding or drawer record', async () => {
  const [fs, os, path, { whiteboard }, { show_source }] = await Promise.all([
    import('node:fs'), import('node:os'), import('node:path'),
    import('./whiteboard_commands'), import('./whiteboard_show'),
  ])
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'filed-copy-')))
  const requests: string[] = []
  let port = 0
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/api/status') {
      res.end(JSON.stringify({
        app: 'tldraw-sync', pid: process.pid, port, session: binding.session, native_only: true }))
      return
    }
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      requests.push(url.pathname)
      const parsed = JSON.parse(body) as { state: string }
      res.end(JSON.stringify({ session: binding.session, event, state: parsed.state }))
    })
  })
  const prior = process.env.BOARD_DATA_DIR
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as { port: number }).port
    const data = path.join(base, 'data')
    fs.mkdirSync(data)
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    process.env.BOARD_DATA_DIR = data
    const binding_path = path.join(base, 'cred.json')
    const text = JSON.stringify(binding)
    const drawer = JSON.stringify({ port: 4321, token: 'word' })
    fs.writeFileSync(binding_path, text, { mode: 0o600 })
    const write = (name: string, value: string) => {
      const file = path.join(base, name)
      fs.writeFileSync(file, value, { mode: 0o600 })
      return file
    }
    const copy = write('notes.json', text)
    const padded = write('padded.txt', `${text}\u00a0\ufeff\u2028\v`)
    const wrapped = write('wrapped.txt', `Binding copy:\n${text}\nEnd.\n`)
    const bad = [copy, write('drawer.txt', `${drawer}\u00a0`), padded, wrapped]
    const ack = (filed: string) => whiteboard('whiteboard-ack', {
      message: undefined, out: null, file: null, session: null, name: null, port: null,
      terminal: false, no_open: false,
      binding: binding_path, event, state: 'updated', 'message-file': filed,
    } as unknown as Parameters<typeof whiteboard>[1])
    for (const file of bad) {
      expect(await ack(file)).toMatchObject({ kind: 'failure', code: 'usage_error' })
    }
    expect(requests).toEqual([])
    expect(await ack(write('note.txt', 'All done.\n'))).toMatchObject({
      kind: 'success', code: 'acknowledged' })
    expect(requests).toEqual(['/api/whiteboard/ack'])
    for (const file of [copy, padded, wrapped]) {
      const shown = show_source({ file } as Parameters<typeof show_source>[0], base)
      expect(shown).toBe('Not shown: it is a binding file.')
    }
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(base, { recursive: true, force: true })
  }
})

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Options } from './commands'
import { whiteboard } from './whiteboard_commands'

test('whiteboard-ack refuses updated and failed states without answer text', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ack-no-answer-')))
  const data = path.join(base, 'data')
  const binding_file = path.join(base, 'cred.json')
  const requests: string[] = []
  let port = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/api/status') {
        return Response.json({
          app: 'tldraw-sync', pid: process.pid, port, session: binding.session, native_only: true,
        })
      }
      const body = await request.json() as { event: string; state: string }
      requests.push(url.pathname)
      return Response.json({ session: binding.session, event: body.event, state: body.state })
    },
  })
  port = server.port!
  const prior = process.env.BOARD_DATA_DIR
  try {
    fs.mkdirSync(data, { mode: 0o700 })
    fs.writeFileSync(path.join(data, 'server.json'), JSON.stringify({ pid: process.pid, port }))
    fs.writeFileSync(binding_file, JSON.stringify({
      session: binding.session, owner: binding.owner, token: binding.token,
    }), { mode: 0o600 })
    process.env.BOARD_DATA_DIR = data
    const options = (extra: Record<string, unknown>) => ({
      out: null, file: null, session: null, name: null, port: null, terminal: false,
      no_open: false, ...extra,
    }) as unknown as Options
    for (const state of ['updated', 'failed']) {
      const outcome = await whiteboard('whiteboard-ack', options({
        binding: binding_file, event, state,
      }))
      expect(outcome).toMatchObject({ kind: 'failure', code: 'usage_error' })
    }
    expect(requests).toEqual([])
    const answered = await whiteboard('whiteboard-ack', options({
      binding: binding_file, event, state: 'updated', message: 'All done.',
    }))
    expect(answered).toMatchObject({ kind: 'success', code: 'acknowledged' })
    expect(requests).toEqual(['/api/whiteboard/ack'])
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    server.stop(true)
    fs.rmSync(base, { recursive: true, force: true })
  }
})
async function keyed(prefix: string) {
  const [fs, os, path] = await Promise.all([
    import('node:fs'), import('node:os'), import('node:path'),
  ])
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  const data = path.join(base, 'data')
  fs.mkdirSync(data, { mode: 0o700 })
  const machine = 'b'.repeat(64)
  fs.writeFileSync(path.join(data, 'whiteboard.key'), machine, { mode: 0o600 })
  const prior = process.env.BOARD_DATA_DIR
  process.env.BOARD_DATA_DIR = data
  const done = () => {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(base, { recursive: true, force: true })
  }
  return { fs, path, base, machine, done }
}
test('a streamed answer or shown file carrying the machine key is refused', async () => {
  const world = await keyed('stream-key-')
  const { show_source } = await import('./whiteboard_show')
  const posts: string[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const body = await request.json() as { state?: string; message?: string; draft?: string }
      if (body.message !== undefined || body.draft !== undefined) posts.push(body.state ?? '')
      return Response.json({ session: binding.session, event, state: body.state })
    },
  })
  try {
    const digest = '503a2bc21fa9ed8a3882cee637e6ee780040a45259d460022c216cdce998cdbf'
    for (const secret of [
      world.machine,
      `${world.machine.slice(0, 32)}\n${world.machine.slice(32)}`,
      Buffer.from(world.machine, 'hex').toString('base64url'), '%62'.repeat(64), '\\142'.repeat(64),
    ]) {
      const input = (async function* () { yield `${secret}\n` })()
      expect(await answer_stream(server.port!, binding, event, () => refused, input))
        .toMatchObject({ kind: 'failure', code: 'usage_error' })
      const file = world.path.join(world.base, 'encoded.txt')
      world.fs.writeFileSync(file, `${secret}\n`, { mode: 0o600 })
      const shown = show_source({ file } as Parameters<typeof show_source>[0], world.base)
      expect(String(shown)).toContain('Not shown')
    }
    const digest_input = (async function* () { yield `${digest}\n` })()
    expect(await answer_stream(server.port!, binding, event, () => refused, digest_input))
      .toMatchObject({ kind: 'success', code: 'acknowledged' })
    expect(posts).toEqual(['updated'])
    const digest_file = world.path.join(world.base, 'digest.txt')
    world.fs.writeFileSync(digest_file, `${digest}\n`, { mode: 0o600 })
    expect(show_source({ file: digest_file } as Parameters<typeof show_source>[0], world.base))
      .toMatchObject({ lines: [digest] })
  } finally {
    server.stop(true)
    world.done()
  }
})
test('a whiteboard edit carrying the machine key is refused before it is sent', async () => {
  const world = await keyed('edit-key-')
  const { native_edit } = await import('./native_commands')
  const edit_file = world.path.join(world.base, 'edit.json')
  world.fs.writeFileSync(edit_file, JSON.stringify({
    request_id: 'edit-key-0001',
    adds: [{ id: 'shape:new-text', type: 'text', props: { text: world.machine } }],
  }), { mode: 0o600 })
  let posts = 0
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch() { posts += 1; return Response.json({}) },
  })
  try {
    expect(await native_edit(server.port!, binding, { file: edit_file } as never))
      .toMatchObject({ kind: 'failure', code: 'usage_error' })
    expect(posts).toBe(0)
  } finally {
    server.stop(true)
    world.done()
  }
})

test('a streamed answer carrying its binding record is refused before any send', async () => {
  const posted: Array<{ state: string; message?: string; draft?: string }> = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.json() as {
        event: string; state: string; message?: string; draft?: string
      }
      if (body.message !== undefined || body.draft !== undefined) posted.push(body)
      return Response.json({ session: binding.session, event: body.event, state: body.state })
    },
  })
  try {
    const input = (async function* () {
      yield JSON.stringify(binding)
      await new Promise((resolve) => setTimeout(resolve, 250))
      yield '\n'
    })()
    const outcome = await answer_stream(server.port!, binding, event, () => refused, input)
    expect(outcome).toMatchObject({ kind: 'failure', code: 'usage_error' })
    expect(posted).toEqual([])
  } finally {
    server.stop(true)
  }
})

test('a streamed answer carrying an escaped binding record is refused', async () => {
  const posted: Array<{ state: string; message?: string; draft?: string }> = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.json() as {
        event: string; state: string; message?: string; draft?: string
      }
      if (body.message !== undefined || body.draft !== undefined) posted.push(body)
      return Response.json({ session: binding.session, event: body.event, state: body.state })
    },
  })
  try {
    const escaped = JSON.stringify(binding).replace(/"/gu, '\\\"')
    const input = (async function* () { yield escaped })()
    const outcome = await answer_stream(server.port!, binding, event, () => refused, input)
    expect(outcome).toMatchObject({ kind: 'failure', code: 'usage_error' })
    expect(posted).toEqual([])
  } finally {
    server.stop(true)
  }
})

import { question_of } from './agent_host'
import { private_credential_refusal } from './whiteboard_scope'

test('a permission question detail carrying its binding record is refused', () => {
  const record = JSON.stringify(
    { session: '0123456789abcdef', owner: 'reviewer', token: '0'.repeat(64) },
  )
  const asked = question_of(
    {
      kind: 'ask',
      key: '01234567-89ab-7cde-8000-000000000001',
      tool: 'Bash',
      input: { command: `cat cred.json && echo ${record}` },
    },
    '/board',
  )
  expect(asked).toMatchObject({ detail: private_credential_refusal })
})

test('a form-encoded pretty binding record is refused before any send', async () => {
  const posted: Array<{ state: string; message?: string; draft?: string }> = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.json() as {
        event: string; state: string; message?: string; draft?: string
      }
      if (body.message !== undefined || body.draft !== undefined) posted.push(body)
      return Response.json({ session: binding.session, event: body.event, state: body.state })
    },
  })
  try {
    const form = new URLSearchParams({ copy: JSON.stringify(binding, null, 2) }).toString()
    const input = (async function* () { yield `Copy: ${form}\n` })()
    const outcome = await answer_stream(server.port!, binding, event, () => refused, input)
    expect(outcome).toMatchObject({ kind: 'failure', code: 'usage_error' })
    expect(posted).toEqual([])
  } finally {
    server.stop(true)
  }
})

test('a wrapped base64 binding record inside prose is refused before any send', async () => {
  const posted: Array<{ state: string; message?: string; draft?: string }> = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.json() as {
        event: string; state: string; message?: string; draft?: string
      }
      if (body.message !== undefined || body.draft !== undefined) posted.push(body)
      return Response.json({ session: binding.session, event: body.event, state: body.state })
    },
  })
  try {
    const encoded = Buffer.from(JSON.stringify(binding)).toString('base64')
    const wrapped = encoded.match(/.{1,76}/gu)!.join('\n')
    const input = (async function* () {
      yield `Here is the file:\n${wrapped}\nThat is all.`
    })()
    const outcome = await answer_stream(server.port!, binding, event, () => refused, input)
    expect(outcome).toMatchObject({ kind: 'failure', code: 'usage_error' })
    expect(posted).toEqual([])
  } finally {
    server.stop(true)
  }
})

test('a single quoted or JavaScript shaped binding record is refused before any send', async () => {
  const posts: string[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.json() as { state?: string; message?: string; draft?: string }
      if (body.message !== undefined || body.draft !== undefined) posts.push(body.state ?? '')
      return Response.json({ session: binding.session, event, state: body.state })
    },
  })
  try {
    const noted = (record: string) => `The config held ${record} there.`
    const python = `{'session': '${binding.session}', 'owner': '${binding.owner}', ` +
      `'token': '${binding.token}', 'remember': True}`
    const javascript = `{session: '${binding.session}', owner: '${binding.owner}', ` +
      `token: '${binding.token}'}`
    const commented = `{
  session: '${binding.session}', // the board session
  owner: '${binding.owner}',
  token: '${binding.token}',
}`
    const gapped = `{session /* board */ : '${binding.session}', owner: '${binding.owner}', ` +
      `token: '${binding.token}'}`
    const templated = '{session: `' + binding.session + '`, owner: `' + binding.owner +
      '`, token: `' + binding.token + '`}'
    const drawer = `{port: 0x10f, token: '${binding.token}'}`
    const prefixed = `{u'session': u'${binding.session}', 'owner': 'reviewer', ` +
      `'token': u'${binding.token}'}`
    const remarked = `{
  'session': '${binding.session}',  # the board session
  'owner': '${binding.owner}',
  'token': '${binding.token}',
}`
    const records = [python, javascript, commented, gapped, templated, drawer, prefixed, remarked]
    for (const record of records) {
      const input = (async function* () { yield noted(record) })()
      expect(await answer_stream(server.port!, binding, event, () => refused, input))
        .toMatchObject({ kind: 'failure', code: 'usage_error' })
    }
    expect(posts).toEqual([])
    const note = (async function* () { yield 'A plain note about the board.' })()
    expect(await answer_stream(server.port!, binding, event, () => refused, note))
      .toMatchObject({ kind: 'success', code: 'acknowledged' })
    expect(posts).toEqual(['updated'])
  } finally {
    server.stop(true)
  }
})

test('a colored console logged binding record is refused', async () => {
  const posted: Array<{ state?: string; message?: string; draft?: string }> = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.json() as { state?: string; message?: string; draft?: string }
      if (body.message !== undefined || body.draft !== undefined) posted.push(body)
      return Response.json({ session: binding.session, event, state: body.state })
    },
  })
  try {
    const with_generation = `{ session: '${binding.session}', owner: '${binding.owner}', ` +
      `token: '${binding.token}', generation: undefined }`
    const input = (async function* () { yield `Logged ${with_generation} earlier.` })()
    const outcome = await answer_stream(server.port!, binding, event, () => refused, input)
    expect(outcome).toMatchObject({ kind: 'failure', code: 'usage_error' })
    expect(posted).toEqual([])
  } finally {
    server.stop(true)
  }
  const { show_source } = await import('./whiteboard_show')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-colored-')))
  const green = (value: string) => `\u001b[32m'${value}'\u001b[39m`
  const colored = `{ session: ${green(binding.session)}, owner: ${green(binding.owner)}, ` +
    `token: ${green(binding.token)}, generation: undefined }`
  const file = path.join(root, 'logged.txt')
  fs.writeFileSync(file, `Logged ${colored} earlier.`, { mode: 0o600 })
  try {
    expect(String(show_source({ file } as Options, root)))
      .toContain('Not shown: it is a binding file.')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a streamed answer returns its own refused final acknowledgement', async () => {
  let updated = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.json() as { state: EventState }
      if (body.state === 'updated') {
        updated += 1
        return Response.json(
          { code: 'invalid_transition', message: 'Invalid event state.' },
          { status: 409 },
        )
      }
      return Response.json({ code: 'storage_failure' }, { status: 503 })
    },
  })
  try {
    const input = (async function* () { yield 'The complete answer.' })()
    const outcome = await answer_stream(
      server.port!,
      binding,
      event,
      (answer) => {
        const code = answer.kind === 'answer' && typeof answer.body.code === 'string'
          ? answer.body.code
          : 'unreachable'
        return failure(code, 'The acknowledgement was refused.', next)
      },
      input,
    )
    expect(updated).toBe(1)
    expect(outcome).toMatchObject({ kind: 'failure', code: 'invalid_transition' })
  } finally {
    server.stop(true)
  }
})

test('a preview write refused with 409 halts further previews', async () => {
  const events = BoardEvents.open(new SimulatedDisk())
  const id = '00000000-0000-7000-8000-000000000001'
  const queued = events.queue('sketch_notify', 'a'.repeat(16), 1, id, {
    request_id: id, text: 'Answer this.',
  })
  if (typeof queued === 'string') throw new Error(queued)
  events.poll()
  let clock = 0
  let later_draft = false
  const first_refused = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.json() as {
        state: EventState; message?: string; draft?: string
      }
      if (body.state === 'working' && body.draft !== undefined) {
        if (body.draft.includes('More')) {
          later_draft = true
          second.resolve()
        } else {
          first_refused.resolve()
          events.stop(queued.id, (clock += 1))
        }
        return Response.json(
          { code: 'invalid_transition', message: 'Invalid event state.' },
          { status: 409 },
        )
      }
      const result = events.ack(
        queued.id, body.state, body.message,
        { revision: 0, now_ms: (clock += 1) },
        undefined, body.draft,
      )
      if (result === 'missing') return Response.json({ code: 'unknown_event' }, { status: 404 })
      if (result === 'transition') {
        return Response.json(
          { code: 'invalid_transition', message: 'Invalid event state.' },
          { status: 409 },
        )
      }
      return Response.json({ session: binding.session, event: result.id, state: result.state })
    },
  })
  try {
    const input = (async function* () {
      yield 'First words.'
      await first_refused.promise
      yield ' More words.'
      await Promise.race([
        second.promise,
        new Promise<void>((resolve) => setTimeout(resolve, 1200)),
      ])
    })()
    await answer_stream(server.port!, binding, queued.id, () => refused, input)
    expect(later_draft).toBe(false)
  } finally {
    server.stop(true)
  }
})
