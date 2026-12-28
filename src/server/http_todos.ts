// The `/api/todos` route: GET reads (or long-polls with `?since=<version>`) the shared to-do
// state across all boards; POST applies one validated action (add, suggest, keep, skip, update,
// delete, mute_board). Bound agent calls authenticate via their board binding and cannot spoof
// another board or bypass the anti-flood gates.

import { uuid_v7 } from '../runtime/runtime'
import { assert } from '../shared/assert'
import { project_id_pattern, project_of } from '../shared/board_project'
import { board_id_pattern } from '../shared/board_session'
import { chat_wait_ms } from '../shared/constants'
import {
  path_todos,
  todo_date_valid,
  todo_epoch_pattern,
  todo_event_pattern,
  todo_id_pattern,
  todo_key_clean,
  todo_note_clean,
  todo_title_clean,
  todos_body_bytes_max,
  type TodoMutation,
  type TodoRefusalCode,
} from '../shared/todos'
import { credential_pattern, type BoardEvent } from '../shared/whiteboard'
import type { BoardRegistry } from './board_registry'
import { body_discard, body_grant, body_read, json_error } from './http_body'
import { json_no_store } from './http_sessions'
import { wait_for_change } from './http_wait'
import { authorized } from './whiteboard_keys'

export type TodosContext = {
  readonly registry: BoardRegistry
  readonly wait_ms?: number
  readonly machine_key?: string
}

export async function todos_route(
  request: Request,
  url: URL,
  context: TodosContext,
): Promise<Response> {
  assert(url.pathname === path_todos, 'only the todos route comes here')
  const wait_ms = context.wait_ms ?? chat_wait_ms
  assert(wait_ms > 0, 'held todos wait is bounded')

  if (request.method === 'GET') {
    return todos_get(request, url, context.registry, wait_ms, context.machine_key)
  }

  if (request.method === 'POST') return todos_post(request, context)

  await body_discard(request)
  return json_error(405, 'method_not_allowed', 'Use GET or POST for to-dos.')
}

async function todos_get(
  request: Request,
  url: URL,
  registry: BoardRegistry,
  wait_ms: number,
  machine_key?: string,
): Promise<Response> {
  const has_agent_header = agent_header_claimed(request, machine_key)
  const agent = bound_agent(request, registry)
  if (has_agent_header && agent === null) {
    return json_error(403, 'unauthorized_agent', 'Board binding is not valid for this session.')
  }
  if (agent !== null) {
    return json_error(403, 'agent_forbidden', 'A board binding may only add to-dos.')
  }
  const since = url.searchParams.get('since')
  const epoch = url.searchParams.get('epoch')
  if (since !== null && !/^\d{1,15}$/u.test(since)) {
    return json_error(400, 'invalid_since', 'Name a non-negative version number.')
  }
  if (epoch !== null && !todo_epoch_pattern.test(epoch)) {
    return json_error(400, 'invalid_epoch', 'Name a valid to-do epoch.')
  }
  const wanted = since === null ? null : Number(since)
  assert(
    epoch === null || todo_epoch_pattern.test(epoch),
    'a request epoch is sixteen hex digits',
  )
  const now_ms = registry.now_ms()
  const current = registry.todos.read(now_ms)
  assert(
    current.epoch === undefined || todo_epoch_pattern.test(current.epoch),
    'a stored epoch is sixteen hex digits',
  )
  const same_epoch = epoch === null ? current.epoch === undefined : epoch === current.epoch
  const empty_recovery = epoch !== null && current.version === 0 && current.epoch === undefined
  const same_version = wanted !== null && wanted === current.version

  if (wanted !== null && ((same_version && (same_epoch || epoch === null)) || empty_recovery)) {
    await wait_for_change(request, registry.todos, wait_ms)
  }

  const latest = registry.todos.read(registry.now_ms())
  if (
    wanted !== null &&
    ((wanted === latest.version && same_epoch && latest.epoch === current.epoch) ||
      (empty_recovery && latest.version === 0 && latest.epoch === undefined))
  ) {
    const kept_epoch = epoch ?? latest.epoch
    return json_no_store({
      version: wanted,
      ...(kept_epoch !== undefined ? { epoch: kept_epoch } : {}),
      unchanged: true,
    })
  }

  return json_no_store(latest)
}

type BoundAgent = {
  readonly board: string
  readonly who: string
  readonly project: string | null
}

// Any `x-board-owner` header, or any `Authorization` header that is not the computer's own
// machine key, claims an agent credential and must not fall through as an unbound owner.
export function agent_header_claimed(request: Request, key?: string): boolean {
  assert(key === undefined || credential_pattern.test(key), 'a machine key has the fixed width')
  if (request.headers.has('x-board-owner')) return true
  if (!request.headers.has('authorization')) return false
  return key === undefined || !authorized(request, key)
}

