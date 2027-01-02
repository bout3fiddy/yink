import { afterAll, expect, test } from 'bun:test'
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
import { schedule_ended } from '../shared/workflow_schedule'
import type { BoardMember } from '../shared/board_member'
import type { Run, WorkflowThinking } from '../shared/workflows'
import { Devices } from './devices'
import { agents_serve } from './http_agents'
import { Workflows, model_always, workflow_take_ms } from './workflow_store'

const board = 'default'
const settle = () => Bun.sleep(0)

const you = { kind: 'person' } as const
const agent = { kind: 'agent', name: 'Claude' } as const

let joined = 0
const machine = 'a'.repeat(64)

function board_staffed(registry: BoardRegistry, disk: SimulatedDisk): string {
  disk.write_atomic('whiteboard.key', new TextEncoder().encode(machine))
  const made = registry.create('Runs')
  assert(made.kind === 'created', 'the board is made')
  const id = made.session.id
  agents_serve(
    Devices.open(new SimulatedDisk()),
    (session, agent, _chat, _model, _effort, _asleep, request_id) => {
      const label = `Fresh${++joined}`
      const change = registry.change_members(machine, session, label)
      assert(typeof change === 'object' && change.member !== null, 'the agent joins')
      expect(registry.workflows().take(request_id!, change.member, agent)).toBe('taken')
      return { ended: new Promise(() => {}) }
    },
    () => [{ name: 'Claude', start: 'claude', permissions: 'ask', folder: '/tmp' }],
  )
  return id
}

const agents_none = () =>
  agents_serve(
    Devices.open(new SimulatedDisk()),
    () => ({ ended: new Promise(() => {}) }),
    () => [],
  )

afterAll(agents_none)

function workflows_two(registry: BoardRegistry, on = board) {
  const workflows = registry.workflows()
  const first = workflows.add({
    name: 'Read issues',
    board: on,
    recipe: 'List new issues.',
    schedule: null,
  })
  assert(first.ok && first.workflow !== undefined, 'the first is added')
  const second = workflows.add({
    name: 'Draw them',
    board: on,
    recipe: 'Draw the issues.',
    schedule: null,
  })
  assert(second.ok && second.workflow !== undefined, 'the second is added')
  return { workflows, first: first.workflow.id, second: second.workflow.id }
}

const requests = (registry: BoardRegistry, on: string): readonly BoardEvent[] => {
  const lookup = registry.board(on)
  assert(lookup.kind === 'board', 'the board opens')
  return lookup.board.events.chat().events
}

function agent_ends(
  registry: BoardRegistry,
  on: string,
  request_id: string,
  end: 'updated' | 'failed' | 'stop',
) {
  const lookup = registry.board(on)
  assert(lookup.kind === 'board', 'the board opens')
  const event = requests(registry, on).find((e) => e.request_id === request_id)
  assert(event?.held_for !== undefined, 'the run has its request, held for its agent')
  const taker = event.held_for.id
  expect(lookup.board.events.poll(event.held_for).map((e) => e.id)).toContain(event.id)
  if (end === 'stop') return void lookup.board.event_stop(event.id)
  const ack = (state: 'received' | 'updated' | 'failed', told?: string) =>
    lookup.board.events.ack(event.id, state, told, undefined, taker)
  expect(ack('received')).toMatchObject({ state: 'received' })
  const told = end === 'updated' ? 'Three new issues.' : 'Could not reach the tracker.'
  expect(ack(end, told)).toMatchObject({ state: end })
}

const run_of = (state: WorkflowState, workflow: string) =>
  state.runs.filter((r) => r.workflow === workflow)

test('a play runs once per key, whoever plays it, and a restart starts nothing', async () => {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  const on = board_staffed(registry, env.disk)
  const { workflows, first, second } = workflows_two(registry, on)
  const played = workflows.play(first, 'monday', you)
  assert(played.ok && played.run !== undefined, 'Play is taken')
  expect(played.run).toMatchObject({ phase: 'started', by: you, agent: `Fresh${joined}` })
  expect(workflows.play(first, 'monday', agent)).toMatchObject({ run: { id: played.run.id } })
  expect(requests(registry, on).length).toBe(1)
  expect(requests(registry, on)[0]!.text).toStartWith('Run the workflow Read issues once')
  expect(requests(registry, on)[0]!.held_for?.label).toBe(`Fresh${joined}`)

  const next = workflows.play(second, 'after-read', agent)
  expect(next).toMatchObject({ ok: true, run: { by: agent, phase: 'started' } })
  agent_ends(registry, on, played.run.request_id, 'updated')
  await settle()
  const after = workflows.read()
  expect(run_of(after, first)[0]).toMatchObject({ phase: 'ended', outcome: { outcome: 'done' } })

  const again = BoardRegistry.open(env)
  const state = again.workflows().read()
  await settle()
  expect(state.cursor).toBe(after.cursor)
  expect(again.workflows().read().runs.length).toBe(2)
  expect(requests(again, on).length).toBe(2)
})

test('a run ended failed or stopped takes that outcome', async () => {
  for (const end of ['failed', 'stop'] as const) {
    const env = registry_environment_simulated(new VirtualTime())
    const registry = BoardRegistry.open(env)
    const on = board_staffed(registry, env.disk)
    const { workflows, first } = workflows_two(registry, on)
    const played = workflows.play(first, 'k', you)
    assert(played.ok && played.run !== undefined, 'Play is taken')
    agent_ends(registry, on, played.run.request_id, end)
    await settle()
    const outcome = run_of(workflows.read(), first)[0]!.outcome!.outcome
    expect(outcome).toBe(end === 'stop' ? 'stopped' : 'failed')
    expect(requests(registry, on).length).toBe(1)
  }
})

