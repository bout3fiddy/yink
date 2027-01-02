import { expect, test } from 'bun:test'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from './board_registry'
import { whiteboard_route } from './http_whiteboard'

const key = '2'.repeat(64)
const request_id = '00000000-0000-7000-8000-000000000001'

function slow_send(registry: BoardRegistry, session: string) {
  const payload = JSON.stringify({
    kind: 'sketch_notify', request_id, include_sketch: false, text: 'Hold on.',
  })
  let sink: ReadableStreamDefaultController<Uint8Array> | undefined
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      sink = controller
    },
  })
  const request = new Request(`http://mac.local/api/whiteboard/event?session=${session}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)),
    },
    body,
  })
  const answered = whiteboard_route(request, registry, session, key, false)
  const finish = () => {
    if (!sink) throw Error('the send did not start')
    sink.enqueue(new TextEncoder().encode(payload))
    sink.close()
  }
  return { answered, finish }
}

function linked_session() {
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  const linked = registry.link('owner')
  if (linked.kind !== 'created') throw Error(linked.kind)
  return { registry, session: linked.session.id }
}

test('a text send still arriving when a second agent joins is kept', async () => {
  const { registry, session } = linked_session()
  try {
    const { answered, finish } = slow_send(registry, session)
    const joined = registry.change_members(key, session, 'Second')
    expect(typeof joined).toBe('object')
    expect(registry.members(session).map((member) => member.label)).toEqual(['Agent', 'Second'])
    finish()
    const response = await answered
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ request_id, text: 'Hold on.' })
  } finally {
    registry.close()
  }
})

test('a text send still arriving when the last agent leaves is refused', async () => {
  const { registry, session } = linked_session()
  try {
    const { answered, finish } = slow_send(registry, session)
    const proof = registry.membership_revision(key, session)
    expect(registry.change_members(key, session, null, 'initial', proof)).toEqual({ member: null })
    expect(registry.members(session)).toEqual([])
    finish()
    const response = await answered
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'not_linked' })
  } finally {
    registry.close()
  }
})

const machine_key = '07'.repeat(32)

async function agent_booth() {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { time_real } = await import('../shared/time')
  const { server_start, static_files_load } = await import('./http')
  const { settings_serve } = await import('./http_settings')
  const { pairing_create } = await import('./pairing')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-event-'))
  fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><html></html>')
  settings_serve(null)
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const own = registry.create('Agent board')
  const other = registry.create('Victim board')
  if (own.kind !== 'created' || other.kind !== 'created') throw Error('boards not created')
  const target = registry.change_members(machine_key, other.session.id, 'Maple')
  if (typeof target === 'string') throw Error('member not added')
  const joined = registry.change_members(machine_key, own.session.id, 'Birch')
  if (typeof joined === 'string' || joined.member === null) throw Error('member not added')
  const owner = joined.member.id
  const credential = registry.credential(machine_key, own.session.id, owner)
  const lookup = registry.board(other.session.id)
  if (lookup.kind !== 'board') throw Error('victim board not open')
  const server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    machine_key,
    static_files: static_files_load(root),
    pairing: pairing_create('127.0.0.1', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  const stop = () => {
    server.stop(true)
    registry.destroy()
    settings_serve(null)
    fs.rmSync(root, { recursive: true, force: true })
  }
  return { port: server.port, own, other, lookup, owner, credential, stop }
}

test('a board agent credential is refused by any board but its own', async () => {
  const booth = await agent_booth()
  try {
    const send = (session: string, headers: Record<string, string>) =>
      fetch(`http://127.0.0.1:${booth.port}/api/whiteboard/event/v2?session=${session}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({
          kind: 'sketch_notify',
          request_id,
          text: 'Injected work',
          include_sketch: false,
        }),
      })
    const bounded = { authorization: `Bearer ${booth.credential}`, 'x-board-owner': booth.owner }
    const bearer = { authorization: `Bearer ${booth.credential}` }
    const injected = () =>
      booth.lookup.board.events.chat().events.some(
        (event) => event.request_id === request_id && event.text === 'Injected work',
      )
    for (const headers of [bounded, bearer]) {
      const response = await send(booth.other.session.id, headers)
      expect({ status: response.status, injected: injected() }).toEqual({
        status: 403,
        injected: false,
      })
    }
    const sent = await send(booth.own.session.id, bounded)
    expect(sent.status).toBe(200)
  } finally {
    booth.stop()
  }
})

