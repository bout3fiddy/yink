// The `/api/follow` route: GET reads (or long-polls with `?since=<version>`) the one shared
// workspace state; POST applies one validated patch (place, read mark, or unsent draft).

import { assert } from '../shared/assert'
import { chat_wait_ms } from '../shared/constants'
import {
  follow_body_bytes_max,
  follow_epoch_pattern,
  follow_patch_valid,
  path_follow,
  type FollowPatch,
} from '../shared/follow_state'
import type { BoardRegistry } from './board_registry'
import { body_discard, body_read, json_error } from './http_body'
import { json_no_store } from './http_sessions'
import { agent_header_claimed, bound_agent } from './http_todos'
import { wait_for_change } from './http_wait'

export async function follow_route(
  request: Request,
  url: URL,
  registry: BoardRegistry,
  wait_ms = chat_wait_ms,
  machine_key?: string,
): Promise<Response> {
  assert(url.pathname === path_follow, 'only the follow route comes here')
  assert(wait_ms > 0, 'a held follow wait is bounded')

  if (request.method === 'GET' || request.method === 'POST') {
    const agent = bound_agent(request, registry)
    if (agent_header_claimed(request, machine_key) && agent === null) {
      return json_error(403, 'unauthorized_agent', 'Board binding is not valid for this session.')
    }
    if (agent !== null) {
      return json_error(403, 'agent_forbidden', 'A board binding cannot use follow state.')
    }
  }

  if (request.method === 'GET') return follow_get(request, url, registry, wait_ms)

  if (request.method === 'POST') return follow_post(request, registry)

  await body_discard(request)
  return json_error(405, 'method_not_allowed', 'Use GET or POST for follow state.')
}

async function follow_get(
  request: Request,
  url: URL,
  registry: BoardRegistry,
  wait_ms: number,
): Promise<Response> {
  const since = url.searchParams.get('since')
  const epoch = url.searchParams.get('epoch')
  assert(wait_ms > 0, 'follow wait has a positive timeout')

  if (since !== null && !/^\d{1,15}$/u.test(since)) {
    return json_error(400, 'invalid_since', 'Name a non-negative version number.')
  }

  if (epoch !== null && !follow_epoch_pattern.test(epoch)) {
    return json_error(400, 'invalid_epoch', 'Name a valid follow epoch.')
  }

  const wanted = since === null ? null : Number(since)
  const current = registry.follow.served()
  const empty_recovery = epoch !== null && current.version === 0 && current.epoch === undefined
  const same_epoch = epoch === null || epoch === current.epoch

  if (wanted !== null && ((wanted === current.version && same_epoch) || empty_recovery)) {
    await wait_for_change(request, registry.follow, wait_ms)
  }

  const latest = registry.follow.served()
  assert(latest.version >= current.version, 'follow state version never decreases')

  if (
    wanted !== null &&
    ((wanted === latest.version && same_epoch && latest.epoch === current.epoch &&
      (epoch !== null || latest.epoch === undefined)) ||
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

function patch_board_exists(patch: FollowPatch, registry: BoardRegistry): boolean {
  assert(follow_patch_valid(patch), 'board check runs on a validated patch')
  const board = patch.board
  const exists = board === null || registry.find(board) !== null
  assert(board !== null || exists, 'null board names a non-board place')
  return exists
}

async function follow_post(request: Request, registry: BoardRegistry): Promise<Response> {
  const body = await body_read(request, follow_body_bytes_max)
  assert(follow_body_bytes_max > 0, 'follow post body is bounded')

  if (!body.ok) return body.response

  if (!follow_patch_valid(body.value)) {
    return json_error(400, 'invalid_follow', 'Send a valid follow update.')
  }

  if (!patch_board_exists(body.value, registry)) {
    return json_error(404, 'unknown_session', 'No board has that session id.')
  }

  const applied = registry.follow.apply(body.value)
  const state = registry.follow.served(applied.state)
  assert(state.version >= 0, 'applied follow state has a version')
  return json_no_store({ version: state.version, changed: applied.changed, state })
}
