// Workflows: recipes an agent wrote, each run once on its own as an ordinary request on its
// board, reporting back through the request's answer and steps. A run starts when someone plays
// it, the person or an agent, and on its schedule if it has one. Pure; the host keeps the state
// in one file (server/workflow_store.ts). See formal/Workflows.md.
//
// A run is decided before it starts: written `starting` with its own request id, then queued,
// then `started`. One run per workflow and key, whoever plays it.

import { assert } from './assert'
import { board_id_pattern, text_shows_words } from './board_session'
import { effort_valid, model_pattern, type Effort } from './agent_models'
import { member_label_valid } from './board_member'
import { run_outcome_valid, type RunOutcome } from './run_outcome'
import { request_id_pattern, request_text_valid, text_code_points_max } from './whiteboard'
import {
  schedule_date_valid,
  schedule_days_valid,
  schedule_minutes_valid,
  type Schedule,
  type ScheduleDone,
} from './workflow_schedule'

export const path_workflows = '/api/workflows'

export const workflows_count_max = 32

// A workflow's panel keeps its latest chats; one let go stays in the board's own chat.
export const workflow_chats_max = 8
export const workflow_runs_max = 64
export const run_cause_length_max = 69
export const workflow_retired_causes_max = 16_384
export const workflow_name_code_points_max = 60
export const workflow_recipe_code_points_max = 3000
export const workflow_done_code_points_max = 120
export const workflows_state_bytes_max = 2 * 1024 * 1024
export const workflows_body_bytes_max = 16 * 1024

export const workflow_id_pattern = /^[0-9a-f]{16}$/u
export const workflow_key_pattern = /^[0-9a-zA-Z_-]{1,64}$/u

assert(workflow_runs_max >= workflows_count_max, 'every workflow can have a run open at once')
assert(
  workflow_recipe_code_points_max +
    workflow_name_code_points_max +
    workflow_done_code_points_max +
    600 <=
    text_code_points_max,
  'a recipe and its name fit one request',
)
assert(
  workflows_body_bytes_max >= 4 * (workflow_recipe_code_points_max + workflow_name_code_points_max),
  'a request to add the longest workflow fits its body',
)

type ScheduleExtra = {
  readonly base: string
  readonly also?: readonly number[]
  readonly done?: ScheduleDone
}

export type Workflow = {
  readonly id: string
  readonly name: string
  readonly board: string
  readonly recipe: string

  // Played by hand always; on this schedule too when it has one.
  readonly schedule: Schedule | null
  readonly schedule_extra?: ScheduleExtra
  readonly created_at_ms: number

  // The model and level its runs use, each by a fresh agent of that kind started for the run.
  // Every workflow has one; none is an older file's, given the default when the workflows open
  // and run until then by the default agent at its own model. Never the board's agents.
  readonly thinking?: WorkflowThinking | null

  // One fallback model and level tried when the primary model cannot start or take the run.
  // Never the same agent and model as `thinking`.
  readonly fallback?: WorkflowThinking | null

  // The chats begun from its Edit and Investigate panel, oldest first, each by the id of the
  // agent that began it. The panel shows these of the board's chats, and no others.
  readonly chats?: readonly string[]

  // What done means for it, in a line, as its agent wrote it: shown where the person chooses
  // that it runs until it is done, and told to each run.
  readonly done_means?: string
  readonly retired_causes?: readonly string[]
  readonly request_key?: string
}

// What an agent started from a workflow's Edit or Investigate panel is for: that workflow, and
// for Investigate the run it asks about.
export type WorkflowAbout = { readonly workflow: string; readonly run?: string }

export function workflow_about_valid(value: unknown): value is WorkflowAbout {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false

  const { workflow, run, ...rest } = value as Record<string, unknown>
  return (
    Object.keys(rest).length === 0 &&
    typeof workflow === 'string' &&
    workflow_id_pattern.test(workflow) &&
    (run === undefined || (typeof run === 'string' && workflow_id_pattern.test(run)))
  )
}

// One of this computer's agents (as agents.toml names it), a model it offers and, if chosen, a
// level that model offers.
export type WorkflowThinking = {
  readonly agent: string
  readonly model: string
  readonly effort: Effort | null
}

export type RunPhase = 'starting' | 'started' | 'ended'

