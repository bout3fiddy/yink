// The `/api/workflows` route, behind the flag `workflows`. GET reads the workflows and their
// runs, or with `?after=<seq>` the board event stream past a cursor. POST adds a workflow,
// changes one's trigger, removes one or plays one. An agent, by its board binding, writes and
// plays its own board's workflows only; the person may do any.

import { assert, AssertionError } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import {
  path_workflows,
  workflow_id_pattern,
  workflow_key_pattern,
  workflow_name_clean,
  workflow_recipe_clean,
  workflows_body_bytes_max,
  type Trigger,
  type WorkflowChange,
  type WorkflowRefusal,
} from '../shared/workflows'
import type { BoardRegistry } from './board_registry'
import { body_read, body_discard, json_error } from './http_body'
import { json_no_store } from './http_sessions'
import { bound_agent } from './http_todos'
import { StorageError } from './storage'

export type WorkflowsContext = {
  readonly registry: BoardRegistry
  readonly machine_key?: string
}

const refusal_status: Record<WorkflowRefusal, number> = {
  not_found: 404,
  invalid: 400,
  cycle: 409,
  too_deep: 409,
  list_full: 409,
  runs_full: 429,
  followed: 409,
}

export async function workflows_route(
  request: Request,
  url: URL,
  context: WorkflowsContext,
): Promise<Response> {
  assert(url.pathname === path_workflows, 'only the workflows route comes here')

  try {
    if (request.method === 'GET') return workflows_get(url, context.registry)

    if (request.method === 'POST') return await workflows_post(request, url, context)
  } catch (error) {
    if (!(error instanceof StorageError) || error instanceof AssertionError) throw error

    return json_error(503, 'storage_failure', `${error.message} Check the workflows file.`)
  }

  await body_discard(request)
  return json_error(405, 'method_not_allowed', 'Use GET or POST for workflows.')
}

function workflows_get(url: URL, registry: BoardRegistry): Response {
  const workflows = registry.workflows()
  const after = url.searchParams.get('after')

  if (after === null) return json_no_store(workflows.read())

  if (!/^\d{1,15}$/u.test(after)) {
    return json_error(400, 'invalid_after', 'Name the last entry read by its number.')
  }

  const read = registry.stream.after(Number(after), 64)
  assert(read.entries.length <= 64, 'a read of the stream is bounded')
  return json_no_store(read)
}

function change_response(change: WorkflowChange): Response {
  assert(change.ok || refusal_status[change.code] >= 400, 'a refusal is told as one')
  if (!change.ok) {
    return Response.json(
      { error: change.code, message: change.message },
      { status: refusal_status[change.code], headers: { 'cache-control': 'no-store' } },
    )
  }

  const { run, workflow } = change
  return json_no_store({ ...(run && { run }), ...(workflow && { workflow }), state: change.state })
}

const trigger_read = (value: unknown): Trigger | null => {
  const t = value as Record<string, unknown> | null | undefined

  if (t === undefined || t === null) return { kind: 'manual' }

  if (typeof t !== 'object') return null

  if (t.kind === 'manual') return { kind: 'manual' }

  const up = t.workflow
  const after = t.kind === 'after' && typeof up === 'string' && workflow_id_pattern.test(up)
  return after ? { kind: 'after', workflow: up } : null
}

type Asker = { readonly board: string | null }

function post_add(input: Record<string, unknown>, asker: Asker, registry: BoardRegistry) {
  const name = workflow_name_clean(input.name)
  const recipe = workflow_recipe_clean(input.recipe)
  const trigger = trigger_read(input.trigger)
  const board = asker.board ?? input.board

  if (name === null) return json_error(400, 'invalid_name', 'Give the workflow a short name.')

  if (recipe === null) return json_error(400, 'invalid_recipe', 'Give a recipe in plain words.')

  if (trigger === null) return json_error(400, 'invalid_trigger', 'A trigger is manual or after.')

  if (typeof board !== 'string' || registry.find(board) === null) {
    return json_error(400, 'invalid_board', 'Name the board the workflow runs on.')
  }

  assert(board_id_pattern.test(board), 'a listed board has an id')
  return change_response(registry.workflows().add({ name, board, recipe, trigger }))
}

function post_named(input: Record<string, unknown>, asker: Asker, registry: BoardRegistry) {
  assert(['remove', 'play', 'trigger'].includes(input.action as string), 'a named action')
  assert(asker.board === null || board_id_pattern.test(asker.board), 'an agent is of a board')
  const id = input.id
  const workflows = registry.workflows()

  if (typeof id !== 'string' || !workflow_id_pattern.test(id)) {
    return json_error(400, 'invalid_id', 'Name the workflow by its id.')
  }

  const workflow = workflows.read().workflows.find((w) => w.id === id)

  if (workflow === undefined || (asker.board !== null && workflow.board !== asker.board)) {
    return json_error(404, 'not_found', 'No such workflow on this board.')
  }

  if (input.action === 'remove') return change_response(workflows.remove(id))

  if (input.action === 'trigger') {
    const trigger = trigger_read(input.trigger)

    if (trigger === null) return json_error(400, 'invalid_trigger', 'A trigger is manual or after.')

    return change_response(workflows.retrigger(id, trigger))
  }

  const key = input.key

  if (typeof key !== 'string' || !workflow_key_pattern.test(key)) {
    return json_error(400, 'invalid_key', 'Play with a key: the same key is the same run.')
  }

  return change_response(workflows.play(id, key))
}

async function workflows_post(request: Request, url: URL, context: WorkflowsContext) {
  const body = await body_read(request, workflows_body_bytes_max)

  if (!body.ok) return body.response

  const input = body.value as Record<string, unknown> | null

  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return json_error(400, 'invalid_workflow', 'Send a JSON object.')
  }

  const agent = bound_agent(request, url, context.registry, context.machine_key)

  if (request.headers.has('x-board-owner') && agent === null) {
    return json_error(403, 'unauthorized_agent', 'Board binding is not valid for this session.')
  }

  const asker = { board: agent?.board ?? null }
  assert(request.method === 'POST', 'only a write comes here')
  assert(agent === null || asker.board === agent.board, 'an agent asks for its own board')

  if (input.action === 'add') return post_add(input, asker, context.registry)

  if (input.action === 'remove' || input.action === 'play' || input.action === 'trigger') {
    return post_named(input, asker, context.registry)
  }

  return json_error(400, 'invalid_action', 'An action is add, trigger, remove or play.')
}
