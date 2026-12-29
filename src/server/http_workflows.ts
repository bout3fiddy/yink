// The `/api/workflows` route, behind the flag `workflows`. GET reads the workflows and their
// runs, held with `?since=<version>` until they change, or with `?after=<seq>` the board event
// stream past a cursor. POST adds a workflow, changes one (its words, its schedule, or the
// schedule on or off), removes one, plays one, stops a run, or says one is done. An agent, by its
// board binding, writes and plays its own board's workflows only, and a run it plays is named as
// its; the person may do any. A workflow's model and level are only those this computer's agents
// offer now.

import { effort_valid } from '../shared/agent_models'
import { assert, AssertionError } from '../shared/assert'
import { member_id_valid } from '../shared/board_member'
import { board_id_pattern } from '../shared/board_session'
import { stream_entries_max } from '../shared/board_stream'
import {
  schedule_date_valid,
  schedule_days_valid,
  schedule_minutes_valid,
  schedule_times,
} from '../shared/workflow_schedule'
import {
  path_workflows,
  workflow_done_clean,
  workflow_id_pattern,
  workflow_key_pattern,
  workflow_name_clean,
  workflow_recipe_clean,
  workflows_body_bytes_max,
  workflows_state_valid,
  type WorkflowChange,
  type Workflow,
  type WorkflowRefusal,
  type WorkflowState,
  type WorkflowThinking,
} from '../shared/workflows'
import type { BoardRegistry } from './board_registry'
import { body_read, body_discard, body_grant, body_revoked, json_error } from './http_body'
import { held_look } from './http_news'
import { json_no_store } from './http_sessions'
import { workflow_thinking_default, workflow_thinking_offered } from './http_agents'
import { agent_header_claimed, bound_agent } from './http_todos'
import { StorageError } from './storage'
import { model_always, type ScheduleAsked } from './workflow_store'

export type WorkflowsContext = {
  readonly registry: BoardRegistry
  readonly machine_key?: string
}

const refusal_status: Record<WorkflowRefusal, number> = {
  not_found: 404,
  invalid: 400,
  list_full: 409,
  runs_full: 429,
  conflict: 409,
}

export const stream_read_max = 64

function state_told(state: WorkflowState): WorkflowState {
  const { stream_epoch: _, ...told } = state
  return told
}

assert(stream_read_max <= stream_entries_max, 'a read asks no more than the stream holds')

export async function workflows_route(
  request: Request,
  url: URL,
  context: WorkflowsContext,
): Promise<Response> {
  assert(url.pathname === path_workflows, 'only the workflows route comes here')

  try {
    if (request.method === 'GET') {
      return await workflows_get(request, url, context.registry, context.machine_key)
    }

    if (request.method === 'POST') return await workflows_post(request, context)
  } catch (error) {
    if (!(error instanceof StorageError) || error instanceof AssertionError) throw error

    return json_error(503, 'storage_failure', `${error.message} Check the workflows file.`)
  }

  await body_discard(request)
  return json_error(405, 'method_not_allowed', 'Use GET or POST for workflows.')
}

async function workflows_get(
  request: Request,
  url: URL,
  registry: BoardRegistry,
  machine_key?: string,
) {
  const agent = bound_agent(request, registry)

  if (agent_header_claimed(request, machine_key) && agent === null) {
    return json_error(403, 'unauthorized_agent', 'Board binding is not valid for this session.')
  }

  const after = url.searchParams.get('after')

  if (after === null) return workflows_list(request, url, registry, agent?.board ?? null)

  if (!/^\d{1,15}$/u.test(after)) {
    return json_error(400, 'invalid_after', 'Name the last entry read by its number.')
  }

  registry.workflows()
  const read = registry.stream.after(Number(after), stream_read_max, agent?.board)
  assert(read.entries.length <= stream_read_max, 'a read of the stream is bounded')
  assert(
    read.entries.every(
      (entry) => entry.seq > Number(after) && (agent === null || entry.board === agent.board),
    ),
    'only what is past and allowed is read',
  )
  return json_no_store(read)
}

