import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { board_default_id } from '../shared/board_session'
import { png_blank } from '../shared/png'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { test_pen_draw } from '../simulation/test_pen'
import { BoardRegistry } from './board_registry'
import { server_start, static_files_load } from './http'
import { pairing_create } from './pairing'

const png = png_blank().slice()
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-sessions-static-'))
let registry: BoardRegistry
let server: Awaited<ReturnType<typeof server_start>>
let origin: string

beforeAll(() => {
  fs.writeFileSync(
    path.join(directory, 'index.html'),
    '<!doctype html><html><title>Board</title></html>',
  )
})

afterAll(() => {
  fs.rmSync(directory, { recursive: true })
})

beforeEach(async () => {
  registry = BoardRegistry.open(registry_environment_simulated(time_real))
  server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    static_files: static_files_load(directory),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  origin = `http://127.0.0.1:${server.port}`
})

afterEach(() => {
  server.stop(true)
  registry.destroy()
})

const post = (pathname: string, body: unknown) =>
  fetch(`${origin}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
const json = async (response: Response) => (await response.json()) as Record<string, unknown>
const get = async (pathname: string) => json(await fetch(`${origin}${pathname}`))

async function board_new(name: string | null = null): Promise<string> {
  const created = await json(await post('/api/sessions', { name }))
  return String((created.session as { id: string }).id)
}

test('boards are listed, made and renamed; names are plain text and bounded', async () => {
  expect((await get('/api/sessions')).sessions).toEqual([
    { id: board_default_id, name: null, named_by: null, created_at_ms: 0 },
  ])
  const id = await board_new()
  expect(id).toMatch(/^[0-9a-f]{16}$/)
  const named = await json(await post('/api/sessions', { name: '  Payments   map ' }))
  expect(named.session).toMatchObject({ name: 'Payments map', named_by: 'person' })

  const renamed = await post('/api/sessions/rename', { session: id, name: '<b>Ops</b>' })
  expect(await json(renamed)).toMatchObject({ session: { id, name: '<b>Ops</b>' } })

  for (const name of [
    '',
    '   ',
    'two\nlines',
    'Ledger\u061capproved',
    'Ledger\u200eapproved',
    'Ledger\u200fapproved',
    'Ledger\u202eapproved',
    'Ledger\u2066approved',
    'Ledger\u{e0001}approved',
    'x'.repeat(81),
    7,
  ]) {
    const refused = await post('/api/sessions/rename', { session: id, name })
    expect(refused.status, String(name)).toBe(400)
    expect(await json(refused)).toMatchObject({ code: 'invalid_name' })
    const created_bad = await post('/api/sessions', { name })
    expect(created_bad.status, String(name)).toBe(400)
    expect(await json(created_bad)).toMatchObject({ code: 'invalid_name' })
  }
  const emoji = await post('/api/sessions/rename', {
    session: id,
    name: 'Board \u{1f469}\u200d\u{1f4bb}',
  })
  expect(emoji.status).toBe(200)
  expect(await post('/api/sessions/rename', { session: id, name: '<b>Ops</b>' })).toMatchObject({
    status: 200,
  })

  const unknown = await post('/api/sessions/rename', { session: 'ffffffffffffffff', name: 'X' })
  expect(unknown.status).toBe(404)
  expect((await post('/api/sessions/rename', { session: '../x', name: 'X' })).status).toBe(400)
  expect((await post('/api/sessions', ' '.repeat(2048))).status).toBe(413)
  const listed = (await get('/api/sessions')).sessions as Array<{ id: string }>
  expect(listed.map((session) => session.id)).toEqual([
    board_default_id,
    id,
    String((named.session as { id: string }).id),
  ])
})

test('delete is scoped, origin checked, and refuses stale names and reconnects', async () => {
  const endpoint = '/api/sessions/delete'
  const id = await board_new('Selected')
  const peer = await board_new('Peer')
  const body = { session: id, name: 'Selected' }

  for (const site of ['null', 'http://elsewhere.test']) {
    const denied = await fetch(origin + endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: site },
      body: JSON.stringify(body),
    })
    expect(denied.status).toBe(403)
  }

  expect((await fetch(origin + endpoint)).status).toBe(405)
  expect((await post(endpoint, { session: '../' })).status).toBe(400)
  expect((await post(endpoint, { ...body, name: 'Old label' })).status).toBe(409)
  expect(await get(`/api/status?session=${id}`)).toMatchObject({ session_name: 'Selected' })

  expect(await json(await post(endpoint, body))).toEqual({ deleted: id })
  expect((await post(endpoint, body)).status).toBe(404)
  expect((await post('/api/sessions/rename', { session: id, name: 'Late' })).status).toBe(404)
  expect((await fetch(`${origin}/sync?session=${id}&sessionId=old&role=draw`)).status).toBe(404)
  expect((await fetch(`${origin}/api/status?session=${id}`)).status).toBe(404)
  expect(await get(`/api/status?session=${peer}`)).toMatchObject({ session_name: 'Peer' })
  expect(await get('/api/status')).toMatchObject({ session: 'default' })
})

test('home reads follow registry order; stale syncs and writes never follow home', async () => {
  const endpoint = '/api/sessions/delete'
  const one = await board_new('Oldest')
  const two = await board_new('Newest')
  expect(await json(await post(endpoint, { session: 'default' }))).toEqual({ deleted: 'default' })
  expect(await get('/api/status')).toMatchObject({ session: one, session_name: 'Oldest' })
  expect(await get('/api/status?session=default')).toMatchObject({ code: 'unknown_session' })

  for (const query of ['', '&session=default']) {
    const sync = await fetch(`${origin}/sync?role=draw&sessionId=stale${query}`)
    expect(sync.status).toBe(404)
    const upload = await fetch(
      `${origin}/api/drawing.png?document_hash=${'1'.repeat(16)}${query}`,
      {
        method: 'PUT',
        body: png,
      },
    )
    expect(await json(upload)).toMatchObject({ code: 'unknown_session' })
  }

  expect(await get(`/api/status?session=${one}`)).toMatchObject({ agent_revision: 0 })
  expect((await post(endpoint, { session: one })).status).toBe(200)
  expect(await get('/api/status')).toMatchObject({ session: two })
  expect((await post(endpoint, { session: two })).status).toBe(200)
  expect(await get('/api/status')).toMatchObject({ code: 'no_boards' })
  expect(await get('/api/sessions')).toMatchObject({ sessions: [], open_count: 0 })
  expect(await get('/api/status?server=1')).toMatchObject({ session: null, pid: process.pid })
  const next = await board_new('Next')
  expect(await get('/api/status')).toMatchObject({ session: next })
})

test('every board has its own address, and old addresses are the default board', async () => {
  const id = await board_new()

  for (const page of ['/', '/draw', `/s/${id}`, `/s/${id}/draw`, '/s/default']) {
    const response = await fetch(`${origin}${page}`)
    expect(response.status, page).toBe(200)
    expect(await response.text()).toContain('<title>Board</title>')
  }

  for (const page of ['/s/NOT-AN-ID', '/s/0123', `/s/${id}/stage`, `/s/${id}/draw/x`]) {
    expect((await fetch(`${origin}${page}`)).status, page).toBe(404)
  }

  expect((await get('/api/pairing')).url).toBe('http://test.local:5173/')
  expect((await get(`/api/pairing?session=${id}`)).url).toBe(`http://test.local:5173/s/${id}`)
  expect((await fetch(`${origin}/api/pairing?session=ffffffffffffffff`)).status).toBe(404)
  expect((await fetch(`${origin}/api/status?session=nope`)).status).toBe(400)
  expect(
    (await fetch(`${origin}/sync?role=draw&sessionId=a&session=ffffffffffffffff`)).status,
  ).toBe(404)
})

