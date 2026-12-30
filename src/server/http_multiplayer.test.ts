import { afterEach, beforeEach, expect, test } from 'bun:test'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { multiplayer_route, type MultiplayerContext } from './http_multiplayer'
import { pairing_create } from './pairing'

const machine_key = '07'.repeat(32)
let registry: BoardRegistry
beforeEach(() => {
  registry = BoardRegistry.open(registry_environment_simulated(time_real))
})
afterEach(() => {
  registry.destroy()
})
async function decide(id: string, body: unknown): Promise<Response> {
  const url = new URL(`http://board.test/api/multiplayer/draft/decide?session=${id}`)
  const text = JSON.stringify(body)
  const request = new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': String(text.length) },
    body: text,
  })
  const ctx: MultiplayerContext = {
    registry,
    home: null,
    owner: true,
    guest: null,
    secure: false,
    pairing: pairing_create('127.0.0.1', 5173),
  }
  return multiplayer_route(request, url, ctx)
}
test('an approved guest draft never falls through to another agent', async () => {
  const created = registry.create('Review board')
  if (created.kind !== 'created') throw new Error('board create failed')
  const id = created.session.id
  const birch = registry.change_members(machine_key, id, 'Birch')
  const cedar = registry.change_members(machine_key, id, 'Cedar')
  if (typeof birch === 'string' || birch.member === null) throw new Error('member add failed')
  if (typeof cedar === 'string' || cedar.member === null) throw new Error('member add failed')
  const lookup = registry.board(id)
  if (lookup.kind !== 'board') throw new Error('board open failed')
  const draft = lookup.board.multiplayer.draft_create({
    guest_id: 'guest-sam',
    guest_name: 'Sam',
    agent: 'Birch',
    text: 'Please review this',
    shapes: [],
    now_ms: 1,
  })
  if (typeof draft === 'string') throw new Error('draft create failed')
  const proof = registry.membership_revision(machine_key, id)
  expect(registry.change_members(machine_key, id, null, birch.member.id, proof)).toEqual({
    member: null,
  })
  const body = { draft_id: draft.id, bundle_hash: draft.bundle_hash, action: 'accept' }
  const refused = await decide(id, body)
  expect(refused.status).toBe(409)
  expect(lookup.board.events.chat().events).toHaveLength(0)
  expect(lookup.board.multiplayer.list_drafts()[0]?.state).toBe('pending')
  const again = registry.change_members(machine_key, id, 'Birch')
  if (typeof again === 'string') throw new Error('member add failed')
  const accepted = await decide(id, body)
  expect(accepted.status).toBe(200)
  expect(lookup.board.events.chat().events.map((event) => event.text)).toEqual([
    '@Birch Please review this',
  ])
})

test('an owner sending to the only agent keeps the draft with that agent', async () => {
  const created = registry.create('Review board')
  if (created.kind !== 'created') throw new Error('board create failed')
  const id = created.session.id
  const birch = registry.change_members(machine_key, id, 'Birch')
  if (typeof birch === 'string' || birch.member === null) throw new Error('member add failed')
  const lookup = registry.board(id)
  if (lookup.kind !== 'board') throw new Error('board open failed')
  const draft = lookup.board.multiplayer.draft_create({
    guest_id: 'guest-sam',
    guest_name: 'Sam',
    agent: null,
    text: 'Please review this',
    shapes: [],
    now_ms: 1,
  })
  if (typeof draft === 'string') throw new Error('draft create failed')
  const accepted = await decide(id, {
    draft_id: draft.id,
    bundle_hash: draft.bundle_hash,
    action: 'accept',
  })
  expect(accepted.status).toBe(200)
  const cedar = registry.change_members(machine_key, id, 'Cedar')
  if (typeof cedar === 'string' || cedar.member === null) throw new Error('member add failed')
  expect(lookup.board.events.poll(cedar.member)).toEqual([])
  const received = lookup.board.events.poll(birch.member)
  expect(received.map((event) => event.text)).toEqual(['Please review this'])
})

