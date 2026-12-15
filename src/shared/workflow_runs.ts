// How runs move: decided, started, refused, ended, and what an end or a due time decides. Pure;
// the host's reader (server/workflow_store.ts) saves each result in one write.

import { assert } from './assert'
import type { StreamEntry } from './board_stream'
import type { RunOutcome } from './run_outcome'
import { request_id_pattern } from './whiteboard'
import { schedule_after, type ZoneOffset } from './workflow_schedule'
import {
  workflow_chain_max,
  workflow_runs_max,
  workflows_count_max,
  workflows_state_valid,
  type Run,
  type Workflow,
  type WorkflowRefusal,
  type WorkflowState,
} from './workflows'

export type RunDecision = {
  readonly id: string
  readonly workflow: string
  readonly request_id: string
  readonly cause: string
  readonly chain: readonly string[]
  readonly input: string | null
}

// A run is written as starting before its request is queued. The oldest ended runs make room.
type Decided =
  | { readonly ok: true; readonly state: WorkflowState; readonly run: Run }
  | { readonly ok: false; readonly code: WorkflowRefusal; readonly message: string }

const decline = (code: WorkflowRefusal, message: string): Decided => ({
  ok: false,
  code,
  message,
})

export function run_decide(state: WorkflowState, decision: RunDecision, now_ms: number): Decided {
  assert(request_id_pattern.test(decision.request_id), 'a run has a replay key')
  const workflow = state.workflows.find((w) => w.id === decision.workflow)

  if (workflow === undefined) return decline('not_found', 'No such workflow.')

  const prior = state.runs.find((r) => r.workflow === workflow.id && r.cause === decision.cause)

  if (prior !== undefined) return { ok: true, state, run: prior }

  if (decision.chain.includes(workflow.id)) return decline('cycle', 'A chain never runs again.')

  if (decision.chain.length > workflow_chain_max) return decline('too_deep', 'The chain is long.')

  const runs = state.runs.slice()

  if (runs.length >= workflow_runs_max) {
    const index = runs.findIndex((r) => r.phase === 'ended')

    if (index < 0) return decline('runs_full', `At most ${workflow_runs_max} runs at once.`)

    runs.splice(index, 1)
  }

  const run: Run = {
    ...decision,
    board: workflow.board,
    phase: 'starting',
    started_at_ms: now_ms,
    outcome: null,
  }
  const next = { ...state, version: state.version + 1, runs: [...runs, run] }
  assert(workflows_state_valid(next), 'a decided run keeps the state valid')
  return { ok: true, state: next, run }
}

function run_set(state: WorkflowState, id: string, change: Partial<Run>): WorkflowState {
  const prior = state.runs.find((r) => r.id === id)
  assert(prior !== undefined, 'a run changed is kept')
  assert(prior.phase !== 'ended', 'an ended run is final')
  const runs = state.runs.map((r) => (r.id === id ? { ...r, ...change } : r))
  return { ...state, version: state.version + 1, runs }
}

export function run_started(state: WorkflowState, id: string): WorkflowState {
  const run = state.runs.find((r) => r.id === id)
  assert(run !== undefined, 'a run started is kept')

  if (run.phase !== 'starting') return state

  const next = run_set(state, id, { phase: 'started' })
  assert(next.runs.length === state.runs.length, 'starting keeps every run')
  return next
}

// The board refused the request (full, gone): the run ends failed, its one outcome.
export function run_refused(state: WorkflowState, id: string, why: string, now_ms: number) {
  assert(why.length > 0, 'a refusal says why')
  assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'a refusal is placed in time')
  const outcome: RunOutcome = {
    outcome: 'failed',
    title: null,
    output: [...why].slice(0, 200).join(''),
    steps: [],
    ended_at_ms: now_ms,
  }
  return run_set(state, id, { phase: 'ended', outcome })
}

export type Ids = () => { id: string; request_id: string }

export type Decisions = {
  readonly state: WorkflowState

  // The ids of the runs decided, to be queued.
  readonly decided: readonly string[]
}

// A run of ours ended: it takes its outcome, and, ended done, decides each active workflow that
// follows it, with its output as their input. Ended already, nothing changes.
export function run_end(
  state: WorkflowState,
  id: string,
  outcome: RunOutcome,
  at_ms: number,
  ids: Ids,
): Decisions {
  const run = state.runs.find((r) => r.id === id)
  assert(run !== undefined, 'an end is of a kept run')

  if (run.phase === 'ended') return { state, decided: [] }

  let next = run_set(state, run.id, { phase: 'ended', outcome })
  const decided: string[] = []

  if (outcome.outcome !== 'done' || run.chain.length + 1 > workflow_chain_max) {
    return { state: next, decided }
  }

  const chain = [...run.chain, run.workflow]
  const follows = (w: Workflow) =>
    w.active && w.trigger.kind === 'after' && w.trigger.workflow === run.workflow

  for (const follower of next.workflows.filter(follows)) {
    const made = { ...ids(), workflow: follower.id, cause: `run:${run.id}`, chain }
    const result = run_decide(next, { ...made, input: outcome.output }, at_ms)

    if (!result.ok) continue

    next = result.state
    decided.push(result.run.id)
  }

  assert(decided.length <= workflows_count_max, 'an end decides at most each workflow once')
  assert(next.runs.find((r) => r.id === id)?.phase === 'ended', 'the run has ended')
  return { state: next, decided }
}

// The trigger reader consumes one entry of the stream: the end of a run of ours is that run's
// end. The cursor moves in the same state, which is saved in one write.
export function stream_consume(state: WorkflowState, entry: StreamEntry, ids: Ids): Decisions {
  assert(entry.seq > state.cursor, 'an entry is consumed once, in order')
  const moved = { ...state, version: state.version + 1, cursor: entry.seq }
  const run = state.runs.find((r) => r.request_id === entry.request_id && r.board === entry.board)

  if (entry.kind !== 'request_ended' || run === undefined) return { state: moved, decided: [] }

  assert(entry.outcome !== null, 'an end carries its outcome')
  const ended = run_end(moved, run.id, entry.outcome, entry.at_ms, ids)
  assert(ended.state.cursor === entry.seq, 'the cursor moves with what was decided')
  return ended
}

// Each scheduled workflow due by now decides one run, and its due time moves past now in the
// same state: a time missed while the host was off runs once. A paused one, or one past the
// run bound, only moves on.
export function schedule_fire(
  state: WorkflowState,
  now_ms: number,
  ids: Ids,
  zone: ZoneOffset,
): Decisions {
  assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'the clock reads a time')
  let next = state
  const decided: string[] = []

  for (const workflow of state.workflows) {
    const trigger = workflow.trigger

    if (trigger.kind !== 'schedule' || trigger.due_ms > now_ms) continue

    const decision = { ...ids(), workflow: workflow.id, cause: `due:${trigger.due_ms}` }
    const made = workflow.active
      ? run_decide(next, { ...decision, chain: [], input: null }, now_ms)
      : null

    if (made?.ok) {
      next = made.state
      decided.push(made.run.id)
    }

    const due_ms = schedule_after(trigger.days, trigger.minute, now_ms, zone)
    const moved = { ...trigger, due_ms }
    const workflows = next.workflows.map((w) =>
      w.id === workflow.id ? { ...w, trigger: moved } : w,
    )
    next = { ...next, version: next.version + 1, workflows }
  }

  assert(workflows_state_valid(next), 'what a due time decides is valid')
  assert(decided.length <= state.workflows.length, 'a due time decides one run')
  return { state: next, decided }
}
