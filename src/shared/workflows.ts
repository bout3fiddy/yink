// Workflows: recipes an agent wrote, each run once on its own as an ordinary request on its
// board, reporting back through the request's answer and steps. A trigger turns something that
// happened into one run: `manual` (Play) or `after` another workflow's run ended done. Pure;
// the host keeps the state in one file (server/workflow_store.ts). See formal/Workflows.md.
//
// A run is decided before it starts: written `starting` with its own request id, then queued,
// then `started`. The trigger reader decides followers and moves its cursor in the same write.

import { assert } from './assert'
import { board_id_pattern } from './board_session'
import { run_outcome_valid, type RunOutcome } from './run_outcome'
import type { StreamEntry } from './board_stream'
import { request_id_pattern, request_text_valid, text_code_points_max } from './whiteboard'

export const path_workflows = '/api/workflows'

export const workflows_count_max = 32
export const workflow_runs_max = 64
export const workflow_chain_max = 4
export const workflow_name_code_points_max = 60
export const workflow_recipe_code_points_max = 3000
export const workflows_state_bytes_max = 2 * 1024 * 1024
export const workflows_body_bytes_max = 16 * 1024

export const workflow_id_pattern = /^[0-9a-f]{16}$/u
export const workflow_key_pattern = /^[0-9a-zA-Z_-]{1,64}$/u

export type Trigger =
  { readonly kind: 'manual' } | { readonly kind: 'after'; readonly workflow: string }

export type Workflow = {
  readonly id: string
  readonly name: string
  readonly board: string
  readonly recipe: string
  readonly trigger: Trigger
  readonly created_at_ms: number
}

export type RunPhase = 'starting' | 'started' | 'ended'

export type Run = {
  readonly id: string
  readonly workflow: string
  readonly board: string
  readonly request_id: string

  // What started it: Play's key, or the run it followed. One run per cause and workflow.
  readonly cause: string

  // The workflows above it in its chain, nearest last: it is never one of them.
  readonly chain: readonly string[]
  readonly input: string | null
  readonly phase: RunPhase
  readonly started_at_ms: number
  readonly outcome: RunOutcome | null
}

export type WorkflowState = {
  readonly version: number

  // The trigger reader's place in the board event stream, saved with what it decided.
  readonly cursor: number
  readonly workflows: readonly Workflow[]
  readonly runs: readonly Run[]
}

export type WorkflowRefusal =
  'not_found' | 'invalid' | 'cycle' | 'too_deep' | 'list_full' | 'runs_full' | 'followed'

export type WorkflowChange =
  | {
      readonly ok: true
      readonly state: WorkflowState
      readonly run?: Run
      readonly workflow?: Workflow
    }
  | { readonly ok: false; readonly code: WorkflowRefusal; readonly message: string }

export const workflows_empty = (): WorkflowState => ({
  version: 0,
  cursor: 0,
  workflows: [],
  runs: [],
})

const refused = (code: WorkflowRefusal, message: string): WorkflowChange => ({
  ok: false,
  code,
  message,
})

const code_points = (text: string) => [...text].length

export const workflow_name_clean = (value: unknown): string | null => {
  if (typeof value !== 'string') return null

  const name = value.replace(/\s+/gu, ' ').trim()
  const fits = name !== '' && code_points(name) <= workflow_name_code_points_max
  return fits && request_text_valid(name) ? name : null
}

export const workflow_recipe_clean = (value: unknown): string | null => {
  if (typeof value !== 'string') return null

  const recipe = value.trim()
  const fits = recipe !== '' && code_points(recipe) <= workflow_recipe_code_points_max
  return fits && request_text_valid(recipe) ? recipe : null
}

// The workflows above `id`, following its triggers upstream, nearest first. Stops at a gap.
export function workflow_above(state: WorkflowState, id: string): string[] {
  const above: string[] = []
  let at = state.workflows.find((w) => w.id === id)

  for (let depth = 0; at !== undefined && at.trigger.kind === 'after'; depth++) {
    assert(depth <= workflows_count_max, 'a chain ends within the list')
    const up = at.trigger.workflow

    if (above.includes(up) || up === id) return [...above, up]

    above.push(up)
    at = state.workflows.find((w) => w.id === up)
  }

  assert(above.length <= workflows_count_max + 1, 'what is above is bounded')
  return above
}

// How many links follow below `id` at most.
function workflow_below(state: WorkflowState, id: string, depth = 0): number {
  assert(depth <= workflows_count_max, 'the list holds no cycle')
  const next = state.workflows.filter(
    (w) => w.trigger.kind === 'after' && w.trigger.workflow === id,
  )
  const below = next.reduce(
    (most, w) => Math.max(most, 1 + workflow_below(state, w.id, depth + 1)),
    0,
  )
  assert(below <= workflows_count_max, 'what follows is bounded by the list')
  return below
}

