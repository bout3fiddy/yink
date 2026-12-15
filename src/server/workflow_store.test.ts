// Workflows end to end on simulated disks: Play queues one request on the board, a run ended
// done starts its follower with its output, a failed or stopped one starts nothing, and a
// restart or crash between any two writes starts nothing twice. See formal/Workflows.md.

import { expect, test } from 'bun:test'
import { assert } from '../shared/assert'
import { chat_item, chat_item_valid } from '../shared/board_chat'
import { run_outcome_of } from '../shared/run_outcome'
import type { BoardEvent } from '../shared/whiteboard'
import type { WorkflowState } from '../shared/workflows'
import { SimulatedCrash, SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { Prng } from '../simulation/prng'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardEvents } from './board_events'
import { BoardRegistry } from './board_registry'
import { BoardStream } from './board_stream'
import { Workflows } from './workflow_store'

const board = 'default'
const settle = () => Bun.sleep(0)

function workflows_two(registry: BoardRegistry) {
  const workflows = registry.workflows()
  const first = workflows.add({
    name: 'Read issues',
    board,
    recipe: 'List new issues.',
    trigger: { kind: 'manual' },
    active: true,
  })
  assert(first.ok && first.workflow !== undefined, 'the first is added')
  const second = workflows.add({
    name: 'Draw them',
    board,
    recipe: 'Draw the issues.',
    trigger: { kind: 'after', workflow: first.workflow.id },
    active: true,
  })
  assert(second.ok && second.workflow !== undefined, 'the second is added')
  return { workflows, first: first.workflow.id, second: second.workflow.id }
}

const requests = (registry: BoardRegistry): readonly BoardEvent[] => {
  const lookup = registry.board(board)
  assert(lookup.kind === 'board', 'the board opens')
  return lookup.board.events.chat().events
}

// The agent takes the run's request and ends it.
function agent_ends(
  registry: BoardRegistry,
  request_id: string,
  end: 'updated' | 'failed' | 'stop',
) {
  const lookup = registry.board(board)
  assert(lookup.kind === 'board', 'the board opens')
  const event = requests(registry).find((e) => e.request_id === request_id)
  assert(event !== undefined, 'the run has its request')
  lookup.board.events.poll()
  if (end === 'stop') return void lookup.board.event_stop(event.id)
  expect(lookup.board.event_ack(event.id, 'received')).toMatchObject({ state: 'received' })
  const told = end === 'updated' ? 'Three new issues.' : 'Could not reach the tracker.'
  expect(lookup.board.event_ack(event.id, end, told)).toMatchObject({ state: end })
}

const run_of = (state: WorkflowState, workflow: string) =>
  state.runs.filter((r) => r.workflow === workflow)

test('Play runs once per key, done starts its follower, a restart starts nothing', async () => {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  const { workflows, first, second } = workflows_two(registry)
  const played = workflows.play(first, 'monday')
  assert(played.ok && played.run !== undefined, 'Play is taken')
  expect(played.run.phase).toBe('started')
  expect(workflows.play(first, 'monday')).toMatchObject({ ok: true, run: { id: played.run.id } })
  expect(requests(registry).length).toBe(1)
  expect(requests(registry)[0]!.text).toStartWith('Run the workflow Read issues once')

  agent_ends(registry, played.run.request_id, 'updated')
  await settle()
  const after = workflows.read()
  expect(run_of(after, first)[0]).toMatchObject({ phase: 'ended', outcome: { outcome: 'done' } })
  const follower = run_of(after, second)
  expect(follower.length).toBe(1)
  expect(follower[0]).toMatchObject({ phase: 'started', input: 'Three new issues.' })
  expect(requests(registry).at(-1)!.text).toContain('Three new issues.')

  // A restart reads the same cursor and the same runs: nothing starts again.
  const again = BoardRegistry.open(env)
  const state = again.workflows().read()
  await settle()
  expect(state.cursor).toBe(after.cursor)
  expect(again.workflows().read().runs.length).toBe(2)
  expect(requests(again).length).toBe(2)

  agent_ends(again, follower[0]!.request_id, 'failed')
  await settle()
  expect(run_of(again.workflows().read(), second)[0]!.outcome!.outcome).toBe('failed')
  expect(again.workflows().read().runs.length).toBe(2)
})

test('a run failed or stopped starts nothing after it', async () => {
  for (const end of ['failed', 'stop'] as const) {
    const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
    const { workflows, first, second } = workflows_two(registry)
    const played = workflows.play(first, 'k')
    assert(played.ok && played.run !== undefined, 'Play is taken')
    agent_ends(registry, played.run.request_id, end)
    await settle()
    const outcome = run_of(workflows.read(), first)[0]!.outcome!.outcome
    expect(outcome).toBe(end === 'stop' ? 'stopped' : 'failed')
    expect(run_of(workflows.read(), second)).toEqual([])
    expect(requests(registry).length).toBe(1)
  }
})