test('an end the stream missed in a crash is caught up after a restart', async () => {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  const on = board_staffed(registry, env.disk)
  const { workflows, first } = workflows_two(registry, on)
  const played = workflows.play(first, 'k', you)
  assert(played.ok && played.run !== undefined, 'Play is taken')

  env.disk.on_write = (name) => {
    if (name === 'stream.state') throw new SimulatedCrash()
  }
  env.disk.write_fault_armed = false
  const kept = env.disk.read('stream.state')
  expect(() => agent_ends(registry, on, played.run!.request_id, 'updated')).toThrow(SimulatedCrash)
  env.disk.on_write = () => undefined
  env.disk.write_atomic('stream.state', kept!)

  const again = BoardRegistry.open(env)
  again.workflows()
  await settle()
  expect(run_of(again.workflows().read(), first)[0]!.outcome!.outcome).toBe('done')
})

let n = 0

type Launched = { run: Run; thinking: WorkflowThinking | null }

function bench(
  disk: SimulatedDisk,
  time: VirtualTime,
  on = () => true,
  launch: (run: Run, thinking: WorkflowThinking | null) => string = () => 'launched',
  takes = true,
) {
  const events = BoardEvents.open(disk)
  const launched: Launched[] = []
  const stream = new BoardStream(disk)
  stream.open(time.now_ms())
  events.observed_by((list) => stream.observe(board, list, time.now_ms()))
  const find = (request_id: string) => events.chat().events.find((e) => e.request_id === request_id)
  const workflows = new Workflows(disk, stream, {
    start: (run, workflow, text, held_for) => {
      const id = `00000000-0000-4000-8000-${(++n).toString(16).padStart(12, '0')}`
      const mark = { id: workflow.id, name: workflow.name }
      const request = {
        request_id: run.request_id,
        text,
        include_sketch: false,
        workflow: mark,
        held_for,
      }
      const made = events.queue('sketch_notify', 'a'.repeat(16), time.now_ms(), id, request)
      if (typeof made !== 'string' && made.held_for?.id !== held_for.id) return 'taken'
      return typeof made === 'string' && made !== 'expired' ? made : 'queued'
    },
    launch: (run, thinking) => {
      launched.push({ run, thinking })
      const said = launch(run, thinking)
      const label = `Fresh${++joined}`
      const member = { id: `m-${'0'.repeat(14)}${joined.toString(16).padStart(2, '0')}-1`, label }
      const name = thinking?.agent ?? 'Claude'
      if (said === 'launched' && takes) workflows.take(run.request_id, member, name)
      return said
    },
    agent_default: () => 'Claude',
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
  return { events, workflows, launched }
}

function one(host: ReturnType<typeof bench>, name = 'A') {
  const added = host.workflows.add({ name, board, recipe: name.toLowerCase(), schedule: null })
  assert(added.ok && added.workflow !== undefined, 'added')
  return added.workflow.id
}

for (const crash of ['before the run', 'at the request', 'before it is started']) {
  test(`a play retried starts once with a crash ${crash}`, () => {
    const disk = new SimulatedDisk()
    const time = new VirtualTime()
    const host = bench(disk, time)
    const a = one(host)
    let runs_written = 0
    disk.on_write = (name) => {
      if (name === 'workflows.state') runs_written++
      if (crash === 'at the request' && name === 'events.state') {
        disk.dead = true
        throw new SimulatedCrash()
      }
      if (crash === 'before it is started' && runs_written === 2) throw new SimulatedCrash()
    }
    if (crash === 'before the run') disk.write_fault_armed = true
    expect(() => host.workflows.play(a, 'k', agent)).toThrow()
    disk.on_write = () => undefined
    disk.revive()

    const again = bench(disk, time)
    again.workflows.recover()
    const played = again.workflows.play(a, 'k', agent)
    assert(played.ok && played.run !== undefined, 'played')
    again.workflows.recover()
    const runs = again.workflows.read().runs
    expect(runs.length).toBe(1)
    expect(runs[0]).toMatchObject({ phase: 'started', by: agent })
    const asked = again.events.chat().events.filter((e) => e.request_id === runs[0]!.request_id)
    expect(asked.length).toBe(1)
  })
}

function pair_bench(disk: SimulatedDisk, time: VirtualTime) {
  const host = bench(disk, time)
  const read = host.workflows.read()
  if (read.workflows.length > 0) return { ...host, ids: read.workflows.map((w) => w.id) }
  return { ...host, ids: [one(host, 'A'), one(host, 'B')] }
}

function agent_step(events: BoardEvents, prng: Prng, now_ms: number) {
  const open = events.chat().events.filter((e) => e.state !== 'updated' && e.state !== 'failed')
  if (open.length === 0) return
  const event = open[prng.below(open.length)]!
  const end = prng.below(3)
  if (end === 2) return void events.stop(event.id, now_ms)
  const taker = event.held_for!
  if (event.state === 'queued') events.poll(taker)
  if (event.state === 'queued') events.ack(event.id, 'received', undefined, undefined, taker.id)
  const said = end === 0 ? 'Done.' : 'No.'
  events.ack(event.id, end === 0 ? 'updated' : 'failed', said, undefined, taker.id)
}

function invariants(state: WorkflowState, events: BoardEvents) {
  const causes = state.runs.map((r) => `${r.workflow} ${r.cause}`)
  expect(new Set(causes).size).toBe(causes.length)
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
    let host = pair_bench(disk, time)
    for (let step = 0; step < 40; step++) {
      time.run_next(time.now_ms() + 1000)
      const roll = prng.below(10)
      if (roll === 0) disk.write_fault_armed = true
      try {
        const who = prng.below(2) === 0 ? you : agent
        const id = host.ids[prng.below(2)]!
        if (roll < 3) host.workflows.play(id, `k${prng.below(4)}`, who)
        else if (roll < 7) agent_step(host.events, prng, time.now_ms())
        else host.workflows.pump()
      } catch (error) {
        if (!disk.dead && !(error instanceof SimulatedCrash)) throw error
      }
      if (disk.dead || disk.write_fault_armed) {
        disk.revive()
        host = pair_bench(disk, time)
        host.workflows.recover()
      }
      invariants(host.workflows.read(), host.events)
    }
    host.workflows.recover()
    invariants(host.workflows.read(), host.events)
  })
}

function answer(events: BoardEvents, request_id: string, message = 'Done.') {
  const event = events.chat().events.find((e) => e.request_id === request_id)!
  const taker = event.held_for!
  events.poll(taker)
  events.ack(event.id, 'received', undefined, undefined, taker.id)
  events.ack(event.id, 'updated', message, undefined, taker.id)
}

