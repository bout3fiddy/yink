// Who may end an agent at the route a board uses: the Mac's own person, never an agent's binding.
// Method: drive `whiteboard_route` on a simulated registry.

import { expect, test } from 'bun:test'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from './board_registry'
import { whiteboard_route } from './http_whiteboard'

const key = '3'.repeat(64)

function post(session: string, body: object, headers: Record<string, string> = {}) {
  const text = JSON.stringify(body)
  return new Request(`http://mac.local/api/whiteboard/agent/end?session=${session}`, {
    method: 'POST',
    body: text,
    headers: {
      'content-type': 'application/json',
      'content-length': `${Buffer.byteLength(text)}`,
      ...headers,
    },
  })
}

test('an agent binding cannot end another agent as the Mac can', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const created = registry.create('Board')
  if (created.kind !== 'created') throw Error('expected a board')
  const session = created.session.id
  const birch = registry.change_members(key, session, 'Birch')
  const wren = registry.change_members(key, session, 'Wren')
  if (typeof birch === 'string' || typeof wren === 'string') throw Error('expected members')
  if (birch.member === null || wren.member === null) throw Error('expected members')
  const token = registry.credential(key, session, birch.member.id)
  const route = (request: Request, local: boolean) =>
    whiteboard_route(request, registry, session, key, local)
  const labels = () => registry.members(session).map((member) => member.label)
  const body = { agent: 'Wren' }

  const claimed = await route(
    post(session, body, { authorization: `Bearer ${token}`, 'x-board-owner': birch.member.id }),
    true,
  )
  expect(claimed.status).toBe(403)
  expect(labels()).toEqual(['Birch', 'Wren'])

  const bearer = await route(post(session, body, { authorization: `Bearer ${token}` }), true)
  expect(bearer.status).toBe(403)
  expect(labels()).toEqual(['Birch', 'Wren'])

  const person = await route(post(session, body), true)
  expect(person.status).toBe(200)
  expect(labels()).toEqual(['Birch'])
  registry.close()
})

test("a chosen level is let go when the replacement model does not offer it", async () => {
  const { agents_serve, thinking_report_route, thinking_wanted } = await import('./http_agents')
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { claude_listed } = await import('./agent_models')
  const { Devices } = await import('./devices')
  const listed = claude_listed([
    { value: 'opus', supportedEffortLevels: ['low', 'high'] },
    { value: 'sonnet', supportedEffortLevels: ['low'] },
  ])
  const claude = { name: 'Claude', start: 'claude', permissions: 'ask' as const, folder: '/tmp' }
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const created = registry.create('Agents')
  if (created.kind !== 'created') throw Error('expected a board')
  const session = created.session.id
  const post = (action: string, body: object) => {
    const text = JSON.stringify(body)
    return new Request(`http://mac.local/api/whiteboard/${action}?session=${session}`, {
      method: 'POST',
      body: text,
      headers: {
        'content-type': 'application/json',
        'content-length': `${Buffer.byteLength(text)}`,
      },
    })
  }
  agents_serve(
    Devices.open(new SimulatedDisk(), time),
    () => ({ ended: new Promise<void>(() => {}) }),
    () => [claude],
    { ask: async () => listed, save: () => true, settings: () => '', thinking: () => true },
  )
  const route = (request: Request, local: boolean) =>
    whiteboard_route(request, registry, session, key, local)
  const chat = async () =>
    (
      await route(new Request(`http://mac.local/api/whiteboard/chat?session=${session}`), true)
    ).json()
  const joined = registry.change_members(key, session, 'Fern')
  if (typeof joined === 'string' || joined.member === null) throw Error('expected a member')
  const fern = joined.member
  const report = (body: object) =>
    thinking_report_route(post('thinking', body), registry, session, fern.id)
  const want = (effort: string) => route(post('agent/thinking', { member: fern.id, effort }), true)
  const shown = async () => (await chat()).thinking[fern.id]

  await route(new Request(`http://mac.local/api/whiteboard/agent/models?session=${session}`), true)
  expect((await report({ agent: 'Claude', model: 'opus', effort: 'low' })).status).toBe(200)
  expect(await shown()).toEqual({ efforts: ['low', 'high'], effort: 'low' })

  // A level chosen waits, and survives a report of the model at work still the same.
  expect((await want('high')).status).toBe(200)
  expect(await shown()).toMatchObject({ effort: 'low', wanted: 'high' })
  expect((await report({ agent: 'Claude', model: 'opus', effort: 'low' })).status).toBe(200)
  expect(await shown()).toMatchObject({ effort: 'low', wanted: 'high' })
  expect(thinking_wanted(session, fern.id)).toEqual({ model: 'opus', effort: 'high' })

  // Whose host is replaced by one at a model that offers fewer: the level is let go, with its
  // pick, and the chat read answers with a level the new model offers, or none.
  expect((await report({ agent: 'Claude', model: 'sonnet', effort: 'low' })).status).toBe(200)
  expect(await shown()).toEqual({ efforts: ['low'], effort: 'low' })
  expect(thinking_wanted(session, fern.id)).toBeUndefined()
  registry.close()
})