test('an end the stream missed in a crash is caught up after a restart', async () => {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  const { workflows, first, second } = workflows_two(registry)
  const played = workflows.play(first, 'k')
  assert(played.ok && played.run !== undefined, 'Play is taken')

  // The journal keeps the answer; the process dies before the stream notes it.
  env.disk.on_write = (name) => {
    if (name === 'stream.state') throw new SimulatedCrash()
  }
  env.disk.write_fault_armed = false
  const kept = env.disk.read('stream.state')
  expect(() => agent_ends(registry, played.run!.request_id, 'updated')).toThrow(SimulatedCrash)
  env.disk.on_write = () => undefined
  env.disk.write_atomic('stream.state', kept!)

  const again = BoardRegistry.open(env)
  again.workflows()
  await settle()
  expect(run_of(again.workflows().read(), second).length).toBe(1)
  expect(requests(again).filter((e) => e.text?.startsWith('Run the workflow Draw')).length).toBe(1)
})

// Ids are counted across restarts, as fresh random ones never repeat.
let n = 0

// The workflows on one board's journal, with nothing between them but the disk: each write can
// be the last before a crash.
function bench(disk: SimulatedDisk, time: VirtualTime, on = () => true) {
  const events = BoardEvents.open(disk)
  const stream = new BoardStream(disk)
  stream.open(time.now_ms())
  events.observed_by((list) => stream.observe(board, list, time.now_ms()))
  const find = (request_id: string) => events.chat().events.find((e) => e.request_id === request_id)
  const workflows = new Workflows(disk, stream, {
    start: (run, workflow, text) => {
      const id = `00000000-0000-4000-8000-${(++n).toString(16).padStart(12, '0')}`
      const mark = { id: workflow.id, name: workflow.name }
      const request = { request_id: run.request_id, text, include_sketch: false, workflow: mark }
      const made = events.queue('sketch_notify', 'a'.repeat(16), time.now_ms(), id, request)
      return typeof made === 'string' && made !== 'expired' ? made : 'queued'
    },
    stop: (_, request_id) => void events.stop(find(request_id)!.id, time.now_ms()),
    journal: (_, request_id) => {
      const event = find(request_id)
      return event === undefined ? 'missing' : (run_outcome_of(event, time.now_ms()) ?? 'open')
    },
    open: () => void stream.observe(board, events.chat().events, time.now_ms()),
    on,
    now_ms: () => time.now_ms(),
    zone: () => 0,
    ids: () => {
      const k = (++n).toString(16).padStart(12, '0')
      const t = time.now_ms().toString(16).padStart(12, '0')
      const request_id = `${t.slice(0, 8)}-${t.slice(8)}-7000-8000-${k}`
      return { id: k.padStart(16, 'f'), request_id }
    },
  })
  return { events, workflows }
}

for (const crash of ['before the request', 'after the request', 'before the cursor']) {
  test(`a follower decided starts once with a crash ${crash}`, () => {
    const disk = new SimulatedDisk()
    const time = new VirtualTime()
    const host = bench(disk, time)
    const a = host.workflows.add({
      name: 'A',
      board,
      recipe: 'a',
      trigger: { kind: 'manual' },
      active: true,
    })
    assert(a.ok && a.workflow !== undefined, 'added')
    host.workflows.add({
      name: 'B',
      board,
      recipe: 'b',
      trigger: { kind: 'after', workflow: a.workflow.id },
      active: true,
    })
    const played = host.workflows.play(a.workflow.id, 'k')
    assert(played.ok && played.run !== undefined, 'played')
    expect(played.run.outcome).toBeNull()
    const event = host.events.chat().events[0]!
    host.events.poll()
    host.events.ack(event.id, 'received')
    host.events.ack(event.id, 'updated', 'Done.')

    let writes = 0
    disk.on_write = (name) => {
      writes++
      if (crash === 'after the request' && name === 'events.state') throw new SimulatedCrash()
      if (crash === 'before the request' && name === 'workflows.state' && writes === 1) {
        disk.write_fault_armed = true
      }
    }
    if (crash === 'before the cursor') disk.write_fault_armed = true
    // A journal that cannot tell whether it was written ends the process too (an assertion).
    expect(() => host.workflows.pump()).toThrow()
    disk.on_write = () => undefined
    disk.revive()

    const again = bench(disk, time)
    again.workflows.recover()
    again.workflows.recover()
    const runs = again.workflows.read().runs
    const followers = runs.filter((r) => r.cause === `run:${played.run!.id}`)
    expect(followers.length).toBe(1)
    expect(followers[0]!.phase).toBe('started')
    const asked = again.events
      .chat()
      .events.filter((e) => e.request_id === followers[0]!.request_id)
    expect(asked.length).toBe(1)
  })
}

