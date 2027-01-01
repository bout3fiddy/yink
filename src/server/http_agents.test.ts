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

  expect((await want('high')).status).toBe(200)
  expect(await shown()).toMatchObject({ effort: 'low', wanted: 'high' })
  expect((await report({ agent: 'Claude', model: 'opus', effort: 'low' })).status).toBe(200)
  expect(await shown()).toMatchObject({ effort: 'low', wanted: 'high' })
  expect(thinking_wanted(session, fern.id)).toEqual({ model: 'opus', effort: 'high' })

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

test('a workflow run starts at its listed model while the listing is in flight', async () => {
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { claude_listed } = await import('./agent_models')
  const { Devices } = await import('./devices')
  const { agents_serve, models_wait_ms } = await import('./http_agents')
  const listed = claude_listed([{ value: 'opus' }, { value: 'sonnet' }])
  type Listed = NonNullable<ReturnType<typeof claude_listed>>
  const pending = Promise.withResolvers<Listed | null>()
  const claude = { name: 'Claude', start: 'claude', permissions: 'ask' as const, folder: '/tmp' }
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const created = registry.create('Runs')
  if (created.kind !== 'created') throw Error('expected a board')
  const board = created.session.id
  const launched: string[] = []
  agents_serve(
    Devices.open(new SimulatedDisk(), time),
    (_session, agent, _chat, model) => {
      launched.push(`${agent}@${model}`)
      return { ended: new Promise<void>(() => {}) }
    },
    () => [claude],
    { ask: () => pending.promise, save: () => true, settings: () => '', thinking: () => true },
  )
  const added = registry.workflows().add({
    name: 'Own', board, recipe: 'Do it.', schedule: null,
    thinking: { agent: 'Claude', model: 'opus', effort: null },
  })
  if (!added.ok || added.workflow === undefined) throw Error('expected a workflow')
  const played = registry.workflows().play(added.workflow.id, 'k', { kind: 'person' })
  if (!played.ok || played.run === undefined) throw Error('expected a run')
  const flush = () => new Promise((resolve) => setImmediate(resolve))
  await flush()
  time.advance(models_wait_ms)
  await flush()
  pending.resolve(listed)
  await flush()
  await flush()
  expect(launched).toEqual(['Claude@opus'])
  registry.destroy()
})

test('a pressed Starts offer keeps its model while the listing is in flight', async () => {
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { claude_listed } = await import('./agent_models')
  const { Devices } = await import('./devices')
  const { agents_serve, models_wait_ms } = await import('./http_agents')
  const listed = claude_listed([
    { value: 'opus', supportedEffortLevels: ['low', 'high'] },
    { value: 'sonnet', supportedEffortLevels: ['low'] },
  ])
  type Listed = NonNullable<ReturnType<typeof claude_listed>>
  const pending = Promise.withResolvers<Listed | null>()
  const claude = { name: 'Claude', start: 'claude', permissions: 'ask' as const, folder: '/tmp' }
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const from = registry.create('Dashboards')
  const board = registry.create('Issues')
  if (from.kind !== 'created' || board.kind !== 'created') throw Error('expected boards')
  const launched: string[] = []
  agents_serve(
    Devices.open(new SimulatedDisk(), time),
    (_session, _agent, _chat, model, effort) => {
      launched.push(`${model}/${effort}`)
      return { ended: new Promise<void>(() => {}) }
    },
    () => [claude],
    { ask: () => pending.promise, save: () => true, settings: () => '', thinking: () => true },
  )
  const offer = {
    key: 'e1:answer s', from: from.session.id, board: board.session.id,
    title: 'Dashboard is blank on iPad', task: 'It opens on the desktop. Find why and fix it.',
    agent: 'Claude', model: 'opus', effort: 'high' as const,
  }
  const flush = () => new Promise((resolve) => setImmediate(resolve))
  const pressing = registry.starts().press(offer)
  await flush()
  time.advance(models_wait_ms)
  await flush()
  pending.resolve(listed)
  await flush()
  await flush()
  expect(await pressing).toBe('starting')
  expect(launched).toEqual(['opus/high'])
  registry.destroy()
})

test('a workflow add keeps its offered model while the listing is in flight', async () => {
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { path_workflows } = await import('../shared/workflows')
  const { claude_listed } = await import('./agent_models')
  const { Devices } = await import('./devices')
  const { agents_serve, models_wait_ms } = await import('./http_agents')
  const { workflows_route } = await import('./http_workflows')
  const listed = claude_listed([{ value: 'opus', supportedEffortLevels: ['low', 'high'] }])
  type Listed = NonNullable<ReturnType<typeof claude_listed>>
  const pending = Promise.withResolvers<Listed | null>()
  const claude = { name: 'Claude', start: 'claude', permissions: 'ask' as const, folder: '/tmp' }
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', new TextEncoder().encode('a'.repeat(64)))
  const created = registry.create('Runs')
  if (created.kind !== 'created') throw Error('expected a board')
  agents_serve(
    Devices.open(new SimulatedDisk(), time),
    () => ({ ended: new Promise<void>(() => {}) }),
    () => [claude],
    { ask: () => pending.promise, save: () => true, settings: () => '', thinking: () => true },
  )
  const body = JSON.stringify({
    action: 'add', name: 'Own', board: created.session.id, recipe: 'Do it.',
    thinking: { agent: 'Claude', model: 'opus', effort: 'high' },
  })
  const request = new Request(`http://mac.local${path_workflows}`, {
    method: 'POST', body,
    headers: { 'content-type': 'application/json', 'content-length': `${Buffer.byteLength(body)}` },
  })
  const add = () => workflows_route(request, new URL(`http://mac.local${path_workflows}`), {
    registry, machine_key: 'a'.repeat(64),
  })
  const flush = () => new Promise((resolve) => setImmediate(resolve))
  const adding = add()
  await flush()
  time.advance(models_wait_ms)
  await flush()
  pending.resolve(listed)
  await flush()
  await flush()
  const response = await adding
  expect(response.status).toBe(200)
  expect((await response.json()).workflow.thinking).toEqual({
    agent: 'Claude', model: 'opus', effort: 'high',
  })
  registry.destroy()
})

