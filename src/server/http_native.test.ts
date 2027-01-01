import { expect, test } from 'bun:test'
import { whiteboard_protocol } from '../shared/whiteboard'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from './board_registry'
import { whiteboard_route } from './http_whiteboard'

const key = '3'.repeat(64)
const owner = 'http-native-owner'

function request(action: string, token: string, value?: unknown): Request {
  const body = value !== undefined ? JSON.stringify(value) : undefined
  return new Request(`http://127.0.0.1/api/whiteboard/${action}`, {
    method: body ? 'POST' : 'GET',
    body,
    headers: {
      authorization: `Bearer ${token}`,
      'x-board-owner': owner,
      ...(body && {
        'content-type': 'application/json',
        'content-length': `${Buffer.byteLength(body)}`,
      }),
    },
  })
}

async function linked(): Promise<{
  registry: BoardRegistry
  session: string
  token: string
}> {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', Buffer.from(key))
  const link = request('link', key, { owner, protocol: whiteboard_protocol })
  const binding = (await (await whiteboard_route(link, registry, 'default', key, true)).json()) as {
    session: string
    token: string
  }
  return { registry, session: binding.session, token: binding.token }
}

test('an edit with a non-string record id is refused as an invalid edit', async () => {
  const { registry, session, token } = await linked()
  const edit = {
    request_id: 'weird_id_0001',
    base_sequence: 1,
    adds: [{ id: { toString: null } }],
    updates: [{ record: { id: { toString: null }, type: 'geo' }, base_hash: '0'.repeat(64) }],
    deletes: [],
  }
  const asked = request(`native/edit?session=${session}`, token, edit)
  let threw = false
  let status = 0
  let body: { code?: string; errors?: string[] } = {}
  try {
    const answer = await whiteboard_route(asked, registry, session, key, true)
    status = answer.status
    body = (await answer.json()) as { code?: string; errors?: string[] }
  } catch {
    threw = true
  }
  registry.close()
  expect(threw).toBe(false)
  expect(status).toBe(400)
  expect(body.code).toBe('invalid_request')
  expect(
    (body.errors ?? []).some((error) =>
      error.includes('a record id must start with shape:, binding: or page:'),
    ),
  ).toBe(true)
})

const guest = { id: 'aaaaaaaaaaaaaaaa', name: 'Sam' }

function guest_box(id: string, page_id: string) {
  return {
    id, typeName: 'shape', type: 'geo', x: 10, y: 20, rotation: 0, index: 'a0',
    parentId: page_id, isLocked: false, opacity: 1, meta: {},
    props: {
      w: 120, h: 40, geo: 'rectangle', color: 'blue', labelColor: 'black', fill: 'none',
      dash: 'draw', size: 'm', font: 'draw', align: 'middle', verticalAlign: 'middle',
      growY: 0, flipX: false, flipY: false, url: '', scale: 1,
      richText: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Guest' }] }],
      },
    },
  }
}