// Seeded: Plays, agents ending runs every way, pumps, and crashes at any write, then restart.
// No run is queued twice, nothing follows a run that did not end done, and once the host
// keeps running every done run in a chain has its follower.
function chain_bench(disk: SimulatedDisk, time: VirtualTime) {
  const host = bench(disk, time)
  const read = host.workflows.read()
  if (read.workflows.length > 0) return { ...host, first: read.workflows[0]!.id }
  const a = host.workflows.add({
    name: 'A',
    board,
    recipe: 'a',
    trigger: { kind: 'manual' },
    active: true,
  })
  assert(a.ok && a.workflow !== undefined, 'added')
  const b = host.workflows.add({
    name: 'B',
    board,
    recipe: 'b',
    trigger: { kind: 'after', workflow: a.workflow.id },
    active: true,
  })
  assert(b.ok && b.workflow !== undefined, 'added')
  host.workflows.add({
    name: 'C',
    board,
    recipe: 'c',
    trigger: { kind: 'after', workflow: b.workflow.id },
    active: true,
  })
  return { ...host, first: a.workflow.id }
}

function agent_step(events: BoardEvents, prng: Prng, now_ms: number) {
  events.poll()
  const open = events.chat().events.filter((e) => e.state !== 'updated' && e.state !== 'failed')
  if (open.length === 0) return
  const event = open[prng.below(open.length)]!
  const end = prng.below(3)
  if (end === 2) return void events.stop(event.id, now_ms)
  if (event.state === 'queued') events.ack(event.id, 'received')
  events.ack(event.id, end === 0 ? 'updated' : 'failed', end === 0 ? 'Done.' : 'No.')
}

function invariants(state: WorkflowState, events: BoardEvents) {
  const causes = state.runs.map((r) => `${r.workflow} ${r.cause}`)
  expect(new Set(causes).size).toBe(causes.length)
  for (const run of state.runs) {
    expect(run.chain).not.toContain(run.workflow)
    if (!run.cause.startsWith('run:')) continue
    const up = state.runs.find((r) => `run:${r.id}` === run.cause)
    if (up !== undefined) expect(up.outcome?.outcome).toBe('done')
  }
  for (const event of events.chat().events) {
    expect(state.runs.filter((r) => r.request_id === event.request_id).length).toBe(1)
  }
}

for (let seed = 1; seed <= 24; seed++) {
  test(`workflows hold their promises through crashes, seed ${seed}`, () => {
    const prng = new Prng(seed)
    const disk = new SimulatedDisk()
    disk.dies_on_fault = true
    const time = new VirtualTime()
    let host = chain_bench(disk, time)
    for (let step = 0; step < 40; step++) {
      time.run_next(time.now_ms() + 1000)
      const roll = prng.below(10)
      if (roll === 0) disk.write_fault_armed = true
      try {
        if (roll < 3) host.workflows.play(host.first, `k${prng.below(4)}`)
        else if (roll < 7) agent_step(host.events, prng, time.now_ms())
        else host.workflows.pump()
      } catch (error) {
        if (!disk.dead && !(error instanceof SimulatedCrash)) throw error
      }
      if (disk.dead || disk.write_fault_armed) {
        disk.revive()
        host = chain_bench(disk, time)
        host.workflows.recover()
      }
      invariants(host.workflows.read(), host.events)
    }
    host.workflows.recover()
    const state = host.workflows.read()
    invariants(state, host.events)
    for (const run of state.runs) {
      const follows = state.workflows.some(
        (w) => w.trigger.kind === 'after' && w.trigger.workflow === run.workflow,
      )
      if (run.outcome?.outcome !== 'done' || !follows) continue
      expect(state.runs.some((r) => r.cause === `run:${run.id}`)).toBe(true)
    }
  })
}

function chain_two(host: ReturnType<typeof bench>) {
  const a = host.workflows.add({ name: 'A', board, recipe: 'a', trigger: { kind: 'manual' },
    active: true })
  assert(a.ok && a.workflow !== undefined, 'added')
  const b = host.workflows.add({ name: 'B', board, recipe: 'b',
    trigger: { kind: 'after', workflow: a.workflow.id }, active: true })
  assert(b.ok && b.workflow !== undefined, 'added')
  return { a: a.workflow.id, b: b.workflow.id }
}