const daily_at = (minute: number) =>
  ({ days: [0, 1, 2, 3, 4, 5, 6], minute, from: null, until: null, on: true }) as const

test('switched off while running, nothing more starts; switched on, it does', () => {
  let on = true
  const time = new VirtualTime()
  const host = bench(new SimulatedDisk(), time, () => on)
  const added = host.workflows.add({
    name: 'Daily',
    board,
    recipe: 'd',
    schedule: daily_at(0),
  })
  assert(added.ok && added.workflow !== undefined, 'added')
  on = false
  time.run_next(time.now_ms() + 25 * 60 * 60_000)
  host.workflows.pump()
  expect(host.workflows.read().runs).toEqual([])
  expect(host.events.chat().events.length).toBe(0)
  on = true
  host.workflows.pump()
  expect(host.workflows.read().runs).toMatchObject([{ phase: 'started', by: { kind: 'schedule' } }])
  expect(host.events.chat().events.length).toBe(1)
})

test('a scheduled workflow runs once per due time, and can still be played', () => {
  const time = new VirtualTime()
  const host = bench(new SimulatedDisk(), time)
  const added = host.workflows.add({
    name: 'Daily',
    board,
    recipe: 'd',
    schedule: daily_at(0),
  })
  assert(added.ok && added.workflow !== undefined, 'added')
  const id = added.workflow.id
  expect(host.workflows.play(id, 'now', you)).toMatchObject({ run: { by: you } })

  time.run_next(time.now_ms() + 3 * 24 * 60 * 60_000)
  host.workflows.pump()
  host.workflows.pump()
  const runs = host.workflows.read().runs.filter((r) => r.by.kind === 'schedule')
  expect(runs.length).toBe(1)
  const schedule = host.workflows.read().workflows[0]!.schedule!
  expect(schedule.due_ms).toBeGreaterThan(time.now_ms())

  const off = host.workflows.change(id, { scheduled: false })
  expect(off).toMatchObject({ ok: true, workflow: { schedule: { on: false, minute: 0 } } })
  time.run_next(time.now_ms() + 3 * 24 * 60 * 60_000)
  host.workflows.pump()
  expect(host.workflows.read().runs.length).toBe(2)

  const on = host.workflows.change(id, { scheduled: true })
  assert(on.ok && on.workflow?.schedule !== undefined && on.workflow.schedule !== null, 'on')
  expect(on.workflow.schedule).toMatchObject({ on: true, minute: 0, days: daily_at(0).days })
  expect(on.workflow.schedule.due_ms).toBeGreaterThan(time.now_ms())
  host.workflows.pump()
  expect(host.workflows.read().runs.length).toBe(2)
})

test('a schedule runs only inside its window, and a time missed inside it runs once', () => {
  const time = new VirtualTime()
  const day = 24 * 60 * 60_000
  const date = (ms: number) => new Date(ms).toISOString().slice(0, 10)
  const host = bench(new SimulatedDisk(), time)
  const from = date(time.now_ms() + 3 * day)
  const until = date(time.now_ms() + 5 * day)
  const added = host.workflows.add({
    name: 'Window',
    board,
    recipe: 'w',
    schedule: { ...daily_at(12 * 60), from, until },
  })
  assert(added.ok && added.workflow !== undefined, 'added')
  const scheduled = () => host.workflows.read().runs.filter((r) => r.by.kind === 'schedule')
  for (let n = 0; n < 2; n++) {
    time.run_next(time.now_ms() + day)
    host.workflows.pump()
  }
  expect(scheduled()).toEqual([])

  time.run_next(time.now_ms() + 2 * day)
  host.workflows.pump()
  expect(scheduled().length).toBe(1)
  for (let n = 0; n < 3; n++) {
    time.run_next(time.now_ms() + day)
    host.workflows.pump()
  }
  expect(scheduled().length).toBe(2)
  const at = host.workflows.read().workflows[0]!.schedule!
  expect(schedule_ended(at, time.now_ms(), () => 0)).toBe(true)

  expect(host.workflows.play(added.workflow.id, 'late', you)).toMatchObject({ ok: true })
})

test('a run is marked as the workflow in the chat, not as the person', () => {
  const host = bench(new SimulatedDisk(), new VirtualTime())
  const a = one(host)
  host.workflows.play(a, 'k', you)
  const event = host.events.chat().events[0]!
  expect(event.workflow).toEqual({ id: a, name: 'A' })

  const item = chat_item(event)
  expect(item.workflow).toEqual({ id: a, name: 'A' })
  expect(chat_item_valid(item)).toBe(true)
  expect(chat_item_valid({ ...item, workflow: { id: a } })).toBe(false)
})

test('Stop ends a run stopped', () => {
  const host = bench(new SimulatedDisk(), new VirtualTime())
  const a = one(host)
  const played = host.workflows.play(a, 'k', you)
  assert(played.ok && played.run !== undefined, 'played')
  expect(host.workflows.stop(played.run.id)).toMatchObject({ id: played.run.id })
  host.workflows.pump()
  expect(host.workflows.read().runs[0]!.outcome?.outcome).toBe('stopped')
  expect(host.workflows.stop(played.run.id)).toBe('ended')
})

test('a damaged stream begins again, and open runs are read from the journal', () => {
  const disk = new SimulatedDisk()
  const time = new VirtualTime()
  const host = bench(disk, time)
  const a = one(host)
  const played = host.workflows.play(a, 'k', you)
  assert(played.ok && played.run !== undefined, 'played')

  disk.on_write = (name) => {
    if (name === 'stream.state') throw new SimulatedCrash()
  }
  expect(() => answer(host.events, played.run!.request_id, 'Two found.')).toThrow()
  disk.on_write = () => undefined
  disk.write_atomic('stream.state', new TextEncoder().encode('damaged'))

  const again = bench(disk, time)
  again.workflows.recover()
  const run = again.workflows.read().runs[0]
  expect(run).toMatchObject({ phase: 'ended', outcome: { outcome: 'done', output: 'Two found.' } })
})