test('a crop naming an empty held GIF is refused as gif_gone', async () => {
  const { registry, session } = linked_session()
  try {
    for (const held of ['', 'not-a-hash']) {
      const payload = JSON.stringify({ crop: { held }, include_sketch: false })
      const request = new Request(`http://mac.local/api/whiteboard/event/crop?session=${session}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(payload)),
        },
        body: payload,
      })
      const response = await whiteboard_route(request, registry, session, key, false)
      expect([response.status, (await response.json()).code]).toEqual([409, 'gif_gone'])
    }
  } finally {
    registry.close()
  }
})

test('stopping a crew row reports every unanswered request it stops', async () => {
  const { createHmac } = await import('node:crypto')
  const { time_real } = await import('../shared/time')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const machine_key = '1'.repeat(64)
  const owner = 'probe-owner'
  const env = registry_environment_simulated(time_real)
  const registry = BoardRegistry.open(env)
  const request = (action: string, token: string, value?: object) => {
    const body = value === undefined ? undefined : JSON.stringify(value)
    return new Request(`http://127.0.0.1/api/whiteboard/${action}`, {
      method: body === undefined ? 'GET' : 'POST',
      body,
      headers: {
        authorization: `Bearer ${token}`,
        'x-board-owner': owner,
        ...(body === undefined
          ? {}
          : { 'content-type': 'application/json', 'content-length': `${Buffer.byteLength(body)}` }),
      },
    })
  }
  try {
    env.disk.write_atomic('whiteboard.key', Buffer.from(machine_key))
    const binding = await (await whiteboard_route(
      request('link', machine_key, { owner, protocol: whiteboard_protocol }),
      registry, 'default', machine_key, true,
    )).json()
    const session = String(binding.session)
    const host = String(binding.token)
    const pad = createHmac('sha256', machine_key)
      .update(`event:${session}:${owner}`).digest('hex')
    const run = (req: Request, local = true) =>
      whiteboard_route(req, registry, session, machine_key, local)
    const visit = (action: string, value?: object) =>
      run(request(`${action}?session=${session}`, pad, value), false)
    const polled = await (await run(
      request(`poll?protocol=${whiteboard_protocol}`, host),
    )).json()
    const sketch_hash = String(polled.sketch_hash)
    const ask = (n: number) => visit('event', {
      kind: 'sketch_notify',
      sketch_hash,
      text: `Look at ${n}`,
      request_id: `00000000-0000-7aaa-8000-00000000000${n}`,
    })
    const first = await ask(1)
    const second = await ask(2)
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    const id_one = String(((await first.json()) as { id: string }).id)
    const id_two = String(((await second.json()) as { id: string }).id)
    const replies: { id: string; how: string }[] = []
    registry.replied = (_board, event, how) => void replies.push({ id: event.id, how })
    const stopped = await visit('event/stop', { id: id_one, along: [id_two] })
    expect(stopped.status).toBe(200)
    const lookup = registry.board(session)
    if (lookup.kind !== 'board') throw Error('no board')
    const all = lookup.board.events.chat().events
    const states = [id_one, id_two].map((id) => all.find((one) => one.id === id)?.state ?? '')
    expect(states).toEqual(['failed', 'failed'])
    expect(replies.map((one) => one.id).sort()).toEqual([id_one, id_two].sort())
    expect(replies.every((one) => one.how === 'stopped')).toBe(true)
  } finally {
    registry.close()
  }
})

test('a poll is refused while a listener has not accepted its frame', async () => {
  const { RequestListener } = await import('./request_listener')
  const { stream_path } = await import('../shared/request_stream')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  try {
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw Error(linked.kind)
    const session = linked.session.id
    const token = registry.credential(key, session, 'owner')
    const target =
      `http://127.0.0.1:7358${stream_path}?protocol=${whiteboard_protocol}&session=${session}`
    const admitted = RequestListener.admit(
      new Request(target, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}`, 'x-board-owner': 'owner' },
      }),
      registry,
      key,
      true,
    )
    if (admitted === null) throw Error('listener not admitted')
    let frames = 0
    const peer = {
      send: () => {
        frames += 1
        return 1
      },
      close: () => {},
    }
    admitted.open(peer)
    const lookup = registry.board(session)
    if (lookup.kind !== 'board') throw Error(lookup.kind)
    const queued = lookup.board.events.queue(
      'sketch_notify',
      lookup.board.document_state().hash,
      registry.now_ms(),
      request_id,
      { request_id: '00000000-0001-7000-8000-000000000001', text: 'Are you there?' },
    )
    if (typeof queued === 'string') throw Error(queued)
    registry.requests_ready(session)
    expect(frames).toBe(1)
    const poll = () =>
      whiteboard_route(
        new Request(`http://mac.local/api/whiteboard/poll?protocol=${whiteboard_protocol}`, {
          method: 'GET',
          headers: { authorization: `Bearer ${token}`, 'x-board-owner': 'owner' },
        }),
        registry,
        session,
        key,
        true,
      )
    const busy = await poll()
    expect({ status: busy.status, body: await busy.json() }).toMatchObject({
      status: 409,
      body: { code: 'listener_busy' },
    })
    admitted.next(peer, 'next')
    const replayed = await poll()
    expect(replayed.status).toBe(200)
    expect(await replayed.json()).toMatchObject({ events: [{ id: queued.id }] })
  } finally {
    registry.close()
  }
})
