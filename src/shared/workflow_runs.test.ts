// What a due time decides (formal/Schedule.tla): one run per due time, a time missed while the
// host was off runs once, and a full workflow only moves on.

import { expect, test } from 'bun:test'
import { day_ms, schedule_after } from './workflow_schedule'
import { schedule_fire } from './workflow_runs'
import { workflow_add, workflow_runs_max, workflows_empty, type WorkflowState } from './workflows'

const board = 'aaaaaaaaaaaaaaa1'
const monday_9 = Date.UTC(2026, 11, 14, 9, 0)
let n = 0
const ids = () => {
  n++
  const t = monday_9.toString(16).padStart(12, '0')
  const k = n.toString(16).padStart(12, '0')
  return { id: k.padStart(16, 'e'), request_id: `${t.slice(0, 8)}-${t.slice(8)}-7000-8000-${k}` }
}

function daily(on = true, from: string | null = null, until: string | null = null): WorkflowState {
  const days = [0, 1, 2, 3, 4, 5, 6] as const
  const schedule = { days, minute: 540, due_ms: monday_9, on, from, until }
  const id = '000000000000000a'
  const input = { id, name: 'Digest', board, recipe: 'Sum up.', schedule }
  const added = workflow_add(workflows_empty(), input, 1)
  if (!added.ok) throw new Error(added.code)
  return added.state
}

test('several times a day run once each, and those missed while off run once together', () => {
  const state = daily()
  const workflow = state.workflows[0]!
  const schedule = { ...workflow.schedule!, also: [15 * 60, 21 * 60] }
  const hour = 60 * 60_000
  const several = { ...state, workflows: [{ ...workflow, schedule }] }
  const first = schedule_fire(several, monday_9, ids, () => 0)
  expect(due_of(first.state)).toBe(monday_9 + 6 * hour)
  const second = schedule_fire(first.state, monday_9 + 6 * hour, ids, () => 0)
  expect(second.decided).toHaveLength(1)
  expect(due_of(second.state)).toBe(monday_9 + 12 * hour)
  const late = schedule_fire(first.state, monday_9 + 13 * hour, ids, () => 0)
  expect(late.decided).toHaveLength(1)
  expect(due_of(late.state)).toBe(monday_9 + day_ms)
})

test('once its agent has said it is done, a due time runs nothing and only moves on', () => {
  const state = daily()
  const workflow = state.workflows[0]!
  const until_done = (done: { at_ms: number | null; why: string | null }) => ({
    ...state,
    workflows: [{ ...workflow, schedule: { ...workflow.schedule!, done } }],
  })
  const open = until_done({ at_ms: null, why: null })
  expect(schedule_fire(open, monday_9, ids, () => 0).decided).toHaveLength(1)
  const said = until_done({ at_ms: monday_9 - 1, why: 'All proved.' })
  const fired = schedule_fire(said, monday_9, ids, () => 0)
  expect(fired.decided).toEqual([])
  expect(due_of(fired.state)).toBe(monday_9 + day_ms)
})

const due_of = (state: WorkflowState) => state.workflows[0]!.schedule?.due_ms ?? -1

test('a due time decides one run, and the next is past now in the same state', () => {
  const fired = schedule_fire(daily(), monday_9, ids, () => 0)
  expect(fired.decided.length).toBe(1)
  expect(fired.state.runs[0]).toMatchObject({ cause: `due:${monday_9}`, by: { kind: 'schedule' } })
  expect(due_of(fired.state)).toBe(monday_9 + day_ms)
  expect(schedule_fire(fired.state, monday_9 + 1000, ids, () => 0).decided).toEqual([])
})

test('three days missed while the host was off run once', () => {
  const fired = schedule_fire(daily(), monday_9 + 3 * day_ms + 60_000, ids, () => 0)
  expect(fired.decided.length).toBe(1)
  expect(due_of(fired.state)).toBe(monday_9 + 4 * day_ms)
})

test('a workflow past the run bound only moves on', () => {
  let full = daily()
  for (let day = 0; day < workflow_runs_max; day++) {
    full = schedule_fire(full, monday_9 + day * day_ms, ids, () => 0).state
  }
  const past = schedule_fire(full, monday_9 + workflow_runs_max * day_ms, ids, () => 0)
  expect(past.decided).toEqual([])
  expect(due_of(past.state)).toBe(monday_9 + (workflow_runs_max + 1) * day_ms)
})

test('one switched off decides nothing; one outside its window only moves on', () => {
  const off = schedule_fire(daily(false), monday_9 + 60_000, ids, () => 0)
  expect(off.decided).toEqual([])
  expect(due_of(off.state)).toBe(monday_9)
  const early = schedule_fire(daily(true, '2026-12-15'), monday_9, ids, () => 0)
  expect(early.decided).toEqual([])
  expect(due_of(early.state)).toBe(monday_9 + day_ms)
  const first = schedule_fire(daily(true, '2026-12-14', '2026-12-14'), monday_9, ids, () => 0)
  expect(first.decided.length).toBe(1)

  // Its last day over, a time missed on it runs nothing.
  const late = schedule_fire(daily(true, null, '2026-12-14'), monday_9 + day_ms, ids, () => 0)
  expect(late.decided).toEqual([])
})

