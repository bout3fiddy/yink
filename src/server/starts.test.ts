import { afterAll, expect, test } from 'bun:test'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { start_ask_valid, type StartAsk } from '../shared/starts'
import { claude_listed } from './agent_models'
import { BoardRegistry } from './board_registry'
import { Devices } from './devices'
import { agents_serve, starting_ms_max } from './http_agents'
import { starts_route } from './http_starts'

const machine = 'a'.repeat(64)
const claude = { name: 'Claude', start: 'claude', permissions: 'ask' as const, folder: '/tmp' }
const listed = claude_listed([
  { value: 'opus', supportedEffortLevels: ['low', 'high'] },
  { value: 'sonnet', supportedEffortLevels: ['low'] },
])

afterAll(() => {
  agents_serve(
    Devices.open(new SimulatedDisk()),
    () => ({ ended: new Promise(() => {}) }),
    () => [],
  )
})

function world() {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  let registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', new TextEncoder().encode(machine))
  const made = (name: string) => {
    const created = registry.create(name)
    if (created.kind !== 'created') throw Error('expected a board')
    return created.session.id
  }
  const from = made('Dashboards')
  const board = made('Issues')
  const launches: { model?: string; effort?: string; end: () => void }[] = []
  agents_serve(
    Devices.open(new SimulatedDisk(), time),
    (_session, _agent, _chat, model, effort) => {
      const { promise, resolve } = Promise.withResolvers<void>()
      launches.push({ model, effort, end: resolve })
      return { ended: promise }
    },
    () => [claude],
    { ask: async () => listed, save: () => true, settings: () => '', thinking: () => true },
  )
  const ask: StartAsk = {
    key: 'e1:answer s', from, board, title: 'Dashboard is blank on iPad',
    task: 'It opens on the desktop. Find why and fix it.', agent: 'Claude', model: 'opus',
    effort: 'high',
  }
  const join = (name: string) => {
    const change = registry.change_members(machine, board, name)
    if (typeof change === 'string' || change.member === null) throw Error('expected a member')
    return change.member
  }
  const requests = () => {
    const lookup = registry.board(board)
    if (lookup.kind !== 'board') throw Error('expected the board')
    return lookup.board.events.chat().events
  }
  const look = (ms = 1000) => time.advance(ms)
  const again = () => {
    registry.close()
    registry = BoardRegistry.open(env)
    registry.starts()
  }
  const now = () => registry.starts().shown().starts.map(({ phase, who }) => ({ phase, who }))
  return {
    ask, launches, join, requests, look, again, now, time,
    get registry() { return registry },
  }
}

test('one press starts one agent at the model offered and hands it the task once', async () => {
  const w = world()
  const pressed = await Promise.all([
    w.registry.starts().press(w.ask),
    w.registry.starts().press(w.ask),
  ])
  expect(pressed).toEqual(['starting', 'starting'])
  expect(w.launches).toMatchObject([{ model: 'opus', effort: 'high' }])
  expect(w.now()).toEqual([{ phase: 'starting', who: null }])

  w.join('Hazel')
  w.look()
  expect(w.requests().map(({ text }) => text)).toEqual([
    '@Hazel Dashboard is blank on iPad\n\nIt opens on the desktop. Find why and fix it.\n\n' +
      '(Offered by an agent on another board.)',
  ])
  expect(w.now()).toEqual([{ phase: 'waiting', who: 'Hazel' }])
  w.look()
  expect(w.requests()).toHaveLength(1)
  w.registry.destroy()
})

test('a level or model no longer offered gives way to what is', async () => {
  const w = world()
  await w.registry.starts().press({ ...w.ask, model: 'sonnet', effort: 'high' })
  await w.registry.starts().press({ ...w.ask, board: w.ask.from, key: 'other', model: 'gone' })
  expect(w.launches.map(({ model, effort }) => [model, effort])).toEqual([
    ['sonnet', undefined], [undefined, undefined],
  ])
  w.registry.destroy()
})

test('a board that stops while the agent comes hands over the task once it is back', async () => {
  const w = world()
  await w.registry.starts().press(w.ask)
  w.again()
  expect(w.now()).toEqual([{ phase: 'starting', who: null }])
  w.join('Hazel')
  w.look()
  w.again()
  w.look()
  expect(w.requests()).toHaveLength(1)
  expect(w.launches).toHaveLength(1)
  w.registry.destroy()
})

test('one nobody comes for has failed, tells no late agent, and can be pressed again', async () => {
  const w = world()
  await w.registry.starts().press(w.ask)
  w.look(starting_ms_max + 2000)
  expect(w.now()).toEqual([{ phase: 'failed', who: null }])
  w.join('Late')
  w.look()
  expect(w.requests()).toHaveLength(0)

  expect(await w.registry.starts().press(w.ask)).toBe('starting')
  w.join('Hazel')
  w.look()
  expect(w.now()).toEqual([{ phase: 'waiting', who: 'Hazel' }])
  expect(w.requests()).toHaveLength(1)
  w.registry.destroy()
})

test('words no request may hold are no offer', () => {
  const { registry, ask } = world()
  expect(start_ask_valid(ask)).toBe(true)
  for (const task of ['', '  ', 'half \udd1f', 'a\u0000b', 'a'.repeat(601)]) {
    expect(start_ask_valid({ ...ask, task })).toBe(false)
  }
  expect(start_ask_valid({ ...ask, title: 'two\nlines' })).toBe(false)
  registry.destroy()
})

