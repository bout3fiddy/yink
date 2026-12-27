// How runs move: decided, started, refused, ended, and what a due time decides. Pure;
// the host's reader (server/workflow_store.ts) saves each result in one write.

import { assert } from './assert'
import type { StreamEntry } from './board_stream'
import { clipped, type RunOutcome } from './run_outcome'
import { request_id_pattern } from './whiteboard'
import {
  schedule_after,
  schedule_day_start_ms,
  schedule_minutes,
  schedule_within,
  type ZoneOffset,
} from './workflow_schedule'
import {
  run_cause_length_max,
  workflow_retired_causes_max,
  workflow_runs_max,
  workflows_state_valid,
  type Run,
  type RunBy,
  type WorkflowRefusal,
  type WorkflowState,
} from './workflows'

export type RunDecision = {
  readonly id: string
  readonly workflow: string
  readonly request_id: string
  readonly cause: string
  readonly by: RunBy
}

// A run is written as starting before its request is queued. The oldest ended runs make room,
// and their play keys are kept: a key already decided is the run it made, or no new run.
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
  assert(/^(play|due):/u.test(decision.cause), 'a run is caused by a play or a due time')
  assert(
    (decision.by.kind === 'schedule') === decision.cause.startsWith('due:'),
    'only the schedule starts a run on a due time',
  )
  const workflow = state.workflows.find((w) => w.id === decision.workflow)

  if (workflow === undefined) return decline('not_found', 'No such workflow.')

  const prior = state.runs.find((r) => r.workflow === workflow.id && r.cause === decision.cause)

  if (prior !== undefined) return { ok: true, state, run: prior }

  if (workflow.retired_causes?.includes(decision.cause)) {
    return decline('invalid', 'That key has already run this workflow.')
  }

  const runs = state.runs.slice()
  let workflows = state.workflows

  if (runs.length >= workflow_runs_max) {
    const index = runs.findIndex((r) => r.phase === 'ended')

    if (index < 0) return decline('runs_full', `At most ${workflow_runs_max} runs at once.`)

    const gone = runs[index]!
    if (gone.cause.startsWith('play:')) {
      if (gone.cause.length > run_cause_length_max) {
        return decline('runs_full', 'A play key is too long to keep.')
      }

      const retired = state.workflows.reduce(
        (count, w) => count + (w.retired_causes?.length ?? 0),
        0,
      )
      if (retired >= workflow_retired_causes_max) {
        return decline('runs_full', 'The workflows have kept all the play keys they can.')
      }

      workflows = state.workflows.map((w) =>
        w.id === gone.workflow
          ? { ...w, retired_causes: [...(w.retired_causes ?? []), gone.cause] }
          : w,
      )
    }
    runs.splice(index, 1)
  }

  const run: Run = {
    ...decision,
    board: workflow.board,
    phase: 'starting',
    started_at_ms: now_ms,
    outcome: null,
  }
  const next = { ...state, version: state.version + 1, runs: [...runs, run], workflows }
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

export function run_started(state: WorkflowState, id: string, agent?: string): WorkflowState {
  const run = state.runs.find((r) => r.id === id)
  assert(run !== undefined, 'a run started is kept')

  if (run.phase !== 'starting') return state

  const next = run_set(state, id, { phase: 'started', ...(agent !== undefined && { agent }) })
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
    output: clipped(why, 200),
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

// A run of ours ended: it takes its outcome. Ended already, nothing changes.
export function run_end(state: WorkflowState, id: string, outcome: RunOutcome): WorkflowState {
  const run = state.runs.find((r) => r.id === id)
  assert(run !== undefined, 'an end is of a kept run')

  if (run.phase === 'ended') return state

  const next = run_set(state, run.id, { phase: 'ended', outcome })
  assert(next.runs.find((r) => r.id === id)?.outcome === outcome, 'the run has ended')
  return next
}

// The reader consumes one entry of the stream: the end of a run of ours is that run's end. The
// cursor moves in the same state, which is saved in one write.
export function stream_consume(state: WorkflowState, entry: StreamEntry): WorkflowState {
  assert(entry.seq > state.cursor, 'an entry is consumed once, in order')
  const moved = { ...state, version: state.version + 1, cursor: entry.seq }
  const run = state.runs.find((r) => r.request_id === entry.request_id && r.board === entry.board)

  if (entry.kind !== 'request_ended' || run === undefined) return moved

  assert(entry.outcome !== null, 'an end carries its outcome')
  const ended = run_end(moved, run.id, entry.outcome)
  assert(ended.cursor === entry.seq, 'the cursor moves with the end')
  return ended
}

// Each scheduled workflow due by now decides one run, and its due time moves past now in the
// same state: a time missed while the host was off runs once. One switched off decides nothing,
// and one outside its window, or past the run bound, only moves on.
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
    const schedule = workflow.schedule

    if (schedule === null || !schedule.on || schedule.due_ms > now_ms) continue

    let due_ms = schedule.due_ms
    if (schedule.from !== null) {
      const start_ms = schedule_day_start_ms(schedule.from, zone)
      if (due_ms < start_ms) {
        due_ms = schedule_after(schedule.days, schedule_minutes(schedule), start_ms - 1, zone)
      }
    }
    const cause = `due:${due_ms}`
    const decision = { ...ids(), workflow: workflow.id, cause, by: { kind: 'schedule' } as const }
    const within = due_ms <= now_ms && schedule_within(schedule, due_ms, now_ms, zone)
    const made = within ? run_decide(next, decision, now_ms) : null

    if (made?.ok) {
      next = made.state
      decided.push(made.run.id)
    }

    const next_due_ms = schedule_after(schedule.days, schedule_minutes(schedule), now_ms, zone)
    const moved = { ...schedule, due_ms: next_due_ms }
    const workflows = next.workflows.map((w) =>
      w.id === workflow.id ? { ...w, schedule: moved } : w,
    )
    next = { ...next, version: next.version + 1, workflows }
  }

  assert(workflows_state_valid(next), 'what a due time decides is valid')
  assert(decided.length <= state.workflows.length, 'a due time decides one run')
  return { state: next, decided }
}
