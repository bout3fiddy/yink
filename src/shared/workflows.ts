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
import { request_id_pattern, request_text_valid, text_code_points_max } from './whiteboard'
import { schedule_days_valid, schedule_minute_valid, type Schedule } from './workflow_schedule'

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

assert(workflow_chain_max < workflows_count_max, 'a whole chain fits in the list')
assert(workflow_runs_max >= workflows_count_max, 'every workflow can have a run open at once')
assert(
  workflow_recipe_code_points_max + workflow_name_code_points_max + 200 <= text_code_points_max,
  'a recipe and its name fit one request',
)
assert(
  workflows_body_bytes_max >= 4 * (workflow_recipe_code_points_max + workflow_name_code_points_max),
  'a request to add the longest workflow fits its body',
)

export type Trigger =
  { readonly kind: 'manual' } | { readonly kind: 'after'; readonly workflow: string } | Schedule

export type Workflow = {
  readonly id: string
  readonly name: string
  readonly board: string
  readonly recipe: string
  readonly trigger: Trigger

  // Paused, nothing starts it but Play.
  readonly active: boolean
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

export function workflow_name_clean(value: unknown): string | null {
  if (typeof value !== 'string') return null

  const name = value.replace(/\s+/gu, ' ').trim()
  assert(!/\s\s|\n/u.test(name), 'a name is one line, singly spaced')
  const fits = name !== '' && code_points(name) <= workflow_name_code_points_max
  return fits && request_text_valid(name) ? name : null
}

export function workflow_recipe_clean(value: unknown): string | null {
  if (typeof value !== 'string') return null

  const recipe = value.trim()
  assert(recipe.length <= value.length, 'cleaning only takes away')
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
  readonly active: boolean
}

// A trigger is refused when it would close a cycle or make a chain longer than its bound.
function trigger_refusal(
  state: WorkflowState,
  id: string,
  trigger: Trigger,
): WorkflowChange | null {
  assert(workflow_id_pattern.test(id), 'a trigger is for a workflow named by its id')

  if (trigger.kind !== 'after') return null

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

  assert(above.length < workflow_chain_max, 'a chain that fits leaves room for this one')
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

export type WorkflowEdit = {
  readonly name?: string
  readonly recipe?: string
  readonly trigger?: Trigger
  readonly active?: boolean
}

// A workflow changed: its words, whether it is active, or its trigger, which is refused, as
// when added, if it closes a cycle or makes a chain too long.
export function workflow_change(state: WorkflowState, id: string, edit: WorkflowEdit) {
  const prior = state.workflows.find((w) => w.id === id)

  if (prior === undefined) return refused('not_found', 'No such workflow.')

  const refusal = edit.trigger === undefined ? null : trigger_refusal(state, id, edit.trigger)

  if (refusal !== null) return refusal

  // What is left out, or given as undefined, stays as it was.
  const given = Object.entries(edit).filter(([, value]) => value !== undefined)
  const workflow: Workflow = { ...prior, ...Object.fromEntries(given) }
  const workflows = state.workflows.map((w) => (w.id === id ? workflow : w))
  const next = { ...state, version: state.version + 1, workflows }
  assert(workflows_state_valid(next), 'a changed workflow keeps the state valid')
  assert(!workflow_above(next, id).includes(id), 'no cycle is made')
  return { ok: true as const, state: next, workflow }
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
  const runs = state.runs.filter((r) => r.workflow !== id || r.phase !== 'ended')
  return { ok: true, state: { ...state, version: state.version + 1, workflows, runs } }
}

// The workflows of other boards that follow one on `board`: a board they follow is not removed.
export function workflows_following(state: WorkflowState, board: string): Workflow[] {
  assert(board_id_pattern.test(board), 'a board is named by its id')
  const here = new Set(state.workflows.filter((w) => w.board === board).map((w) => w.id))
  const following = state.workflows.filter(
    (w) => w.board !== board && w.trigger.kind === 'after' && here.has(w.trigger.workflow),
  )
  assert(following.length <= state.workflows.length, 'followers are among the workflows')
  return following
}

// A board removed takes its workflows and their runs with it.
export function workflows_board_removed(state: WorkflowState, board: string): WorkflowState {
  assert(board_id_pattern.test(board), 'a board removed is named by its id')
  assert(workflows_following(state, board).length === 0, 'nothing elsewhere follows the board')
  const workflows = state.workflows.filter((w) => w.board !== board)
  const runs = state.runs.filter((r) => r.board !== board)
  const ids_left = new Set(workflows.map((w) => w.id))

  if (workflows.length === state.workflows.length && runs.length === state.runs.length) {
    return state
  }

  const next = { ...state, version: state.version + 1, workflows, runs }
  assert(workflows_state_valid(next), 'the workflows left are valid')
  assert(
    workflows.every((w) => w.trigger.kind !== 'after' || ids_left.has(w.trigger.workflow)),
    'no workflow left follows one gone',
  )
  return next
}

// The request a run asks of its board: the recipe, and what the run before it reported.
export function workflow_request_text(workflow: Workflow, input: string | null): string {
  const head = `Run the workflow ${workflow.name} once, on your own, and report back.`
  const body = `${head}\n\n${workflow.recipe}`
  const room = text_code_points_max - code_points(body) - 40
  assert(workflow_recipe_clean(workflow.recipe) === workflow.recipe, 'the recipe is clean')
  assert(code_points(body) <= text_code_points_max, 'the longest recipe fits a request')

  if (input === null || input.trim() === '' || room <= 0) return body

  const given = [...input].slice(0, room).join('')
  const text = `${body}\n\nWhat the run before reported:\n${given}`
  assert(code_points(text) <= text_code_points_max, 'a run fits a request')
  assert(request_text_valid(text) || !request_text_valid(given), 'the words stay plain')
  return text
}

function trigger_valid(value: unknown): value is Trigger {
  const t = value as Record<string, unknown> | null

  if (t === null || typeof t !== 'object') return false

  if (t.kind === 'manual') return Object.keys(t).length === 1

  if (t.kind === 'schedule') {
    return (
      Object.keys(t).length === 4 &&
      schedule_days_valid(t.days) &&
      schedule_minute_valid(t.minute) &&
      Number.isSafeInteger(t.due_ms)
    )
  }

  return (
    t.kind === 'after' &&
    Object.keys(t).length === 2 &&
    typeof t.workflow === 'string' &&
    workflow_id_pattern.test(t.workflow)
  )
}

function workflow_valid(value: unknown): value is Workflow {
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
    typeof w.active === 'boolean' &&
    Number.isSafeInteger(w.created_at_ms)
  )
}

function run_valid(value: unknown): value is Run {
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

export function workflows_state_valid(value: unknown): value is WorkflowState {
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