test('an agent edit keeps the stamp the room gave a guest shape', async () => {
  const { createTLSchema } = await import('@tldraw/tlschema')
  const { shape_guest_stamp } = await import('../shared/multiplayer')
  const { record_hash } = await import('./native_room_view')
  const { registry, session, token } = await linked()
  try {
    const lookup = registry.board(session)
    if (lookup.kind !== 'board') throw new Error('board')
    const board = lookup.board
    const answer = await whiteboard_route(
      request(`native/scene?session=${session}`, token), registry, session, key, true,
    )
    const scene = (await answer.json()) as {
      base_sequence: number
      records: { id: string; typeName: string }[]
    }
    const page = scene.records.find((record) => record.typeName === 'page')!
    const socket = { readyState: 1, send() {}, close() { this.readyState = 3 } }
    expect(board.session_open('guest-stamp', 'draw', socket as never, guest)).toBe(true)
    board.session_message('guest-stamp', socket as never, JSON.stringify({
      type: 'connect', connectRequestId: 'guest-stamp', lastServerClock: 0, protocolVersion: 8,
      schema: createTLSchema().serialize(),
    }))
    const drawn = guest_box('shape:guest_box', page.id)
    board.session_message('guest-stamp', socket as never, JSON.stringify({
      type: 'push', clientClock: 1, diff: { [drawn.id]: ['put', drawn] },
    }))
    const live = () => board.shapes().find((shape) => shape.id === drawn.id)
    const before = live()!
    expect(shape_guest_stamp(before)).toEqual(guest)
    const hash = record_hash(before as unknown as Parameters<typeof record_hash>[0])
    const edit = (body: object) => whiteboard_route(
      request(`native/edit?session=${session}`, token, body), registry, session, key, true,
    )
    const ask = (request_id: string, fields: object) => edit({
      request_id, base_sequence: scene.base_sequence, adds: [], updates: [], deletes: [], ...fields,
    })
    const strip = await ask('strip_guest_0001', {
      updates: [{ record: { id: drawn.id, type: 'geo', meta: {} }, base_hash: hash }],
    })
    expect(strip.status).toBe(409)
    expect(shape_guest_stamp(live())).toEqual(guest)
    const drop = await ask('drop_guest_0001', { deletes: [{ id: drawn.id, base_hash: hash }] })
    expect(drop.status).toBe(409)
    const placed = await ask('place_guest_0001', {
      adds: [{ ...guest_box('shape:new-kept', page.id), index: 'a1',
        meta: { guest: { id: 'f'.repeat(16), name: 'Fake' } } }],
    })
    expect(placed.status).toBe(409)
    const moved = await ask('move_guest_0001', {
      updates: [{ record: { id: drawn.id, type: 'geo', x: 99 }, base_hash: hash }],
    })
    expect(moved.status).toBe(200)
    const after = live()!
    expect(shape_guest_stamp(after)).toEqual(guest)
    expect((after as unknown as { x?: unknown }).x).toBe(99)
  } finally {
    registry.close()
  }
})

test('an agent edit cannot forge a guest stamp on an added shape', async () => {
  const { createTLSchema } = await import('@tldraw/tlschema')
  const { shape_guest_stamp } = await import('../shared/multiplayer')
  const { registry, session, token } = await linked()
  try {
    const run = (action: string, body?: unknown) => whiteboard_route(
      request(`${action}?session=${session}`, token, body), registry, session, key, true,
    )
    const scene = async () => {
      const answer = await run('native/scene')
      expect(answer.status).toBe(200)
      return (await answer.json()) as {
        base_sequence: number
        records: { id: string; typeName: string }[]
      }
    }
    const first = await scene()
    const page = first.records.find((record) => record.typeName === 'page')!
    const place = (request_id: string, meta: object) => run('native/edit', {
      request_id,
      base_sequence: first.base_sequence,
      adds: [{ ...guest_box('shape:new-forged', page.id), meta }],
      updates: [],
      deletes: [],
    })
    const forged = await place('forge_guest_0001', { guest })
    expect(forged.status).toBe(409)
    expect(await forged.text()).toContain('guest_stamp')
    const added = await place('forge_guest_0002', {})
    expect(added.status).toBe(200)
    const minted = (await added.json()) as { minted: { id: string }[] }
    const shape_id = minted.minted[0]!.id
    const second = await scene()
    expect(second.records.some((record) => record.id === shape_id)).toBe(true)
    const lookup = registry.board(session)
    if (lookup.kind !== 'board') throw new Error('board')
    const board = lookup.board
    const ink = board.shapes().find((shape) => shape.id === shape_id)
    expect(ink).toBeDefined()
    expect(shape_guest_stamp(ink)).toBeNull()
    const socket = { readyState: 1, send() {}, close() { this.readyState = 3 } }
    expect(board.session_open('guest-forge', 'draw', socket as never, guest)).toBe(true)
    board.session_message('guest-forge', socket as never, JSON.stringify({
      type: 'connect', connectRequestId: 'guest-forge', lastServerClock: 0, protocolVersion: 8,
      schema: createTLSchema().serialize(),
    }))
    board.session_message('guest-forge', socket as never, JSON.stringify({
      type: 'push', clientClock: 1, diff: { [shape_id]: ['put', { ...ink, x: 99 }] },
    }))
    const after = board.shapes().find((shape) => shape.id === shape_id)!
    expect((after as unknown as { x?: unknown }).x).toBe(10)
  } finally {
    registry.close()
  }
})