test('an approved draft stays deliverable on a board with one linked agent', async () => {
  const linked = registry.link('owner')
  if (linked.kind !== 'created') throw new Error('board link failed')
  const id = linked.session.id
  const lookup = registry.board(id)
  if (lookup.kind !== 'board') throw new Error('board open failed')
  const draft = lookup.board.multiplayer.draft_create({
    guest_id: 'guest-sam',
    guest_name: 'Sam',
    agent: null,
    text: 'Please review this',
    shapes: [],
    now_ms: 1,
  })
  if (typeof draft === 'string') throw new Error('draft create failed')
  const accepted = await decide(id, {
    draft_id: draft.id,
    bundle_hash: draft.bundle_hash,
    action: 'accept',
  })
  expect(accepted.status).toBe(200)
  expect(lookup.board.events.poll().map((event) => event.text)).toEqual(['Please review this'])
})

async function post_chat(id: string, body: string): Promise<Response | undefined> {
  const url = new URL(`http://board.test/api/multiplayer/chat?session=${id}`)
  const request = new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': String(body.length) },
    body,
  })
  const ctx: MultiplayerContext = {
    registry,
    home: null,
    owner: true,
    guest: null,
    secure: false,
    pairing: pairing_create('127.0.0.1', 5173),
  }
  try {
    return await multiplayer_route(request, url, ctx)
  } catch {
    return undefined
  }
}

test('a non-string chat text is refused with 400 invalid_text', async () => {
  const created = registry.create('Review board')
  if (created.kind !== 'created') throw new Error('board create failed')
  const id = created.session.id
  const refused = await post_chat(id, '{"text":{"toString":null}}')
  expect(refused?.status).toBe(400)
  const body = refused === undefined ? {} : await refused.json()
  expect((body as { code?: string }).code).toBe('invalid_text')
  const posted = await post_chat(id, '{"text":"hello"}')
  expect(posted?.status).toBe(200)
  const empty = await post_chat(id, '{"text":""}')
  expect(empty?.status).toBe(400)
})

async function post_agent_chat(id: string): Promise<Response | undefined> {
  const url = new URL(`http://board.test/api/multiplayer/chat?session=${id}`)
  const body = '{"text":"agent words"}'
  const request = new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': String(body.length) },
    body,
  })
  const ctx: MultiplayerContext = {
    registry,
    home: null,
    owner: false,
    guest: null,
    secure: false,
    pairing: pairing_create('127.0.0.1', 5173),
  }
  try {
    return await multiplayer_route(request, url, ctx)
  } catch {
    return undefined
  }
}

test('an agent cannot post to people chat', async () => {
  const created = registry.create('Review board')
  if (created.kind !== 'created') throw new Error('board create failed')
  const id = created.session.id
  const refused = await post_agent_chat(id)
  expect(refused?.status).toBe(403)
  const lookup = registry.board(id)
  if (lookup.kind !== 'board') throw new Error('board open failed')
  expect(lookup.board.multiplayer.list_messages()).toEqual([])
})

test('non-string chat texts are refused without posting', async () => {
  const created = registry.create('Review board')
  if (created.kind !== 'created') throw new Error('board create failed')
  const id = created.session.id
  for (const body of ['{"text":42}', '{"text":true}', '{"text":{"a":1}}']) {
    const refused = await post_chat(id, body)
    expect(refused?.status).toBe(400)
    const parsed = refused === undefined ? {} : await refused.json()
    expect((parsed as { code?: string }).code).toBe('invalid_text')
  }
  const lookup = registry.board(id)
  if (lookup.kind !== 'board') throw new Error('board open failed')
  expect(lookup.board.multiplayer.list_messages()).toEqual([])
  const posted = await post_chat(id, '{"text":"hello"}')
  expect(posted?.status).toBe(200)
  expect(lookup.board.multiplayer.list_messages().map((m) => m.text)).toEqual(['hello'])
})

