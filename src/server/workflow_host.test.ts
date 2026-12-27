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
