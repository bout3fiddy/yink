// The `/api/starts` route, behind the flag `starts`: GET reads how the agents started from an
// offer do, held with `?since=<version>` until that changes; POST is the person's press. Only
// the person's own devices come here: an agent offers, and never starts one itself.

import { assert, AssertionError } from '../shared/assert'
import { start_ask_valid, starts_body_bytes_max } from '../shared/starts'
import type { BoardRegistry } from './board_registry'
import { agents_power, unpaired } from './http_agents'
import {
  body_discard,
  body_grant,
  body_read,
  body_released,
  body_revoked,
  json_error,
} from './http_body'
import { news_get } from './http_news'
import { json_no_store } from './http_sessions'
import { agent_header_claimed, bound_agent } from './http_todos'
import type { Pressed } from './starts'
import { StorageError } from './storage'

type Context = {
  readonly registry: BoardRegistry
  readonly machine_key?: string
  readonly local: boolean
  readonly relay: boolean
  readonly on_fatal: (error: AssertionError) => void
}

const refusals: Record<Exclude<Pressed, 'starting'>, readonly [number, string]> = {
  busy: [409, 'An agent is starting there already. Try again in a moment.'],
  ended: [403, 'Board access ended while it was starting.'],
  no_board: [404, 'That board is gone.'],
  no_agent: [404, 'No agent is set up on this computer.'],
  full: [409, 'Too many agents are starting. Try again in a moment.'],
}

export async function starts_route(request: Request, context: Context): Promise<Response> {
  const { registry, machine_key } = context
  assert(typeof context.local === 'boolean', 'a request is from the Mac or not')

  if (agent_header_claimed(request, machine_key) || bound_agent(request, registry) !== null) {
    await body_discard(request)
    return json_error(403, 'agent_forbidden', 'Only the person starts an agent that is offered.')
  }

  try {
    if (request.method === 'GET') {
      return await news_get(request, registry.news, () => json_no_store(registry.starts().shown()))
    }
    if (request.method === 'POST') return await start_press(request, context)
  } catch (error) {
    if (error instanceof AssertionError) context.on_fatal(error)
    if (!(error instanceof StorageError) && !(error instanceof AssertionError)) throw error

    return json_error(503, 'storage_failure', 'The starts could not be read or saved.')
  }

  await body_discard(request)
  return json_error(405, 'method_not_allowed', 'Use GET or POST for starts.')
}

async function start_press(request: Request, context: Context): Promise<Response> {
  const { registry, machine_key, local, relay } = context
  const body = await body_read(request, starts_body_bytes_max)

  assert(request.method === 'POST', 'a press is posted')
  if (!body.ok) return body.response

  if (machine_key === undefined || !agents_power(request, local, machine_key, relay)) {
    return unpaired()
  }

  if (!start_ask_valid(body.value)) {
    return json_error(400, 'invalid_start', 'Name the board, the title and the task.')
  }

  const stands = () => body_revoked(request) === null
  const pressed = await registry.starts().press(body.value, body_grant(request), stands)

  if (pressed === 'starting') {
    body_released(request)
    return json_no_store({ status: 'success', code: 'starting' })
  }
  const denied = body_revoked(request)

  if (denied) return denied

  const [status, words] = refusals[pressed]
  assert(words.length > 0, 'a refusal says why')
  assert(status >= 400, 'a refusal is told as one')
  return json_error(status, pressed, words)
}