// Held, like the to-dos, while the version named is the one there is.
async function workflows_list(
  request: Request,
  url: URL,
  registry: BoardRegistry,
  board: string | null,
) {
  const since = url.searchParams.get('since')

  if (since !== null && !/^\d{1,15}$/u.test(since)) {
    return json_error(400, 'invalid_since', 'Name a non-negative version number.')
  }

  const version = since === null ? null : Number(since)
  assert(version === null || Number.isSafeInteger(version), 'a version named is a number')
  const look = async () => {
    const state = registry.workflows().read()
    if (state.version === version) return null
    if (board === null) return json_no_store(state_told(state))
    const workflows = state.workflows.filter((w) => w.board === board)
    const runs = state.runs.filter((r) => r.board === board)
    assert(
      workflows.every((w) => w.board === board) && runs.every((r) => r.board === board),
      'a bound agent reads its own board workflows only',
    )
    return json_no_store(state_told({ ...state, workflows, runs }))
  }
  const answer = await held_look(request, registry.news, look)
  assert(answer !== null || version !== null, 'a read that names no version is answered')
  return answer ?? json_no_store({ version, unchanged: true })
}

function change_response(change: WorkflowChange, board: string | null): Response {
  assert(change.ok || refusal_status[change.code] >= 400, 'a refusal is told as one')

  if (!change.ok) {
    return Response.json(
      { code: change.code, message: change.message },
      { status: refusal_status[change.code], headers: { 'cache-control': 'no-store' } },
    )
  }

  const { run, workflow } = change
  assert(workflows_state_valid(change.state), 'what is told is valid')
  const state = state_told(
    board === null
      ? change.state
      : {
          ...change.state,
          workflows: change.state.workflows.filter((w) => w.board === board),
          runs: change.state.runs.filter((r) => r.board === board),
        },
  )
  return json_no_store({ ...(run && { run }), ...(workflow && { workflow }), state })
}

const date_read = (value: unknown) =>
  value === undefined || value === null ? null : schedule_date_valid(value) ? value : undefined

// A schedule as asked: its days and times of day, its window's first and last days (each may be
// left out), whether it runs until it is done in place of a last day, and whether it is on (on
// when left out). Undefined when malformed.
export function schedule_read(value: unknown): ScheduleAsked | undefined {
  const t = value as Record<string, unknown> | null

  if (t === null || typeof t !== 'object') return undefined

  const { days } = t
  const minutes = [t.minute, ...(Array.isArray(t.also) ? t.also : [])]
  const [from, until] = [date_read(t.from), date_read(t.until)]
  const on = t.on === undefined ? true : t.on
  const days_valid =
    Array.isArray(days) && days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)
  const days_sorted = days_valid ? [...new Set(days as number[])].sort((a, b) => a - b) : null
  const window = from !== undefined && until !== undefined && (!from || !until || from <= until)
  const valid = schedule_days_valid(days_sorted) && schedule_minutes_valid(minutes) && window
  assert(!valid || days_sorted.length <= 7, 'a week has seven days')

  if (!valid || typeof on !== 'boolean') return undefined

  const done = t.done === undefined ? false : t.done

  assert(schedule_minutes_valid(minutes), 'the times read are in order')

  if (t.also !== undefined && !Array.isArray(t.also)) return undefined

  if (typeof done !== 'boolean' || (done && until !== null)) return undefined

  assert(from !== undefined && until !== undefined, 'a window read is whole')
  assert(from === null || until === null || from <= until, 'a window read runs forward')
  return { days: days_sorted, ...schedule_times(minutes), from, until, on, ...(done && { done }) }
}

// The person, or an agent by its board and its name.
type Asker = { readonly board: string | null; readonly who: string | null }

// The words and schedule an add or a change asks for, and a schedule switched on or off; a
// refusal for any malformed. Left out, a change keeps it, and an add has no schedule.
function fields_read(input: Record<string, unknown>, adding: boolean) {
  const name = input.name === undefined && !adding ? undefined : workflow_name_clean(input.name)
  const recipe =
    input.recipe === undefined && !adding ? undefined : workflow_recipe_clean(input.recipe)
  const asked = input.schedule
  const schedule = asked === undefined || asked === null ? undefined : schedule_read(asked)
  const scheduled = input.scheduled
  assert(typeof input === 'object' && input !== null, 'fields are read from an object')

  if (name === null) return json_error(400, 'invalid_name', 'Give the workflow a short name.')

  const means = input.done_means === undefined ? undefined : workflow_done_clean(input.done_means)

  if (means === null) return json_error(400, 'invalid_done', 'Say what done means in a line.')

  if (recipe === null) return json_error(400, 'invalid_recipe', 'Give a recipe in plain words.')

  if ((asked !== undefined && asked !== null) !== (schedule !== undefined)) {
    const message = 'A schedule has days 0 to 6, minutes of day in order, and dates 2027-01-31.'
    return json_error(400, 'invalid_schedule', message)
  }

  if (scheduled !== undefined && (adding || typeof scheduled !== 'boolean')) {
    return json_error(400, 'invalid_scheduled', 'Switch a schedule with true or false.')
  }

  assert(!adding || (name !== undefined && recipe !== undefined), 'an add has its words')
  const words = { name, recipe, ...(means !== undefined && { done_means: means }) }
  return { ...words, schedule, scheduled: scheduled as boolean | undefined }
}