// Who started a run: the person, an agent by its name, or the schedule.
export type RunBy =
  | { readonly kind: 'person' }
  | { readonly kind: 'agent'; readonly name: string }
  | { readonly kind: 'schedule' }

export type Run = {
  readonly id: string
  readonly workflow: string
  readonly board: string
  readonly request_id: string

  // What started it: a play's key, or a due time. One run per cause and workflow.
  readonly cause: string
  readonly by: RunBy
  readonly phase: RunPhase
  readonly started_at_ms: number
  readonly outcome: RunOutcome | null

  // The agent started for it that took it, by its name on the board; none until taken.
  readonly agent?: string

  readonly event_id?: string
}

export const event_id_pattern = /^[0-9a-f-]{36}$/u

export type WorkflowState = {
  readonly version: number

  // The reader's place in the board event stream, saved with the runs it ended.
  readonly cursor: number
  readonly stream_epoch?: string
  readonly workflows: readonly Workflow[]
  readonly runs: readonly Run[]
}

export type WorkflowRefusal = 'not_found' | 'invalid' | 'list_full' | 'runs_full' | 'conflict'

export type WorkflowChange =
  | {
      readonly ok: true
      readonly state: WorkflowState
      readonly run?: Run
      readonly workflow?: Workflow
    }
  | { readonly ok: false; readonly code: WorkflowRefusal; readonly message: string }

// Adding always answers with the workflow it added.
export type WorkflowAddChange =
  | {
      readonly ok: true
      readonly state: WorkflowState
      readonly workflow: Workflow
    }
  | { readonly ok: false; readonly code: WorkflowRefusal; readonly message: string }

export const workflows_empty = (): WorkflowState => ({
  version: 0,
  cursor: 0,
  workflows: [],
  runs: [],
})