test('a workflow fires during the final hour of a 25-hour DST last day', () => {
  const ny = (at_ms: number) => (at_ms < Date.UTC(2026, 10, 1, 6, 0) ? -240 : -300)
  const before = Date.UTC(2026, 9, 31, 12)
  const due_ms = schedule_after([0], [23 * 60 + 30], before, ny)
  expect(due_ms).toBe(Date.UTC(2026, 10, 2, 4, 30))
  const added = workflow_add(
    workflows_empty(),
    {
      id: '000000000000000b',
      name: 'Late digest',
      board,
      recipe: 'Summarize the day.',
      schedule: {
        days: [0],
        minute: 23 * 60 + 30,
        due_ms,
        on: true,
        from: null,
        until: '2026-11-01',
      },
    },
    before,
  )
  expect(added.ok).toBe(true)
  if (!added.ok) return
  const fired = schedule_fire(added.state, due_ms, ids, ny)
  expect(fired.decided).toHaveLength(1)
})

test('a daily-midnight workflow fires on a day whose local midnight is skipped', () => {
  const havana = (at_ms: number) => (at_ms < Date.UTC(2026, 2, 8, 5, 0) ? -300 : -240)
  const before = Date.UTC(2026, 2, 7, 20, 0)
  const days = [0, 1, 2, 3, 4, 5, 6] as const
  const due_ms = schedule_after(days, [0], before, havana)
  expect(due_ms).toBe(Date.UTC(2026, 2, 8, 5, 0))
  const added = workflow_add(
    workflows_empty(),
    {
      id: '000000000000000c',
      name: 'Midnight digest',
      board,
      recipe: 'Summarize the day.',
      schedule: {
        days,
        minute: 0,
        due_ms,
        on: true,
        from: '2026-03-08',
        until: '2026-03-08',
      },
    },
    before,
  )
  expect(added.ok).toBe(true)
  if (!added.ok) return
  const fired = schedule_fire(added.state, due_ms, ids, havana)
  expect(fired.decided).toHaveLength(1)
  expect(due_of(fired.state)).toBe(Date.UTC(2026, 2, 9, 4, 0))
})

test('a workflow bounded to a dateline-skipped day moves on without crashing', () => {
  const apia = (at_ms: number) => (at_ms < Date.UTC(2011, 11, 30, 10) ? -600 : 840)
  const before = Date.UTC(2011, 11, 28, 12)
  const due_ms = schedule_after([5], [0], before, apia)
  expect(due_ms).toBe(Date.UTC(2011, 11, 30, 10))
  const added = workflow_add(
    workflows_empty(),
    {
      id: '000000000000000d',
      name: 'Friday digest',
      board,
      recipe: 'Summarize the day.',
      schedule: {
        days: [5],
        minute: 0,
        due_ms,
        on: true,
        from: '2011-12-30',
        until: '2011-12-30',
      },
    },
    before,
  )
  expect(added.ok).toBe(true)
  if (!added.ok) return
  const fired = schedule_fire(added.state, due_ms, ids, apia)
  expect(fired.decided).toEqual([])
  expect(due_of(fired.state)).toBe(Date.UTC(2012, 0, 5, 10))
})

test('a replayed play key decides nothing new once its run is let go', async () => {
  const { run_decide, run_end, run_started } = await import('./workflow_runs')
  let state = daily()
  const workflow = state.workflows[0]!.id
  const played = (key: string) => {
    const made = run_decide(
      state,
      { ...ids(), workflow, cause: `play:${key}`, by: { kind: 'person' } },
      1000,
    )
    if (!made.ok) throw new Error(made.message)
    const started = run_started(made.state, made.run.id)
    state = run_end(started, made.run.id, {
      outcome: 'done',
      title: null,
      output: 'Done.',
      steps: [],
      ended_at_ms: 1001,
    })
    return made.run.id
  }

  const stable = played('stable')
  const kept = run_decide(
    state,
    { ...ids(), workflow, cause: 'play:stable', by: { kind: 'person' } },
    1000,
  )
  expect(kept.ok && kept.run.id).toBe(stable)

  for (let n = 0; n < workflow_runs_max * 2; n += 1) played(`later${n}`)

  expect(state.runs.some((run) => run.id === stable)).toBe(false)
  const replay = run_decide(
    state,
    { ...ids(), workflow, cause: 'play:stable', by: { kind: 'person' } },
    1000,
  )
  expect(replay.ok).toBe(false)
  expect(state.runs).toHaveLength(workflow_runs_max)
})

test('a time missed on the first window day runs once on return', () => {
  const state = daily(true, '2026-12-15')
  const tuesday_10 = monday_9 + day_ms + 60 * 60_000
  const fired = schedule_fire(state, tuesday_10, ids, () => 0)
  expect(fired.decided).toHaveLength(1)
  expect(fired.state.runs[0]).toMatchObject({ cause: `due:${monday_9 + day_ms}` })
  expect(due_of(fired.state)).toBe(monday_9 + 2 * day_ms)
  expect(schedule_fire(fired.state, tuesday_10, ids, () => 0).decided).toEqual([])
})
