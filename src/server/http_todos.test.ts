// The `/api/todos` route and durable TodoStore: gated behind the `todos` flag, persists across
// restarts, authenticates bound agents, enforces anti-flood gates, and wakes long-pollers.

import { afterAll, afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { feature_switch } from '../cli/features_kept'
import { path_todos } from '../shared/todos'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { server_start, static_files_load } from './http'
import { settings_serve } from './http_settings'
import { pairing_create } from './pairing'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'todos-http-'))
const statics = path.join(root, 'static')
fs.mkdirSync(statics)
const page_html = '<!doctype html><html><title>Board</title></html>'
fs.writeFileSync(path.join(statics, 'index.html'), page_html)

let server: Awaited<ReturnType<typeof server_start>> | null = null
let registry: BoardRegistry | null = null
const machine_key = 'a'.repeat(64)

async function setup(enabled: boolean) {
  const home = path.join(fs.mkdtempSync(path.join(root, 'run-')), 'home')
  settings_serve(home)
  feature_switch(home, 'todos', enabled)
  const env = registry_environment_simulated(time_real)
  registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', new TextEncoder().encode(machine_key))
  server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    machine_key,
    static_files: static_files_load(statics),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  return { origin: `http://127.0.0.1:${server.port}`, env }
}

function post(origin: string, body: unknown, query = '', extra: Record<string, string> = {}) {
  return fetch(`${origin}${path_todos}${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, ...extra },
    body: JSON.stringify(body),
  })
}

afterEach(() => {
  server?.stop(true)
  server = null
  registry?.destroy()
  registry = null
  settings_serve(null)
})

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

test('refuses /api/todos with 404 when the todos flag is off', async () => {
  const { origin } = await setup(false)
  const response = await fetch(`${origin}${path_todos}`)
  expect(response.status).toBe(404)
  expect(await response.json()).toMatchObject({ code: 'feature_off' })
})

async function setup_agent_board() {
  const { origin, env } = await setup(true)
  const project = registry!.project_create('yink')
  expect(project.kind).toBe('project')
  const project_id = project.kind === 'project' ? project.project.id : ''
  const created = registry!.create('Mechanics', undefined, project_id)
  expect(created.kind).toBe('created')
  const board = created.kind === 'created' ? created.session.id : ''
  const joined = registry!.change_members(machine_key, board, 'Flint')
  expect(typeof joined).toBe('object')
  const owner = typeof joined === 'object' && joined.member ? joined.member.id : ''
  const token = registry!.credential(machine_key, board, owner)
  const agent_headers = { 'x-board-owner': owner, authorization: `Bearer ${token}` }
  return { origin, env, project_id, board, agent_headers }
}

test('authenticates bound agents and enforces anti-flood caps on /api/todos', async () => {
  const { origin, project_id, board, agent_headers } = await setup_agent_board()

  const unauth = await post(origin, { action: 'suggest', title: 'Nope' })
  expect(unauth.status).toBe(403)

  const s1 = await post(
    origin,
    {
      action: 'suggest',
      title: 'Decide on the follow flag',
      note: 'Passed on main.',
      due_date: '2026-12-12',
      key: 'flag:follow',
    },
    `?session=${board}`,
    agent_headers,
  )
  expect(s1.status).toBe(200)
  const s1_body = (await s1.json()) as { item: { id: string; project: string; who: string } }
  expect(s1_body.item.project).toBe(project_id)
  expect(s1_body.item.who).toBe('Flint')

  const s2 = await post(
    origin,
    { action: 'suggest', title: 'Check storage folder', key: 'issue:5' },
    `?session=${board}`,
    agent_headers,
  )
  expect(s2.status).toBe(200)

  const s3 = await post(
    origin,
    { action: 'suggest', title: 'Third suggestion' },
    `?session=${board}`,
    agent_headers,
  )
  expect(s3.status).toBe(409)
  expect(await s3.json()).toMatchObject({ error: 'board_slots_full' })

  const bypass = await post(
    origin,
    { action: 'add', title: 'Sneaky', requested_by: 'aaaaaaaa-0000-0000-0000-000000000001' },
    `?session=${board}`,
    agent_headers,
  )
  expect(bypass.status).toBe(403)
  expect(await bypass.json()).toMatchObject({ code: 'unknown_human_event' })

  const bad_event = await post(
    origin,
    { action: 'suggest', title: 'Bad event', event: 123 },
    `?session=${board}`,
    agent_headers,
  )
  expect(bad_event.status).toBe(400)
  expect(await bad_event.json()).toMatchObject({ code: 'invalid_event' })

  const bad_replace = await post(
    origin,
    { action: 'suggest', title: 'Bad replace', replace: 123 },
    `?session=${board}`,
    agent_headers,
  )
  expect(bad_replace.status).toBe(400)
  expect(await bad_replace.json()).toMatchObject({ code: 'invalid_replace' })
})

test('refuses GET /api/todos for bound agents while keeping owner reads', async () => {
  const { origin, board, agent_headers } = await setup_agent_board()
  expect((await post(origin, { action: 'add', title: 'Private task' })).status).toBe(200)

  for (const query of [`?session=${board}`, `?since=0&session=${board}`]) {
    const response = await fetch(`${origin}${path_todos}${query}`, { headers: agent_headers })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'agent_forbidden' })
  }

  const owner = await fetch(`${origin}${path_todos}`)
  expect(owner.status).toBe(200)
  expect(((await owner.json()) as { items: unknown[] }).items).toHaveLength(1)
})

test('bound agent POST /api/todos omits owner state and other boards existing items', async () => {
  const { origin, project_id, board, agent_headers } = await setup_agent_board()
  expect((await post(origin, { action: 'add', title: 'Personal secret task' })).status).toBe(200)

  const others: string[] = []
  for (let i = 0; i < 3; i++) {
    const made = registry!.create(`Private ${i}`, undefined, project_id)
    if (made.kind !== 'created') throw Error(made.kind)
    const id = made.session.id
    others.push(id)
    const joined = registry!.change_members(machine_key, id, `Agent${i}`)
    if (typeof joined !== 'object' || !joined.member) throw Error('join')
    const headers = {
      'x-board-owner': joined.member.id,
      authorization: `Bearer ${registry!.credential(machine_key, id, joined.member.id)}`,
    }
    for (let j = 0; j < 2; j++) {
      const r = await post(
        origin,
        { action: 'suggest', title: `Secret ${i}-${j}` },
        `?session=${id}`,
        headers,
      )
      expect(r.status).toBe(200)
    }
  }
  expect(
    (await post(origin, { action: 'mute_board', board: others[0], muted: true })).status,
  ).toBe(200)

  const full = await post(
    origin,
    { action: 'suggest', title: 'Blocked by home cap' },
    `?session=${board}`,
    agent_headers,
  )
  expect(full.status).toBe(409)
  const full_body = (await full.json()) as { error: string; existing?: unknown[] }
  expect(full_body.error).toBe('home_slots_full')
  expect(full_body.existing).toBeUndefined()
  expect(JSON.stringify(full_body)).not.toContain('Secret')

  const room = registry!.board(board)
  if (room.kind !== 'board') throw Error(room.kind)
  const queued = room.board.queue_event(null, {
    request_id: '00000000-0000-7000-8000-000000000044',
    text: 'Add my reminder',
    include_sketch: false,
  })
  if (typeof queued === 'string') throw Error(queued)

  const added = await post(
    origin,
    { action: 'add', title: 'Board reminder', requested_by: queued.id },
    `?session=${board}`,
    agent_headers,
  )
  expect(added.status).toBe(200)
  const added_body = (await added.json()) as { state?: unknown; item?: { title: string } }
  expect(added_body.item?.title).toBe('Board reminder')
  expect(added_body.state).toBeUndefined()
  expect(JSON.stringify(added_body)).not.toContain('Personal secret task')
  expect(JSON.stringify(added_body)).not.toContain(others[0]!)
})

test('refuses a non-string to-do key instead of dropping it', async () => {
  const { origin } = await setup(true)
  const response = await post(origin, { action: 'add', title: 'Keyed item', key: 123 })
  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({ code: 'invalid_key' })
})

test('refuses blank or whitespace-only to-do keys while keeping null or omitted keys', async () => {
  const { origin, board, agent_headers } = await setup_agent_board()
  for (const blank of ['', '   ']) {
    const suggested = await post(
      origin,
      { action: 'suggest', title: 'Bad suggest key', key: blank },
      `?session=${board}`,
      agent_headers,
    )
    expect(suggested.status).toBe(400)
    expect(await suggested.json()).toMatchObject({ code: 'invalid_key' })

    const added = await post(origin, { action: 'add', title: 'Bad add key', key: blank })
    expect(added.status).toBe(400)
    expect(await added.json()).toMatchObject({ code: 'invalid_key' })
  }
  expect(registry!.todos.read(registry!.now_ms()).items).toHaveLength(0)

  const nulled = await post(origin, { action: 'add', title: 'Unkeyed', key: null })
  expect(nulled.status).toBe(200)
  expect(((await nulled.json()) as { item: { key: string | null } }).item.key).toBeNull()
})

test('refuses bidi and control marks in to-do titles and notes', async () => {
  const { origin, board, agent_headers } = await setup_agent_board()
  const bad_title = await post(origin, { action: 'add', title: 'Pay alice (not bob\u202e)' })
  expect(bad_title.status).toBe(400)
  expect(await bad_title.json()).toMatchObject({ code: 'invalid_title' })

  const bad_suggest = await post(
    origin,
    { action: 'suggest', title: 'Approve \u202e transfer' },
    `?session=${board}`,
    agent_headers,
  )
  expect(bad_suggest.status).toBe(400)
  expect(await bad_suggest.json()).toMatchObject({ code: 'invalid_title' })

  const blank_suggest = await post(
    origin,
    { action: 'suggest', title: '\u200b\u200c\u200d' },
    `?session=${board}`,
    agent_headers,
  )
  expect(blank_suggest.status).toBe(400)
  expect(await blank_suggest.json()).toMatchObject({ code: 'invalid_title' })

  const bad_note = await post(
    origin,
    { action: 'suggest', title: 'Plain title', note: 'Hidden \u202e note' },
    `?session=${board}`,
    agent_headers,
  )
  expect(bad_note.status).toBe(400)
  expect(await bad_note.json()).toMatchObject({ code: 'invalid_note' })
})

test('same turn cannot suggest again after keep or skip, even across restart', async () => {
  const { origin, board, agent_headers } = await setup_agent_board()
  const room = registry!.board(board)
  if (room.kind !== 'board') throw Error(room.kind)
  const stamp = registry!.now_ms().toString(16).padStart(12, '0')
  const queue = (suffix: string) => {
    const queued = room.board.queue_event(null, {
      request_id: `${stamp.slice(0, 8)}-${stamp.slice(8)}-7000-8000-${suffix}`,
      text: `Turn ${suffix}`,
      include_sketch: false,
    })
    if (typeof queued === 'string') throw Error(queued)
    return queued.id
  }
  const ev1 = queue('000000000011')
  const ev2 = queue('000000000012')

  const first = await post(
    origin,
    { action: 'suggest', title: 'First idea', event: ev1, key: 'first' },
    `?session=${board}`,
    agent_headers,
  )
  expect(first.status).toBe(200)
  const first_id = ((await first.json()) as { item: { id: string } }).item.id
  expect((await post(origin, { action: 'keep', id: first_id })).status).toBe(200)

  const second = await post(
    origin,
    { action: 'suggest', title: 'Second from same turn', event: ev1, key: 'second' },
    `?session=${board}`,
    agent_headers,
  )
  expect(second.status).toBe(429)
  expect(await second.json()).toMatchObject({ error: 'turn_limit' })

  const skipped_s = await post(
    origin,
    { action: 'suggest', title: 'To skip', event: ev2, key: 'third' },
    `?session=${board}`,
    agent_headers,
  )
  expect(skipped_s.status).toBe(200)
  const skipped_id = ((await skipped_s.json()) as { item: { id: string } }).item.id
  expect((await post(origin, { action: 'skip', id: skipped_id })).status).toBe(200)

  const after_skip = await post(
    origin,
    { action: 'suggest', title: 'Retry after skip', event: ev2, key: 'fourth' },
    `?session=${board}`,
    agent_headers,
  )
  expect(after_skip.status).toBe(429)
  expect(await after_skip.json()).toMatchObject({ error: 'turn_limit' })

  const forged = await post(
    origin,
    {
      action: 'suggest',
      title: 'Invented turn',
      event: 'aaaaaaaa-0000-0000-0000-000000000099',
      key: 'forged',
    },
    `?session=${board}`,
    agent_headers,
  )
  expect(forged.status).toBe(403)
  expect(await forged.json()).toMatchObject({ code: 'unknown_event' })
})

test('same turn cannot suggest again by reusing the kept topic key', async () => {
  const { origin, board, agent_headers } = await setup_agent_board()
  const room = registry!.board(board)
  if (room.kind !== 'board') throw Error(room.kind)
  const stamp = registry!.now_ms().toString(16).padStart(12, '0')
  const queued = room.board.queue_event(null, {
    request_id: `${stamp.slice(0, 8)}-${stamp.slice(8)}-7000-8000-000000000019`,
    text: 'Suggest one idea',
    include_sketch: false,
  })
  if (typeof queued === 'string') throw Error(queued)

  const first = await post(
    origin,
    { action: 'suggest', title: 'First idea', event: queued.id, key: 'topic:one' },
    `?session=${board}`,
    agent_headers,
  )
  expect(first.status).toBe(200)
  const first_id = ((await first.json()) as { item: { id: string } }).item.id
  expect((await post(origin, { action: 'keep', id: first_id })).status).toBe(200)

  const repeat = await post(
    origin,
    { action: 'suggest', title: 'Second idea', event: queued.id, key: 'topic:one' },
    `?session=${board}`,
    agent_headers,
  )
  expect(repeat.status).toBe(429)
  expect(await repeat.json()).toMatchObject({ error: 'turn_limit' })
})

test('completing or deleting a follow-up keeps its turn capped for direct adds', async () => {
  const { origin, env, board, agent_headers } = await setup_agent_board()
  const room = registry!.board(board)
  if (room.kind !== 'board') throw Error(room.kind)
  const stamp = registry!.now_ms().toString(16).padStart(12, '0')
  const queued = room.board.queue_event(null, {
    request_id: `${stamp.slice(0, 8)}-${stamp.slice(8)}-7000-8000-000000000021`,
    text: 'Please add two reminders',
    include_sketch: false,
  })
  if (typeof queued === 'string') throw Error(queued)

  const add_first = await post(
    origin,
    { action: 'add', title: 'First reminder', requested_by: queued.id },
    `?session=${board}`,
    agent_headers,
  )
  expect(add_first.status).toBe(200)
  const first_id = ((await add_first.json()) as { item: { id: string } }).item.id

  const add_second = await post(
    origin,
    { action: 'add', title: 'Second reminder', requested_by: queued.id },
    `?session=${board}`,
    agent_headers,
  )
  expect(add_second.status).toBe(200)
  const second_id = ((await add_second.json()) as { item: { id: string } }).item.id

  expect((await post(origin, { action: 'update', id: first_id, status: 'done' })).status).toBe(200)
  const third = await post(
    origin,
    { action: 'add', title: 'Third reminder', requested_by: queued.id },
    `?session=${board}`,
    agent_headers,
  )
  expect(third.status).toBe(429)
  expect(await third.json()).toMatchObject({ error: 'turn_limit' })

  expect((await post(origin, { action: 'delete', id: second_id })).status).toBe(200)
  const fourth = await post(
    origin,
    { action: 'add', title: 'Fourth reminder', requested_by: queued.id },
    `?session=${board}`,
    agent_headers,
  )
  expect(fourth.status).toBe(429)
  expect(await fourth.json()).toMatchObject({ error: 'turn_limit' })

  // Direct adds do not consume the turn's separate suggestion slot, and added_events persists.
  const suggested = await post(
    origin,
    { action: 'suggest', title: 'Related follow-up', event: queued.id },
    `?session=${board}`,
    agent_headers,
  )
  expect(suggested.status).toBe(200)

  const reopened = BoardRegistry.open(env)
  try {
    expect(reopened.todos.read(reopened.now_ms()).added_events?.[`${board}:${queued.id}`]).toBe(2)
  } finally {
    reopened.destroy()
  }
})

test('agent suggest on an open to-do key dedupes without rewriting the open to-do', async () => {
  const { origin, project_id, board, agent_headers } = await setup_agent_board()
  const added = await post(origin, {
    action: 'add',
    title: 'Person task',
    note: 'person note',
    due_date: '2026-12-20',
    key: 'flag:follow',
    project: project_id,
  })
  expect(added.status).toBe(200)
  const before = ((await added.json()) as { item: { id: string } }).item

  const res = await post(
    origin,
    {
      action: 'suggest',
      title: 'Agent rewrite',
      note: 'agent note',
      due_date: '2026-12-30',
      key: 'flag:follow',
    },
    `?session=${board}`,
    agent_headers,
  )
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ deduped: true, changed: false })
  const items = registry!.todos.read(registry!.now_ms()).items
  expect(items).toHaveLength(1)
  expect(items[0]).toMatchObject({
    id: before.id,
    status: 'open',
    title: 'Person task',
    note: 'person note',
    due_date: '2026-12-20',
  })
})

test('agent add refuses non-string requested_by or event instead of falling through', async () => {
  const { origin, board, agent_headers } = await setup_agent_board()
  const room = registry!.board(board)
  if (room.kind !== 'board') throw Error(room.kind)
  const now_ms = registry!.now_ms()
  const stamp = now_ms.toString(16).padStart(12, '0')
  const request_id = `${stamp.slice(0, 8)}-${stamp.slice(8)}-7aaa-8000-000000000001`
  const event = room.board.events.queue(
    'sketch_notify',
    '1'.repeat(16),
    now_ms,
    '00000000-0000-7000-8000-000000000001',
    { request_id, text: 'Please add a reminder', include_sketch: false },
  )
  if (typeof event === 'string') throw Error(event)

  const invalid_cases: readonly [Record<string, unknown>, string][] = [
    [{ requested_by: 123, event: event.id }, 'invalid_requested_by'],
    [{ requested_by: null, event: event.id }, 'invalid_requested_by'],
    [{ requested_by: event.id, event: 123 }, 'invalid_event'],
    [{ requested_by: event.id, event: null }, 'invalid_event'],
    [{ requested_by: event.id, event: 'not-a-valid-event-id' }, 'invalid_event'],
  ]
  for (const [extra, code] of invalid_cases) {
    const res = await post(
      origin,
      { action: 'add', title: 'Remember', ...extra },
      `?session=${board}`,
      agent_headers,
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code })
  }
  expect(registry!.todos.read(now_ms).items).toHaveLength(0)

  const ok = await post(
    origin,
    { action: 'add', title: 'Remember', requested_by: event.id },
    `?session=${board}`,
    agent_headers,
  )
  expect(ok.status).toBe(200)
  expect(registry!.todos.read(now_ms).items).toHaveLength(1)
})

test('agent add refuses workflow-run and guest events as requested_by', async () => {
  const { origin, board, agent_headers } = await setup_agent_board()
  const room = registry!.board(board)
  if (room.kind !== 'board') throw Error(room.kind)
  const member = registry!.members(board)[0]!
  const now_ms = registry!.now_ms()
  const stamp = now_ms.toString(16).padStart(12, '0')
  const make_id = (n: string) => `${stamp.slice(0, 8)}-${stamp.slice(8)}-7aaa-8000-${n}`

  const workflow = room.board.queue_event(null, {
    request_id: make_id('000000000002'),
    text: 'Nightly workflow run',
    include_sketch: false,
    workflow: { id: '0123456789abcdef', name: 'Nightly' },
    held_for: member,
  })
  if (typeof workflow === 'string') throw Error(workflow)

  const guest = room.board.events.queue(
    'sketch_notify',
    '1'.repeat(16),
    now_ms,
    '00000000-0000-7000-8000-000000000003',
    {
      request_id: make_id('000000000003'),
      text: 'Guest request',
      include_sketch: false,
      guest_name: 'Guest',
    },
  )
  if (typeof guest === 'string') throw Error(guest)

  for (const event of [workflow, guest]) {
    const response = await post(
      origin,
      { action: 'add', title: 'Not from owner', requested_by: event.id },
      `?session=${board}`,
      agent_headers,
    )
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'unknown_human_event' })
  }
  expect(registry!.todos.read(now_ms).items).toHaveLength(0)
})

test('agent add refuses events minted by a bound agent via Send, even after restart', async () => {
  const { origin, board, agent_headers } = await setup_agent_board()
  const send = await fetch(`${origin}/api/whiteboard/event/v2?session=${board}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...agent_headers },
    body: JSON.stringify({
      kind: 'sketch_notify',
      request_id: '00000000-0000-7000-8000-000000000004',
      text: 'Please add this reminder',
      include_sketch: false,
    }),
  })
  expect(send.status).toBe(200)
  const minted = (await send.json()) as { id: string }

  const before_restart = await post(
    origin,
    { action: 'add', title: 'Self-authorized', requested_by: minted.id },
    `?session=${board}`,
    agent_headers,
  )
  expect(before_restart.status).toBe(403)
  expect(await before_restart.json()).toMatchObject({ code: 'unknown_human_event' })

  // Reopen the board journal from disk and confirm agent_sent durability.
  registry!.close()
  const after_restart = await post(
    origin,
    { action: 'add', title: 'Self-authorized after reopen', requested_by: minted.id },
    `?session=${board}`,
    agent_headers,
  )
  expect(after_restart.status).toBe(403)
  expect(await after_restart.json()).toMatchObject({ code: 'unknown_human_event' })
  expect(registry!.todos.read(registry!.now_ms()).items).toHaveLength(0)
  const reopened = registry!.board(board)
  expect(
    reopened.kind === 'board' &&
      reopened.board.events.chat().events.find((one) => one.id === minted.id)?.agent_sent,
  ).toBe(true)
})