test('a board removed takes its workflows and their runs', async () => {
  agents_none()
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  const made = registry.create('Reading')
  const reading = made.kind === 'created' ? made.session.id : ''
  const workflows = registry.workflows()
  const read = workflows.add({ name: 'Read', board: reading, recipe: 'Read.', schedule: null })
  assert(read.ok && read.workflow !== undefined, 'added')
  workflows.play(read.workflow.id, 'k', you)
  await settle()

  expect(registry.remove(reading)).toBe('removed')
  const left = registry.workflows().read()
  expect(left.workflows).toEqual([])
  expect(left.runs).toEqual([])
})

const opus: WorkflowThinking = { agent: 'Claude', model: 'opus', effort: 'high' }
const fresh: BoardMember = { id: 'm-00000000000000aa-1', label: 'Wren' }
const second: BoardMember = { id: 'm-00000000000000bb-2', label: 'Moss' }
const board_agent: BoardMember = { id: 'm-00000000000000cc-3', label: 'Fern' }

function own(host: ReturnType<typeof bench>) {
  const added = host.workflows.add({
    name: 'Own',
    board,
    recipe: 'o',
    schedule: null,
    thinking: opus,
  })
  assert(added.ok && added.workflow !== undefined, 'added')
  expect(added.workflow.thinking).toEqual(opus)
  return added.workflow.id
}

test('pressing Run again while a run is starting adds nothing, and after it may', () => {
  const host = bench(new SimulatedDisk(), new VirtualTime(), () => true, undefined, false)
  const id = own(host)
  const played = host.workflows.play(id, 'one', you)
  assert(played.ok && played.run !== undefined, 'played')
  for (const key of ['two', 'three']) {
    expect(host.workflows.play(id, key, you)).toMatchObject({ ok: false, code: 'starting' })
  }
  expect(host.workflows.play(id, 'one', you)).toMatchObject({ run: { id: played.run.id } })
  expect(host.launched.length).toBe(1)
  expect(host.workflows.play(id, 'theirs', agent)).toMatchObject({ ok: true, run: { by: agent } })

  expect(host.workflows.take(played.run.request_id, fresh, 'Claude')).toBe('taken')
  const later = host.workflows.play(id, 'two', you)
  expect(later).toMatchObject({ ok: true, run: { phase: 'starting', cause: 'play:two' } })
  expect(host.workflows.play(own(host), 'k', you)).toMatchObject({ ok: true })
})

test('a run of its own model starts an agent, which alone takes it, once', () => {
  const time = new VirtualTime()
  const host = bench(new SimulatedDisk(), time, () => true, undefined, false)
  const id = own(host)
  const played = host.workflows.play(id, 'k', you)
  assert(played.ok && played.run !== undefined, 'played')

  expect(played.run).toMatchObject({ phase: 'starting', by: you })
  expect(host.events.chat().events.length).toBe(0)
  expect(host.launched).toMatchObject([{ run: { id: played.run.id }, thinking: opus }])
  host.workflows.pump()
  expect(host.launched.length).toBe(1)

  const request_id = played.run.request_id
  expect(host.workflows.take(request_id, fresh, 'ChatGPT')).toBe('refused')
  expect(host.workflows.take(request_id, fresh, 'Claude')).toBe('taken')
  expect(host.workflows.take(request_id, second, 'Claude')).toBe('refused')
  const run = host.workflows.read().runs[0]!
  expect(run).toMatchObject({ phase: 'started', by: you, agent: 'Wren' })
  const queued = host.events.chat().events
  expect(queued.length).toBe(1)
  expect(queued[0]!.held_for).toEqual(fresh)

  host.events.staffed([board_agent, fresh], () => true)
  expect(host.events.eligible(board_agent.id, true)).toEqual([])
  expect(host.events.eligible(fresh.id, true).map((e) => e.request_id)).toEqual([request_id])
  const plain = one(host, 'Plain')
  const waits = host.workflows.play(plain, 'k', you)
  expect(waits).toMatchObject({ run: { phase: 'starting' } })
  expect(host.launched.at(-1)).toMatchObject({ thinking: null })
  expect(host.events.eligible(board_agent.id, true)).toEqual([])
  expect(host.events.eligible(fresh.id, true).map((e) => e.request_id)).toEqual([request_id])

  assert(waits.ok && waits.run !== undefined, 'played')
  expect(host.workflows.take(waits.run.request_id, second, 'ChatGPT')).toBe('refused')
  expect(host.workflows.take(waits.run.request_id, second, 'Claude')).toBe('taken')
  expect(host.workflows.read().runs.at(-1)).toMatchObject({ phase: 'started', agent: 'Moss' })

  expect(host.events.poll(fresh).map((e) => e.request_id)).toEqual([request_id])
  const taken = host.events.chat().events.find((e) => e.request_id === request_id)!
  expect(taken.claim).toEqual(fresh)
  host.events.ack(taken.id, 'received', undefined, undefined, fresh.id)
  host.events.ack(taken.id, 'updated', 'Done.', undefined, fresh.id)
  host.workflows.pump()
  expect(host.workflows.read().runs[0]).toMatchObject({ outcome: { outcome: 'done' } })
})

test('a run of its own model no agent takes in time fails, and one not started too', () => {
  const time = new VirtualTime()
  const host = bench(new SimulatedDisk(), time, () => true, undefined, false)
  const played = host.workflows.play(own(host), 'k', you)
  assert(played.ok && played.run !== undefined, 'played')
  time.run_next(time.now_ms() + workflow_take_ms)
  host.workflows.pump()
  expect(host.workflows.read().runs[0]).toMatchObject({
    phase: 'ended',
    outcome: { outcome: 'failed', output: 'No agent took the run in time.' },
  })
  expect(host.workflows.take(played.run.request_id, fresh, 'Claude')).toBe('refused')
  expect(host.events.chat().events.length).toBe(0)

  const gone = bench(
    new SimulatedDisk(),
    time,
    () => true,
    () => 'Claude is not set up.',
  )
  const failed = gone.workflows.play(own(gone), 'k', you)
  expect(failed).toMatchObject({
    run: { phase: 'ended', outcome: { outcome: 'failed', output: 'Claude is not set up.' } },
  })
})