const refused = (
  code: WorkflowRefusal,
  message: string,
): Extract<WorkflowChange, { readonly ok: false }> => ({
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
  return fits && request_text_valid(name) && text_shows_words(name) ? name : null
}

export function workflow_recipe_clean(value: unknown): string | null {
  if (typeof value !== 'string') return null

  const recipe = value.trim()
  assert(recipe.length <= value.length, 'cleaning only takes away')
  const fits = recipe !== '' && code_points(recipe) <= workflow_recipe_code_points_max
  return fits && request_text_valid(recipe) && text_shows_words(recipe) ? recipe : null
}

// What done means, or why it is done: one short line.
export function workflow_done_clean(value: unknown): string | null {
  if (typeof value !== 'string') return null

  const line = value.replace(/\s+/gu, ' ').trim()
  assert(!/\s\s|\n/u.test(line), 'a line is one line, singly spaced')
  assert(line.length <= value.length, 'cleaning only takes away')
  const fits = line !== '' && code_points(line) <= workflow_done_code_points_max
  return fits && request_text_valid(line) && text_shows_words(line) ? line : null
}

export type WorkflowAddInput = {
  readonly id: string
  readonly name: string
  readonly board: string
  readonly recipe: string
  readonly schedule: Schedule | null
  readonly thinking?: WorkflowThinking | null
  readonly fallback?: WorkflowThinking | null
  readonly done_means?: string
  readonly request_key?: string
}

export function workflow_same_model(
  a: WorkflowThinking | null | undefined,
  b: WorkflowThinking | null | undefined,
): boolean {
  return !!a && !!b && a.agent === b.agent && a.model === b.model
}

function schedule_added_same(a: Schedule | null, b: Schedule | null): boolean {
  assert(a === null || schedule_valid(a), 'a kept schedule is whole')
  assert(b === null || schedule_valid(b), 'a retried schedule is whole')
  if (a === null || b === null) return a === b

  const also_a = a.also ?? []
  const also_b = b.also ?? []
  return (
    a.minute === b.minute &&
    also_a.length === also_b.length &&
    also_a.every((minute, i) => minute === also_b[i]) &&
    a.days.length === b.days.length &&
    a.days.every((day, i) => day === b.days[i]) &&
    a.from === b.from &&
    a.until === b.until &&
    a.on === b.on &&
    (a.done !== undefined) === (b.done !== undefined)
  )
}

function thinking_added_same(
  a: WorkflowThinking | null | undefined,
  b: WorkflowThinking | null | undefined,
): boolean {
  assert(!a || workflow_thinking_valid(a), 'a kept model is whole')
  assert(!b || workflow_thinking_valid(b), 'a retried model is whole')
  const left = a ?? null
  const right = b ?? null
  if (left === null || right === null) return left === right
  return left.agent === right.agent && left.model === right.model && left.effort === right.effort
}

function added_same(prior: Workflow, input: WorkflowAddInput): boolean {
  assert(workflow_id_pattern.test(prior.id), 'the workflow kept has its id')
  assert(prior.request_key === input.request_key, 'only the same request key is compared')
  return (
    prior.name === input.name &&
    prior.board === input.board &&
    prior.recipe === input.recipe &&
    prior.done_means === input.done_means &&
    thinking_added_same(prior.thinking, input.thinking) &&
    thinking_added_same(prior.fallback, input.fallback) &&
    schedule_added_same(prior.schedule, input.schedule)
  )
}

export function workflow_add(
  state: WorkflowState,
  input: WorkflowAddInput,
  now_ms: number,
): WorkflowAddChange {
  assert(workflow_id_pattern.test(input.id), 'a new workflow has an id')
  assert(board_id_pattern.test(input.board), 'a workflow is on a board')
  assert(input.schedule === null || schedule_valid(input.schedule), 'a schedule added is whole')
  assert(!input.thinking || workflow_thinking_valid(input.thinking), 'a model added is whole')
  assert(!input.fallback || workflow_thinking_valid(input.fallback), 'a fallback added is whole')
  assert(
    input.request_key === undefined || workflow_key_pattern.test(input.request_key),
    'an add request key is whole',
  )

  if (input.request_key !== undefined) {
    const prior = state.workflows.find((w) => w.request_key === input.request_key)
    if (prior !== undefined) {
      return added_same(prior, input)
        ? { ok: true, state, workflow: prior }
        : refused('conflict', 'That request key was used for a different workflow.')
    }
  }

  if (workflow_same_model(input.thinking, input.fallback)) {
    return refused('invalid', 'Fallback must be a different model than the primary model.')
  }

  if (state.workflows.some((w) => w.id === input.id)) return refused('invalid', 'Id in use.')

  if (state.workflows.length >= workflows_count_max) {
    return refused('list_full', `At most ${workflows_count_max} workflows. Remove one first.`)
  }

  const workflow: Workflow = { ...input, created_at_ms: now_ms }
  const next = { ...state, version: state.version + 1, workflows: [...state.workflows, workflow] }
  assert(workflows_state_valid(next), 'an added workflow keeps the state valid')
  assert(next.workflows.length <= workflows_count_max, 'the list stays within its bound')
  return { ok: true, state: next, workflow }
}

export type WorkflowEdit = {
  readonly name?: string
  readonly recipe?: string
  readonly done_means?: string

  // A schedule: its settings, and whether it is on. Off, it keeps its settings.
  readonly schedule?: Schedule

  // Another model and level. Null is never asked: a workflow always has a model.
  readonly thinking?: WorkflowThinking | null

  // One fallback model and level, or null to turn fallback off.
  readonly fallback?: WorkflowThinking | null
}

// A workflow changed: its words, or its schedule set, switched on or switched off.
export function workflow_change(state: WorkflowState, id: string, edit: WorkflowEdit) {
  const prior = state.workflows.find((w) => w.id === id)

  if (prior === undefined) return refused('not_found', 'No such workflow.')

  const schedule = edit.schedule
  assert(!schedule || schedule_valid(schedule), 'a schedule changed to is whole')
  assert(!edit.thinking || workflow_thinking_valid(edit.thinking), 'a model changed to is whole')
  assert(!edit.fallback || workflow_thinking_valid(edit.fallback), 'a fallback changed to is whole')

  const next_thinking = edit.thinking !== undefined ? edit.thinking : prior.thinking
  const next_fallback = edit.fallback !== undefined ? edit.fallback : prior.fallback

  if (edit.fallback !== undefined && workflow_same_model(next_thinking, next_fallback)) {
    return refused('invalid', 'Fallback must be a different model than the primary model.')
  }

  // What is left out, or given as undefined, stays as it was.
  // If changing primary matches the kept fallback, clear fallback so they stay distinct.
  const given = Object.entries(edit).filter(([, value]) => value !== undefined)
  const merged: Workflow = { ...prior, ...Object.fromEntries(given) }
  const workflow: Workflow =
    edit.fallback === undefined && workflow_same_model(merged.thinking, merged.fallback)
      ? { ...merged, fallback: null }
      : merged
  const workflows = state.workflows.map((w) => (w.id === id ? workflow : w))
  const next = { ...state, version: state.version + 1, workflows }
  assert(workflows_state_valid(next), 'a changed workflow keeps the state valid')
  assert(workflow.id === id && workflow.board === prior.board, 'a change keeps its place')
  return { ok: true as const, state: next, workflow }
}

// The agent of a run says the work is done: nothing runs on the schedule from then. Said again,
// what was said first stands. One that does not run until it is done is not ended by its agent.
export function workflow_done(state: WorkflowState, id: string, why: string, now_ms: number) {
  assert(workflow_done_clean(why) === why, 'why it is done is a clean line')
  const prior = state.workflows.find((w) => w.id === id)

  if (prior === undefined) return refused('not_found', 'No such workflow.')

  const schedule = prior.schedule

  if (schedule?.done === undefined) {
    return refused('invalid', 'This workflow does not run until it is done.')
  }

  if (schedule.done.at_ms !== null) return { ok: true as const, state, workflow: prior }

  const workflow = { ...prior, schedule: { ...schedule, done: { at_ms: now_ms, why } } }
  const workflows = state.workflows.map((w) => (w.id === id ? workflow : w))
  const next = { ...state, version: state.version + 1, workflows }
  assert(workflows_state_valid(next), 'a workflow done keeps the state valid')
  assert(workflow.schedule.due_ms === schedule.due_ms, 'done moves no due time')
  return { ok: true as const, state: next, workflow }
}

// A chat begun from a workflow's panel, by the id of the agent that began it, kept with the
// workflow, the oldest let go past the bound. One kept already changes nothing.
export function workflow_chat_add(state: WorkflowState, id: string, chat: string): WorkflowChange {
  assert(member_label_valid(chat), 'a chat is named by the id of the agent that began it')
  const prior = state.workflows.find((w) => w.id === id)

  if (prior === undefined) return refused('not_found', 'No such workflow.')

  if (prior.chats?.includes(chat)) return { ok: true, state, workflow: prior }

  const chats = [...(prior.chats ?? []), chat].slice(-workflow_chats_max)
  const workflow: Workflow = { ...prior, chats }
  const workflows = state.workflows.map((w) => (w.id === id ? workflow : w))
  const next = { ...state, version: state.version + 1, workflows }
  assert(workflows_state_valid(next), 'a chat kept keeps the state valid')
  assert(chats.at(-1) === chat, 'the newest chat is kept')
  return { ok: true, state: next, workflow }
}

export function workflow_remove(state: WorkflowState, id: string): WorkflowChange {
  assert(id.length > 0, 'a workflow removed is named')

  if (!state.workflows.some((w) => w.id === id)) return refused('not_found', 'No such workflow.')

  const workflows = state.workflows.filter((w) => w.id !== id)
  assert(workflows.length === state.workflows.length - 1, 'one workflow goes')
  const runs = state.runs.filter((r) => r.workflow !== id || r.phase !== 'ended')
  const next = { ...state, version: state.version + 1, workflows, runs }
  assert(workflows_state_valid(next), 'what is left is valid')
  return { ok: true, state: next }
}

// A board removed takes its workflows and their runs with it.
export function workflows_board_removed(state: WorkflowState, board: string): WorkflowState {
  assert(board_id_pattern.test(board), 'a board removed is named by its id')
  const workflows = state.workflows.filter((w) => w.board !== board)
  const runs = state.runs.filter((r) => r.board !== board)

  if (workflows.length === state.workflows.length && runs.length === state.runs.length) {
    return state
  }

  const next = { ...state, version: state.version + 1, workflows, runs }
  assert(workflows_state_valid(next), 'the workflows left are valid')
  assert(!next.runs.some((r) => r.board === board), 'no run of the board is left')
  return next
}

// What a run is told of a workflow that runs until it is done: what done means, and how to end
// it. Nothing where it has another end, or has ended.
function done_said(workflow: Workflow): string {
  const done = workflow.schedule?.done
  const means = workflow.done_means ?? 'everything the recipe asks for is done'
  assert(means.length > 0, 'what done means is said')
  assert(code_points(means) <= workflow_done_code_points_max, 'what done means is a line')

  if (done === undefined || done.at_ms !== null) return ''

  return [
    `\n\nThis workflow runs until it is done: ${means}. Once you have checked that this is so,`,
    'and nothing is left for a later run, end its schedule with: yink workflow-done',
    `--binding <your binding> --id ${workflow.id} --why <one short line>. Otherwise leave it on.`,
  ].join(' ')
}

// The request a run asks of its board: the recipe, run once.
export function workflow_request_text(workflow: Workflow): string {
  const head = `Run the workflow ${workflow.name} once, on your own, and report back.`
  const text = `${head}\n\n${workflow.recipe}${done_said(workflow)}`
  assert(workflow_recipe_clean(workflow.recipe) === workflow.recipe, 'the recipe is clean')
  assert(code_points(text) <= text_code_points_max, 'the longest recipe fits a request')
  return text
}

function schedule_done_valid(value: unknown): value is ScheduleDone {
  const d = value as Record<string, unknown> | null

  if (d === null || typeof d !== 'object' || Object.keys(d).length !== 2) return false

  if (d.at_ms === null) return d.why === null

  return Number.isSafeInteger(d.at_ms) && d.why !== null && workflow_done_clean(d.why) === d.why
}

function schedule_valid(value: unknown): value is Schedule {
  const t = value as Record<string, unknown> | null

  if (t === null || typeof t !== 'object') return false

  const from_ok = t.from === null || schedule_date_valid(t.from)
  const until_ok = t.until === null || schedule_date_valid(t.until)
  return (
    Object.keys(t).length === 6 + Number(t.done !== undefined) + Number(t.also !== undefined) &&
    (t.done === undefined || (t.until === null && schedule_done_valid(t.done))) &&
    schedule_days_valid(t.days) &&
    (t.also === undefined || (Array.isArray(t.also) && t.also.length > 0)) &&
    schedule_minutes_valid([t.minute, ...((t.also as unknown[]) ?? [])]) &&
    Number.isSafeInteger(t.due_ms) &&
    typeof t.on === 'boolean' &&
    from_ok &&
    until_ok &&
    (t.from === null || t.until === null || (t.from as string) <= (t.until as string))
  )
}

export function workflow_thinking_valid(value: unknown): value is WorkflowThinking {
  const t = value as Record<string, unknown> | null

  if (t === null || typeof t !== 'object' || Array.isArray(t)) return false

  return (
    Object.keys(t).length === 3 &&
    member_label_valid(t.agent) &&
    typeof t.model === 'string' &&
    model_pattern.test(t.model) &&
    (t.effort === null || effort_valid(t.effort))
  )
}

function schedule_base(schedule: Schedule): string {
  return JSON.stringify([schedule.days, schedule.minute, schedule.from, schedule.until])
}

function schedule_extra_of(schedule: Schedule): ScheduleExtra | null {
  if (schedule.also === undefined && schedule.done === undefined) return null
  return {
    base: schedule_base(schedule),
    ...(schedule.also !== undefined && { also: schedule.also }),
    ...(schedule.done !== undefined && { done: schedule.done }),
  }
}

function schedule_folded(schedule: unknown, extra: unknown): unknown {
  if (
    schedule === null ||
    typeof schedule !== 'object' ||
    Array.isArray(schedule) ||
    extra === null ||
    typeof extra !== 'object' ||
    Array.isArray(extra)
  ) return schedule

  const inline = schedule as Schedule
  if (inline.also !== undefined || inline.done !== undefined) return schedule
  const stored = extra as Partial<ScheduleExtra>
  if (stored.base !== schedule_base(inline)) return schedule
  const { base: _base, ...rest } = stored
  return { ...inline, ...rest }
}

function workflow_saved(workflow: Workflow): Workflow {
  const schedule = workflow.schedule
  if (schedule === null) return workflow
  const extra = schedule_extra_of(schedule)
  if (extra === null) return workflow
  const { also: _also, done: _done, ...base } = schedule
  return { ...workflow, schedule: base, schedule_extra: extra }
}

export function workflows_saved(value: unknown): unknown {
  assert(workflows_state_valid(value), 'only a whole workflow state is saved')
  const state = value as WorkflowState
  const workflows = state.workflows.map(workflow_saved)
  return workflows.some((workflow, i) => workflow !== state.workflows[i])
    ? { ...state, workflows }
    : state
}

export function workflows_restored(value: unknown): unknown {
  const state = value as Partial<WorkflowState> | null
  if (state === null || typeof state !== 'object' || Array.isArray(state)) return value
  if (!Array.isArray(state.workflows)) return value

  let changed = false
  const workflows = state.workflows.map((raw) => {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw
    const workflow = raw as Partial<Workflow>
    if (!('schedule_extra' in workflow)) return raw
    changed = true
    const { schedule_extra: extra, ...rest } = workflow
    const schedule = schedule_folded(rest.schedule, extra)
    return schedule === rest.schedule ? rest : { ...rest, schedule }
  })
  return changed ? { ...state, workflows } : value
}

function workflow_valid(value: unknown): value is Workflow {
  const w = value as Partial<Workflow> | null

  if (w === null || typeof w !== 'object') return false

  const schedule = schedule_folded(w.schedule, w.schedule_extra)
  return (
    typeof w.id === 'string' &&
    workflow_id_pattern.test(w.id) &&
    workflow_name_clean(w.name) === w.name &&
    typeof w.board === 'string' &&
    board_id_pattern.test(w.board) &&
    workflow_recipe_clean(w.recipe) === w.recipe &&
    (schedule === null || schedule_valid(schedule)) &&
    (w.thinking === undefined || w.thinking === null || workflow_thinking_valid(w.thinking)) &&
    (w.fallback === undefined || w.fallback === null || workflow_thinking_valid(w.fallback)) &&
    !workflow_same_model(w.thinking, w.fallback) &&
    (w.done_means === undefined || workflow_done_clean(w.done_means) === w.done_means) &&
    (w.chats === undefined ||
      (Array.isArray(w.chats) &&
        w.chats.length <= workflow_chats_max &&
        w.chats.every((chat) => member_label_valid(chat)) &&
        new Set(w.chats).size === w.chats.length)) &&
    (w.retired_causes === undefined ||
      (Array.isArray(w.retired_causes) &&
        w.retired_causes.every(
          (cause) =>
            typeof cause === 'string' &&
            /^(play|due):/u.test(cause) &&
            cause.length <= run_cause_length_max,
        ) &&
        new Set(w.retired_causes).size === w.retired_causes.length)) &&
    (w.request_key === undefined ||
      (typeof w.request_key === 'string' && workflow_key_pattern.test(w.request_key))) &&
    Number.isSafeInteger(w.created_at_ms)
  )
}

function run_by_valid(value: unknown): value is RunBy {
  const by = value as Record<string, unknown> | null

  if (by === null || typeof by !== 'object') return false

  if (by.kind === 'agent') return Object.keys(by).length === 2 && member_label_valid(by.name)

  return (by.kind === 'person' || by.kind === 'schedule') && Object.keys(by).length === 1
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
    run_by_valid(r.by) &&
    (r.phase === 'starting' || r.phase === 'started' || r.phase === 'ended') &&
    (r.phase === 'ended') === (r.outcome !== null && run_outcome_valid(r.outcome)) &&
    (r.agent === undefined || member_label_valid(r.agent)) &&
    (r.event_id === undefined || event_id_pattern.test(r.event_id)) &&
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
    (s.stream_epoch === undefined ||
      (typeof s.stream_epoch === 'string' && /^[0-9a-f]{32}$/u.test(s.stream_epoch))) &&
    Array.isArray(workflows) &&
    workflows.length <= workflows_count_max &&
    workflows.every(workflow_valid) &&
    new Set(workflows.map((w) => w.id)).size === workflows.length &&
    new Set(workflows.flatMap((w) => (w.request_key === undefined ? [] : [w.request_key])))
      .size === workflows.filter((w) => w.request_key !== undefined).length &&
    Array.isArray(runs) &&
    runs.length <= workflow_runs_max &&
    runs.every(run_valid) &&
    new Set(runs.map((r) => r.request_id)).size === runs.length &&
    workflows.reduce((count, w) => count + (w.retired_causes?.length ?? 0), 0) <=
      workflow_retired_causes_max
  )
}
