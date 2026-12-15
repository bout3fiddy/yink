// What a due time decides (formal/Schedule.tla): one run per due time, a time missed while the
// host was off runs once, and a paused or full workflow only moves on.

import { expect, test } from 'bun:test'
import { day_ms } from './workflow_schedule'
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

function daily(active = true): WorkflowState {
  const trigger = {
    kind: 'schedule' as const,
    days: [0, 1, 2, 3, 4, 5, 6] as const,
    minute: 540,
    due_ms: monday_9,
  }
  const id = '000000000000000a'
  const added = workflow_add(
    workflows_empty(),
    { id, name: 'Digest', board, recipe: 'Sum up.', trigger, active },
    1,
  )
  if (!added.ok) throw new Error(added.code)
  return added.state
}

const due_of = (state: WorkflowState) => {
  const trigger = state.workflows[0]!.trigger
  return trigger.kind === 'schedule' ? trigger.due_ms : -1
}

test('a due time decides one run, and the next is past now in the same state', () => {
  const fired = schedule_fire(daily(), monday_9, ids, () => 0)
  expect(fired.decided.length).toBe(1)
  expect(fired.state.runs[0]!.cause).toBe(`due:${monday_9}`)
  expect(due_of(fired.state)).toBe(monday_9 + day_ms)
  expect(schedule_fire(fired.state, monday_9 + 1000, ids, () => 0).decided).toEqual([])
})

test('three days missed while the host was off run once', () => {
  const fired = schedule_fire(daily(), monday_9 + 3 * day_ms + 60_000, ids, () => 0)
  expect(fired.decided.length).toBe(1)
  expect(due_of(fired.state)).toBe(monday_9 + 4 * day_ms)
})

test('a paused workflow, or one past the run bound, only moves on', () => {
  const paused = schedule_fire(daily(false), monday_9, ids, () => 0)
  expect(paused.decided).toEqual([])
  expect(due_of(paused.state)).toBe(monday_9 + day_ms)
  let full = daily()
  for (let day = 0; day < workflow_runs_max; day++) {
    full = schedule_fire(full, monday_9 + day * day_ms, ids, () => 0).state
  }
  const past = schedule_fire(full, monday_9 + workflow_runs_max * day_ms, ids, () => 0)
  expect(past.decided).toEqual([])
  expect(due_of(past.state)).toBe(monday_9 + (workflow_runs_max + 1) * day_ms)
})
