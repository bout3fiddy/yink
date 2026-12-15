// Workflows and triggers, as pure state: a trigger that closes a cycle or makes a chain too long
// is refused, and the trigger reader starts a follower once, only after a run ended done.

import { expect, test } from 'bun:test'
import type { StreamEntry } from './board_stream'
import type { RunOutcome, RunOutcomeKind } from './run_outcome'
import { run_decide, stream_consume } from './workflow_runs'
import {
  workflow_add,
  workflow_chain_max,
  workflow_remove,
  workflow_request_text,
  workflow_change,
  workflows_empty,
  type Trigger,
  type WorkflowState,
} from './workflows'

const board = 'aaaaaaaaaaaaaaa1'
const wid = (n: number) => n.toString(16).padStart(16, '0')
const rid = (n: number) => `0190a000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`

function added(state: WorkflowState, n: number, trigger: Trigger = { kind: 'manual' }) {
  const id = wid(n)
  const change = workflow_add(
    state,
    { id, name: `W${n}`, board, recipe: 'Do it.', trigger, active: true },
    1,
  )
  if (!change.ok) throw new Error(change.code)
  return change.state
}

const after = (n: number): Trigger => ({ kind: 'after', workflow: wid(n) })

test('a trigger that would close a cycle is refused, and so is following itself', () => {
  let state = added(workflows_empty(), 1)
  state = added(state, 2, after(1))
  state = added(state, 3, after(2))
  expect(workflow_change(state, wid(1), { trigger: after(3) })).toMatchObject({
    ok: false,
    code: 'cycle',
  })
  expect(workflow_change(state, wid(2), { trigger: after(2) })).toMatchObject({
    ok: false,
    code: 'cycle',
  })
  expect(workflow_change(state, wid(3), { trigger: after(1) }).ok).toBe(true)
  const own = workflow_add(
    state,
    { id: wid(9), name: 'self', board, recipe: 'x', trigger: after(9), active: true },
    2,
  )
  expect(own).toMatchObject({ ok: false, code: 'not_found' })
})

test('a chain past its bound is refused, added or retriggered', () => {
  let state = added(workflows_empty(), 1)
  for (let n = 2; n <= workflow_chain_max + 1; n++) state = added(state, n, after(n - 1))
  const deeper = workflow_add(
    state,
    {
      id: wid(50),
      name: 'deep',
      board,
      recipe: 'x',
      trigger: after(workflow_chain_max + 1),
      active: true,
    },
    2,
  )
  expect(deeper).toMatchObject({ ok: false, code: 'too_deep' })
  const lone = added(state, 60)
  const moved = workflow_change(lone, wid(60), { trigger: after(workflow_chain_max + 1) })
  expect(moved).toMatchObject({ ok: false, code: 'too_deep' })
})

test('a workflow another follows cannot be removed', () => {
  const state = added(added(workflows_empty(), 1), 2, after(1))
  expect(workflow_remove(state, wid(1))).toMatchObject({ ok: false, code: 'followed' })
  expect(workflow_remove(state, wid(2)).ok).toBe(true)
})

const outcome = (kind: RunOutcomeKind): RunOutcome => ({
  outcome: kind,
  title: null,
  output: 'Three new issues.',
  steps: [],
  ended_at_ms: 5,
})

const ended = (seq: number, request_id: string, kind: RunOutcomeKind): StreamEntry => ({
  seq,
  at_ms: 5,
  kind: 'request_ended',
  board,
  request: `e${seq}`,
  request_id,
  outcome: outcome(kind),
})

function played(): WorkflowState {
  const state = added(added(workflows_empty(), 1), 2, after(1))
  const decision = {
    id: wid(100),
    workflow: wid(1),
    request_id: rid(1),
    cause: 'play:k',
    chain: [],
    input: null,
  }
  const change = run_decide(state, decision, 3)
  if (!change.ok) throw new Error(change.code)
  return change.state
}

let counter = 200
const ids = () => ({ id: wid(++counter), request_id: rid(counter) })

test('a run ended done starts its follower once, with the output as its input', () => {
  const consumed = stream_consume(played(), ended(7, rid(1), 'done'), ids)
  expect(consumed.decided.length).toBe(1)
  expect(consumed.state.cursor).toBe(7)
  const follower = consumed.state.runs.find((r) => r.id === consumed.decided[0])!
  expect(follower).toMatchObject({ workflow: wid(2), phase: 'starting', chain: [wid(1)] })
  expect(follower.input).toBe('Three new issues.')
  expect(consumed.state.runs[0]).toMatchObject({ phase: 'ended', outcome: outcome('done') })

  // The same end read again, as by a reader whose cursor was lost, decides nothing more.
  const again = stream_consume({ ...consumed.state, cursor: 6 }, ended(7, rid(1), 'done'), ids)
  expect(again.decided).toEqual([])
  expect(again.state.runs.length).toBe(2)
})

test('a run that failed or was stopped starts nothing', () => {
  for (const kind of ['failed', 'stopped'] as const) {
    const consumed = stream_consume(played(), ended(7, rid(1), kind), ids)
    expect(consumed.decided).toEqual([])
    expect(consumed.state.runs.length).toBe(1)
    expect(consumed.state.runs[0]!.outcome!.outcome).toBe(kind)
  }
})

test('Play with the same key is the same run', () => {
  const state = played()
  const decision = {
    id: wid(101),
    workflow: wid(1),
    request_id: rid(2),
    cause: 'play:k',
    chain: [],
    input: null,
  }
  const again = run_decide(state, decision, 4)
  expect(again.ok && again.run.id).toBe(wid(100))
  expect(again.ok && again.state).toBe(state)
})

test('the request is the recipe, and what the run before reported fits beside it', () => {
  const state = added(workflows_empty(), 1)
  const text = workflow_request_text(state.workflows[0]!, 'y'.repeat(9000))
  expect(text.startsWith('Run the workflow W1 once')).toBe(true)
  expect([...text].length).toBeLessThanOrEqual(4000)
})

test('a change keeps what it leaves out, even when given as undefined', () => {
  const state = added(workflows_empty(), 1)
  const change = workflow_change(state, wid(1), { name: undefined, active: false })
  expect(change).toMatchObject({ ok: true, workflow: { id: wid(1), active: false } })
  expect(change.ok && change.workflow?.name).toBe(state.workflows[0]!.name)
})
