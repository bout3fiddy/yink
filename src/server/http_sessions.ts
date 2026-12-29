// The board session routes: list the boards, make a new one, rename one. Bodies are untrusted
// JSON, bounded like every other body; a name is plain text and is refused, never corrected,
// when it is not one.

import { helpers_at_work } from '../shared/agent_helpers'
import { origin_own } from './http_origin'
import { agents_shown_max } from '../shared/addressed'
import { assert } from '../shared/assert'
import { initial_member, type BoardMember } from '../shared/board_member'
import { board_news, type BoardNews } from '../shared/board_news'
import { project_id_pattern } from '../shared/board_project'
import { board_id_pattern, board_name_given } from '../shared/board_session'
import {
  board_name_length_max,
  board_sessions_count_max,
  session_request_size_bytes_max,
} from '../shared/constants'
import type { Board } from './board'
import type { BoardRegistry } from './board_registry'
import { body_discard, body_read, json_error, lookup_error } from './http_body'
import { guests_store } from './http_guest_gate'

const name_problem = `Send a name of 1 to ${board_name_length_max} characters on one line.`

export function sessions_list_response(registry: BoardRegistry): Response {
  const sessions = registry.list()
  assert(registry.open_count() <= sessions.length, 'open boards appear in the list')
  assert(sessions.length <= board_sessions_count_max, 'sessions are bounded')
  const working = boards_working(registry)
  const presence = boards_listening(registry, working)
  return json_no_store({
    sessions,

    // In the same answer as the boards, so a page never sees half of a move.
    projects: registry.projects(),
    arranged: registry.loose_order(),
    news: boards_news(registry),
    working,
    listening: Object.keys(presence),
    presence,
    named: boards_named(registry),
    count_max: board_sessions_count_max,
    open_count: registry.open_count(),
  })
}

// The latest answers of each board in memory, or of one closed since the start as it closed
// (board_summary.ts). A closed board is not opened to be asked: it has no agent at work, and
// says nothing new until one opens it.
function boards_news(registry: BoardRegistry): Record<string, BoardNews> {
  const news: Record<string, BoardNews> = {}

  for (const { id } of registry.list()) {
    const board = registry.board_open(id)
    const said =
      board === null ? (registry.summary(id)?.news ?? []) : board_news_read(registry, board)
    assert(board === null || board.session === id, 'news is read from its own board only')

    if (said.length > 0) news[id] = said
  }

  assert(Object.keys(news).length <= registry.list().length, 'only listed boards have news')
  return news
}

function board_news_read(registry: BoardRegistry, board: Board): BoardNews {
  const { events, messages } = board.events.chat()
  const members = registry.members(board.session).slice(0, agents_shown_max)
  const persons = events.filter(
    (event) =>
      event.asked === undefined && event.agent_sent !== true && event.guest_name === undefined,
  )
  const said = board_news(persons, messages, members)
  assert(registry.board_open(board.session) === board, 'news is read from an open board')
  assert(members.length <= agents_shown_max, 'news names the agents a board shows')
  return said
}

// The boards where an agent is at work: one that is there, with a request in hand or helpers
// working after it. An agent that went away in the middle of a request is not at work, whatever
// it said last.
function boards_working(registry: BoardRegistry): string[] {
  const working = registry.list().flatMap(({ id }) => {
    const board = registry.board_open(id)
    if (board === null) return []

    const at_work =
      board.events.chat().events.some(
        ({ state, claim }) =>
          state === 'working' && registry.listening(id, claim?.id ?? initial_member.id),
      ) || registry.members(id).some((one) => helpers_at_work(registry.helpers(id, one.id)))
    return at_work ? [id] : []
  })
  assert(working.length <= registry.open_count(), 'an agent works on an open board')
  assert(new Set(working).size === working.length, 'a board is named once')
  return working
}

// The boards where an agent is there now, its listener connected, at work or waiting for words.
// Each board the list says is at work is among them, as only an agent that is there works.
function boards_listening(registry: BoardRegistry, working: string[]) {
  const presence: Record<string, ReturnType<typeof listener_names>> = {}
  for (const { id } of registry.list()) {
    const names = listener_names(registry, id, registry.members(id))
    if (names.listening.length > 0) presence[id] = names
  }
  assert(Object.keys(presence).length <= registry.list().length, 'each board is listed once')
  assert(working.every((id) => presence[id]), 'an agent at work is there')
  return presence
}

// The names each board's agents are drawn by where boards meet, on Home: its agents in the
// order they joined, there or not, as its chat sends them, so an agent has one colour and one
// creature everywhere. Only a board with more than one: one alone takes the first place.
function boards_named(registry: BoardRegistry) {
  const named: Record<string, string[]> = {}
  for (const { id } of registry.list()) {
    const names = registry
      .members(id)
      .slice(0, agents_shown_max)
      .map((member) => member.label)
    assert(new Set(names).size === names.length, 'a place goes by a name a board gives once')
    if (names.length > 1) named[id] = names
  }
  assert(Object.keys(named).length <= registry.list().length, 'each board is named once')
  return named
}