// The model and level asked: an agent of this computer's (or the first that offers the model),
// a model it offers and a level that model offers. Null is refused: a workflow always has a
// model. Left out, a change keeps it, and an add takes the default.
async function thinking_read(
  request: Request,
  value: unknown,
): Promise<WorkflowThinking | null | undefined | Response> {
  if (value === undefined) return value

  if (value === null) return json_error(400, 'invalid_model', model_always)

  const t = value as Record<string, unknown>
  const effort = t.effort ?? null
  const shaped =
    typeof t === 'object' &&
    !Array.isArray(t) &&
    (t.agent === undefined || typeof t.agent === 'string') &&
    typeof t.model === 'string' &&
    (effort === null || effort_valid(effort))

  if (!shaped) {
    return json_error(400, 'invalid_model', 'Name the agent, its model and, if any, a level.')
  }

  assert(typeof t.model === 'string', 'a model asked is named')
  const agent = typeof t.agent === 'string' ? t.agent : null
  const offered = await workflow_thinking_offered(agent, t.model, effort, body_grant(request))

  if (offered === 'unavailable') {
    return json_error(400, 'unknown_model', 'No agents can be started here.')
  }

  if (offered === null) {
    const message = 'That agent, model or level is not one this computer offers.'
    return json_error(400, 'unknown_model', message)
  }

  assert(offered.model === t.model && offered.effort === effort, 'what is offered is as asked')
  return offered
}

// One fallback model and level, or null to switch fallback off. Left out, a change keeps it.
async function fallback_read(
  request: Request,
  value: unknown,
): Promise<WorkflowThinking | null | undefined | Response> {
  assert(request.method === 'POST', 'only a write sets a fallback')

  if (value === undefined || value === null) return value

  const read = await thinking_read(request, value)
  assert(read !== undefined, 'a fallback given is read or refused')
  return read
}

function post_add(
  input: Record<string, unknown>,
  asker: Asker,
  registry: BoardRegistry,
  thinking: WorkflowThinking | null,
  fallback: WorkflowThinking | null,
) {
  assert(asker.board === null || board_id_pattern.test(asker.board), 'an agent is of a board')
  const fields = fields_read(input, true)
  const board = asker.board ?? input.board

  if (fields instanceof Response) return fields

  if (
    typeof board !== 'string' ||
    !board_id_pattern.test(board) ||
    registry.find(board) === null
  ) {
    return json_error(400, 'invalid_board', 'Name the board the workflow runs on.')
  }

  const given = input.request_id
  if (given !== undefined && (typeof given !== 'string' || !workflow_key_pattern.test(given))) {
    return json_error(400, 'invalid_request_id', 'Name the add request by its id.')
  }

  const { name, recipe, schedule, done_means } = fields
  assert(name !== undefined && recipe !== undefined, 'the words are asked')
  const words = { name, board, recipe, ...(done_means !== undefined && { done_means }) }
  const added = {
    ...words,
    schedule: schedule ?? null,
    thinking,
    fallback,
    ...(given !== undefined && { request_key: given }),
  }
  return change_response(registry.workflows().add(added), asker.board)
}

function post_run(input: Record<string, unknown>, asker: Asker, registry: BoardRegistry) {
  assert(input.action === 'stop', 'only a stop names a run')
  const id = input.run
  const workflows = registry.workflows()

  if (typeof id !== 'string' || !workflow_id_pattern.test(id)) {
    return json_error(400, 'invalid_run', 'Name the run by its id.')
  }

  const run = workflows.read().runs.find((r) => r.id === id)

  if (run === undefined || (asker.board !== null && run.board !== asker.board)) {
    return json_error(404, 'not_found', 'No such run on this board.')
  }

  const stopped = workflows.stop(id)

  if (stopped === 'ended') return json_error(409, 'ended', 'That run has already ended.')

  assert(stopped !== 'not_found', 'a run found is stopped')
  return json_no_store({ run: stopped })
}

const named_actions = ['remove', 'play', 'change', 'chat', 'done']