test('a slow people-chat post does not overwrite a reopened board', async () => {
  const { VirtualTime } = await import('../simulation/virtual_time')
  const { board_idle_close_ms } = await import('./board_registry')
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const local = BoardRegistry.open(env)
  let id = ''
  try {
    const created = local.create('Chat board')
    if (created.kind !== 'created') throw new Error('board create failed')
    id = created.session.id
    const before = local.board(id)
    if (before.kind !== 'board') throw new Error('board open failed')
    const url = new URL(`http://board.test/api/multiplayer/chat?session=${id}`)
    const body = '{"text":"first"}'
    const request = new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(body.length) },
      body,
    })
    const ctx: MultiplayerContext = {
      registry: local,
      home: null,
      owner: true,
      guest: null,
      secure: false,
      pairing: pairing_create('127.0.0.1', 5173),
    }
    const pending = multiplayer_route(request, url, ctx)
    time.advance(board_idle_close_ms)
    expect(local.boards_close_idle()).toEqual([])
    const reopened = local.board(id)
    if (reopened.kind !== 'board') throw new Error('board reopen failed')
    expect(reopened.board).not.toBe(before.board)
    expect(reopened.board.multiplayer.post_message('owner', null, 'Owner', 'second')).not.toBeNull()
    await pending
  } finally {
    local.destroy()
  }
  const again = BoardRegistry.open(env)
  try {
    const after = again.board(id)
    if (after.kind !== 'board') throw new Error('board reread failed')
    expect(after.board.multiplayer.list_messages().map((one) => one.text)).toContain('second')
  } finally {
    again.destroy()
  }
})

test('an empty draft id in a decision is refused as invalid input', async () => {
  const created = registry.create('Review board')
  if (created.kind !== 'created') throw new Error('board create failed')
  const id = created.session.id
  const empty = await decide(id, { draft_id: '', bundle_hash: 'a'.repeat(16), action: 'accept' })
  expect(empty.status).toBe(400)
  expect(((await empty.json()) as { code?: string }).code).toBe('invalid_decision')
  const no_hash = await decide(id, { draft_id: 'draft-1', bundle_hash: '', action: 'dismiss' })
  expect(no_hash.status).toBe(400)
  expect(((await no_hash.json()) as { code?: string }).code).toBe('invalid_decision')
})

