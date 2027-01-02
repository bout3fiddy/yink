import { expect, test } from 'bun:test'
import { stream_frame_bytes_max } from '../shared/request_stream'
import { phrase_words_code_points_max } from '../shared/take'
import { takes_fitted } from './listen_take'

const request = { id: 'event-1', text: 'Talked while sketching: take a\n\nwhich of these?' }
const take = (id: string, count: number, words = 'so the request comes in here') => ({
  id,
  page: 'page:a',
  seconds: count * 3,
  phrases: Array.from({ length: count }, (_, index) => ({
    n: index + 1,
    start_ms: index * 3000,
    end_ms: index * 3000 + 3000,
    ids: [`shape:${id}${index}`],
    text: words,
  })),
})
const read = (line: string) => JSON.parse(line)

test('one take is written in as `take`, and several as `take` and `takes` in order', () => {
  const one = read(takes_fitted(request, [take('a', 3)], stream_frame_bytes_max))
  expect(one.take.phrases).toHaveLength(3)
  expect('takes' in one).toBe(false)
  expect(one.text).toBe(request.text)

  const three = [take('a', 3), take('b', 1), take('c', 2)]
  const several = read(takes_fitted(request, three, stream_frame_bytes_max))
  expect(several.takes.map((each: { id: string }) => each.id)).toEqual(['a', 'b', 'c'])
  expect(several.take).toEqual(several.takes[0])
  expect(several.takes[2].phrases_omitted).toBeUndefined()
})

test('takes too long for one line leave phrases out and say how to read them all', () => {
  const long = 'é'.repeat(phrase_words_code_points_max)
  const takes = [take('a', 40, long), take('b', 4), take('c', 600, long), take('d', 30, long)]
  const line = takes_fitted(request, takes, stream_frame_bytes_max)
  expect(Buffer.byteLength(line)).toBeLessThanOrEqual(stream_frame_bytes_max)
  expect(line.endsWith('\n')).toBe(true)
  const fitted = read(line)
  expect(fitted.id).toBe('event-1')
  expect(fitted.takes).toHaveLength(4)
  expect(fitted.takes[1].phrases).toHaveLength(4)
  expect(fitted.takes[1].phrases_omitted).toBeUndefined()

  for (const index of [0, 2, 3]) {
    const cut = fitted.takes[index]
    expect(cut.phrases.length + cut.phrases_omitted).toBe(takes[index]!.phrases.length)
    expect(cut.phrases.map((phrase: { n: number }) => phrase.n)).toEqual(
      cut.phrases.map((_: unknown, at: number) => at + 1),
    )
    expect(cut.read_with).toBe(`whiteboard-take --binding <file> --take ${cut.id} --out <file>`)
  }

  expect(takes[2]!.phrases).toHaveLength(600)
})

test('on both sides of the limit: a line that just fits is whole, one byte less cuts it', () => {
  const takes = [take('a', 20)]
  const whole = takes_fitted(request, takes, stream_frame_bytes_max)
  const bytes = Buffer.byteLength(whole)
  expect(read(takes_fitted(request, takes, bytes)).take.phrases).toHaveLength(20)
  const cut = read(takes_fitted(request, takes, bytes - 1))
  expect(cut.take.phrases).toHaveLength(10)
  expect(cut.take.phrases_omitted).toBe(10)
})

test('a line with no room for any phrase still goes out, as the request it was', () => {
  const line = takes_fitted(request, [take('a', 2)], 40)
  expect(read(line)).toEqual(request)
})

async function taking_room() {
  const { BoardRegistry } = await import('../server/board_registry')
  const { whiteboard_route } = await import('../server/http_whiteboard')
  const { registry_environment_simulated } = await import('../simulation/simulated_registry')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  const owner = 'voice-test'
  const key = '1'.repeat(64)
  const link = registry.link(owner)
  if (link.kind !== 'created') throw Error('No test board')
  const session = link.session.id
  const binding = { session, owner, token: registry.credential(key, session, owner) }
  const found = registry.board(session)
  if (found.kind !== 'board') throw Error('No test room')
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
  return { board: found.board, binding, port, registry, server }
}

test('a local staging error leaves a phrase waiting instead of unheard', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { takes_hear } = await import('./listen_take')
  const { board, binding, port, registry, server } = await taking_room()
  const take = '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55'
  const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  const controller = new AbortController()
  const blocker = path.join(os.tmpdir(), `blocked-tmp-${process.pid}`)
  fs.writeFileSync(blocker, 'not a folder')
  const came = process.env.TMPDIR
  process.env.TMPDIR = blocker
  const hearing = takes_hear(
    binding,
    port,
    async () => 'the words that were said',
    controller.signal,
  )

  try {
    await Bun.sleep(60)
    expect(
      board.takes.piece({
        take,
        page: 'page:page',
        phrase: 1,
        piece: 0,
        start_ms: 0,
        end_ms: 1000,
        ids: [],
        closed: true,
        audio: webm.toString('base64'),
      }),
    ).toBe('kept')
    for (let tries = 0; tries < 40; tries += 1) {
      if (board.takes.view(take)?.phrases[0]?.state !== 'closed') break
      await Bun.sleep(25)
    }
    expect(board.takes.view(take)?.phrases[0]?.state).toBe('closed')
  } finally {
    controller.abort()
    await hearing
    server.stop(true)
    registry.destroy()
    if (came === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = came
    fs.rmSync(blocker, { force: true })
  }
})