test('ink, images and canvases stay on their own board', async () => {
  const id = await board_new()
  const port = server.port as number
  const status = (session: string) => get(`/api/status?session=${session}`)
  await test_pen_draw(port, 'shape:one', async () => (await status(id)).shapes_count === 1, id)
  expect(await status(board_default_id)).toMatchObject({ shapes_count: 0, session: 'default' })
  expect(await status(id)).toMatchObject({
    session: id,
    session_name: null,
    stage_url: `http://localhost:${port}/s/${id}`,
  })

  const hash = String((await status(id)).document_hash)
  const put = await fetch(`${origin}/api/drawing.png?document_hash=${hash}&session=${id}`, {
    method: 'PUT',
    body: png as Uint8Array<ArrayBuffer>,
  })
  expect(put.status).toBe(204)
  expect((await fetch(`${origin}/api/drawing.png?session=${id}`)).status).toBe(200)
  expect((await fetch(`${origin}/api/drawing.png`)).status).toBe(404)

  expect(await status(id)).toMatchObject({ session_name: null, agent_revision: 0 })
})

test('deleting a board ends its guest room and frees only its places', async () => {
  const { guests_total_max } = await import('./guests')
  const { guests_reset } = await import('./http_guest_gate')
  const guests = guests_reset()
  try {
    const shared = await board_new('Shared')
    const other = await board_new('Other')
    const admit = (board: string, name: string) => {
      const invite = guests.invite_create(board)
      const knock = guests.knock(invite.code, name, [], null)
      if (typeof knock === 'string') throw new Error(knock)
      const guest = guests.admit(board, knock.id)
      if (typeof guest === 'string') throw new Error(guest)
      return guest
    }

    for (let i = 0; i < guests_total_max - 1; i += 1) admit(shared, `Guest ${i}`)
    const kept = admit(other, 'Other Guest')
    const pending = guests.invite_create(shared)
    const waiting = guests.knock(pending.code, 'Waiting', [], null)
    if (typeof waiting === 'string') throw new Error(waiting)
    guests.invite_create(shared)

    expect((await post('/api/sessions/delete', { session: shared })).status).toBe(200)

    const invite = guests.invite_create(other)
    const knock = guests.knock(invite.code, 'New Guest', [], null)
    if (typeof knock === 'string') throw new Error(knock)
    expect(typeof guests.admit(other, knock.id)).toBe('object')
    expect(guests.list(shared)).toEqual([])
    expect(guests.knocks_waiting(shared)).toEqual([])
    expect(guests.invites_active(shared)).toEqual([])
    expect(guests.list(other).map((guest) => guest.id)).toContain(kept.id)
  } finally {
    guests_reset()
  }
})

