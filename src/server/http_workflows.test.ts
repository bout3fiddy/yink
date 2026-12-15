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
import { BoardRegistry } from './board_registry'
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
