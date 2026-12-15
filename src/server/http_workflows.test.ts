// The `/api/workflows` route: not there while the flag is off; on, a workflow is added, its
// schedule switched on and off, and Play queues one request on the board for each key.

import { afterAll, afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { feature_switch } from '../cli/features_kept'
import { time_real } from '../shared/time'
import { path_workflows } from '../shared/workflows'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { whiteboard_protocol } from '../shared/whiteboard'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { claude_listed } from './agent_models'
import type { AgentConfig } from './agents_config'
import { BoardRegistry } from './board_registry'
import { Devices } from './devices'
import { agents_serve } from './http_agents'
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

// The agents a board offers are one module's state: other files' boards offer none.
afterAll(() =>
  agents_serve(
    Devices.open(new SimulatedDisk()),
    () => ({ ended: new Promise(() => {}) }),
    () => [],
  ),
)

test('off, the route is not there and nothing of the workflows is written', async () => {
  const { origin, env } = await setup(false)
  const response = await fetch(`${origin}${path_workflows}`)
  expect(response.status).toBe(404)
  expect(await response.json()).toMatchObject({ code: 'feature_off' })
  expect(env.disk.read('workflows.state')).toBeNull()
  expect(env.disk.read('stream.state')).toBeNull()
})

test('on, a workflow is added, its schedule switched, and Play queues one request', async () => {
  const { origin } = await setup(true)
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

  const play = { action: 'play', id: first.workflow.id, key: 'monday' }
  const ran = await (await post(origin, play)).json()
  expect(ran.run).toMatchObject({
    phase: 'started',
    workflow: first.workflow.id,
    by: { kind: 'person' },
  })
  expect((await (await post(origin, play)).json()).run.id).toBe(ran.run.id)
  const lookup = registry!.board('default')
  expect(lookup.kind === 'board' && lookup.board.events.chat().events.length).toBe(1)

  const stream = await (await fetch(`${origin}${path_workflows}?after=0`)).json()
  expect(stream.entries.map((e: { kind: string }) => e.kind)).toEqual(['request_arrived'])
})

// A workflow's own model is one this computer's agents offer: Claude's from its program's list,
// ChatGPT's own; never another agent's, nor a level its model lacks. A run of it starts an
// agent at that model for the run alone, which takes it by its binding.
const agents: AgentConfig[] = [
  { name: 'Claude', start: 'claude', permissions: 'ask', folder: '/tmp' },
  { name: 'ChatGPT', start: 'codex', permissions: 'ask', folder: '/tmp', model: 'gpt-6' },
  { name: 'Gemini', start: 'agy', permissions: 'ask', folder: '/tmp', model: 'gemini-3' },
]

function agents_offered() {
  const launched: (string | undefined)[][] = []
  const listed = claude_listed([{ value: 'opus', supportedEffortLevels: ['low', 'high'] }])
  agents_serve(
    Devices.open(new SimulatedDisk()),
    (...args) => {
      launched.push(args)
      return { ended: new Promise(() => {}) }
    },
    () => agents,
    Date.now,
    {
      ask: async (agent) => (agent.name === 'Claude' ? listed : null),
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

test('a model is one offered here, kept by a change and cleared by null', async () => {
  const { origin } = await setup(true)
  const { board } = agents_offered()
  const add = (thinking: unknown) =>
    post(origin, { action: 'add', name: 'Own', board, recipe: 'Do it.', thinking })

  for (const bad of [
    { ...opus, effort: 'max' },
    { ...opus, model: 'nope' },
    { ...opus, agent: 'Nobody' },
    { agent: 'Gemini', model: 'gemini-3' },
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
  expect((await change(null)).workflow.thinking).toBeNull()
  expect((await change(opus)).workflow.thinking).toEqual(opus)
  const renamed = await post(origin, { action: 'change', id: added.id, name: 'Own run' })
  expect((await renamed.json()).workflow.thinking).toEqual(opus)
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
