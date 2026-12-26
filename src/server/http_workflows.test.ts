// The `/api/workflows` route: not there while the flag is off; on, a workflow is added with a
// model (the default where none is asked), its schedule switched on and off, and Play starts a
// fresh agent for each key, which alone queues the run's request: never the board's agents.

import { afterAll, afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { feature_switch } from '../cli/features_kept'
import { assert } from '../shared/assert'
import { time_real } from '../shared/time'
import { path_workflows } from '../shared/workflows'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { whiteboard_protocol } from '../shared/whiteboard'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { agy_listed, claude_listed } from './agent_models'
import type { AgentConfig } from './agents_config'
import { BoardRegistry } from './board_registry'
import { Devices } from './devices'
import { agents_serve, workflow_no_agent } from './http_agents'
import { server_start, static_files_load } from './http'
import { settings_serve } from './http_settings'
import { pairing_create } from './pairing'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workflows-http-'))
const statics = path.join(root, 'static')
fs.mkdirSync(statics)
fs.writeFileSync(
  path.join(statics, 'index.html'),
  '<!doctype html><html><title>Board</title></html>',
)

let server: Awaited<ReturnType<typeof server_start>> | null = null
let registry: BoardRegistry | null = null

async function setup(on: boolean) {
  const home = path.join(fs.mkdtempSync(path.join(root, 'run-')), 'home')
  settings_serve(home)
  feature_switch(home, 'workflows', on)
  const env = registry_environment_simulated(time_real)
  registry = BoardRegistry.open(env)
  server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    machine_key: 'a'.repeat(64),
    static_files: static_files_load(statics),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  return { origin: `http://127.0.0.1:${server.port}`, env }
}

const post = (origin: string, body: unknown) =>
  fetch(`${origin}${path_workflows}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(body),
  })

afterEach(() => {
  server?.stop(true)
  server = null
  registry?.destroy()
  registry = null
  settings_serve(null)
})

afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

// The agents a board offers are one module's state: other tests' and files' boards offer none.
const agents_none = () =>
  agents_serve(
    Devices.open(new SimulatedDisk()),
    () => ({ ended: new Promise(() => {}) }),
    () => [],
  )

afterAll(agents_none)

test('off, the route is not there and nothing of the workflows is written', async () => {
  const { origin, env } = await setup(false)
  const response = await fetch(`${origin}${path_workflows}`)
  expect(response.status).toBe(404)
  expect(await response.json()).toMatchObject({ code: 'feature_off' })
  expect(env.disk.read('workflows.state')).toBeNull()
  expect(env.disk.read('stream.state')).toBeNull()
})

// The host of an agent started from a workflow's panel says its chat, which the panel then shows
// again: only a chat of an agent on that workflow's board, and each once.
test("a panel's chat is kept with its workflow while its agent is on the board", async () => {
  const { origin } = await setup(true)
  agents_none()
  const created = registry!.create('Promo')
  const board = created.kind === 'created' ? created.session.id : ''
  const add = { action: 'add', name: 'Demos', board, recipe: 'Post the demos.' }
  const id = (await (await post(origin, add)).json()).workflow.id
  const joined = registry!.change_members('a'.repeat(64), board, 'Kestrel')
  if (typeof joined === 'string' || joined.member === null) throw Error('expected a member')
  const chat = joined.member.id
  const keep = (asked: unknown, workflow = id) =>
    post(origin, { action: 'chat', id: workflow, chat: asked })

  for (const bad of [`m-${'f'.repeat(16)}-1`, 7, '']) expect((await keep(bad)).status).toBe(400)

  expect((await (await keep(chat)).json()).workflow.chats).toEqual([chat])
  expect((await (await keep(chat)).json()).workflow.chats).toEqual([chat])
  expect((await keep(chat, 'f'.repeat(16))).status).toBe(404)
})

test('on, a workflow is added, its schedule switched, and Play starts an agent', async () => {
  const { origin } = await setup(true)
  agents_none()
  const add = (name: string, schedule?: unknown) =>
    post(origin, { action: 'add', name, board: 'default', recipe: `Do ${name}.`, schedule })
  const first = await (await add('Read')).json()
  expect(first.workflow.schedule).toBeNull()
  const nothing = await post(origin, { action: 'change', id: first.workflow.id, scheduled: true })
  expect(nothing.status).toBe(400)
  const change = (fields: unknown) =>
    post(origin, { action: 'change', id: first.workflow.id, ...(fields as object) })
  const settings = { days: [5, 1], minute: 540, until: '2027-01-31' }
  const on = await (await change({ schedule: settings })).json()
  expect(on.workflow.schedule).toMatchObject({ days: [1, 5], minute: 540, on: true, from: null })
  const off = await (await change({ scheduled: false })).json()
  expect(off.workflow.schedule).toMatchObject({ days: [1, 5], until: '2027-01-31', on: false })
  const back = await (await change({ scheduled: true })).json()
  expect(back.workflow.schedule).toMatchObject({ days: [1, 5], until: '2027-01-31', on: true })
  for (const bad of [
    { schedule: { days: [9], minute: 540 } },
    { schedule: { ...settings, from: '2027-02-01' } },
    { schedule: { ...settings, until: '31/01/2027' } },
    { scheduled: 'yes' },
  ]) {
    const refused = await change(bad)
    expect(refused.status).toBe(400)
  }
  const after = await add('Draw', { kind: 'after', workflow: first.workflow.id })
  expect(after.status).toBe(400)

  // No agent set up here: the run fails at once, saying so, and nothing is
  // queued for the board's agents to take.
  const play = { action: 'play', id: first.workflow.id, key: 'monday' }
  const ran = await (await post(origin, play)).json()
  expect(ran.run).toMatchObject({
    phase: 'ended',
    workflow: first.workflow.id,
    by: { kind: 'person' },
    outcome: { outcome: 'failed', output: workflow_no_agent },
  })
  expect((await (await post(origin, play)).json()).run.id).toBe(ran.run.id)
  const lookup = registry!.board('default')
  expect(lookup.kind === 'board' && lookup.board.events.chat().events.length).toBe(0)

  const stream = await (await fetch(`${origin}${path_workflows}?after=0`)).json()
  expect(stream.entries).toEqual([])
})

// A page showing the workflows hears of a change as it is saved, whoever made it, and what
// changes elsewhere on the computer does not answer it.
test('a read that names the version there is waits for the next', async () => {
  const { origin } = await setup(true)
  agents_none()
  const read = async (query = '') => (await fetch(`${origin}${path_workflows}${query}`)).json()
  const first = await read()
  const waiting = read(`?since=${first.version}`)
  const add = (name: string) =>
    post(origin, { action: 'add', name, board: 'default', recipe: `Do ${name}.` })
  registry!.create('Mechanics')
  await Bun.sleep(100)
  const added = await (await add('Read')).json()
  const next = await waiting
  expect(next).toEqual(added.state)
  expect(next.version).toBeGreaterThan(first.version)

  // One behind is answered at once, and no board's version is taken for one of these.
  expect(await read(`?since=${first.version}`)).toEqual(next)
  const refused = await fetch(`${origin}${path_workflows}?since=0123456789abcdef`)
  expect(refused.status).toBe(400)
  expect(await refused.json()).toMatchObject({ code: 'invalid_since' })
})

// A workflow's own model is one Start offers: any agent set up here, at a model its program
// lists (Claude's and Antigravity's) or its own (ChatGPT's); never a level its model lacks. A
// run of it starts an agent at that model for the run alone, which takes it by its binding.
const agents: AgentConfig[] = [
  { name: 'Claude', start: 'claude', permissions: 'ask', folder: '/tmp' },
  { name: 'ChatGPT', start: 'codex', permissions: 'ask', folder: '/tmp', model: 'gpt-6' },
  { name: 'Gemini', start: 'agy', permissions: 'ask', folder: '/tmp' },
]
const neon = ['High', 'XHigh', 'Medium'].map(
  (level) => `gemini-4-neon-${level.toLowerCase()}\tGemini 4 Neon (${level})`,
)

function agents_offered() {
  const launched: (string | undefined)[][] = []
  const listed = claude_listed([{ value: 'opus', supportedEffortLevels: ['low', 'high'] }])
  const gemini = agy_listed(neon.join('\n'))
  agents_serve(
    Devices.open(new SimulatedDisk()),
    (...[session, agent, chat, model, effort, asleep, take]) => {
      launched.push([session, agent, chat, model, effort, asleep, take])
      return { ended: new Promise(() => {}) }
    },
    () => agents,
    {
      ask: async (agent) =>
        agent.name === 'Claude' ? listed : agent.name === 'Gemini' ? gemini : null,
      save: () => true,
      settings: () => '',
      thinking: () => true,
    },
  )
  const created = registry!.create('Runs')
  const board = created.kind === 'created' ? created.session.id : ''
  return { launched, board }
}

const opus = { agent: 'Claude', model: 'opus', effort: 'high' }

test('a model is one offered here, the default where none is asked, and never none', async () => {
  const { origin } = await setup(true)
  const { board } = agents_offered()
  const add = (thinking: unknown) =>
    post(origin, { action: 'add', name: 'Own', board, recipe: 'Do it.', thinking })

  for (const bad of [
    { ...opus, effort: 'max' },
    { ...opus, model: 'nope' },
    { ...opus, agent: 'Nobody' },
    { agent: 'Gemini', model: 'gemini-3' },
    { agent: 'Gemini', model: 'gemini-4-neon-high', effort: 'low' },
    { ...opus, effort: 'loud' },
    'opus',
  ]) {
    const refused = await add(bad)
    expect(refused.status).toBe(400)
    expect((await refused.json()).code).toMatch(/^(unknown|invalid)_model$/)
  }

  const added = (await (await add(opus)).json()).workflow
  expect(added.thinking).toEqual(opus)
  const change = (thinking: unknown) =>
    post(origin, { action: 'change', id: added.id, thinking }).then((r) => r.json())
  expect((await change({ agent: 'ChatGPT', model: 'gpt-6' })).workflow.thinking).toEqual({
    agent: 'ChatGPT',
    model: 'gpt-6',
    effort: null,
  })
  expect((await change({ model: 'opus', effort: 'low' })).workflow.thinking).toEqual({
    ...opus,
    effort: 'low',
  })
  const none = await post(origin, { action: 'change', id: added.id, thinking: null })
  expect(none.status).toBe(400)
  expect(await none.json()).toMatchObject({
    code: 'invalid_model',
    message: 'A workflow always has a model.',
  })
  expect((await change(opus)).workflow.thinking).toEqual(opus)
  const renamed = await post(origin, { action: 'change', id: added.id, name: 'Own run' })
  expect((await renamed.json()).workflow.thinking).toEqual(opus)

  // Asked for none, it runs on the first Claude here, at the model its program starts with.
  const plain = (await (await add(undefined)).json()).workflow
  expect(plain.thinking).toEqual({ agent: 'Claude', model: 'opus', effort: null })
})

test('an older workflow with no model is run by the default agent, then given one', async () => {
  const { origin, env } = await setup(true)
  agents_none()
  const bare = { recipe: 'Do it.', schedule: null }
  const old = registry!.workflows().add({ name: 'Old', board: 'default', ...bare })
  expect(old.ok && old.workflow?.thinking).toBeUndefined()
  const { launched, board } = agents_offered()
  const moved = registry!.workflows().add({ name: 'Old two', board, ...bare })
  assert(moved.ok && moved.workflow !== undefined, 'added')
  const ran = await (await post(origin, { action: 'play', id: moved.workflow.id, key: 'k' })).json()
  expect(ran.run).toMatchObject({ phase: 'starting' })
  expect(launched).toEqual([
    [board, 'Claude', undefined, undefined, undefined, undefined, ran.run.request_id],
  ])

  // The workflows opened again give each the default, once its program says which.
  registry!.destroy()
  registry = BoardRegistry.open(env)
  const models = () => registry!.workflows().read().workflows.map((w) => w.thinking)
  const usual = { agent: 'Claude', model: 'opus', effort: null }
  for (let tries = 0; tries < 100 && models().some((one) => !one); tries++) await Bun.sleep(20)
  expect(models()).toEqual([usual, usual])
})

test('a run of its own model starts an agent for it, which takes it by its binding', async () => {
  const { origin } = await setup(true)
  const { launched, board } = agents_offered()
  const add = { action: 'add', name: 'Own', board, recipe: 'Do it.', thinking: opus }
  const added = (await (await post(origin, add)).json()).workflow
  const ran = await (await post(origin, { action: 'play', id: added.id, key: 'k' })).json()
  expect(ran.run).toMatchObject({ phase: 'starting', by: { kind: 'person' } })
  const { request_id } = ran.run
  expect(launched).toEqual([[board, 'Claude', undefined, 'opus', 'high', undefined, request_id]])

  // The agent started for it takes it by its binding; a second is refused.
  const take = (label: string) => {
    const joined = registry!.change_members('a'.repeat(64), board, label)
    const owner = typeof joined === 'object' && joined.member ? joined.member.id : ''
    const token = registry!.credential('a'.repeat(64), board, owner)
    const query = `?protocol=${whiteboard_protocol}&session=${board}`
    return fetch(`${origin}/api/whiteboard/run${query}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-board-owner': owner,
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ request_id, agent: 'Claude' }),
    })
  }
  expect((await take('Wren')).status).toBe(200)
  expect((await take('Moss')).status).toBe(409)
  const lookup = registry!.board(board)
  const events = lookup.kind === 'board' ? lookup.board.events.chat().events : []
  expect(events.map((e) => e.held_for?.label)).toEqual(['Wren'])
})