test('a malformed native edit or revert refusal names the unmet requirement', async () => {
  const { registry, session, token } = await linked()
  try {
    const run = async (action: string, body?: unknown) => {
      const answer = await whiteboard_route(
        request(`${action}?session=${session}`, token, body), registry, session, key, true,
      )
      return { status: answer.status, body: (await answer.json()) as Record<string, any> }
    }
    for (const malformed of [null, [], 'x', 1, true]) {
      const refused = await run('native/edit', malformed)
      expect(refused.status).toBe(400)
      expect(refused.body.code).toBe('invalid_request')
      expect(Array.isArray(refused.body.errors)).toBe(true)
      expect(refused.body.errors.length).toBeGreaterThan(0)
    }
    const valid = await run('native/edit', {
      request_id: 'shape_error_0001',
      base_sequence: 1,
      adds: [],
      updates: [],
      deletes: [],
      bogus: true,
    })
    expect(valid.status).toBe(400)
    expect((valid.body.errors ?? []).join(' ')).toContain('bogus')
    for (const malformed of [null, [], 'x', 1, true]) {
      const refused = await run('native/revert', malformed)
      expect(refused.status).toBe(400)
      expect(refused.body.message).toContain('JSON object')
    }
    const unknown = await run('native/revert', { sequence: 1, bogus: true })
    expect(unknown.status).toBe(400)
    expect(unknown.body.message).toContain('bogus')
    const bad_sequence = await run('native/revert', { sequence: 0 })
    expect(bad_sequence.status).toBe(400)
    expect(bad_sequence.body.message).toContain('revision')
  } finally {
    registry.close()
  }
})

test('a revert after the host assignment changes names the changed host', async () => {
  const { registry, session, token } = await linked()
  try {
    expect(registry.change_members(key, session, 'Second')).toMatchObject({
      member: { label: 'Second' },
    })
    const proof = registry.membership_revision(key, session)
    const reply = '{"sequence":1}'
    let push: ((bytes: Uint8Array) => void) | null = null
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (bytes) => {
          controller.enqueue(bytes)
          controller.close()
        }
      },
    })
    const waiting = whiteboard_route(
      new Request(`http://127.0.0.1/api/whiteboard/native/revert?session=${session}`, {
        method: 'POST',
        body: stream,
        headers: {
          authorization: `Bearer ${token}`,
          'x-board-owner': owner,
          'content-type': 'application/json',
          'content-length': `${Buffer.byteLength(reply)}`,
        },
      }),
      registry,
      session,
      key,
      true,
    )
    expect(registry.change_members(key, session, null, 'initial', proof)).toEqual({ member: null })
    expect(registry.members(session).map((member) => member.label)).toEqual(['Second'])
    push!(new TextEncoder().encode(reply))
    const answer = await waiting
    const body = (await answer.json()) as { code?: string; message?: string }
    expect(answer.status).toBe(403)
    expect(body.code).toBe('not_authorized')
    expect(body.message).toBe('The host assignment changed.')
  } finally {
    registry.close()
  }
})

