import { expect, test } from 'bun:test'
import { transcriber_timeout_ms } from '../cli/listen_ear'
import { work_words } from '../client/home_summary'
import {
  agent_with_helpers,
  helpers_none,
  helpers_report,
  type HelpersReport,
} from '../shared/agent_helpers'
import {
  agent_pace,
  agent_quiet_ms,
  agents_now_valid,
  board_agents_now,
} from '../shared/board_agents_now'
import { initial_member } from '../shared/board_member'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from './board_registry'
import { grant_open, type Grant } from './grant'
import { latest_response } from './http_latest'

function advance(time: VirtualTime, ms: number) {
  const until_ms = time.now_ms() + ms
  while (time.run_next(until_ms)) {}
}

const member = initial_member.id
const helper = (since_ms: number) => ({ id: 'one', text: 'Count pages', since_ms })

function listening() {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const created = registry.create('Notes', 'host')
  if (created.kind !== 'created') throw Error(created.kind)
  const board = created.session.id
  const room = registry.board(board)
  if (room.kind !== 'board') throw Error(room.kind)
  const leave = registry.subscribe(board, () => {})
  if (!leave) throw Error('Expected a listener')
  const report = (value: HelpersReport) => registry.helpers_set(board, member, value)
  const read = async () => {
    const { agents } = (await latest_response(registry).json()) as { agents: unknown }
    if (!agents_now_valid(agents)) throw Error('Invalid Home response')
    return agents.find((one) => one.board === board && one.id === member)
  }
  return { time, registry, board, events: room.board.events, read, report, leave }
}

test('helper and follow-up reports last for this listener only', async () => {
  const { registry, board, time, read, report, leave } = listening()
  try {
    const grant = registry.agent_grant(board, member)
    const since_ms = time.now_ms()
    const one = helpers_report([helper(since_ms)], null)
    expect(report(one)).toBe(true)
    expect(await read()).toMatchObject({ state: 'working', since_ms })
    expect(registry.helpers(board, member)).toEqual(one)
    expect(report(helpers_report([], since_ms))).toBe(true)
    expect(await read()).toMatchObject({ state: 'working', since_ms })
    expect(report(helpers_none)).toBe(true)
    expect(await read()).toMatchObject({ state: 'idle', since_ms: 0, step_ms: 0 })
    expect(report(one)).toBe(true)
    leave()
    expect(report(one)).toBe(false)
    expect(await read()).toBeUndefined()
    expect(registry.subscribe(board, () => {})).not.toBeNull()
    expect(registry.agent_grant(board, member)).toBe(grant)
    expect(await read()).toMatchObject({ state: 'idle', step_ms: 0 })
  } finally {
    registry.destroy()
  }
})

test('a request keeps its own step and an open question stays a question', async () => {
  const { registry, events, time, report, read } = listening()
  try {
    const since_ms = time.now_ms()
    const id = '1'.repeat(36)
    events.queue('sketch_notify', 'a'.repeat(16), since_ms, id)
    expect(events.poll()).toMatchObject([{ id }])
    events.ack(id, 'received')
    advance(time, 10)
    const step_ms = time.now_ms()
    events.ack(id, 'working', 'Indexing', { now_ms: step_ms, revision: 0 })
    advance(time, agent_quiet_ms)
    report(helpers_report([helper(time.now_ms())], null))
    const agent = (await read())!
    expect(agent).toMatchObject({ state: 'working', text: 'Indexing', since_ms, step_ms })
    expect(agent_pace(agent, time.now_ms())).toBe('quiet')
    const question = { key: '2'.repeat(36), text: 'Continue?', choices: ['Yes', 'No'] }
    events.question(id, member, question)
    const asking = (await read())!
    expect(asking).toMatchObject({ state: 'asks', text: question.text, step_ms })
    expect(agent_pace(asking, time.now_ms())).toBe('working')
  } finally {
    registry.destroy()
  }
})

for (const work of ['helper', 'follow-up']) {
  test(`${work} work has a pace from its first step, even with no request`, () => {
    const at = agent_quiet_ms
    const [idle] = board_agents_now('a'.repeat(16), [initial_member], () => true, [])
    const report = work === 'helper' ? helpers_report([helper(at)], null) : helpers_report([], at)
    const shown = agent_with_helpers(idle!, report)
    expect(shown).toMatchObject({ state: 'working', since_ms: at })
    expect(agent_pace(shown, at + agent_quiet_ms - 1)).toBe('working')
    expect(agent_pace(shown, at + agent_quiet_ms)).toBe('quiet')
  })
}