test('turning multiplayer off mid accept records no approval', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { feature_switch } = await import('../cli/features_kept')
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { Devices } = await import('./devices')
  const { agents_serve } = await import('./http_agents')
  const { server_start, static_files_load } = await import('./http')
  const { settings_serve } = await import('./http_settings')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-feature-'))
  const statics = path.join(directory, 'static')
  fs.mkdirSync(statics)
  fs.writeFileSync(path.join(statics, 'index.html'), '<!doctype html><html><title>B</title></html>')
  const home = path.join(directory, 'home')
  settings_serve(home)
  const local = BoardRegistry.open(registry_environment_simulated(time_real))
  const server = await server_start({
    registry: local,
    port: 0,
    hostname: '127.0.0.1',
    machine_key,
    static_files: static_files_load(statics),
    pairing: pairing_create('127.0.0.1', 5173),
    on_fatal: (error) => { throw error },
  })
  try {
    feature_switch(home, 'multiplayer', true)
    const created = local.create('Feature board')
    if (created.kind !== 'created') throw new Error('board create failed')
    const id = created.session.id
    const added = local.change_members(machine_key, id, 'Birch')
    if (typeof added === 'string') throw new Error('member add failed')
    const lookup = local.board(id)
    if (lookup.kind !== 'board') throw new Error('board open failed')
    const draft = lookup.board.multiplayer.draft_create({
      guest_id: '0123456789abcdef', guest_name: 'Sam', agent: null,
      text: 'Please review this', shapes: [], now_ms: 1,
    })
    if (typeof draft === 'string') throw new Error('draft create failed')
    const devices = Devices.open(new SimulatedDisk())
    agents_serve(devices)
    const token = devices.pair(devices.code())!
    const body = JSON.stringify({
      draft_id: draft.id, bundle_hash: draft.bundle_hash, action: 'accept',
    })
    const url = new URL(`http://192.168.1.20:50041/api/multiplayer/draft/decide?session=${id}`)
    const request = new Request(url, {
      method: 'POST',
      headers: {
        'x-board-device': token, origin: 'http://192.168.1.20:50041',
        'content-type': 'application/json', 'content-length': String(body.length),
      },
      body,
    })
    const responder = server as unknown as { fetch(req: Request): Promise<Response> }
    const pending = responder.fetch(request)
    feature_switch(home, 'multiplayer', false)
    const res = await pending
    expect(res.status).toBe(404)
    expect(((await res.json()) as { code?: string }).code).toBe('feature_off')
    expect(lookup.board.events.chat().events).toHaveLength(0)
    expect(lookup.board.multiplayer.list_drafts()[0]?.state).toBe('pending')
  } finally {
    server.stop(true)
    settings_serve(null)
    local.destroy()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('an approved draft for a removed case variant is refused', async () => {
  const { envelope_decode, envelope_encode } = await import('./storage')
  const env = registry_environment_simulated(time_real)
  const opened = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', Buffer.from(machine_key))
  const created = opened.create('Case board')
  if (created.kind !== 'created') throw new Error('board create failed')
  const id = created.session.id
  const added = opened.change_members(machine_key, id, 'Temp')
  if (typeof added === 'string' || added.member === null) throw new Error('member add failed')
  opened.close()
  const decoded = envelope_decode(env.disk.read('sessions.registry')!, 'registry')
  if (!decoded.ok) throw new Error(decoded.reason)
  const json = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
  json.rosters[id] = {
    version: 1,
    members: [
      { id: 'm-0000000000000001-1', label: 'AB' },
      { id: 'm-0000000000000002-1', label: 'aB' },
    ],
  }
  const payload = new TextEncoder().encode(JSON.stringify(json))
  env.disk.write_atomic('sessions.registry', envelope_encode({ ...decoded.envelope, payload }))
  const previous = registry
  registry = BoardRegistry.open(env)
  previous.destroy()
  const lookup = registry.board(id)
  if (lookup.kind !== 'board') throw new Error('board open failed')
  const draft = lookup.board.multiplayer.draft_create({
    guest_id: '0123456789abcdef',
    guest_name: 'Sam',
    agent: 'aB',
    text: 'Draw',
    shapes: [],
    now_ms: 10,
  })
  if (typeof draft === 'string') throw new Error('draft create failed')
  const proof = registry.membership_revision(machine_key, id)
  const removed = registry.change_members(machine_key, id, null, 'm-0000000000000002-1', proof)
  if (typeof removed === 'string') throw new Error('member remove failed')
  const refused = await decide(id, {
    draft_id: draft.id,
    bundle_hash: draft.bundle_hash,
    action: 'accept',
  })
  expect(refused.status).toBe(409)
  expect(lookup.board.events.chat().events).toHaveLength(0)
})

test('a sole agent ask stays with that agent when another joins', async () => {
  const created = registry.create('Review board')
  if (created.kind !== 'created') throw new Error('board create failed')
  const id = created.session.id
  const birch = registry.change_members(machine_key, id, 'Birch')
  if (typeof birch === 'string' || birch.member === null) throw new Error('member add failed')
  const lookup = registry.board(id)
  if (lookup.kind !== 'board') throw new Error('board open failed')
  const draft = lookup.board.multiplayer.draft_create({
    guest_id: 'guest-sam',
    guest_name: 'Sam',
    agent: null,
    text: 'Please review this',
    shapes: [],
    now_ms: 1,
  })
  if (typeof draft === 'string') throw new Error('draft create failed')
  const cedar = registry.change_members(machine_key, id, 'Cedar')
  if (typeof cedar === 'string' || cedar.member === null) throw new Error('member add failed')
  const accepted = await decide(id, {
    draft_id: draft.id,
    bundle_hash: draft.bundle_hash,
    action: 'accept',
  })
  expect(accepted.status).toBe(200)
  expect(lookup.board.events.poll(cedar.member)).toEqual([])
  expect(lookup.board.events.poll(birch.member).map((event) => event.text)).toEqual([
    'Please review this',
  ])
})

test('a refused draft decision names what the owner must correct', async () => {
  const created = registry.create('Review board')
  if (created.kind !== 'created') throw new Error('board create failed')
  const id = created.session.id
  const birch = registry.change_members(machine_key, id, 'Birch')
  if (typeof birch === 'string' || birch.member === null) throw new Error('member add failed')
  const lookup = registry.board(id)
  if (lookup.kind !== 'board') throw new Error('board open failed')
  const draft = lookup.board.multiplayer.draft_create({
    guest_id: 'guest-sam',
    guest_name: 'Sam',
    agent: 'Birch',
    text: 'Please review this',
    shapes: [],
    now_ms: 1,
  })
  if (typeof draft === 'string') throw new Error('draft create failed')

  const bad_text = await decide(id, {
    draft_id: draft.id,
    bundle_hash: draft.bundle_hash,
    action: 'accept',
    edited_text: 'bad\u0001text',
  })
  expect(bad_text.status).toBe(400)
  const bad_body = (await bad_text.json()) as { code?: string; message?: string }
  expect(bad_body.code).toBe('invalid_text')
  expect(bad_body.message).toMatch(/plain|text|words/i)

  const stale = await decide(id, {
    draft_id: draft.id,
    bundle_hash: 'other-hash',
    action: 'accept',
  })
  expect(stale.status).toBe(409)
  const stale_body = (await stale.json()) as { code?: string; message?: string }
  expect(stale_body.code).toBe('stale_hash')
  expect(stale_body.message).toMatch(/changed|review|again/i)

  const dismissed = await decide(id, {
    draft_id: draft.id,
    bundle_hash: draft.bundle_hash,
    action: 'dismiss',
  })
  expect(dismissed.status).toBe(200)
  const settled = await decide(id, {
    draft_id: draft.id,
    bundle_hash: draft.bundle_hash,
    action: 'dismiss',
  })
  expect(settled.status).toBe(409)
  const settled_body = (await settled.json()) as { code?: string; message?: string }
  expect(settled_body.code).toBe('settled')
  expect(settled_body.message).toMatch(/already|decided/i)
})

async function draft_post(
  local: BoardRegistry,
  id: string,
  body: unknown,
): Promise<{ status: number; code?: string; message?: string }> {
  const url = new URL(`http://board.test/api/multiplayer/draft?session=${id}`)
  const text = JSON.stringify(body)
  const request = new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': String(text.length) },
    body: text,
  })
  const ctx: MultiplayerContext = {
    registry: local,
    home: null,
    owner: false,
    guest: {
      id: 'ab'.repeat(8),
      board: id,
      name: 'Sam',
      admitted_ms: 1,
      expires_ms: Date.now() + 60_000,
      admitted_order: 1,
    },
    secure: false,
    pairing: pairing_create('127.0.0.1', 5173),
  }
  const response = await multiplayer_route(request, url, ctx)
  return {
    status: response.status,
    ...(await response.json()) as { code?: string; message?: string },
  }
}