export type WorkflowAddInput = {
  readonly id: string
  readonly name: string
  readonly board: string
  readonly recipe: string
  readonly trigger: Trigger
}

// A trigger is refused when it would close a cycle or make a chain longer than its bound.
function trigger_refusal(
  state: WorkflowState,
  id: string,
  trigger: Trigger,
): WorkflowChange | null {
  assert(workflow_id_pattern.test(id), 'a trigger is for a workflow named by its id')

  if (trigger.kind === 'manual') return null

  const up = trigger.workflow

  if (!state.workflows.some((w) => w.id === up)) {
    return refused('not_found', 'No workflow of that id to follow.')
  }

  const above = workflow_above(state, up)

  if (up === id || above.includes(id)) {
    return refused('cycle', 'That would start this workflow again from its own chain.')
  }

  if (above.length + 1 + workflow_below(state, id) > workflow_chain_max) {
    return refused(
      'too_deep',
      `A chain is at most ${workflow_chain_max} workflows after the first.`,
    )
  }

  return null
}

export function workflow_add(
  state: WorkflowState,
  input: WorkflowAddInput,
  now_ms: number,
): WorkflowChange {
  assert(workflow_id_pattern.test(input.id), 'a new workflow has an id')
  assert(board_id_pattern.test(input.board), 'a workflow is on a board')

  if (state.workflows.some((w) => w.id === input.id)) return refused('invalid', 'Id in use.')

  if (state.workflows.length >= workflows_count_max) {
    return refused('list_full', `At most ${workflows_count_max} workflows. Remove one first.`)
  }

  const refusal = trigger_refusal(state, input.id, input.trigger)

  if (refusal !== null) return refusal

  const workflow: Workflow = { ...input, created_at_ms: now_ms }
  const next = { ...state, version: state.version + 1, workflows: [...state.workflows, workflow] }
  assert(workflows_state_valid(next), 'an added workflow keeps the state valid')
  assert(
    workflow_above(next, input.id).every((up) => up !== input.id),
    'no cycle is added',
  )
  return { ok: true, state: next, workflow }
}

// A workflow's trigger changed: refused, as when added, if it closes a cycle or runs too deep.
export function workflow_retrigger(state: WorkflowState, id: string, trigger: Trigger) {
  const prior = state.workflows.find((w) => w.id === id)

  if (prior === undefined) return refused('not_found', 'No such workflow.')

  const refusal = trigger_refusal(state, id, trigger)

  if (refusal !== null) return refusal

  const workflows = state.workflows.map((w) => (w.id === id ? { ...w, trigger } : w))
  const next = { ...state, version: state.version + 1, workflows }
  assert(workflows_state_valid(next), 'a changed trigger keeps the state valid')
  assert(!workflow_above(next, id).includes(id), 'no cycle is made')
  return { ok: true as const, state: next, workflow: { ...prior, trigger } }
}

export function workflow_remove(state: WorkflowState, id: string): WorkflowChange {
  assert(id.length > 0, 'a workflow removed is named')

  if (!state.workflows.some((w) => w.id === id)) return refused('not_found', 'No such workflow.')

  const followed = (w: Workflow) => w.trigger.kind === 'after' && w.trigger.workflow === id

  if (state.workflows.some(followed)) {
    return refused('followed', 'Another workflow follows this one. Remove that one first.')
  }

  const workflows = state.workflows.filter((w) => w.id !== id)
  assert(workflows.length === state.workflows.length - 1, 'one workflow goes')
  return { ok: true, state: { ...state, version: state.version + 1, workflows } }
}

// The request a run asks of its board: the recipe, and what the run before it reported.
export function workflow_request_text(workflow: Workflow, input: string | null): string {
  const head = `Run the workflow ${workflow.name} once, on your own, and report back.`
  const body = `${head}\n\n${workflow.recipe}`
  const room = text_code_points_max - code_points(body) - 40

  if (input === null || input.trim() === '' || room <= 0) return body

  const given = [...input].slice(0, room).join('')
  const text = `${body}\n\nWhat the run before reported:\n${given}`
  assert(code_points(text) <= text_code_points_max, 'a run fits a request')
  assert(request_text_valid(text) || !request_text_valid(given), 'the words stay plain')
  return text
}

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

const decline = (code: WorkflowRefusal, message: string): Decided => ({ ok: false, code, message })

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