// Antigravity runs a workflow as Start starts it: a Gemini model and level are offered, and the
// run's agent is started at the variant agy takes for that level, with no level of its own.
test('an Antigravity model is offered, and a run of it starts agy at that level', async () => {
  const { origin } = await setup(true)
  const { launched, board } = agents_offered()
  const thinking = { agent: 'Gemini', model: 'gemini-4-neon-high', effort: 'xhigh' }
  const add = { action: 'add', name: 'Neon', board, recipe: 'Do it.', thinking }
  const added = (await (await post(origin, add)).json()).workflow
  expect(added.thinking).toEqual(thinking)
  const ran = await (await post(origin, { action: 'play', id: added.id, key: 'k' })).json()
  expect(ran.run).toMatchObject({ phase: 'starting' })
  const { request_id } = ran.run
  const variant = 'gemini-4-neon-xhigh'
  const started = [board, 'Gemini', undefined, variant, undefined, undefined, request_id]
  expect(launched).toEqual([started])

  // Named by its model alone, the agent that offers it is the one that runs it.
  const unnamed = { ...add, name: 'Neon two', thinking: { model: 'gemini-4-neon-high' } }
  const second = (await (await post(origin, unnamed)).json()).workflow
  expect(second.thinking).toEqual({ agent: 'Gemini', model: 'gemini-4-neon-high', effort: null })
})

