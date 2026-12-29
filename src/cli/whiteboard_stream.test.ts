// An answer piped in, when what is piped is more than an answer holds.

import { expect, test } from 'bun:test'
import { reply_size_bytes_max, type Binding } from '../shared/whiteboard'
import { failure } from './output'
import { answer_stream } from './whiteboard_stream'

const binding: Binding = { session: '0123456789abcdef', owner: 'reviewer', token: '0'.repeat(64) }
const event = '01234567-89ab-7cde-8000-000000000000'
// No board listens there: an answer that is sent is refused here.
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

// The board saves an answer before it answers it, so a reply cut short or lost after that
// refuses nothing, and what the board holds is read before the answer is repeated.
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
      // The board holds the answer already; only its reply comes back cut short.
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