test('a claimed agent binding cannot manage the boards', async () => {
  const key = '07'.repeat(32)
  const local = BoardRegistry.open(registry_environment_simulated(time_real))
  const own = local.create('Agent Board')
  const other = local.create('Other Board')
  if (own.kind !== 'created' || other.kind !== 'created') throw new Error('boards not created')
  const own_id = own.session.id
  const other_id = other.session.id
  const added = local.change_members(key, own_id, 'Birch')
  if (typeof added === 'string' || added.member === null) throw new Error('member not added')
  const owner = added.member.id
  const token = local.credential(key, own_id, owner)
  const agent_server = await server_start({
    registry: local,
    port: 0,
    hostname: '127.0.0.1',
    machine_key: key,
    static_files: static_files_load(directory),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => { throw error },
  })
  const at = `http://127.0.0.1:${agent_server.port}`
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
    'x-board-owner': owner,
  }
  const submit = (route: string, body: unknown, sent = headers) =>
    fetch(`${at}${route}?session=${own_id}`, {
      method: 'POST',
      headers: sent,
      body: JSON.stringify(body),
    })
  try {
    const deleted = await submit('/api/sessions/delete', { session: other_id })
    expect(deleted.status).toBe(403)
    expect(await deleted.json()).toMatchObject({ code: 'person_only' })
    expect(local.find(other_id)?.name).toBe('Other Board')
    const renamed = await submit('/api/sessions/rename', { session: other_id, name: 'Taken' })
    expect(renamed.status).toBe(403)
    expect(local.find(other_id)?.name).toBe('Other Board')
    const before = local.list().length
    const made = await submit('/api/sessions', { name: 'Agent made' })
    expect(made.status).toBe(403)
    expect(local.list()).toHaveLength(before)
    const projects_before = local.projects().length
    const project = await submit('/api/projects', { name: 'Agent project' })
    expect(project.status).toBe(403)
    expect(local.projects()).toHaveLength(projects_before)
    const bare = { 'content-type': 'application/json', authorization: `Bearer ${token}` }
    const bare_rename = await submit(
      '/api/sessions/rename',
      { session: other_id, name: 'Bare' },
      bare,
    )
    expect(bare_rename.status).toBe(403)
    expect(await bare_rename.json()).toMatchObject({ code: 'unauthorized_agent' })
    expect(local.find(other_id)?.name).toBe('Other Board')
    const owner_deleted = await fetch(`${at}/api/sessions/delete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: other_id }),
    })
    expect(owner_deleted.status).toBe(200)
    expect(local.find(other_id)).toBeNull()
  } finally {
    agent_server.stop(true)
    local.destroy()
  }
})

test('a namer header tells the board whose name it carries', async () => {
  const id = await board_new('Before')
  const named = (pathname: string, body: unknown, namer: string) =>
    fetch(`${origin}${pathname}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-board-namer': namer },
      body: JSON.stringify(body),
    }).then(json)
  expect((await named('/api/sessions/rename', { session: id, name: 'Title' }, 'agent')).session)
    .toMatchObject({ named_by: 'agent' })
  expect((await named('/api/sessions/rename', { session: id, name: 'Title' }, 'Agent')).session)
    .toMatchObject({ named_by: 'person' })
  expect((await named('/api/sessions', { name: 'Fresh' }, 'agent')).session)
    .toMatchObject({ named_by: 'agent' })
  expect((await json(await post('/api/sessions', { name: 'Plain' }))).session)
    .toMatchObject({ named_by: 'person' })
})