test('only the person presses: an agent’s binding is refused, to read or to start', async () => {
  const w = world()
  const agent = w.join('Birch')
  const token = w.registry.credential(machine, w.ask.board, agent.id)
  const text = JSON.stringify(w.ask)
  const route = (method: string, headers: Record<string, string>) =>
    starts_route(
      new Request('http://mac.local/api/starts', {
        method,
        ...(method === 'POST' && { body: text }),
        headers: {
          'content-type': 'application/json',
          'content-length': `${text.length}`,
          ...headers,
        },
      }),
      {
        registry: w.registry,
        machine_key: machine,
        local: true,
        relay: false,
        on_fatal: (error) => {
          throw error
        },
      },
    )
  const bound = { authorization: `Bearer ${token}`, 'x-board-owner': agent.id }
  expect((await route('POST', bound)).status).toBe(403)
  expect((await route('GET', bound)).status).toBe(403)
  expect(w.launches).toHaveLength(0)
  expect((await route('POST', {})).status).toBe(200)
  expect(w.launches).toHaveLength(1)
  w.registry.destroy()
})

test('a timed-out start stays failed after a failed save that landed', async () => {
  const w = world()
  try {
    await w.registry.starts().press(w.ask)
    const { StorageError } = await import('./storage')
    const disk = w.registry.environment_disk() as SimulatedDisk
    disk.on_write = (name) => {
      if (name === 'starts.state') throw new StorageError('directory sync failed')
    }
    w.look(starting_ms_max + 2000)
    disk.on_write = undefined
    w.join('Late')
    w.look()
    expect(w.requests()).toHaveLength(0)
    expect(w.now()).toEqual([{ phase: 'failed', who: null }])
  } finally {
    w.registry.destroy()
  }
})

test('a press whose save landed unconfirmed can be pressed again and starts', async () => {
  const w = world()
  try {
    const { StorageError } = await import('./storage')
    const disk = w.registry.environment_disk() as SimulatedDisk
    disk.on_write = (name) => {
      if (name === 'starts.state') throw new StorageError('directory sync failed')
    }
    await expect(w.registry.starts().press(w.ask)).rejects.toBeInstanceOf(StorageError)
    disk.on_write = undefined
    expect(await w.registry.starts().press(w.ask)).toBe('starting')
    expect(w.launches).toHaveLength(1)
  } finally {
    w.registry.destroy()
  }
})

test('a press refused because an agent is starting is not kept', async () => {
  const w = world()
  try {
    const { agent_start_route } = await import('./http_agents')
    const body = JSON.stringify({ agent: 'Claude' })
    const started = await agent_start_route(
      new Request(`http://mac.local/api/whiteboard/agent/start?session=${w.ask.board}`, {
        method: 'POST', body,
        headers: { 'content-type': 'application/json', 'content-length': `${body.length}` },
      }), w.registry, w.ask.board, true, machine,
    )
    expect(started.status).toBe(200)
    const text = JSON.stringify(w.ask)
    const response = await starts_route(
      new Request('http://mac.local/api/starts', {
        method: 'POST', body: text,
        headers: { 'content-type': 'application/json', 'content-length': `${text.length}` },
      }),
      { registry: w.registry, machine_key: machine, local: true, relay: false,
        on_fatal: (error) => { throw error } },
    )
    expect(response.status).toBe(409)
    expect((await response.json()).code).toBe('busy')
    expect(w.registry.starts().shown().starts).toEqual([])
    expect(w.registry.environment_disk().read('starts.state')).toBeNull()
  } finally {
    w.registry.destroy()
  }
})

test('two offers sharing key and sender start apart and each get their task', async () => {
  const w = world()
  const created = w.registry.create('Second work')
  if (created.kind !== 'created') throw Error('expected a board')
  const other = created.session.id
  const two: StartAsk = {
    ...w.ask, board: other, title: 'Second offer', task: 'Do the second task.',
  }
  expect(await w.registry.starts().press(w.ask)).toBe('starting')
  w.join('Hazel')
  w.look()
  expect(await w.registry.starts().press(two)).toBe('starting')
  const change = w.registry.change_members(machine, other, 'Ivy')
  if (typeof change === 'string' || change.member === null) throw Error('expected a member')
  w.look()
  const texts = (board: string) => {
    const lookup = w.registry.board(board)
    if (lookup.kind !== 'board') throw Error('expected the board')
    return lookup.board.events.chat().events.map((event) => event.text ?? '')
  }
  expect(texts(other).filter((text) => text.includes(two.task))).toHaveLength(1)
  expect(texts(w.ask.board).filter((text) => text.includes(w.ask.task))).toHaveLength(1)
  expect(w.launches).toHaveLength(2)
  w.registry.destroy()
})

test('a press whose save faults after it landed never hands its task later', async () => {
  const w = world()
  try {
    const disk = w.registry.environment_disk() as SimulatedDisk
    disk.on_write = (name) => {
      if (name === 'starts.state') throw new Error('directory sync failed')
    }
    await expect(w.registry.starts().press(w.ask)).rejects.toThrow()
    disk.on_write = undefined
    expect(w.launches).toHaveLength(0)
    w.again()
    w.join('Hazel')
    w.look()
    expect(w.requests()).toHaveLength(0)
  } finally {
    w.registry.destroy()
  }
})