// Authenticates an agent CLI call already admitted by route_access.
export function bound_agent(request: Request, registry: BoardRegistry): BoundAgent | null {
  const grant = body_grant(request)
  if (grant?.kind !== 'agent' || !grant.live || !grant.board) return null
  const member = registry.members(grant.board).find((one) => one.id === grant.id)
  if (!member) return null
  const project = project_of(registry.projects(), grant.board)?.id ?? null
  return { board: grant.board, who: member.label, project }
}

const refusal_status: Record<TodoRefusalCode, number> = {
  board_muted: 409,
  previously_skipped: 409,
  turn_limit: 429,
  board_slots_full: 409,
  home_slots_full: 409,
  list_full: 409,
  not_found: 404,
  invalid_state: 400,
}

function mutation_response(result: TodoMutation, agent_board: string | null = null): Response {
  assert(agent_board === null || board_id_pattern.test(agent_board), 'agent board is valid')
  if (!result.ok) {
    assert(result.code in refusal_status, 'refusal code maps to an HTTP status')
    const existing =
      result.existing === undefined
        ? undefined
        : agent_board === null
          ? result.existing
          : result.existing.filter((one) => one.board === agent_board)
    return Response.json(
      {
        error: result.code,
        message: result.message,
        ...(existing !== undefined && (agent_board === null || existing.length > 0)
          ? { existing }
          : {}),
      },
      { status: refusal_status[result.code], headers: { 'cache-control': 'no-store' } },
    )
  }
  assert(result.state.version >= 0, 'mutation state version is non-negative')
  const item =
    result.item !== undefined && (agent_board === null || result.item.board === agent_board)
      ? result.item
      : undefined
  return json_no_store({
    version: result.state.version,
    changed: result.changed,
    ...(item !== undefined ? { item } : {}),
    ...(result.deduped === true ? { deduped: true } : {}),
    ...(result.offer_mute === true ? { offer_mute: true } : {}),
    ...(agent_board === null ? { state: result.state } : {}),
  })
}

const parse_opt_string = (
  raw: unknown,
): { ok: true; value: string | null | undefined } | { ok: false } =>
  raw === undefined
    ? { ok: true, value: undefined }
    : raw === null
      ? { ok: true, value: null }
      : typeof raw === 'string'
        ? { ok: true, value: raw }
        : { ok: false }

function parse_due(raw: unknown): { ok: true; value: string | null | undefined } | { ok: false } {
  if (raw === undefined) return { ok: true, value: undefined }
  if (raw === null || raw === '') return { ok: true, value: null }
  if (typeof raw !== 'string' || !todo_date_valid(raw)) return { ok: false }
  return { ok: true, value: raw }
}

function parse_project(
  raw: unknown,
  registry: BoardRegistry,
): { ok: true; value: string | null | undefined } | { ok: false } {
  if (raw === undefined) return { ok: true, value: undefined }
  if (raw === null || raw === '') return { ok: true, value: null }
  if (typeof raw !== 'string' || !project_id_pattern.test(raw)) return { ok: false }
  if (!registry.projects().some((one) => one.id === raw)) return { ok: false }
  return { ok: true, value: raw }
}

type CommonFields = {
  readonly title: string
  readonly note: string | null
  readonly due_date: string | null
  readonly key: string | null
}

function parse_common(input: Record<string, unknown>): CommonFields | Response {
  assert(typeof input === 'object' && input !== null, 'input is an object')
  const title = typeof input.title === 'string' ? todo_title_clean(input.title) : null
  if (title === null) return json_error(400, 'invalid_title', 'Give a short one-line title.')
  const note_raw = parse_opt_string(input.note)
  if (!note_raw.ok) return json_error(400, 'invalid_note', 'Note must be plain text.')
  const note = todo_note_clean(note_raw.value)
  if (
    note_raw.value !== undefined &&
    note_raw.value !== null &&
    note_raw.value.trim() !== '' &&
    note === null
  ) {
    return json_error(400, 'invalid_note', 'Keep notes under 400 characters.')
  }
  const due = parse_due(input.due_date)
  if (!due.ok) return json_error(400, 'invalid_due_date', 'Use YYYY-MM-DD for a due date.')
  const key_raw = parse_opt_string(input.key)
  if (!key_raw.ok) {
    return json_error(400, 'invalid_key', 'Use lowercase letters, digits, or : . - _ / for key.')
  }
  const key = todo_key_clean(key_raw.value)
  if (key_raw.value !== undefined && key_raw.value !== null && key === null) {
    return json_error(400, 'invalid_key', 'Use lowercase letters, digits, or : . - _ / for key.')
  }
  assert(title.length > 0, 'parsed title is non-empty')
  return { title, note, due_date: due.value ?? null, key }
}