test('an agent stamp on the board page leaves the page visible to agents', async () => {
  const { registry, session, token } = await linked()
  try {
    const run = async (action: string, body?: unknown) => {
      const answer = await whiteboard_route(
        request(`${action}?session=${session}`, token, body), registry, session, key, true,
      )
      return { status: answer.status, body: (await answer.json()) as Record<string, any> }
    }
    const first = await run('native/scene')
    const page = (first.body.records as { id: string; typeName: string }[]).find(
      (record) => record.typeName === 'page',
    )!
    const stamped = await run('native/edit', {
      request_id: 'page_stamp_0001',
      base_sequence: first.body.base_sequence,
      adds: [],
      updates: [
        {
          record: { id: page.id, meta: { guest: { id: 'aaaaaaaaaaaaaaaa', name: 'Sam' } } },
          base_hash: first.body.hashes[page.id],
        },
      ],
      deletes: [],
    })
    expect(stamped.status).toBe(200)
    const after = await run('native/scene')
    const ids = (after.body.records as { id: string }[]).map((record) => record.id)
    expect(ids).toContain(page.id)
    expect(after.body.hashes[page.id]).toBeDefined()
  } finally {
    registry.close()
  }
})

test('a device can undo the last agent revision after the agent ended', async () => {
  const { registry, session, token } = await linked()
  try {
    const edit = await whiteboard_route(
      request(`native/edit?session=${session}`, token, {
        request_id: 'undo_find_0001',
        base_sequence: 1,
        adds: [{ id: 'shape:new-a', type: 'geo' }],
        updates: [],
        deletes: [],
      }),
      registry,
      session,
      key,
      true,
    )
    expect(edit.status).toBe(200)
    const members = registry.members(session)
    expect(members).toHaveLength(1)
    const revision = registry.membership_revision(key, session)
    expect(registry.change_members(key, session, null, members[0]!.id, revision)).toEqual({
      member: null,
    })
    expect(registry.members(session)).toEqual([])
    const before = registry.board(session)
    if (before.kind !== 'board') throw new Error('board missing')
    const shapes_before = before.board.shapes().length
    const undo = await whiteboard_route(
      request(`native/revert?session=${session}`, token, { sequence: 1 }),
      registry,
      session,
      key,
      true,
    )
    expect(undo.status).toBe(200)
    const after = registry.board(session)
    if (after.kind !== 'board') throw new Error('board missing')
    expect(after.board.shapes().length).toBe(shapes_before - 1)
  } finally {
    registry.close()
  }
})

test('whiteboard-scene reports the page names the board holds', async () => {
  const { createTLSchema } = await import('@tldraw/tlschema')
  const { registry, session, token } = await linked()
  try {
    const lookup = registry.board(session)
    if (lookup.kind !== 'board') throw new Error('board')
    const board = lookup.board
    const opening = board.native.scene_read().records.find(
      (record) => record.typeName === 'page',
    )!
    const socket = { readyState: 1, send() {}, close() { this.readyState = 3 } }
    expect(board.session_open('rename-device', 'draw', socket as never)).toBe(true)
    board.session_message('rename-device', socket as never, JSON.stringify({
      type: 'connect',
      connectRequestId: 'rename-device',
      lastServerClock: 0,
      protocolVersion: 8,
      schema: createTLSchema().serialize(),
    }))
    let clock = 0
    for (const name of ['Plain page', '\ud896Plan', 'Plan\x07']) {
      clock += 1
      board.session_message('rename-device', socket as never, JSON.stringify({
        type: 'push',
        clientClock: clock,
        diff: { [opening.id]: ['put', { ...opening, name }] },
      }))
      const held = board.native.scene_read().records.find(
        (record) => record.id === opening.id,
      )!
      const heldName = held.name as string
      expect(heldName).toBe(name)
      const answer = await whiteboard_route(
        request(`native/scene?session=${session}`, token), registry, session, key, true,
      )
      expect(answer.status).toBe(200)
      const scene = (await answer.json()) as {
        records: { id: string; name?: string }[]
      }
      const told = scene.records.find((record) => record.id === opening.id)!
      expect(told.name).toBe(heldName)
    }
  } finally {
    registry.close()
  }
})