test('a draft with malformed shape ids is refused without saving', async () => {
  const created = registry.create('Review board')
  if (created.kind !== 'created') throw new Error('board create failed')
  const id = created.session.id
  const lookup = registry.board(id)
  if (lookup.kind !== 'board') throw new Error('board open failed')
  const controls = [{ text: 'Check this' }, { text: 'Check this', shape_ids: [] }]
  for (const body of controls) {
    expect((await draft_post(registry, id, body)).status).toBe(200)
  }
  for (const body of [
    { text: 'Check this', shape_ids: [123] },
    { text: 'Check this', shape_ids: ['not-a-shape'] },
    { text: 'Check this', shape_ids: 'shape:guest1' },
    { text: 'Check this', shape_ids: null },
    { text: 'Check this', shape_ids: Array(65).fill(123) },
  ]) {
    const refused = await draft_post(registry, id, body)
    expect(refused.status).toBe(400)
    expect(refused.code).toBe(
      Array.isArray((body as { shape_ids?: unknown }).shape_ids) &&
        ((body as { shape_ids: unknown[] }).shape_ids.length > 64)
        ? 'too_many_shapes'
        : 'invalid_shape_ids',
    )
    expect(refused.message ?? '').toMatch(/shape|scribble|attach|id/i)
  }
  expect(lookup.board.multiplayer.list_drafts()).toHaveLength(2)
})

test('a guest draft naming a non-string agent is refused', async () => {
  const created = registry.create('Review board')
  if (created.kind !== 'created') throw new Error('board create failed')
  const id = created.session.id
  const lookup = registry.board(id)
  if (lookup.kind !== 'board') throw new Error('board open failed')
  for (const agent of [123, true, [], { label: 'Birch' }]) {
    const refused = await draft_post(registry, id, { text: 'Check this', agent })
    expect(refused.status).toBe(400)
    expect(refused.code).toBe('invalid_agent')
    expect(refused.message ?? '').toMatch(/agent/i)
  }
  expect(lookup.board.multiplayer.list_drafts()).toHaveLength(0)
  const controls = [
    { text: 'Check this' },
    { text: 'Check this', agent: null },
    { text: 'Check this', agent: '' },
    { text: 'Check this', agent: 'Birch' },
  ]
  for (const body of controls) {
    expect((await draft_post(registry, id, body)).status).toBe(200)
  }
})