export type Consumed = {
  readonly state: WorkflowState

  // The ids of the runs this entry decided, to be queued.
  readonly decided: readonly string[]
}

// The trigger reader consumes one entry of the stream: the run it ends, if it is one of ours,
// takes its outcome, and a run ended done decides each workflow that follows it. The cursor
// moves in the same state, which is saved in one write.
export function stream_consume(
  state: WorkflowState,
  entry: StreamEntry,
  ids: () => { id: string; request_id: string },
): Consumed {
  assert(entry.seq > state.cursor, 'an entry is consumed once, in order')
  const moved = { ...state, version: state.version + 1, cursor: entry.seq }
  const run = state.runs.find((r) => r.request_id === entry.request_id && r.board === entry.board)

  if (entry.kind !== 'request_ended' || run === undefined || run.phase === 'ended') {
    return { state: moved, decided: [] }
  }

  assert(entry.outcome !== null, 'an end carries its outcome')
  let next = run_set(moved, run.id, { phase: 'ended', outcome: entry.outcome })
  const decided: string[] = []

  if (entry.outcome.outcome !== 'done' || run.chain.length + 1 > workflow_chain_max) {
    return { state: next, decided }
  }

  const chain = [...run.chain, run.workflow]
  const follows = (w: Workflow) => w.trigger.kind === 'after' && w.trigger.workflow === run.workflow

  for (const follower of next.workflows.filter(follows)) {
    const made = { ...ids(), workflow: follower.id, cause: `run:${run.id}`, chain }
    const result = run_decide(next, { ...made, input: entry.outcome.output }, entry.at_ms)

    if (!result.ok) continue

    next = result.state
    decided.push(result.run.id)
  }

  assert(decided.length <= workflows_count_max, 'an end decides at most each workflow once')
  assert(next.cursor === entry.seq, 'the cursor moves with what was decided')
  return { state: next, decided }
}

const trigger_valid = (value: unknown): value is Trigger => {
  const t = value as Record<string, unknown> | null

  if (t === null || typeof t !== 'object') return false

  if (t.kind === 'manual') return Object.keys(t).length === 1

  return (
    t.kind === 'after' &&
    Object.keys(t).length === 2 &&
    typeof t.workflow === 'string' &&
    workflow_id_pattern.test(t.workflow)
  )
}

const workflow_valid = (value: unknown): value is Workflow => {
  const w = value as Partial<Workflow> | null

  if (w === null || typeof w !== 'object') return false

  return (
    typeof w.id === 'string' &&
    workflow_id_pattern.test(w.id) &&
    workflow_name_clean(w.name) === w.name &&
    typeof w.board === 'string' &&
    board_id_pattern.test(w.board) &&
    workflow_recipe_clean(w.recipe) === w.recipe &&
    trigger_valid(w.trigger) &&
    Number.isSafeInteger(w.created_at_ms)
  )
}

const run_valid = (value: unknown): value is Run => {
  const r = value as Partial<Run> | null

  if (r === null || typeof r !== 'object') return false

  return (
    typeof r.id === 'string' &&
    workflow_id_pattern.test(r.id) &&
    typeof r.workflow === 'string' &&
    typeof r.board === 'string' &&
    board_id_pattern.test(r.board) &&
    typeof r.request_id === 'string' &&
    request_id_pattern.test(r.request_id) &&
    typeof r.cause === 'string' &&
    Array.isArray(r.chain) &&
    r.chain.length <= workflow_chain_max &&
    !r.chain.includes(r.workflow) &&
    (r.input === null || typeof r.input === 'string') &&
    (r.phase === 'starting' || r.phase === 'started' || r.phase === 'ended') &&
    (r.phase === 'ended') === (r.outcome !== null && run_outcome_valid(r.outcome)) &&
    Number.isSafeInteger(r.started_at_ms)
  )
}

export const workflows_state_valid = (value: unknown): value is WorkflowState => {
  const s = value as Partial<WorkflowState> | null

  if (s === null || typeof s !== 'object') return false

  const { workflows, runs } = s
  return (
    Number.isSafeInteger(s.version) &&
    Number.isSafeInteger(s.cursor) &&
    (s.cursor as number) >= 0 &&
    Array.isArray(workflows) &&
    workflows.length <= workflows_count_max &&
    workflows.every(workflow_valid) &&
    new Set(workflows.map((w) => w.id)).size === workflows.length &&
    Array.isArray(runs) &&
    runs.length <= workflow_runs_max &&
    runs.every(run_valid) &&
    new Set(runs.map((r) => r.request_id)).size === runs.length
  )
}