// The same names for the list of boards and for the chat's faster, held reads.
export function listener_names(
  registry: BoardRegistry,
  session: string,
  members: readonly BoardMember[] = registry.members(session).slice(0, agents_shown_max),
) {
  // One asleep with no process is on the board too, and listed as sleeping.
  const here = members.filter((m) => registry.present(session, m.id))
  const listening = here.map((m) => m.label)
  const sleeping = here.filter((m) => registry.sleeping(session, m.id)).map((m) => m.label)
  assert(listening.length <= members.length, 'only a board’s own agents listen to it')
  assert(sleeping.length <= listening.length, 'only agents on the board can sleep')
  return { listening, ...(sleeping.length > 0 && { sleeping }) }
}

// `{"name": "..."}` names the new board; `{}` or `{"name": null}` leaves it for a title.
// `{"project": "<id>"}` files it in that project as it is made.
export async function session_create_route(
  request: Request,
  registry: BoardRegistry,
): Promise<Response> {
  const body = await body_read(request, session_request_size_bytes_max)

  if (!body.ok) return body.response

  const value = object_read(body.value)
  const name_input = value?.name ?? null
  const name = name_input === null ? null : board_name_given(name_input, board_name_length_max)

  if (value === null || (name_input !== null && name === null)) {
    return json_error(400, 'invalid_name', name_problem)
  }

  const project = value.project ?? null

  if (project !== null && (typeof project !== 'string' || !project_id_pattern.test(project))) {
    return json_error(400, 'malformed_project', 'Name the project with its id.')
  }

  if (project !== null && registry.project_find(project) === null) {
    return json_error(404, 'unknown_project', 'No project has that id. List the boards.')
  }

  const namer = request.headers.get('x-board-namer') === 'agent' ? 'agent' : 'person'
  const result = registry.create(name, undefined, project, namer)

  if (result.kind === 'full') {
    const message = `There are ${board_sessions_count_max} boards already, the most there can be.`
    return json_error(409, 'sessions_full', message)
  }

  const named_by = name === null ? null : namer
  assert(result.session.name === name, 'the new board has the name asked for')
  assert(result.session.named_by === named_by, 'only a board with a name has a namer')
  return json_no_store({ session: result.session })
}

// `{"session": "<id>", "name": "..."}`. A person's rename always wins over an agent's title.
export async function session_rename_route(
  request: Request,
  registry: BoardRegistry,
): Promise<Response> {
  const body = await body_read(request, session_request_size_bytes_max)

  if (!body.ok) return body.response

  const value = object_read(body.value)
  const id = value?.session

  if (typeof id !== 'string' || !board_id_pattern.test(id)) {
    return json_error(400, 'malformed_session', 'Name the board with a session id.')
  }

  const name = board_name_given(value?.name, board_name_length_max)

  if (name === null) return json_error(400, 'invalid_name', name_problem)

  const namer = request.headers.get('x-board-namer') === 'agent' ? 'agent' : 'person'
  const result = registry.rename(id, name, namer)

  if (result.kind === 'not_found') {
    return json_error(404, 'unknown_session', 'No board has that session id. List the boards.')
  }

  assert(result.session.named_by === namer, 'a rename keeps the namer that made it')
  assert(result.session.id === id, 'only the board named in the request is renamed')
  return json_no_store({ session: result.session })
}

export async function session_delete_route(request: Request, registry: BoardRegistry) {
  const origin = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')

  if (
    (origin !== null && !origin_own(origin, new URL(request.url))) ||
    site === 'cross-site' ||
    site === 'same-site'
  ) {
    await body_discard(request)
    return json_error(403, 'wrong_origin', 'Delete a board from its own site.')
  }

  const body = await body_read(request, session_request_size_bytes_max)

  if (!body.ok) return body.response

  const value = object_read(body.value)
  const id = value?.session

  if (typeof id !== 'string' || !board_id_pattern.test(id)) {
    return json_error(400, 'malformed_session', 'Name the board with a session id.')
  }

  const session = registry.find(id)

  if (session && value && 'name' in value && session.name !== value.name) {
    return json_error(409, 'name_changed', 'The board was renamed. Check the name and try again.')
  }

  const result = registry.remove(id)

  if (result === 'not_found') return lookup_error({ kind: 'not_found' })

  guests_store().end_board(id)
  assert(result === 'removed', 'cleanup completed before the acknowledgement')
  assert(registry.board_open(id) === null, 'the deleted room is closed')
  return json_no_store({ deleted: id })
}

function object_read(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null

  assert(typeof value === 'object', 'a read body is an object')
  assert(!Array.isArray(value), 'a read body is not a list')
  return value as Record<string, unknown>
}

export function json_no_store(value: object): Response {
  assert(typeof value === 'object', 'a JSON response is an object')
  assert(value !== null, 'a JSON response is not null')
  return Response.json(value, { headers: { 'cache-control': 'no-store' } })
}