const is_owner_request = (one: BoardEvent): boolean =>
  one.asked === undefined &&
  one.agent_sent === undefined &&
  one.held_for === undefined &&
  one.workflow === undefined &&
  one.guest_name === undefined

function event_find(
  registry: BoardRegistry,
  board: string,
  event: string,
): BoardEvent | undefined {
  assert(board_id_pattern.test(board), 'event lookup names a valid board')
  assert(todo_event_pattern.test(event), 'event lookup names a valid event')
  const lookup = registry.board(board)
  return lookup.kind === 'board'
    ? lookup.board.events.chat().events.find((one) => one.id === event)
    : undefined
}

function post_suggest(
  input: Record<string, unknown>,
  agent: BoundAgent | null,
  registry: BoardRegistry,
  now_ms: number,
): Response {
  assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'suggest timestamp is valid')
  if (agent === null) {
    return json_error(403, 'agent_binding_required', 'Use --binding to suggest a to-do.')
  }
  const fields = parse_common(input)
  if (fields instanceof Response) return fields
  const event_raw = parse_opt_string(input.event)
  if (!event_raw.ok) return json_error(400, 'invalid_event', 'Event id is malformed.')
  const event = event_raw.value ?? null
  if (event !== null && !todo_event_pattern.test(event)) {
    return json_error(400, 'invalid_event', 'Event id is malformed.')
  }
  if (event !== null) {
    const matched = event_find(registry, agent.board, event)
    if (matched === undefined || matched.agent_sent === true) {
      return json_error(403, 'unknown_event', 'No event on this board matches --event.')
    }
  }
  const replace_raw = parse_opt_string(input.replace)
  if (!replace_raw.ok) return json_error(400, 'invalid_replace', 'Replace id is malformed.')
  const replace = replace_raw.value ?? null
  if (replace !== null && !todo_id_pattern.test(replace)) {
    return json_error(400, 'invalid_replace', 'Replace id is malformed.')
  }
  assert(board_id_pattern.test(agent.board), 'agent board is valid')
  return mutation_response(
    registry.todos.suggest(
      {
        id: uuid_v7(),
        ...fields,
        project: agent.project,
        board: agent.board,
        who: agent.who,
        event,
        replace,
      },
      now_ms,
    ),
    agent.board,
  )
}

function agent_add_event(
  input: Record<string, unknown>,
  registry: BoardRegistry,
  board: string,
): string | Response {
  assert(typeof input === 'object' && input !== null, 'agent add input is an object')
  assert(board_id_pattern.test(board), 'agent add board is valid')
  const requested_by = parse_opt_string(input.requested_by)
  if (!requested_by.ok || input.requested_by === null) {
    return json_error(400, 'invalid_requested_by', 'Requested-by must be an event id.')
  }
  const event_raw = parse_opt_string(input.event)
  if (
    !event_raw.ok ||
    event_raw.value === null ||
    (event_raw.value !== undefined && !todo_event_pattern.test(event_raw.value))
  ) {
    return json_error(400, 'invalid_event', 'Event id is malformed.')
  }
  const event = requested_by.value ?? event_raw.value ?? null
  if (event === null || !todo_event_pattern.test(event)) {
    return json_error(
      400,
      'requested_by_required',
      'Agents need --requested-by <event-id> to add directly; otherwise use todo-suggest.',
    )
  }
  const human_event = event_find(registry, board, event)
  if (human_event === undefined || !is_owner_request(human_event)) {
    return json_error(
      403,
      'unknown_human_event',
      'No human request on this board matches --requested-by. Use todo-suggest instead.',
    )
  }
  assert(is_owner_request(human_event), 'verified event is from the person')
  return event
}

function post_add(
  input: Record<string, unknown>,
  agent: BoundAgent | null,
  registry: BoardRegistry,
  now_ms: number,
): Response {
  assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'add timestamp is valid')
  const fields = parse_common(input)
  if (fields instanceof Response) return fields

  if (agent !== null) {
    const event = agent_add_event(input, registry, agent.board)
    if (event instanceof Response) return event
    return mutation_response(
      registry.todos.add(
        {
          id: uuid_v7(),
          ...fields,
          project: agent.project,
          board: agent.board,
          who: agent.who,
          event,
        },
        now_ms,
      ),
      agent.board,
    )
  }

  const project = parse_project(input.project, registry)
  if (!project.ok) return json_error(400, 'invalid_project', 'Unknown project id.')
  assert(agent === null, 'direct personal add has no bound agent')
  return mutation_response(
    registry.todos.add(
      {
        id: uuid_v7(),
        ...fields,
        project: project.value ?? null,
        board: null,
        who: null,
        event: null,
      },
      now_ms,
    ),
  )
}