function answer(events: BoardEvents, request_id: string, message = 'Done.') {
  events.poll()
  const event = events.chat().events.find((e) => e.request_id === request_id)!
  events.ack(event.id, 'received')
  events.ack(event.id, 'updated', message)
}

test('switched off while running, nothing more starts; switched on, it does', () => {
  let on = true
  const host = bench(new SimulatedDisk(), new VirtualTime(), () => on)
  const { a, b } = chain_two(host)
  const played = host.workflows.play(a, 'k')
  assert(played.ok && played.run !== undefined, 'played')
  on = false
  answer(host.events, played.run.request_id)
  host.workflows.pump()
  expect(host.workflows.read().runs.filter((r) => r.workflow === b)).toEqual([])
  expect(host.events.chat().events.length).toBe(1)
  on = true
  host.workflows.pump()
  expect(host.workflows.read().runs.find((r) => r.workflow === b)?.phase).toBe('started')
  expect(host.events.chat().events.length).toBe(2)
})

test('a run is marked as the workflow in the chat, not as the person', () => {
  const host = bench(new SimulatedDisk(), new VirtualTime())
  const { a } = chain_two(host)
  host.workflows.play(a, 'k')
  const event = host.events.chat().events[0]!
  expect(event.workflow).toEqual({ id: a, name: 'A' })

  // The chat a page reads carries the mark through, checked as the page checks it.
  const item = chat_item(event)
  expect(item.workflow).toEqual({ id: a, name: 'A' })
  expect(chat_item_valid(item)).toBe(true)
  expect(chat_item_valid({ ...item, workflow: { id: a } })).toBe(false)
})

test('Stop ends a run stopped, and nothing follows it', () => {
  const host = bench(new SimulatedDisk(), new VirtualTime())
  const { a, b } = chain_two(host)
  const played = host.workflows.play(a, 'k')
  assert(played.ok && played.run !== undefined, 'played')
  expect(host.workflows.stop(played.run.id)).toMatchObject({ id: played.run.id })
  host.workflows.pump()
  const runs = host.workflows.read().runs
  expect(runs[0]!.outcome?.outcome).toBe('stopped')
  expect(runs.filter((r) => r.workflow === b)).toEqual([])
  expect(host.workflows.stop(played.run.id)).toBe('ended')
})

test('a damaged stream begins again, and open runs are read from the journal', () => {
  const disk = new SimulatedDisk()
  const time = new VirtualTime()
  const host = bench(disk, time)
  const { a, b } = chain_two(host)
  const played = host.workflows.play(a, 'k')
  assert(played.ok && played.run !== undefined, 'played')

  // The answer is in the journal, but the stream file it went to is damaged before it is read.
  disk.on_write = (name) => {
    if (name === 'stream.state') throw new SimulatedCrash()
  }
  expect(() => answer(host.events, played.run!.request_id, 'Two found.')).toThrow()
  disk.on_write = () => undefined
  disk.write_atomic('stream.state', new TextEncoder().encode('damaged'))

  const again = bench(disk, time)
  again.workflows.recover()
  const runs = again.workflows.read().runs
  expect(runs.find((r) => r.workflow === a)?.outcome?.outcome).toBe('done')
  const followed = runs.find((r) => r.workflow === b)
  expect(followed).toMatchObject({ phase: 'started', input: 'Two found.' })
})

test('a board removed takes its workflows; one another board follows is refused', async () => {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  const made = [registry.create('Reading'), registry.create('Writing')]
  const [reading, writing] = made.map((m) => (m.kind === 'created' ? m.session.id : ''))
  const workflows = registry.workflows()
  const read = workflows.add({ name: 'Read', board: reading!, recipe: 'Read.',
    trigger: { kind: 'manual' }, active: true })
  assert(read.ok && read.workflow !== undefined, 'added')
  const write = workflows.add({ name: 'Write', board: writing!, recipe: 'Write.',
    trigger: { kind: 'after', workflow: read.workflow.id }, active: true })
  assert(write.ok && write.workflow !== undefined, 'added')
  workflows.play(read.workflow.id, 'k')
  await settle()

  expect(registry.remove(reading!)).toEqual({ following: [write.workflow] })
  expect(registry.find(reading!)).not.toBeNull()
  expect(workflows.remove(write.workflow.id).ok).toBe(true)
  expect(registry.remove(reading!)).toBe('removed')
  const left = registry.workflows().read()
  expect(left.workflows).toEqual([])
  expect(left.runs).toEqual([])
})
