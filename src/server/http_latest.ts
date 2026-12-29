import { agents_shown_max } from '../shared/addressed'
import { assert } from '../shared/assert'
import { board_about } from '../shared/board_about'
import { agent_with_helpers } from '../shared/agent_helpers'
import { agents_now_merge, board_agents_now, type AgentNow } from '../shared/board_agents_now'
import {
  ask_days_count,
  ask_shown,
  asks_by_day_of,
  asks_merge,
  type Ask,
  type AskDays,
} from '../shared/board_asks'
import {
  latest_merge,
  path_latest,
  type LatestBoardTold as LatestBoard,
  type LatestEntry,
} from '../shared/board_latest'
import { board_sessions_count_max } from '../shared/constants'
import type { BoardRegistry } from './board_registry'
import { json_error } from './http_body'
import { news_get, news_waits } from './http_news'
import { boards_about } from './http_settings'
import { json_no_store } from './http_sessions'
import { agent_header_claimed, bound_agent } from './http_todos'

export async function latest_route(
  request: Request,
  registry: BoardRegistry,
  machine_key?: string,
): Promise<Response> {
  const url = new URL(request.url)
  assert(url.pathname === path_latest, 'only the latest route comes here')

  if (request.method !== 'GET') return json_error(405, 'wrong_method', 'Use GET to read this.')

  const agent = bound_agent(request, registry)
  if (agent_header_claimed(request, machine_key) && agent === null) {
    return json_error(403, 'unauthorized_agent', 'Board binding is not valid for this session.')
  }

  const held = url.searchParams.has('since')
  const read = () => latest_response(registry, opens_now(registry, held), agent?.board ?? null)
  return news_get(request, registry.news, read)
}

export const latest_opens_max = 2

const opened_ms = new WeakMap<BoardRegistry, number>()

function opens_now(registry: BoardRegistry, held: boolean): number {
  const now_ms = registry.clock().elapsed_ms()
  const since_ms = now_ms - (opened_ms.get(registry) ?? Number.NEGATIVE_INFINITY)
  assert(since_ms >= 0, 'boards were last opened before now')
  if (held && since_ms < news_waits.recheck_ms) return 0

  opened_ms.set(registry, now_ms)
  assert(latest_opens_max > 0, 'some boards are opened')
  return latest_opens_max
}

const unopened = new Set<string>()

export function latest_response(
  registry: BoardRegistry,
  opens_max = latest_opens_max,
  board: string | null = null,
): Response {
  const entries: LatestEntry[] = []
  const boards: LatestBoard[] = []
  const all = registry.list()
  const about = boards_about(all.map((one) => one.id))
  const seen = board === null ? all : all.filter((one) => one.id === board)
  const agents: AgentNow[] = []
  const asks: Ask[] = []
  const days: AskDays[] = []
  const now_ms = registry.now_ms()
  const starts_ms = day_starts(now_ms)
  let opens = 0
  assert(all.length <= board_sessions_count_max, 'sessions are bounded')
  assert(board === null || seen.length <= 1, 'one bound to a board reads that board alone')

  for (const { id, created_at_ms } of seen) {
    let summary = registry.summary(id)

    if (summary === null && opens < opens_max && !unopened.has(id)) {
      summary = registry.summary_read(id)
      opens += 1

      if (summary === null) unopened.add(id)
    }

    const present = (member: string) => registry.present(id, member)
    const members = registry.members(id).slice(0, agents_shown_max)
    entries.push(...(summary?.entries ?? []))
    agents.push(...(summary?.agents ?? board_agents_now(id, members, present, [])))
    asks.push(...(summary?.asks ?? []).filter((ask) => ask_shown(ask, now_ms)))
    const counted = asks_by_day_of(summary?.asked_ms ?? [], starts_ms)

    if (counted.some((n) => n > 0)) days.push({ board: id, days: counted })

    const told = board_about(about.get(id) ?? '', summary?.page_names ?? [])
    boards.push({ id, at_ms: summary?.touched_ms ?? created_at_ms, told })
  }

  const latest = latest_merge(entries, boards)
  assert(latest.boards.length === seen.length, 'every listed board has its place')
  assert(opens <= opens_max, 'a request opens few boards')
  assert(asks.every((ask) => registry.find(ask.board) !== null), 'asks are of listed boards')
  const shown = agents
    .filter((agent) => registry.present(agent.board, agent.id))
    .map((agent) =>
      agent_with_helpers(
        agent,
        registry.helpers(agent.board, agent.id),
        registry.helpers_step_ms(agent.board, agent.id),
      ),
    )
  const work = { agents: agents_now_merge(shown), asks: asks_merge(asks), days }
  return json_no_store({ ...latest, ...work })
}

export function day_starts(now_ms: number): number[] {
  assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'days are counted from now')
  const today = new Date(now_ms)
  const day = (back: number) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - back).getTime()
  const starts = Array.from({ length: ask_days_count + 1 }, (_, i) => day(ask_days_count - 1 - i))
  assert(starts[ask_days_count - 1]! <= now_ms && now_ms < starts[ask_days_count]!, 'today is last')
  return starts
}