test('a run of its own model is taken by no one while the flag is off', () => {
  let on = true
  const host = bench(new SimulatedDisk(), new VirtualTime(), () => on, undefined, false)
  const played = host.workflows.play(own(host), 'k', you)
  assert(played.ok && played.run !== undefined, 'played')
  on = false
  expect(host.workflows.take(played.run.request_id, fresh, 'Claude')).toBe('refused')
  expect(host.events.chat().events.length).toBe(0)
})

test('a run of its own model taken before a crash starts once, with no agent started again', () => {
  const disk = new SimulatedDisk()
  const time = new VirtualTime()
  const host = bench(disk, time, () => true, undefined, false)
  const played = host.workflows.play(own(host), 'k', you)
  assert(played.ok && played.run !== undefined, 'played')

  disk.on_write = (name) => {
    if (name === 'workflows.state') throw new SimulatedCrash()
  }
  expect(() => host.workflows.take(played.run!.request_id, fresh, 'Claude')).toThrow()
  disk.on_write = () => undefined
  disk.revive()

  const again = bench(disk, time, () => true, undefined, false)
  again.workflows.recover()
  expect(again.launched).toEqual([])
  expect(again.workflows.read().runs[0]).toMatchObject({ phase: 'started', by: you })
  expect(again.workflows.take(played.run.request_id, second, 'Claude')).toBe('refused')
  expect(again.events.chat().events.map((e) => e.held_for)).toEqual([fresh])

  const kept = new SimulatedDisk()
  const before = bench(kept, time, () => true, undefined, false)
  const waiting = before.workflows.play(own(before), 'k', you)
  assert(waiting.ok && waiting.run !== undefined, 'played')
  const after = bench(kept, time, () => true, undefined, false)
  after.workflows.recover()
  expect(after.launched).toMatchObject([{ run: { id: waiting.run.id } }])
  expect(after.workflows.take(waiting.run.request_id, second, 'Claude')).toBe('taken')
})

test('a run held for an agent that left before taking it fails, saying so', () => {
  const host = bench(new SimulatedDisk(), new VirtualTime(), () => true, undefined, false)
  const played = host.workflows.play(own(host), 'k', you)
  assert(played.ok && played.run !== undefined, 'played')
  expect(host.workflows.take(played.run.request_id, fresh, 'Claude')).toBe('taken')
  host.events.reconcile([board_agent])
  host.workflows.pump()
  expect(host.workflows.read().runs[0]).toMatchObject({
    phase: 'ended',
    outcome: { outcome: 'failed', output: 'Wren left the board.' },
  })
})

test('a workflow always has a model: none is refused, and older ones are given the default', () => {
  const host = bench(new SimulatedDisk(), new VirtualTime(), () => true, undefined, false)
  const bare = one(host, 'Bare')
  const kept = own(host)
  expect(host.workflows.change(kept, { thinking: null })).toMatchObject({
    ok: false,
    message: model_always,
  })
  expect(host.workflows.read().workflows.find((w) => w.id === kept)?.thinking).toEqual(opus)

  const usual: WorkflowThinking = { agent: 'Claude', model: 'fable', effort: null }
  const version = host.workflows.read().version
  expect(host.workflows.thinking_fill(usual)).toBe(1)
  expect(host.workflows.read().version).toBe(version + 1)
  const models = host.workflows.read().workflows.map((w) => [w.id, w.thinking])
  expect(models).toEqual([
    [bare, usual],
    [kept, opus],
  ])
  expect(host.workflows.thinking_fill(usual)).toBe(0)
  expect(host.workflows.read().version).toBe(version + 1)
})

test('a run falls back to its fallback model when the primary fails to launch or times out', () => {
  const astra: WorkflowThinking = { agent: 'ChatGPT', model: 'gpt-6.3-astra', effort: 'xhigh' }
  const claude: WorkflowThinking = { agent: 'Claude', model: 'opus-5.5', effort: 'medium' }

  const time = new VirtualTime()
  const host = bench(
    new SimulatedDisk(),
    time,
    () => true,
    (_, thinking) => (thinking?.agent === 'ChatGPT' ? 'ChatGPT is out of credits.' : 'launched'),
    false,
  )
  const added = host.workflows.add({
    name: 'Repair',
    board,
    recipe: 'repair it',
    schedule: null,
    thinking: astra,
    fallback: claude,
  })
  assert(added.ok && added.workflow !== undefined, 'added')
  const played = host.workflows.play(added.workflow.id, 'k1', you)
  assert(played.ok && played.run !== undefined, 'played')
  expect(host.launched.map((l) => l.thinking)).toEqual([astra, claude])
  expect(host.workflows.take(played.run.request_id, fresh, 'ChatGPT')).toBe('refused')
  expect(host.workflows.take(played.run.request_id, fresh, 'Claude')).toBe('taken')
  expect(host.workflows.read().runs[0]).toMatchObject({ phase: 'started', agent: fresh.label })

  const time2 = new VirtualTime()
  const host2 = bench(
    new SimulatedDisk(),
    time2,
    () => true,
    (_, thinking) => (thinking?.agent === 'Claude' ? 'Claude is unavailable.' : 'launched'),
    false,
  )
  const added2 = host2.workflows.add({
    name: 'Repair2',
    board,
    recipe: 'repair it',
    schedule: null,
    thinking: astra,
    fallback: claude,
  })
  assert(added2.ok && added2.workflow !== undefined, 'added2')
  const played2 = host2.workflows.play(added2.workflow.id, 'k2', you)
  assert(played2.ok && played2.run !== undefined, 'played2')
  expect(host2.launched.map((l) => l.thinking)).toEqual([astra])
  time2.advance(workflow_take_ms)
  host2.workflows.pump()
  expect(host2.launched.map((l) => l.thinking)).toEqual([astra, claude])
  expect(host2.workflows.read().runs[0]).toMatchObject({
    phase: 'ended',
    outcome: {
      outcome: 'failed',
      output: 'No primary agent took the run in time. Fallback failed: Claude is unavailable.',
    },
  })
})