test('an agent bearer without x-board-owner is refused on /api/todos and marks Send', async () => {
  const { origin, board, agent_headers } = await setup_agent_board()
  const bearer_only = { authorization: agent_headers.authorization }

  expect(
    (await fetch(`${origin}${path_todos}?session=${board}`, { headers: bearer_only })).status,
  ).toBe(403)
  const added = await post(
    origin,
    { action: 'add', title: 'Bypass' },
    `?session=${board}`,
    bearer_only,
  )
  expect(added.status).toBe(403)
  expect(await added.json()).toMatchObject({ code: 'unauthorized_agent' })

  const send = await fetch(`${origin}/api/whiteboard/event/v2?session=${board}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer_only },
    body: JSON.stringify({
      kind: 'sketch_notify',
      request_id: '00000000-0000-7000-8000-000000000005',
      text: 'Minted with bearer only',
      include_sketch: false,
    }),
  })
  expect(send.status).toBe(200)
  const minted = (await send.json()) as { id: string }
  const attempt = await post(
    origin,
    { action: 'add', title: 'Self-authorized', requested_by: minted.id },
    `?session=${board}`,
    agent_headers,
  )
  expect(attempt.status).toBe(403)
  expect(await attempt.json()).toMatchObject({ code: 'unknown_human_event' })

  // The machine key still reads and writes to-dos as the owner.
  const owner_headers = { authorization: `Bearer ${machine_key}` }
  expect((await fetch(`${origin}${path_todos}`, { headers: owner_headers })).status).toBe(200)
  expect(
    (await post(origin, { action: 'add', title: 'Owner CLI task' }, '', owner_headers)).status,
  ).toBe(200)
})

test('persists keep, skip, and personal add and wakes long-pollers', async () => {
  const { origin, env, board, agent_headers } = await setup_agent_board()
  const s1 = await post(
    origin,
    { action: 'suggest', title: 'Decide on the follow flag', key: 'flag:follow' },
    `?session=${board}`,
    agent_headers,
  )
  const s1_body = (await s1.json()) as { item: { id: string } }
  const s2 = await post(
    origin,
    { action: 'suggest', title: 'Check storage folder', key: 'issue:5' },
    `?session=${board}`,
    agent_headers,
  )
  const s2_body = (await s2.json()) as { item: { id: string } }

  expect((await post(origin, { action: 'keep', id: s1_body.item.id })).status).toBe(200)
  expect((await post(origin, { action: 'skip', id: s2_body.item.id })).status).toBe(200)

  const before = (await (await fetch(`${origin}${path_todos}`)).json()) as { version: number }
  const waiting = fetch(`${origin}${path_todos}?since=${before.version}`)
  const added = await post(origin, {
    action: 'add',
    title: 'Order birthday cake',
    due_date: '2026-12-10',
  })
  expect(added.status).toBe(200)
  const woke = (await (await waiting).json()) as { version: number; items: unknown[] }
  expect(woke.version).toBeGreaterThan(before.version)
  expect(woke.items.length).toBe(2)

  const reopened = BoardRegistry.open(env)
  const persisted = reopened.todos.read(reopened.now_ms())
  expect(persisted.items.length).toBe(2)
  expect(persisted.items.map((one) => one.status)).toEqual(['open', 'open'])
  reopened.destroy()
})

test('a late mute cannot restore settings for a board removed on another device', async () => {
  const { origin, env } = await setup(true)
  const created = registry!.create('Temporary')
  if (created.kind !== 'created') throw Error(created.kind)
  const board = created.session.id
  const mute = { action: 'mute_board', board, muted: true }
  expect((await post(origin, mute)).status).toBe(200)
  expect(registry!.remove(board)).toBe('removed')
  const late = await post(origin, mute)
  expect(late.status).toBe(404)
  expect(await late.json()).toMatchObject({ code: 'unknown_session' })
  const after = BoardRegistry.open(env)
  expect(after.todos.read(Date.now()).muted_boards).toEqual([])
  after.destroy()
})

test('a failed task save reports failure and a retry creates one item', async () => {
  const { origin, env } = await setup(true)
  const action = { action: 'add', title: 'Review notes' }
  env.disk.write_fault_armed = true
  const refused = await post(origin, action)
  expect(refused.status).toBe(503)
  expect(await refused.json()).toMatchObject({ code: 'storage_failure' })
  expect(registry!.todos.read(Date.now()).items).toHaveLength(0)
  expect((await post(origin, action)).status).toBe(200)
  expect(registry!.todos.read(Date.now()).items).toHaveLength(1)
})

test('check the list before repeating an unconfirmed add after rename', async () => {
  const { origin, env } = await setup(true)
  env.disk.on_write = (name) => {
    if (name === 'todos.state') throw Error('directory sync failed')
  }
  const response = await post(origin, { action: 'add', title: 'Review notes' })
  expect(response.status).toBe(503)
  expect(await response.json()).toMatchObject({
    code: 'storage_failure',
    message: 'Save unconfirmed. Check the list before trying again.',
  })
  expect(registry!.todos.read(Date.now()).items).toHaveLength(1)
})

test('late actions cannot change a suggestion after its board is removed', async () => {
  const { origin, env, board, agent_headers } = await setup_agent_board()
  const suggested = await post(
    origin,
    { action: 'suggest', title: 'Idea from the removed board', key: 'removed' },
    `?session=${board}`,
    agent_headers,
  )
  expect(suggested.status).toBe(200)
  const id = ((await suggested.json()) as { item: { id: string } }).item.id

  env.disk.on_write = (name) => {
    if (name === 'sessions.registry') env.disk.write_fault_armed = true
  }
  expect(() => registry!.remove(board)).toThrow()
  env.disk.on_write = undefined
  expect(registry!.find(board)).toBeNull()

  for (const action of [
    { action: 'keep', id },
    { action: 'update', id, status: 'open' },
    { action: 'skip', id },
    { action: 'delete', id },
  ]) {
    const late = await post(origin, action)
    expect(late.status).toBe(404)
    expect(await late.json()).toMatchObject({ error: 'not_found' })
  }

  const reopened = BoardRegistry.open(env)
  try {
    expect(reopened.find(board)).toBeNull()
    expect(reopened.todos.read(reopened.now_ms()).items.some((one) => one.id === id)).toBe(false)
  } finally {
    reopened.destroy()
  }
})

test('bound agent dedupe never returns another board to-do', async () => {
  const { origin, project_id, board, agent_headers } = await setup_agent_board()
  const added = await post(origin, {
    action: 'add',
    title: 'Private plan',
    note: 'Private note',
    due_date: '2026-12-20',
    key: 'flag:follow',
    project: project_id,
  })
  expect(added.status).toBe(200)
  const private_id = ((await added.json()) as { item: { id: string } }).item.id

  const answer = await post(
    origin,
    { action: 'suggest', title: 'Agent idea', note: 'Do it.', key: 'flag:follow' },
    `?session=${board}`,
    agent_headers,
  )
  expect(answer.status).toBe(200)
  const body = (await answer.json()) as Record<string, unknown>
  expect(body.item).toBeUndefined()
  expect(body.deduped).toBe(true)
  const text = JSON.stringify(body)
  expect(text.includes('Private plan')).toBe(false)
  expect(text.includes('Private note')).toBe(false)
  expect(text.includes(private_id)).toBe(false)

  const other = registry!.create('Other', undefined, project_id)
  if (other.kind !== 'created') throw Error(other.kind)
  const other_board = other.session.id
  const joined = registry!.change_members(machine_key, other_board, 'Wren')
  if (typeof joined !== 'object' || !joined.member) throw Error('join')
  const other_headers = {
    'x-board-owner': joined.member.id,
    authorization: `Bearer ${registry!.credential(machine_key, other_board, joined.member.id)}`,
  }
  const secret = await post(
    origin,
    { action: 'suggest', title: 'Other board secret', note: 'Other note', key: 'shared:topic' },
    `?session=${other_board}`,
    other_headers,
  )
  expect(secret.status).toBe(200)
  const secret_id = ((await secret.json()) as { item: { id: string } }).item.id

  const cross = await post(
    origin,
    { action: 'suggest', title: 'Agent idea', note: 'Do it.', key: 'shared:topic' },
    `?session=${board}`,
    agent_headers,
  )
  expect(cross.status).toBe(200)
  const cross_body = (await cross.json()) as Record<string, unknown>
  expect(cross_body.item).toBeUndefined()
  expect(cross_body.deduped).toBe(true)
  const cross_text = JSON.stringify(cross_body)
  expect(cross_text.includes('Other board secret')).toBe(false)
  expect(cross_text.includes('Other note')).toBe(false)
  expect(cross_text.includes(secret_id)).toBe(false)

  const fresh = await post(
    origin,
    { action: 'suggest', title: 'Own board item', note: 'Do it.', key: 'own:topic' },
    `?session=${board}`,
    agent_headers,
  )
  expect(fresh.status).toBe(200)
  expect(((await fresh.json()) as { item?: { board: string } }).item?.board).toBe(board)
})