test('a workflow run on the Scratch pad fails without a fatal launch', async () => {
  const { agents_serve, workflow_thinking_offered } = await import('./http_agents')
  const { claude_listed } = await import('./agent_models')
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { Devices } = await import('./devices')
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  agents_serve(
    Devices.open(new SimulatedDisk(), time),
    undefined,
    () => [{ name: 'Claude', start: 'claude', permissions: 'ask' as const, folder: '/tmp' }],
    {
      ask: async () => claude_listed([{ value: 'opus', supportedEffortLevels: ['low'] }]),
      save: () => true,
      settings: () => '',
      thinking: () => true,
    },
  )
  const workflows = registry.workflows()
  expect(await workflow_thinking_offered('Claude', 'opus', null)).toEqual({
    agent: 'Claude',
    model: 'opus',
    effort: null,
  })
  const added = workflows.add({
    name: 'Scratch work',
    board: 'default',
    recipe: 'Do it.',
    schedule: null,
    thinking: { agent: 'Claude', model: 'opus', effort: null },
  })
  if (!added.ok || added.workflow === undefined) throw Error('the workflow is added')
  const played = workflows.play(added.workflow.id, 'once', { kind: 'person' })
  if (!played.ok || played.run === undefined) throw Error('play is taken')
  const saved = workflows.read().runs.find((run) => run.id === played.run!.id)
  expect(saved?.phase).toBe('ended')
  expect(saved?.outcome).toMatchObject({ outcome: 'failed' })
  registry.close()
})

test('a chosen model starts at once after the model book is cold', async () => {
  const { agents_serve } = await import('./http_agents')
  const { claude_listed } = await import('./agent_models')
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { Devices } = await import('./devices')
  const listed = claude_listed([{ value: 'opus' }, { value: 'fable' }])
  const claude = { name: 'Claude', start: 'claude', permissions: 'ask' as const, folder: '/tmp' }
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const created = registry.create('Agents')
  if (created.kind !== 'created') throw Error('expected a board')
  const session = created.session.id
  const launched: string[] = []
  agents_serve(
    Devices.open(new SimulatedDisk(), time),
    (board, agent, _chat, model) => {
      launched.push(`${board}:${agent}@${model}`)
      return { ended: new Promise<void>(() => {}) }
    },
    () => [claude],
    { ask: async () => listed, save: () => true, settings: () => '', thinking: () => true },
  )
  const post = (action: string, body: object) => {
    const text = JSON.stringify(body)
    return new Request(`http://mac.local/api/whiteboard/${action}?session=${session}`, {
      method: 'POST',
      body: text,
      headers: {
        'content-type': 'application/json',
        'content-length': `${Buffer.byteLength(text)}`,
      },
    })
  }
  const start = (body: object) =>
    whiteboard_route(post('agent/start', body), registry, session, key, true)
  expect((await start({ agent: 'Claude', model: 'fable' })).status).toBe(200)
  expect(launched).toEqual([`${session}:Claude@fable`])
  expect((await start({ agent: 'Claude', model: 'gpt-9' })).status).toBe(400)
  expect(launched).toHaveLength(1)
  registry.close()
})
