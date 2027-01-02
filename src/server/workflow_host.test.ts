import { afterAll, expect, test } from 'bun:test'
import { events_count_max } from '../shared/whiteboard'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import type { BoardEvents } from './board_events'
import { BoardRegistry } from './board_registry'
import { Devices } from './devices'
import { agents_serve } from './http_agents'
const machine = 'a'.repeat(64)
const replay_id = (ms: number, n: number) => {
  const stamp = ms.toString(16).padStart(12, '0')
  return `${stamp.slice(0, 8)}-${stamp.slice(8)}-7000-8000-${n.toString(16).padStart(12, '0')}`
}
function fill_board(events: BoardEvents, time: VirtualTime) {
  const later = time.now_ms() + 10_000
  time.advance(10_000)
  const hash = 'a'.repeat(16)
  const add = (ms: number, n: number) =>
    events.queue('sketch_notify', hash, ms, n.toString(16).padStart(36, '0'), {
      request_id: replay_id(later, n),
      text: `fill ${n}`,
      include_sketch: false,
    })
  const first = add(later, 1)
  if (typeof first === 'string') throw new Error(first)
  events.stop(first.id, later + 1)
  for (let n = 2; n <= events_count_max + 1; n++) {
    const queued = add(later + n, n)
    if (typeof queued === 'string') throw new Error(queued)
  }
}
afterAll(() => {
  agents_serve(
    Devices.open(new SimulatedDisk()),
    () => ({ ended: new Promise(() => {}) }),
    () => [],
  )
})
test('a run is not taken when its request id expired before it was queued', () => {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  try {
    env.disk.write_atomic('whiteboard.key', new TextEncoder().encode(machine))
    const made = registry.create('Runs')
    if (made.kind !== 'created') throw new Error('board not created')
    let taken = ''
    agents_serve(
      Devices.open(new SimulatedDisk()),
      (session, agent, _chat, _model, _effort, _asleep, request_id) => {
        const change = registry.change_members(machine, session, 'Fresh')
        if (typeof change !== 'object' || change.member === null) throw new Error('no member')
        const lookup = registry.board(session)
        if (lookup.kind !== 'board') throw new Error('board not open')
        fill_board(lookup.board.events, time)
        taken = registry.workflows().take(request_id!, change.member, agent)
        return { ended: new Promise(() => {}) }
      },
      () => [{ name: 'Claude', start: 'claude', permissions: 'ask', folder: '/tmp' }],
    )
    const workflows = registry.workflows()
    const added = workflows.add({
      name: 'Read', board: made.session.id, recipe: 'Read the issues.', schedule: null,
    })
    if (!added.ok || added.workflow === undefined) throw new Error('workflow not added')
    const played = workflows.play(added.workflow.id, 'monday', { kind: 'person' })
    if (!played.ok || played.run === undefined) throw new Error('run not played')
    const run = workflows.read().runs.find((one) => one.id === played.run!.id)!
    const lookup = registry.board(made.session.id)
    if (lookup.kind !== 'board') throw new Error('board not open')
    const queued = lookup.board.events.chat().events
      .some((event) => event.request_id === played.run!.request_id)
    expect(!queued && taken === 'taken').toBe(false)
    expect(!queued && run.phase === 'started').toBe(false)
  } finally {
    registry.destroy()
  }
})
test('a renamed workflow is shown under its new name on the board it runs', () => {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  try {
    env.disk.write_atomic('whiteboard.key', new TextEncoder().encode(machine))
    const made = registry.create('Runs')
    if (made.kind !== 'created') throw new Error('board not created')
    const board = made.session.id
    let joined = 0
    agents_serve(
      Devices.open(new SimulatedDisk()),
      (session, agent, _chat, _model, _effort, _asleep, request_id) => {
        const change = registry.change_members(machine, session, `Fresh${++joined}`)
        if (typeof change !== 'object' || change.member === null) throw new Error('no member')
        registry.workflows().take(request_id!, change.member, agent)
        return { ended: new Promise(() => {}) }
      },
      () => [{ name: 'Claude', start: 'claude', permissions: 'ask', folder: '/tmp' }],
    )
    const workflows = registry.workflows()
    const one = workflows.add({ name: 'Alpha', board, recipe: 'Do it.', schedule: null })
    const two = workflows.add({ name: 'Alpha', board, recipe: 'Do it.', schedule: null })
    if (!one.ok || one.workflow === undefined) throw new Error('workflow not added')
    if (!two.ok || two.workflow === undefined) throw new Error('workflow not added')
    const played = (id: string, key: string) => {
      const run = workflows.play(id, key, { kind: 'person' })
      if (!run.ok || run.run === undefined) throw new Error('run not played')
      return run.run
    }
    const first = workflows.stop(played(one.workflow.id, 'monday').id)
    const open = played(one.workflow.id, 'tuesday')
    const third = workflows.stop(played(two.workflow.id, 'wednesday').id)
    if (first === 'not_found' || first === 'ended' || third === 'not_found' || third === 'ended') {
      throw new Error('runs not stopped')
    }
    const lookup = registry.board(board)
    if (lookup.kind !== 'board') throw new Error('board not open')
    const events = lookup.board.events
    const hash = 'a'.repeat(16)
    for (let n = 1; n <= events_count_max + 2; n++) {
      time.advance(1_000)
      const now_ms = time.now_ms()
      const id = (1_000 + n).toString(16).padStart(36, '0')
      const queued = events.queue('sketch_notify', hash, now_ms, id, {
        request_id: replay_id(now_ms, n),
        text: `fill ${n}`,
        include_sketch: false,
      })
      if (typeof queued === 'string') throw new Error(queued)
      events.stop(id, now_ms + 1)
    }
    const marked = () =>
      events.chat().events.find((e) => e.request_id === open.request_id)?.workflow?.name
    const titled = () =>
      events.asks_kept().filter((ask) => ask.workflow === true).map((ask) => ask.title).sort()
    expect(workflows.change(one.workflow.id, { name: 'Beta' }).ok).toBe(true)
    expect(marked()).toBe('Beta')
    expect(titled()).toEqual(['Alpha', 'Beta'])
    expect(workflows.change(one.workflow.id, { name: 'Beta' }).ok).toBe(true)
    expect(workflows.change(one.workflow.id, { name: 'A\u0080B' }).ok).toBe(true)
    expect(registry.summary(board) !== null).toBe(true)
    expect(titled()).toEqual(['AB', 'Alpha'])
    expect(workflows.change(one.workflow.id, { name: 'Gamma' }).ok).toBe(true)
    expect(marked()).toBe('Gamma')
    expect(titled()).toEqual(['Alpha', 'Gamma'])
  } finally {
    registry.destroy()
  }
})