test('Home keeps the helper start across an answer, reads and report retries', async () => {
  const { registry, events, time, read, report } = listening()
  try {
    const id = '3'.repeat(36)
    events.queue('sketch_notify', 'a'.repeat(16), time.now_ms(), id)
    events.poll()
    events.ack(id, 'received')
    events.ack(id, 'working', 'Reading')
    advance(time, 5)
    const since_ms = time.now_ms()
    const one = helpers_report([helper(since_ms)], null)
    advance(time, 10)
    report(one)
    expect(await read()).toMatchObject({ text: 'Reading' })
    events.ack(id, 'updated', 'Read', { now_ms: time.now_ms(), revision: 0 })
    advance(time, agent_quiet_ms - 11)
    expect(agent_pace((await read())!, time.now_ms())).toBe('working')
    report({ ...one })
    advance(time, 1)
    const agent = (await read())!
    expect(agent_pace(agent, time.now_ms())).toBe('quiet')
    expect(agent).toMatchObject({ state: 'working', since_ms, step_ms: since_ms })
    expect(work_words([agent], time.now_ms())).toContain('quiet for 15 min')
  } finally {
    registry.destroy()
  }
})

test('a changed helper list advances the step and preserves the oldest start', async () => {
  const { registry, time, read, report } = listening()
  try {
    const since_ms = time.now_ms()
    const first = helper(since_ms)
    report(helpers_report([first], null))
    advance(time, agent_quiet_ms - 1)
    const step_ms = time.now_ms()
    const second = { id: 'two', text: 'Review', since_ms: step_ms }
    const two = helpers_report([first, second], null)
    report(two)
    advance(time, agent_quiet_ms - 1)
    report({ ...two })
    const agent = (await read())!
    expect(agent).toMatchObject({ state: 'working', since_ms, step_ms })
    expect(agent_pace(agent, time.now_ms())).toBe('working')
    advance(time, 1)
    expect(agent_pace((await read())!, time.now_ms())).toBe('quiet')
    report(helpers_none)
    expect(await read()).toMatchObject({ state: 'idle', step_ms: 0 })
    const own_ms = time.now_ms()
    report(helpers_report([], own_ms))
    expect(await read()).toMatchObject({ state: 'working', since_ms: own_ms, step_ms: own_ms })
  } finally {
    registry.destroy()
  }
})

type Run = {
  readonly grant: Grant
  step(): boolean
  rest(): boolean
  exited(): void
}
type Worker = {
  readonly step_ms: number | null
  readonly quiet: boolean
  stop(): void
}
type WorkerOpen = (
  owner: Grant,
  id: string,
  quiet_ms: number,
  start: (run: Run) => () => void,
) => Worker | null

async function supervisor(): Promise<WorkerOpen> {
  const path = './supervisor'
  return (await import(path)).worker_open
}

function processes() {
  const runs: Run[] = []
  const stopped: Grant[] = []
  function start(run: Run) {
    expect(run.grant.live).toBe(true)
    runs.push(run)
    return () => {
      expect(run.grant.signal.aborted).toBe(true)
      expect(run.step()).toBe(false)
      stopped.push(run.grant)
    }
  }
  return { runs, stopped, start }
}