test('a board-bound agent reads only its own board workflows and stream entries', async () => {
  const { origin } = await setup(true)
  agents_none()
  const made_a = registry!.create('A')
  const made_b = registry!.create('B')
  if (made_a.kind !== 'created' || made_b.kind !== 'created') throw Error('boards')
  const a = made_a.session.id
  const b = made_b.session.id
  const machine = 'a'.repeat(64)
  const joined = registry!.change_members(machine, a, 'Wren')
  if (typeof joined === 'string' || joined.member === null) throw Error('member')
  const member = joined.member
  const headers = {
    'x-board-owner': member.id,
    authorization: `Bearer ${registry!.credential(machine, a, member.id)}`,
  }

  await post(origin, { action: 'add', name: 'On A', board: a, recipe: 'Work on A.' })
  await post(origin, { action: 'add', name: 'On B', board: b, recipe: 'Secret on B.' })
  for (const [board, suffix] of [
    [a, '000000000001'],
    [b, '000000000002'],
  ] as const) {
    const room = registry!.board(board)
    if (room.kind !== 'board') throw Error('board')
    room.board.queue_event(null, {
      request_id: `00000000-0000-7000-8000-${suffix}`,
      text: `note on ${board}`,
      include_sketch: false,
    })
  }

  const stream = await fetch(`${origin}${path_workflows}?after=0&session=${a}`, { headers })
  expect(stream.status).toBe(200)
  const stream_body = (await stream.json()) as { entries: { board: string }[] }
  expect(stream_body.entries.map((one) => one.board)).toEqual([a])

  const listed = await fetch(`${origin}${path_workflows}?session=${a}`, { headers })
  expect(listed.status).toBe(200)
  const list_body = (await listed.json()) as { workflows: { board: string }[] }
  expect(list_body.workflows.map((one) => one.board)).toEqual([a])

  const bad_headers = { 'x-board-owner': member.id, authorization: `Bearer ${'0'.repeat(64)}` }
  expect(
    (await fetch(`${origin}${path_workflows}?after=0&session=${a}`, { headers: bad_headers }))
      .status,
  ).toBe(403)
  expect(
    (await fetch(`${origin}${path_workflows}?session=${a}`, { headers: bad_headers })).status,
  ).toBe(403)

  // Unbound local reads still return the full host-wide stream and workflow list.
  const host_stream = (await (await fetch(`${origin}${path_workflows}?after=0`)).json()) as {
    entries: { board: string }[]
  }
  expect(host_stream.entries.map((one) => one.board)).toEqual([a, b])
})