test('a run whose end entry is evicted still ends from its journal', async () => {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  try {
    env.disk.write_atomic('whiteboard.key', new TextEncoder().encode(machine))
    const made = registry.create('Runs')
    if (made.kind !== 'created') throw new Error('board not created')
    const board = made.session.id
    agents_serve(
      Devices.open(new SimulatedDisk()),
      () => ({ ended: new Promise(() => {}) }),
      () => [{ name: 'Claude', start: 'claude', permissions: 'ask', folder: '/tmp' }],
    )
    const workflows = registry.workflows()
    const added = workflows.add({ name: 'Read', board, recipe: 'Read.', schedule: null })
    if (!added.ok || added.workflow === undefined) throw new Error('workflow not added')
    const played = workflows.play(added.workflow.id, 'k', { kind: 'person' })
    if (!played.ok || played.run === undefined) throw new Error('run not played')
    const joined = registry.change_members(machine, board, 'Wren')
    if (typeof joined !== 'object' || joined.member === null) throw new Error('no member')
    expect(workflows.take(played.run.request_id, joined.member, 'Claude')).toBe('taken')

    const lookup = registry.board(board)
    if (lookup.kind !== 'board') throw new Error('board not open')
    const events = lookup.board.events
    const event = events.chat().events.find((one) => one.request_id === played.run!.request_id)
    if (event === undefined || event.held_for === undefined) throw new Error('no request')
    expect(events.poll(event.held_for).map((one) => one.id)).toContain(event.id)
    expect(
      events.ack(event.id, 'received', undefined, undefined, event.held_for.id),
    ).toMatchObject({ state: 'received' })

    registry.workflows_on = () => false
    expect(
      events.ack(event.id, 'updated', 'Done.', undefined, event.held_for.id),
    ).toMatchObject({ state: 'updated' })
    await Bun.sleep(0)

    const later = time.now_ms() + 10_000
    time.advance(10_000)
    const hash = 'a'.repeat(16)
    for (let n = 1; n <= events_count_max + 2; n++) {
      const ms = later + n
      const id = (1_000 + n).toString(16).padStart(36, '0')
      const queued = events.queue('sketch_notify', hash, ms, id, {
        request_id: replay_id(ms, n),
        text: `fill ${n}`,
        include_sketch: false,
      })
      if (typeof queued === 'string') throw new Error(queued)
      events.stop(id, ms + 1)
    }

    registry.workflows_on = () => true
    workflows.pump()
    await Bun.sleep(0)
    const run = workflows.read().runs.find((one) => one.id === played.run!.id)
    expect(run).toMatchObject({ phase: 'ended', outcome: { outcome: 'done' } })
  } finally {
    registry.destroy()
  }
})