for (const id of ['agent', 'helper', 'voice']) {
  test(`${id} silence stops once, waits for exit and restarts on a fresh grant`, async () => {
    const open = await supervisor()
    const time = new VirtualTime()
    const owner = grant_open({ kind: 'agent', id: member, board: 'a'.repeat(16), time })
    const quiet_ms = id === 'voice' ? transcriber_timeout_ms : agent_quiet_ms
    const { runs, stopped, start } = processes()
    const worker = open(owner, id, quiet_ms, start)!
    expect(runs).toHaveLength(1)
    const one = runs[0]!
    expect(one.grant).toMatchObject({ kind: 'worker', id, board: owner.board })
    expect(one.grant.time).toBe(time)
    expect(worker.step_ms).toBe(time.now_ms())
    advance(time, quiet_ms - 1)
    expect(one.step()).toBe(true)
    const last = time.now_ms()
    advance(time, quiet_ms - 1)
    expect(worker.step_ms).toBe(last)
    expect(worker.quiet).toBe(false)
    expect(stopped).toHaveLength(0)
    advance(time, 1)
    expect(worker.quiet).toBe(true)
    expect(one.grant.live).toBe(false)
    expect(one.grant.owned).toBe(0)
    expect(one.rest()).toBe(false)
    advance(time, quiet_ms)
    expect(stopped).toEqual([one.grant])
    expect(runs).toHaveLength(1)
    one.exited()
    expect(runs).toHaveLength(2)
    const two = runs[1]!
    expect(two.grant).not.toBe(one.grant)
    expect(two.grant.time).toBe(time)
    expect(worker.quiet).toBe(true)
    expect(worker.step_ms).toBe(last)
    advance(time, 1)
    expect(one.step()).toBe(false)
    expect(one.rest()).toBe(false)
    one.exited()
    expect(runs).toHaveLength(2)
    expect(two.grant.live).toBe(true)
    expect(worker.step_ms).toBe(last)
    expect(two.step()).toBe(true)
    expect(worker.quiet).toBe(false)
    expect(worker.step_ms).toBe(time.now_ms())
    two.exited()
    two.exited()
    worker.stop()
    expect(two.grant.live).toBe(false)
    expect(stopped).toEqual([one.grant])
    expect(owner.live).toBe(true)
    expect(owner.owned).toBe(0)
    expect(time.run_next(time.now_ms() + quiet_ms)).toBe(false)
    expect(runs).toHaveLength(2)
  })
}

test('rest disarms the clock until work resumes, and Stop cancels a pending restart', async () => {
  const open = await supervisor()
  const time = new VirtualTime()
  const owner = grant_open({ kind: 'agent', id: member, time })
  const { runs, stopped, start } = processes()
  const worker = open(owner, 'agent', agent_quiet_ms, start)!
  const run = runs[0]!
  expect(run.rest()).toBe(true)
  expect(worker.step_ms).toBeNull()
  expect(time.run_next(time.now_ms() + 2 * agent_quiet_ms)).toBe(false)
  expect(worker.quiet).toBe(false)
  expect(run.grant.live).toBe(true)
  expect(run.step()).toBe(true)
  expect(worker.step_ms).toBe(time.now_ms())
  advance(time, agent_quiet_ms)
  expect(worker.quiet).toBe(true)
  worker.stop()
  worker.stop()
  run.exited()
  expect(worker.quiet).toBe(false)
  expect(worker.step_ms).toBeNull()
  expect(owner.owned).toBe(0)
  expect(owner.live).toBe(true)
  expect(stopped).toEqual([run.grant])
  expect(runs).toHaveLength(1)
})

test('a stopped worker and an expired owner cannot launch replacements', async () => {
  const open = await supervisor()
  const time = new VirtualTime()
  const until_ms = time.elapsed_ms() + 2 * agent_quiet_ms
  const owner = grant_open({ kind: 'worker', id: 'host', time, until_ms })
  const { runs, stopped, start } = processes()
  const first = open(owner, 'one', agent_quiet_ms, start)!
  const second = open(owner, 'two', agent_quiet_ms, start)!
  first.stop()
  first.stop()
  runs[0]!.exited()
  expect(stopped).toEqual([runs[0]!.grant])
  expect(runs[1]!.grant.live).toBe(true)
  advance(time, agent_quiet_ms)
  expect(second.quiet).toBe(true)
  advance(time, agent_quiet_ms)
  expect(owner.live).toBe(false)
  runs[1]!.exited()
  expect(open(owner, 'three', agent_quiet_ms, start)).toBeNull()
  expect(runs).toHaveLength(2)
  expect(stopped).toEqual(runs.map((run) => run.grant))
  expect(time.run_next_elapsed(until_ms + agent_quiet_ms)).toBe(false)
})