test('a recording keeps the words it was first heard as when it is heard again', async () => {
  const { voice_decode } = await import('../server/crop_images')
  const { BoardRegistry } = await import('../server/board_registry')
  const { registry_environment_simulated } = await import('../simulation/simulated_registry')
  const { VirtualTime } = await import('../simulation/virtual_time')
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  try {
    const made = registry.create('Heard twice')
    if (made.kind !== 'created') throw new Error(made.kind)
    const found = registry.board(made.session.id)
    if (found.kind !== 'board') throw new Error(found.kind)
    const board = found.board
    const session = board.session
    const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    const voice = voice_decode(
      { session, type: 'audio/webm', seconds: 1, audio: webm.toString('base64') },
      session,
    )!
    const queued = board.queue_event(
      null,
      {
        request_id: '00000000-0009-7000-8000-000000000001',
        include_sketch: false,
        voice: voice.ref,
      },
      voice.png,
    )
    if (typeof queued === 'string') throw new Error(queued)
    board.events.poll()
    const told = (words: string) =>
      board.event_ack(queued.id, 'received', undefined, undefined, undefined, words)
    expect(told('first words')).toMatchObject({ state: 'received', heard: 'first words' })
    expect(told('second words')).toMatchObject({ state: 'received' })
    const kept = board.events.chat().events.find((event) => event.id === queued.id)
    expect(kept?.heard).toBe('first words')
  } finally {
    registry.destroy()
  }
})

test('a take response cut short keeps the take-hearing loop running', async () => {
  const { createServer } = await import('node:net')
  const { takes_hear } = await import('./listen_take')
  const binding = { session: '0123456789abcdef', owner: 'reviewer', token: '0'.repeat(64) }
  const controller = new AbortController()
  const handled = Promise.withResolvers<void>()
  const sockets = new Set<import('node:net').Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.once('data', () => {
      socket.write(
        'HTTP/1.1 200 OK\r\n' +
          'Content-Type: audio/webm\r\n' +
          'X-Take: 0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55\r\n' +
          'X-Take-Phrase: 1\r\n' +
          'X-Take-Pieces: 1\r\n' +
          'X-Take-Whole: 1\r\n' +
          'Content-Length: 1000\r\n' +
          'Connection: close\r\n\r\n',
      )
      socket.write(Buffer.from([1, 2, 3, 4]), () => socket.end())
      handled.resolve()
    })
  })
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw Error('no port')
    const outcome = takes_hear(binding, address.port, async () => 'words', controller.signal).then(
      () => 'resolved',
      (error: unknown) => `rejected:${(error as Error).name}`,
    )
    await handled.promise
    await Bun.sleep(100)
    controller.abort()
    expect(await Promise.race([outcome, Bun.sleep(2_000).then(() => 'timeout')])).toBe('resolved')
  } finally {
    controller.abort()
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}, 10_000)

test('an aborted take poll ends the hearing loop without its retry delay', async () => {
  const { takes_hear } = await import('./listen_take')
  const binding = { session: '0123456789abcdef', owner: 'reviewer', token: '0'.repeat(64) }
  const controller = new AbortController()
  const asked = Promise.withResolvers<void>()
  const held: (() => void)[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      asked.resolve()
      return new Promise<Response>((resolve) => {
        const done = () => resolve(new Response(null, { status: 204 }))
        held.push(done)
        request.signal.addEventListener('abort', done, { once: true })
      })
    },
  })
  const port = server.port
  if (typeof port !== 'number') throw Error('no port')
  try {
    const hearing = takes_hear(binding, port, async () => 'words', controller.signal)
      .then(() => 'resolved', (error: unknown) => `rejected:${(error as Error).name}`)
    await asked.promise
    await Bun.sleep(50)
    controller.abort()
    expect(await Promise.race([hearing, Bun.sleep(300).then(() => 'timeout')])).toBe('resolved')
  } finally {
    controller.abort()
    for (const done of held) done()
    await server.stop(true)
  }
}, 10_000)


test('aborting during take transcription ends the hearing loop', async () => {
  const { takes_hear } = await import('./listen_take')
  const binding = { session: '0123456789abcdef', owner: 'reviewer', token: '0'.repeat(64) }
  const controller = new AbortController()
  const served = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      served.resolve()
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        headers: {
          'content-type': 'audio/webm',
          'x-take': '11111111-1111-4111-8111-111111111111',
          'x-take-phrase': '1',
          'x-take-pieces': '1',
          'x-take-whole': '1',
        },
      })
    },
  })
  try {
    const hanging = new Promise<null>(() => {})
    const outcome = takes_hear(binding, server.port!, () => hanging, controller.signal)
    await served.promise
    await Bun.sleep(50)
    controller.abort()
    expect(await Promise.race([outcome, Bun.sleep(500).then(() => 'timeout')])).toBeUndefined()
  } finally {
    controller.abort()
    await server.stop(true)
  }
})