test('Start accepts a listed model while its listing is still in flight', async () => {
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { claude_listed } = await import('./agent_models')
  const { Devices } = await import('./devices')
  const { agents_serve, models_wait_ms } = await import('./http_agents')
  const listed = claude_listed([{ value: 'fable', supportedEffortLevels: ['low', 'high'] }])
  type Listed = NonNullable<ReturnType<typeof claude_listed>>
  const pending = Promise.withResolvers<Listed | null>()
  const claude = { name: 'Claude', start: 'claude', permissions: 'ask' as const, folder: '/tmp' }
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const created = registry.create('Agents')
  if (created.kind !== 'created') throw Error('expected a board')
  const session = created.session.id
  const launched: string[] = []
  agents_serve(
    Devices.open(new SimulatedDisk(), time),
    (_session, agent, _chat, model) => {
      launched.push(`${agent}@${model}`)
      return { ended: new Promise<void>(() => {}) }
    },
    () => [claude],
    { ask: () => pending.promise, save: () => true, settings: () => '', thinking: () => true },
  )
  const body = JSON.stringify({ agent: 'Claude', model: 'fable' })
  const request = new Request(`http://mac.local/api/whiteboard/agent/start?session=${session}`, {
    method: 'POST', body,
    headers: { 'content-type': 'application/json', 'content-length': `${Buffer.byteLength(body)}` },
  })
  const flush = () => new Promise((resolve) => setImmediate(resolve))
  const starting = whiteboard_route(request, registry, session, key, true)
  await flush()
  time.advance(models_wait_ms)
  await flush()
  pending.resolve(listed)
  await flush()
  await flush()
  expect((await starting).status).toBe(200)
  expect(launched).toEqual(['Claude@fable'])
  registry.destroy()
})

test('a workflow added without a model gets the default once listed', async () => {
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { path_workflows } = await import('../shared/workflows')
  const { claude_listed } = await import('./agent_models')
  const { Devices } = await import('./devices')
  const { agents_serve, models_wait_ms } = await import('./http_agents')
  const { workflows_route } = await import('./http_workflows')
  const listed = claude_listed([{ value: 'opus', supportedEffortLevels: ['low', 'high'] }])
  type Listed = NonNullable<ReturnType<typeof claude_listed>>
  const pending = Promise.withResolvers<Listed | null>()
  const usual = { agent: 'Claude', model: 'opus', effort: null }
  const claude = { name: 'Claude', start: 'claude', permissions: 'ask' as const, folder: '/tmp' }
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', new TextEncoder().encode('a'.repeat(64)))
  const created = registry.create('Runs')
  if (created.kind !== 'created') throw Error('expected a board')
  agents_serve(
    Devices.open(new SimulatedDisk(), time),
    () => ({ ended: new Promise<void>(() => {}) }),
    () => [claude],
    { ask: () => pending.promise, save: () => true, settings: () => '', thinking: () => true },
  )
  registry.workflows()
  const body = JSON.stringify({
    action: 'add', name: 'Own', board: created.session.id, recipe: 'Do it.',
  })
  const request = new Request(`http://mac.local${path_workflows}`, {
    method: 'POST', body,
    headers: { 'content-type': 'application/json', 'content-length': `${Buffer.byteLength(body)}` },
  })
  const add = () => workflows_route(request, new URL(`http://mac.local${path_workflows}`), {
    registry, machine_key: 'a'.repeat(64),
  })
  const flush = () => new Promise((resolve) => setImmediate(resolve))
  await flush()
  const adding = add()
  await flush()
  time.advance(models_wait_ms)
  await flush()
  pending.resolve(listed)
  await flush()
  await flush()
  expect((await adding).status).toBe(200)
  expect(registry.workflows().read().workflows.map((one) => one.thinking)).toEqual([usual])
  registry.destroy()
})

test('an agent started after the same name left is reported as started', async () => {
  const { agents_serve } = await import('./http_agents')
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { Devices } = await import('./devices')
  const claude = { name: 'Claude', start: 'claude', permissions: 'ask' as const, folder: '/tmp' }
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const created = registry.create('Agents')
  if (created.kind !== 'created') throw Error('expected a board')
  const session = created.session.id
  agents_serve(
    Devices.open(new SimulatedDisk(), time),
    () => ({ ended: new Promise<void>(() => {}) }),
    () => [claude],
  )
  const route = (request: Request, local: boolean) =>
    whiteboard_route(request, registry, session, key, local)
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
  const chat = async () =>
    ((await route(new Request(`http://mac.local/api/whiteboard/chat?session=${session}`), true))
      .json()) as Promise<{ started?: string }>
  const birch = registry.change_members(key, session, 'Birch')
  if (typeof birch === 'string' || birch.member === null) throw Error('expected a member')
  expect((await route(post('agent/start', { agent: 'Claude' }), true)).status).toBe(200)
  const revision = registry.membership_revision(key, session)
  expect(registry.change_members(key, session, null, birch.member.id, revision)).toEqual({
    member: null,
  })
  const next = registry.change_members(key, session, 'Birch')
  if (typeof next === 'string' || next.member === null) throw Error('expected a member')
  expect(next.member.id).not.toBe(birch.member.id)
  expect(await chat()).toMatchObject({ started: 'Birch' })
  registry.close()
})