function post_update(
  input: Record<string, unknown>,
  registry: BoardRegistry,
  now_ms: number,
): Response {
  assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'update timestamp is valid')
  const id = typeof input.id === 'string' && todo_id_pattern.test(input.id) ? input.id : null
  if (id === null) return json_error(400, 'invalid_id', 'Name a valid to-do id.')
  let status: 'open' | 'done' | undefined
  if (input.status !== undefined) {
    if (input.status !== 'open' && input.status !== 'done') {
      return json_error(400, 'invalid_status', 'Status must be open or done.')
    }
    status = input.status
  }
  let title: string | undefined
  if (input.title !== undefined) {
    const cleaned = typeof input.title === 'string' ? todo_title_clean(input.title) : null
    if (cleaned === null) return json_error(400, 'invalid_title', 'Give a short one-line title.')
    title = cleaned
  }
  let note: string | null | undefined
  if (input.note !== undefined) {
    if (input.note !== null && typeof input.note !== 'string') {
      return json_error(400, 'invalid_note', 'Note must be plain text.')
    }
    const cleaned = todo_note_clean(input.note)
    if (input.note !== null && input.note.trim() !== '' && cleaned === null) {
      return json_error(400, 'invalid_note', 'Keep notes under 400 characters.')
    }
    note = cleaned
  }
  const due = parse_due(input.due_date)
  if (!due.ok) return json_error(400, 'invalid_due_date', 'Use YYYY-MM-DD for a due date.')
  const project = parse_project(input.project, registry)
  if (!project.ok) return json_error(400, 'invalid_project', 'Unknown project id.')
  assert(todo_id_pattern.test(id), 'update target id is valid')
  return mutation_response(
    registry.todos.update(
      { id, status, title, note, due_date: due.value, project: project.value },
      now_ms,
    ),
  )
}

function post_person_action(
  action: unknown,
  input: Record<string, unknown>,
  registry: BoardRegistry,
  now_ms: number,
): Response {
  assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'person action timestamp is valid')
  if (action === 'keep' || action === 'skip' || action === 'delete') {
    const id = typeof input.id === 'string' && todo_id_pattern.test(input.id) ? input.id : null
    if (id === null) return json_error(400, 'invalid_id', 'Name a valid to-do id.')
    assert(todo_id_pattern.test(id), 'action targets a valid id')
    if (action === 'keep') return mutation_response(registry.todos.keep(id, now_ms))
    if (action === 'skip') return mutation_response(registry.todos.skip(id, now_ms))
    return mutation_response(registry.todos.delete(id, now_ms))
  }
  if (action === 'update') return post_update(input, registry, now_ms)
  if (action === 'mute_board') {
    const board =
      typeof input.board === 'string' && board_id_pattern.test(input.board) ? input.board : null
    if (board === null || typeof input.muted !== 'boolean') {
      return json_error(400, 'invalid_mute', 'Name a board id and muted boolean.')
    }
    if (registry.find(board) === null) {
      return json_error(404, 'unknown_session', 'No board has that session id.')
    }
    const { state, changed } = registry.todos.mute_board(board, input.muted, now_ms)
    return json_no_store({ version: state.version, changed, state })
  }
  return json_error(400, 'invalid_action', 'Unknown to-do action.')
}

async function todos_post(request: Request, context: TodosContext): Promise<Response> {
  assert(request.method === 'POST', 'todos_post only handles POST')
  const { registry } = context
  const body = await body_read(request, todos_body_bytes_max)
  if (!body.ok) return body.response

  const raw = body.value
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return json_error(400, 'invalid_todo', 'Send a JSON object.')
  }
  const input = raw as Record<string, unknown>
  const now_ms = registry.now_ms()
  const has_agent_header = agent_header_claimed(request, context.machine_key)
  const agent = bound_agent(request, registry)
  if (has_agent_header && agent === null) {
    return json_error(403, 'unauthorized_agent', 'Board binding is not valid for this session.')
  }
  assert(!has_agent_header || agent !== null, 'agent headers are authenticated before dispatch')

  if (input.action === 'suggest') return post_suggest(input, agent, registry, now_ms)
  if (input.action === 'add') return post_add(input, agent, registry, now_ms)
  if (agent !== null) {
    return json_error(403, 'person_only', 'Only the person can perform this action.')
  }
  return post_person_action(input.action, input, registry, now_ms)
}