test('ending membership stops the whole process tree including rested children', async () => {
  const open = await supervisor()
  const { registry, board, time } = listening()
  const owner = registry.agent_grant(board, member)
  const { runs, stopped, start } = processes()
  open(owner, 'agent', agent_quiet_ms, start)
  const agent = runs[0]!
  open(agent.grant, 'helper', agent_quiet_ms, start)
  open(owner, 'voice', transcriber_timeout_ms, start)
  expect(runs[2]!.rest()).toBe(true)
  registry.destroy()
  expect(owner.live).toBe(false)
  expect(stopped).toHaveLength(3)
  for (const run of runs) {
    expect(stopped).toContain(run.grant)
    expect(run.grant.live).toBe(false)
    expect(run.step()).toBe(false)
    run.exited()
  }
  expect(runs).toHaveLength(3)
  expect(time.run_next(time.now_ms() + agent_quiet_ms)).toBe(false)
})

test('each silent replacement gets a full interval and only real steps clear quiet', async () => {
  const open = await supervisor()
  const time = new VirtualTime()
  const owner = grant_open({ kind: 'worker', id: 'host', time })
  const { runs, stopped, start } = processes()
  const worker = open(owner, 'helper', agent_quiet_ms, start)!
  const last = time.now_ms()
  for (let i = 0; i < 2; i++) {
    advance(time, agent_quiet_ms - 1)
    expect(stopped).toHaveLength(i)
    advance(time, 1)
    expect(stopped).toHaveLength(i + 1)
    runs[i]!.exited()
    expect(runs).toHaveLength(i + 2)
    expect(worker.quiet).toBe(true)
    expect(worker.step_ms).toBe(last)
  }
  owner.end()
  expect(stopped).toEqual(runs.map((run) => run.grant))
  expect(time.run_next(time.now_ms() + agent_quiet_ms)).toBe(false)
})

test('silence and quiet ignore wall steps while step_ms keeps wall dates', async () => {
  const open = await supervisor()
  const time = new VirtualTime()
  const owner = grant_open({ kind: 'worker', id: 'host', time })
  const { runs, stopped, start } = processes()
  const worker = open(owner, 'agent', agent_quiet_ms, start)!
  const started_wall = time.now_ms()
  expect(worker.step_ms).toBe(started_wall)

  time.wall_step(2 * agent_quiet_ms)
  expect(worker.quiet).toBe(false)
  expect(stopped).toEqual([])
  expect(worker.step_ms).toBe(started_wall)

  time.wall_step(-4 * agent_quiet_ms)
  advance(time, agent_quiet_ms - 1)
  expect(worker.quiet).toBe(false)
  expect(stopped).toEqual([])

  advance(time, 1)
  expect(worker.quiet).toBe(true)
  expect(stopped).toEqual([runs[0]!.grant])
  expect(worker.step_ms).toBe(started_wall)

  runs[0]!.exited()
  expect(runs).toHaveLength(2)
  expect(worker.quiet).toBe(true)
  expect(worker.step_ms).toBe(started_wall)

  const resumed_wall = time.now_ms()
  expect(runs[1]!.step()).toBe(true)
  expect(worker.quiet).toBe(false)
  expect(worker.step_ms).toBe(resumed_wall)

  owner.end()
  expect(time.run_next_elapsed(time.elapsed_ms() + agent_quiet_ms)).toBe(false)
})

test('a forward wall clock step does not silence a working worker', async () => {
  const { elapsed_monotonic_ms, time_real } = await import('../shared/time')
  const { worker_open } = await import('./supervisor')
  const date_now = Date.now
  let wall_ms = date_now()
  Date.now = () => wall_ms
  const quiet_ms = 60_000
  const owner = grant_open({ kind: 'worker', id: 'host', time: time_real })
  const runs: Run[] = []
  let stopped = false
  try {
    const worker = worker_open(owner, 'agent', quiet_ms, (run) => {
      runs.push(run)
      return () => { stopped = true }
    })
    expect(worker).not.toBeNull()
    const run = runs[0]!
    const armed_at = time_real.elapsed_ms()
    const steady_ms = elapsed_monotonic_ms(time_real)
    expect(worker!.quiet).toBe(false)
    expect(run.grant.live).toBe(true)

    wall_ms += 2 * quiet_ms

    expect(time_real.elapsed_ms() - armed_at).toBeGreaterThanOrEqual(quiet_ms)
    expect(elapsed_monotonic_ms(time_real) - steady_ms).toBeLessThan(quiet_ms)
    expect(run.grant.live).toBe(true)
    expect(worker!.quiet).toBe(false)
    expect(stopped).toBe(false)
    expect(run.step()).toBe(true)
  } finally {
    owner.end()
    Date.now = date_now
  }
})