test('a failing workflows store write never exhausts the stream listeners', async () => {
  const { StorageError } = await import('./storage')
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  let registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', new TextEncoder().encode(machine))
  const made = registry.create('Runs')
  if (made.kind !== 'created') throw new Error('board not created')
  const board = made.session.id
  const key = 'b'.repeat(64)
  agents_serve(
    Devices.open(new SimulatedDisk()),
    () => ({ ended: new Promise(() => {}), take_key: key }),
    () => [{ name: 'Claude', start: 'claude', permissions: 'ask', folder: '/tmp' }],
  )
  const workflows = registry.workflows()
  const added = workflows.add({ name: 'Read', board, recipe: 'Read.', schedule: null })
  if (!added.ok || added.workflow === undefined) throw new Error('workflow not added')
  const played = workflows.play(added.workflow.id, 'k', { kind: 'person' })
  if (!played.ok || played.run === undefined) throw new Error('run not played')
  const joined = registry.change_members(machine, board, 'Wren')
  if (typeof joined !== 'object' || joined.member === null) throw new Error('no member')
  expect(workflows.take(played.run.request_id, joined.member, 'Claude', null, key)).toBe('taken')

  registry.workflows_on = () => false
  const lookup = registry.board(board)
  if (lookup.kind !== 'board') throw new Error('board not open')
  const events = lookup.board.events
  const event = events.chat().events.find((one) => one.request_id === played.run!.request_id)
  if (event === undefined || event.held_for === undefined) throw new Error('no request')
  events.poll(event.held_for)
  events.ack(event.id, 'received', undefined, undefined, event.held_for.id)
  events.ack(event.id, 'updated', 'Done.', undefined, event.held_for.id)
  registry.destroy()

  const write = env.disk.write_atomic.bind(env.disk)
  env.disk.write_atomic = (name, bytes, approval) => {
    if (name === 'workflows.state') throw new StorageError('workflows.state is full.')
    return write(name, bytes, approval)
  }
  const reopened = BoardRegistry.open(env)
  try {
    reopened.workflows_on = () => true
    const names: string[] = []
    for (let i = 0; i < 12; i++) {
      try {
        reopened.workflows()
        names.push('opened')
      } catch (error) {
        names.push(error instanceof Error ? error.constructor.name : 'other')
      }
    }
    expect(names).toEqual(Array(12).fill('StorageError'))
  } finally {
    env.disk.write_atomic = write
    reopened.destroy()
  }
})