test('bearer without x-board-owner is refused while machine key stays host-wide', async () => {
  const { origin } = await setup(true)
  agents_none()
  const made_a = registry!.create('A')
  const made_b = registry!.create('B')
  if (made_a.kind !== 'created' || made_b.kind !== 'created') throw Error('boards')
  const a = made_a.session.id
  const b = made_b.session.id
  const machine = 'a'.repeat(64)
  const joined = registry!.change_members(machine, a, 'Wren')
  if (typeof joined === 'string' || joined.member === null) throw Error('member')
  const token = registry!.credential(machine, a, joined.member.id)

  await post(origin, { action: 'add', name: 'On A', board: a, recipe: 'Work on A.' })
  await post(origin, { action: 'add', name: 'On B', board: b, recipe: 'Secret on B.' })

  for (const bearer of [token, '0'.repeat(64)]) {
    const headers = { authorization: `Bearer ${bearer}` }
    for (const query of [`?session=${a}`, `?after=0&session=${a}`, '']) {
      const response = await fetch(`${origin}${path_workflows}${query}`, { headers })
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ code: 'unauthorized_agent' })
    }
    const write = await fetch(`${origin}${path_workflows}?session=${a}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, ...headers },
      body: JSON.stringify({ action: 'add', name: 'Sneak', board: b, recipe: 'Bypass.' }),
    })
    expect(write.status).toBe(403)
    expect(await write.json()).toMatchObject({ code: 'unauthorized_agent' })
  }

  // The computer's own machine key keeps host-wide access without x-board-owner.
  const owner_headers = { authorization: `Bearer ${machine}` }
  const listed = await fetch(`${origin}${path_workflows}`, { headers: owner_headers })
  expect(listed.status).toBe(200)
  const list_body = (await listed.json()) as { workflows: { board: string }[] }
  expect(list_body.workflows.map((one) => one.board)).toEqual([a, b])
})

test('a schedule whose days are not numbers is refused as invalid schedule', async () => {
  const { origin } = await setup(true)
  agents_none()
  const add = (days: unknown[]) =>
    post(origin, {
      action: 'add',
      name: 'Read',
      board: 'default',
      recipe: 'Do the reading.',
      schedule: { days, minute: 540 },
    })

  for (const days of [[{ toString: null }, 3], [true, 3], ['1'], [9], [1.5]]) {
    const response = await add(days)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'invalid_schedule' })
  }

  const added = await (await add([5, 1])).json()
  const change = await post(origin, {
    action: 'change',
    id: added.workflow.id,
    schedule: { days: [{ toString: null }, 3], minute: 540 },
  })
  expect(change.status).toBe(400)
  expect(await change.json()).toMatchObject({ code: 'invalid_schedule' })
})