// A chat begun from the workflow's panel, by the id of the agent that began it: its host says so
// as it joins, while it is on the workflow's board.
function post_chat(
  workflow: Workflow,
  chat: unknown,
  registry: BoardRegistry,
  board: string | null,
) {
  const members = registry.members(workflow.board)
  const here = members.some((member) => (member.chat ?? member.id) === chat)

  if (typeof chat !== 'string' || !member_id_valid(chat) || !here) {
    return json_error(400, 'invalid_chat', 'Name the chat of an agent on its board by its id.')
  }

  const kept = registry.workflows().chat_add(workflow.id, chat)
  assert(!kept.ok || kept.workflow?.chats?.includes(chat) === true, 'the chat asked is kept')
  return change_response(kept, board)
}

// The agent says the workflow's work is done, and why, in a line.
function post_done(
  workflow: Workflow,
  why: unknown,
  registry: BoardRegistry,
  board: string | null,
) {
  const line = workflow_done_clean(why)
  assert(workflow_id_pattern.test(workflow.id), 'the workflow done is a kept one')

  if (line === null) return json_error(400, 'invalid_why', 'Say why it is done in a short line.')

  const change = registry.workflows().done(workflow.id, line)
  assert(!change.ok || change.workflow?.schedule?.done?.at_ms !== null, 'one done has ended')
  return change_response(change, board)
}

function post_named(
  input: Record<string, unknown>,
  asker: Asker,
  registry: BoardRegistry,
  thinking: WorkflowThinking | null | undefined,
  fallback: WorkflowThinking | null | undefined,
) {
  assert(named_actions.includes(input.action as string), 'a named action')
  const id = input.id
  const workflows = registry.workflows()

  if (typeof id !== 'string' || !workflow_id_pattern.test(id)) {
    return json_error(400, 'invalid_id', 'Name the workflow by its id.')
  }

  const workflow = workflows.read().workflows.find((w) => w.id === id)
  assert(workflow === undefined || workflow.id === id, 'the workflow found is the one named')

  if (workflow === undefined || (asker.board !== null && workflow.board !== asker.board)) {
    return json_error(404, 'not_found', 'No such workflow on this board.')
  }

  if (input.action === 'remove') return change_response(workflows.remove(id), asker.board)

  if (input.action === 'done') return post_done(workflow, input.why, registry, asker.board)

  if (input.action === 'chat') return post_chat(workflow, input.chat, registry, asker.board)

  if (input.action === 'change') {
    const fields = fields_read(input, false)
    if (fields instanceof Response) return fields
    return change_response(workflows.change(id, { ...fields, thinking, fallback }), asker.board)
  }

  const key = input.key

  if (typeof key !== 'string' || !workflow_key_pattern.test(key)) {
    return json_error(400, 'invalid_key', 'Play with a key: the same key is the same run.')
  }

  const by =
    asker.who === null ? { kind: 'person' as const } : { kind: 'agent' as const, name: asker.who }
  return change_response(workflows.play(id, key, by), asker.board)
}

async function workflows_post(request: Request, context: WorkflowsContext) {
  const body = await body_read(request, workflows_body_bytes_max)

  if (!body.ok) return body.response

  const input = body.value as Record<string, unknown> | null

  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return json_error(400, 'invalid_workflow', 'Send a JSON object.')
  }

  const agent = bound_agent(request, context.registry)

  if (agent_header_claimed(request, context.machine_key) && agent === null) {
    return json_error(403, 'unauthorized_agent', 'Board binding is not valid for this session.')
  }

  const asker = { board: agent?.board ?? null, who: agent?.who ?? null }
  assert(request.method === 'POST', 'only a write comes here')
  assert(agent === null || asker.board === agent.board, 'an agent asks for its own board')

  const writes = input.action === 'add' || input.action === 'change'
  const thinking = writes ? await thinking_read(request, input.thinking) : undefined
  const fallback =
    writes && !(thinking instanceof Response)
      ? await fallback_read(request, input.fallback)
      : undefined

  const denied = body_revoked(request)
  if (denied) return denied
  if (thinking instanceof Response) return thinking
  if (fallback instanceof Response) return fallback

  if (input.action === 'add') {
    const model = thinking ?? (await workflow_thinking_default(body_grant(request)))
    const revoked = body_revoked(request)
    if (revoked) return revoked

    return post_add(input, asker, context.registry, model, fallback ?? null)
  }

  if (input.action === 'stop') return post_run(input, asker, context.registry)

  if (named_actions.includes(input.action as string)) {
    return post_named(input, asker, context.registry, thinking, fallback)
  }

  const message = 'An action is add, change, remove, play, stop, done or chat.'
  return json_error(400, 'invalid_action', message)
}