test('deleting a board with a non-string name is refused as invalid, not renamed', async () => {
  const endpoint = '/api/sessions/delete'
  const id = await board_new('Confirm')
  for (const name of [123, true, [], {}]) {
    const malformed = await post(endpoint, { session: id, name })
    expect(malformed.status).toBe(400)
    expect(await json(malformed)).toMatchObject({ code: 'invalid_name' })
  }
  expect(await get(`/api/status?session=${id}`)).toMatchObject({ session_name: 'Confirm' })
  expect((await post(endpoint, { session: id, name: 'Old' })).status).toBe(409)
  expect((await post(endpoint, { session: id, name: null })).status).toBe(409)
  expect(await json(await post(endpoint, { session: id, name: 'Confirm' }))).toEqual({
    deleted: id,
  })
})

test('deleting a board refuses when its project changed after confirmation', async () => {
  const project = async (name: string) =>
    String(((await json(await post('/api/projects', { name }))).project as { id: string }).id)
  const here = await project('Here')
  const there = await project('There')
  const made = await json(await post('/api/sessions', { name: 'Plans', project: here }))
  const id = String((made.session as { id: string }).id)
  const endpoint = '/api/sessions/delete'

  for (const project of [there, null, 7, 'bad']) {
    const refused = await post(endpoint, { session: id, name: 'Plans', project })
    expect(refused.status).toBe(project === 7 || project === 'bad' ? 400 : 409)
    expect(await get(`/api/status?session=${id}`)).toMatchObject({ session_name: 'Plans' })
  }

  expect(
    (
      await post('/api/sessions/move', {
        session: id,
        project: there,
        from: here,
        index: 0,
      })
    ).status,
  ).toBe(200)
  const stale = await post(endpoint, { session: id, name: 'Plans', project: here })
  expect(stale.status).toBe(409)
  expect(await json(stale)).toMatchObject({ code: 'project_changed' })
  expect(await get(`/api/status?session=${id}`)).toMatchObject({ session_name: 'Plans' })

  expect(
    await json(await post(endpoint, { session: id, name: 'Plans', project: there })),
  ).toEqual({ deleted: id })
})