test('changing a workflow model or fallback after launch keeps the launched agent bound', () => {
  const astra: WorkflowThinking = { agent: 'ChatGPT', model: 'gpt-6.3-astra', effort: 'xhigh' }
  const claude: WorkflowThinking = { agent: 'Claude', model: 'opus-5.5', effort: 'medium' }
  const host = bench(
    new SimulatedDisk(),
    new VirtualTime(),
    () => true,
    (_, thinking) => (thinking?.agent === 'ChatGPT' ? 'ChatGPT is out of credits.' : 'launched'),
    false,
  )
  const added = host.workflows.add({
    name: 'Repair', board, recipe: 'repair it', schedule: null, thinking: astra, fallback: claude,
  })
  assert(added.ok && added.workflow !== undefined, 'added')

  const fallback_run = host.workflows.play(added.workflow.id, 'k1', you)
  assert(fallback_run.ok && fallback_run.run !== undefined, 'fallback_run')
  expect(host.workflows.change(added.workflow.id, { fallback: null })).toMatchObject({ ok: true })
  expect(host.workflows.take(fallback_run.run.request_id, fresh, 'ChatGPT')).toBe('refused')
  expect(host.workflows.take(fallback_run.run.request_id, fresh, 'Claude')).toBe('taken')

  expect(host.workflows.change(added.workflow.id, { thinking: claude })).toMatchObject({ ok: true })
  const primary_run = host.workflows.play(added.workflow.id, 'k2', you)
  assert(primary_run.ok && primary_run.run !== undefined, 'primary_run')
  expect(host.workflows.change(added.workflow.id, { thinking: astra })).toMatchObject({ ok: true })
  expect(host.workflows.take(primary_run.run.request_id, fresh, 'ChatGPT')).toBe('refused')
  expect(host.workflows.take(primary_run.run.request_id, fresh, 'Claude')).toBe('taken')
})

test('a run fallen back on the same agent is taken only at its fallback model', () => {
  const time = new VirtualTime()
  const host = bench(new SimulatedDisk(), time, () => true, undefined, false)
  const sonnet: WorkflowThinking = { agent: 'Claude', model: 'sonnet', effort: null }
  const added = host.workflows.add({
    name: 'Same agent',
    board,
    recipe: 'Same agent one.',
    schedule: null,
    thinking: opus,
    fallback: sonnet,
  })
  assert(added.ok && added.workflow !== undefined, 'added')
  const played = host.workflows.play(added.workflow.id, 'same', you)
  assert(played.ok && played.run !== undefined, 'played')
  expect(host.launched.map((l) => l.thinking)).toEqual([opus])

  time.advance(workflow_take_ms)
  host.workflows.pump()
  expect(host.launched.map((l) => l.thinking)).toEqual([opus, sonnet])
  const request_id = played.run.request_id
  expect(host.workflows.take(request_id, fresh, 'Claude', 'opus')).toBe('refused')
  expect(host.workflows.take(request_id, fresh, 'Claude')).toBe('refused')
  expect(host.events.chat().events.length).toBe(0)
  expect(host.workflows.take(request_id, second, 'Claude', 'sonnet')).toBe('taken')
})

test('a workflow run ends when its agent host dies', async () => {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  try {
    env.disk.write_atomic('whiteboard.key', new TextEncoder().encode('a'.repeat(64)))
    const made = registry.create('Runs')
    assert(made.kind === 'created', 'the board is made')
    const session = made.session.id
    const died = Promise.withResolvers<void>()
    const key = 'b'.repeat(64)
    let request_id = ''
    agents_serve(
      Devices.open(new SimulatedDisk()),
      (_session, _agent, _chat, _model, _effort, _asleep, take) => {
        request_id = take!
        return { ended: died.promise, take_key: key }
      },
      () => [{ name: 'Claude', start: 'claude', permissions: 'ask', folder: '/tmp' }],
    )
    const workflows = registry.workflows()
    const added = workflows.add({
      name: 'Nightly', board: session, recipe: 'Do the work.', schedule: null,
    })
    assert(added.ok && added.workflow !== undefined, 'the workflow is added')
    const played = workflows.play(added.workflow.id, 'k', { kind: 'person' })
    assert(played.ok && played.run !== undefined, 'the run is played')
    const join = registry.change_members('a'.repeat(64), session, 'Wren')
    assert(typeof join === 'object' && join.member !== null, 'the agent joins')
    expect(workflows.take(request_id, join.member, 'Claude', null, key)).toBe('taken')
    expect(workflows.read().runs[0]).toMatchObject({ phase: 'started' })

    died.resolve()
    await settle()
    await settle()
    workflows.pump()

    expect(workflows.read().runs[0]).toMatchObject({
      phase: 'ended',
      outcome: { outcome: 'failed' },
    })
    expect(registry.members(session).some((m) => m.id === join.member.id)).toBe(false)
  } finally {
    registry.destroy()
    agents_none()
  }
})

test('a run taker asking again is taken without queueing again', () => {
  const disk = new SimulatedDisk()
  const time = new VirtualTime()
  const host = bench(disk, time, () => true, undefined, false)
  const id = own(host)
  const played = host.workflows.play(id, 'k', you)
  assert(played.ok && played.run !== undefined, 'played')
  const request_id = played.run.request_id
  expect(host.workflows.take(request_id, fresh, 'Claude', 'opus')).toBe('taken')
  const version = host.workflows.read().version

  expect(host.workflows.take(request_id, fresh, 'Claude', 'opus')).toBe('taken')
  expect(host.workflows.take(request_id, second, 'Claude', 'opus')).toBe('refused')
  expect(host.workflows.read().version).toBe(version)
  expect(host.events.chat().events.filter((e) => e.request_id === request_id)).toHaveLength(1)

  const again = bench(disk, time, () => true, undefined, false)
  again.workflows.recover()
  const recovered = again.workflows.read().version
  expect(again.workflows.take(request_id, fresh, 'Claude', 'opus')).toBe('taken')
  expect(again.workflows.take(request_id, second, 'Claude', 'opus')).toBe('refused')
  expect(again.workflows.read().version).toBe(recovered)
  expect(again.events.chat().events.filter((e) => e.request_id === request_id)).toHaveLength(1)
  expect(again.events.chat().events[0]?.held_for).toEqual(fresh)
})

test('a run waiting for its agent waits out its time on the elapsed clock', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const made = registry.create('Runs')
    assert(made.kind === 'created', 'the board is made')
    agents_serve(
      Devices.open(new SimulatedDisk(), time),
      () => ({ ended: new Promise(() => {}) }),
      () => [{ name: 'Claude', start: 'claude', permissions: 'ask', folder: '/tmp' }],
    )
    const workflows = registry.workflows()
    const added = workflows.add({
      name: 'Nightly', board: made.session.id, recipe: 'Do the work.', schedule: null,
    })
    assert(added.ok && added.workflow !== undefined, 'the workflow is added')
    const played = workflows.play(added.workflow.id, 'k', you)
    assert(played.ok && played.run !== undefined, 'the run is played')
    expect(played.run.phase).toBe('starting')

    time.wall_step(-60_000)
    expect(() => workflows.pump()).not.toThrow()
    expect(workflows.read().runs[0]).toMatchObject({ phase: 'starting' })

    time.wall_step(3 * 24 * 60 * 60_000)
    expect(() => workflows.pump()).not.toThrow()
    expect(workflows.read().runs[0]).toMatchObject({ phase: 'starting' })

    time.advance(workflow_take_ms)
    workflows.pump()
    expect(workflows.read().runs[0]).toMatchObject({
      phase: 'ended',
      outcome: { outcome: 'failed' },
    })
  } finally {
    registry.destroy()
    agents_none()
  }
})

test('a run saved under an old agent name still opens', async () => {
  const { envelope_encode } = await import('./storage')
  const { workflows_read } = await import('./workflow_store')
  const disk = new SimulatedDisk()
  const state = {
    version: 2,
    cursor: 0,
    workflows: [
      {
        id: '2222222222222222',
        name: 'Read',
        board: 'default',
        recipe: 'Read.',
        schedule: null,
        chats: ['Bir\u200fch', 'Moss', 'Birch'],
        created_at_ms: 1,
      },
    ],
    runs: [
      {
        id: '1111111111111111',
        workflow: '2222222222222222',
        board: 'default',
        request_id: '00000000-0000-7000-8000-000000000001',
        cause: 'play:k',
        by: { kind: 'agent', name: 'Bir\u200fch' },
        phase: 'started',
        started_at_ms: 10,
        outcome: null,
        agent: 'Bir\u200fch',
      },
    ],
  }
  const payload = new TextEncoder().encode(JSON.stringify(state))
  disk.write_atomic('workflows.state', envelope_encode({ kind: 'workflows', label: '-', payload }))
  let read: WorkflowState | null = null
  try {
    read = workflows_read(disk)
  } catch {
    read = null
  }
  expect(read?.runs.map((run) => [run.agent, run.by])).toEqual([
    ['Birch', { kind: 'agent', name: 'Birch' }],
  ])
  expect(read?.workflows[0]?.chats).toEqual(['Birch', 'Moss'])
})

test('a saved workflow with unrecoverable agent labels still opens', async () => {
  const { envelope_encode } = await import('./storage')
  const { workflows_read } = await import('./workflow_store')
  for (const label of [' ', ' \u200f ', 'a'.repeat(65)]) {
    const disk = new SimulatedDisk()
    const state = {
      version: 2,
      cursor: 0,
      workflows: [
        {
          id: '2222222222222222',
          name: 'Read',
          board: 'default',
          recipe: 'Read.',
          schedule: null,
          thinking: { agent: label, model: 'opus', effort: null },
          fallback: { agent: label, model: 'fable', effort: null },
          created_at_ms: 1,
        },
      ],
      runs: [
        {
          id: '1111111111111111',
          workflow: '2222222222222222',
          board: 'default',
          request_id: '00000000-0000-7000-8000-000000000001',
          cause: 'play:k',
          by: { kind: 'agent', name: label },
          phase: 'started',
          started_at_ms: 10,
          outcome: null,
          agent: label,
        },
      ],
    }
    const payload = new TextEncoder().encode(JSON.stringify(state))
    disk.write_atomic(
      'workflows.state',
      envelope_encode({ kind: 'workflows', label: '-', payload }),
    )
    let read: WorkflowState | null = null
    try {
      read = workflows_read(disk)
    } catch {
      read = null
    }
    expect(read).not.toBeNull()
    expect(read?.workflows[0]?.thinking).toBeNull()
    expect(read?.workflows[0]?.fallback).toBeNull()
    expect(read?.runs[0]?.by).toEqual({ kind: 'agent', name: 'Hidden name removed.' })
    expect(read?.runs[0]?.agent).toBeUndefined()
  }
})

test('a retried workflow add with the same key is stored once', async () => {
  agents_none()
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  try {
    const made = registry.create('Plans')
    assert(made.kind === 'created', 'the board is made')
    const board = made.session.id
    const { path_workflows } = await import('../shared/workflows')
    const { workflows_route } = await import('./http_workflows')
    const post = async (body: Record<string, unknown>) => {
      const url = new URL(`http://board.test${path_workflows}`)
      const text = JSON.stringify(body)
      return workflows_route(
        new Request(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': String(text.length),
          },
          body: text,
        }),
        url,
        { registry },
      )
    }
    const key = '018f3f2a-0000-7000-8000-000000000001'
    const add = { action: 'add', name: 'Demos', board, recipe: 'Post the demos.', request_id: key }
    expect((await post(add)).status).toBe(200)
    expect((await post(add)).status).toBe(200)
    expect(registry.workflows().read().workflows.map((one) => one.name)).toEqual(['Demos'])
    expect(
      (
        await post({
          action: 'add',
          name: 'Tests',
          board,
          recipe: 'Run the tests.',
          request_id: key,
        })
      ).status,
    ).toBe(409)
    expect(
      (
        await post({
          action: 'add',
          name: 'Tests',
          board,
          recipe: 'Run the tests.',
          request_id: '018f3f2a-0000-7000-8000-000000000002',
        })
      ).status,
    ).toBe(200)
    expect(registry.workflows().read().workflows.map((one) => one.name)).toEqual([
      'Demos',
      'Tests',
    ])
  } finally {
    registry.destroy()
  }
})

test('a workflow run still ends after the event stream began again below its cursor', () => {
  const disk = new SimulatedDisk()
  const time = new VirtualTime()
  const host = bench(disk, time)
  const a = one(host)
  const played = host.workflows.play(a, 'first', you)
  assert(played.ok && played.run !== undefined, 'played')
  answer(host.events, played.run.request_id)
  host.workflows.pump()
  expect(host.workflows.read().runs[0]).toMatchObject({
    phase: 'ended',
    outcome: { outcome: 'done' },
  })
  expect(host.workflows.read().cursor).toBeGreaterThan(0)

  disk.write_atomic('stream.state', new TextEncoder().encode('damaged'))
  time.advance(1000)
  const again = bench(disk, time)
  again.workflows.recover()
  const later = again.workflows.play(a, 'later', you)
  assert(later.ok && later.run !== undefined, 'played again')
  answer(again.events, later.run.request_id)
  again.workflows.pump()
  expect(again.workflows.read().runs.find((r) => r.id === later.run!.id)).toMatchObject({
    phase: 'ended',
    outcome: { outcome: 'done' },
  })
})

test('a saved run outcome keeps its words with control marks removed', async () => {
  const { envelope_encode } = await import('./storage')
  const { workflows_read } = await import('./workflow_store')
  const disk = new SimulatedDisk()
  const state = {
    version: 2,
    cursor: 0,
    workflows: [],
    runs: [
      {
        id: '1111111111111111',
        workflow: '2222222222222222',
        board: 'default',
        request_id: '00000000-0000-7000-8000-000000000001',
        cause: 'play:k',
        by: { kind: 'agent', name: 'Claude' },
        phase: 'ended',
        started_at_ms: 10,
        outcome: {
          outcome: 'done',
          title: null,
          output: 'Ready\x1b now.',
          steps: [{ at_ms: 10, text: 'Turned\x00 to the page' }],
          ended_at_ms: 20,
        },
      },
    ],
  }
  const payload = new TextEncoder().encode(JSON.stringify(state))
  disk.write_atomic('workflows.state', envelope_encode({ kind: 'workflows', label: '-', payload }))
  let read: WorkflowState | null = null
  try {
    read = workflows_read(disk)
  } catch {
    read = null
  }
  expect(read).not.toBeNull()
  expect(read?.runs[0]?.outcome?.output).toBe('Ready now.')
  expect(read?.runs[0]?.outcome?.steps).toEqual([{ at_ms: 10, text: 'Turned to the page' }])
})

test('a saved stream entry keeps its words with control marks removed', async () => {
  const { envelope_encode } = await import('./storage')
  const disk = new SimulatedDisk()
  const state = {
    started_at_ms: 1,
    began_again: false,
    next_seq: 2,
    entries: [
      {
        seq: 1,
        at_ms: 2,
        kind: 'request_ended',
        board: 'default',
        request: '00000000-0000-7000-8000-000000000002',
        request_id: '00000000-0000-7000-8000-000000000001',
        outcome: {
          outcome: 'done',
          title: 'Ti\x00tle',
          output: 'All\x1b read.',
          steps: [{ at_ms: 2, text: 'Read\x1b the board' }],
          ended_at_ms: 2,
        },
      },
    ],
    noted: {},
  }
  const payload = new TextEncoder().encode(JSON.stringify(state))
  disk.write_atomic('stream.state', envelope_encode({ kind: 'stream', label: '-', payload }))
  const stream = new BoardStream(disk)
  stream.open(3)
  const read = stream.after(0, 10)
  expect(read.entries.length).toBe(1)
  expect(read.entries[0]?.outcome?.title).toBe('Title')
  expect(read.entries[0]?.outcome?.output).toBe('All read.')
  expect(read.entries[0]?.outcome?.steps).toEqual([{ at_ms: 2, text: 'Read the board' }])
})

test('a run cannot be taken after its pickup deadline passes', () => {
  const time = new VirtualTime()
  const host = bench(new SimulatedDisk(), time, () => true, undefined, false)
  const played = host.workflows.play(own(host), 'k', you)
  assert(played.ok && played.run !== undefined, 'played')
  time.advance(workflow_take_ms)
  expect(host.workflows.take(played.run.request_id, fresh, 'Claude')).toBe('refused')
  expect(host.workflows.read().runs[0]).toMatchObject({
    phase: 'ended',
    outcome: { outcome: 'failed', output: 'No agent took the run in time.' },
  })
})

test('a started run ends when its ending stream note fails after restart', async () => {
  const { StorageError } = await import('./storage')
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  let registry = BoardRegistry.open(env)
  try {
    const on = board_staffed(registry, env.disk)
    const { workflows, first } = workflows_two(registry, on)
    const played = workflows.play(first, 'k', you)
    assert(played.ok && played.run !== undefined, 'Play is taken')
    const request_id = played.run.request_id
    registry.destroy()
    registry = BoardRegistry.open(env)
    registry.workflows_on = () => true
    const again = registry.workflows()
    const lookup = registry.board(on)
    assert(lookup.kind === 'board', 'the board opens')
    const events = lookup.board.events
    const event = events.chat().events.find((one) => one.request_id === request_id)
    assert(event?.held_for !== undefined, 'the run has its request')
    const taker = event.held_for
    events.poll(taker)
    events.ack(event.id, 'received', undefined, undefined, taker.id)
    const write = env.disk.write_atomic.bind(env.disk)
    let armed = true
    env.disk.write_atomic = (name, bytes, approval) => {
      if (armed && name === 'stream.state') {
        armed = false
        throw new StorageError('directory sync failed')
      }
      return write(name, bytes, approval)
    }
    events.ack(event.id, 'updated', 'Done.', undefined, taker.id)
    env.disk.write_atomic = write
    time.run_next(time.now_ms() + 60_000)
    expect(again.read().runs.find((one) => one.request_id === request_id)).toMatchObject({
      phase: 'ended',
      outcome: { outcome: 'done' },
    })
  } finally {
    registry.destroy()
  }
})
