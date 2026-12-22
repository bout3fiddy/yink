// Instant local filtering and ranking for the fast jumper (jump_sheet.tsx). Operates solely on
// data the client already holds in memory: boards, their folder paths and About lines, active
// agents, and recent page visits.

import { assert } from '../shared/assert'
import type { AgentNow } from '../shared/board_agents_now'
import { latest_text, latest_text_length_max } from '../shared/board_latest'
import { project_of, type BoardProject } from '../shared/board_project'
import { board_label, type BoardSession } from '../shared/board_session'
import type { HomePageVisit } from './page_visits'

export type JumpBoard = {
  readonly kind: 'board'
  readonly id: string
  readonly name: string
  readonly path: string
  readonly about: string
  readonly listening: boolean
  readonly active: boolean
}

export type JumpAgent = {
  readonly kind: 'agent'
  readonly key: string
  readonly agent: AgentNow
  readonly board_name: string
  readonly detail: string
}

export type JumpItem = JumpBoard | JumpAgent

export type JumpInput = {
  readonly query: string
  readonly boards: readonly BoardSession[]
  readonly projects: readonly BoardProject[]
  readonly agents: readonly AgentNow[]
  readonly visits: readonly HomePageVisit[]
  readonly about: Readonly<Record<string, string>>
  readonly active_board: string | null
}

export type JumpResults = {
  readonly boards: readonly JumpBoard[]
  readonly agents: readonly JumpAgent[]
  readonly flat: readonly JumpItem[]
}

const boards_max = 6
const agents_max = 5

// Folder path from root to parent project, e.g. "Yink dev / Tech".
export function board_folder_path(
  projects: readonly BoardProject[],
  board_id: string,
): string {
  const by_id = new Map(projects.map((project) => [project.id, project]))
  let current: BoardProject | null = project_of(projects, board_id)
  const parts: string[] = []
  let depth = 0

  while (current !== null && depth < 16) {
    parts.push(current.name)
    current = current.parent ? (by_id.get(current.parent) ?? null) : null
    depth += 1
  }

  return parts.reverse().join(' / ')
}

function text_score(haystack: string, needle: string): number {
  if (needle === '') return 1

  const lower = haystack.toLowerCase()

  if (lower === needle) return 100

  if (lower.startsWith(needle)) return 80

  const words = lower.split(/[\s/\-_]+/)

  if (words.some((word) => word.startsWith(needle))) return 60

  if (lower.includes(needle)) return 40

  return 0
}

function board_recency(visits: readonly HomePageVisit[]): Map<string, number> {
  const recency = new Map<string, number>()

  for (const visit of visits) {
    const prev = recency.get(visit.board) ?? 0
    if (visit.at_ms > prev) recency.set(visit.board, visit.at_ms)
  }

  return recency
}

function about_line(about: string): string {
  if (about.length <= 4 * latest_text_length_max && !about.includes('\n')) return about

  return latest_text(about.slice(0, 4 * latest_text_length_max + 1))
}

function match_boards(input: JumpInput, needle: string, recency: Map<string, number>): JumpBoard[] {
  const listening_boards = new Set(input.agents.map((agent) => agent.board))
  const scored: { item: JumpBoard; score: number; recent: number }[] = []

  for (const session of input.boards) {
    const name = board_label(session)
    const path = board_folder_path(input.projects, session.id)
    const about = about_line(input.about[session.id] ?? '')
    const score =
      needle === ''
        ? 1
        : Math.max(
            text_score(name, needle) * 3,
            text_score(path, needle) * 2,
            text_score(about, needle),
          )

    if (score === 0) continue

    scored.push({
      item: {
        kind: 'board',
        id: session.id,
        name,
        path,
        about,
        listening: listening_boards.has(session.id),
        active: session.id === input.active_board,
      },
      score,
      recent: recency.get(session.id) ?? 0,
    })
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.recent - a.recent ||
      Number(b.item.listening) - Number(a.item.listening) ||
      a.item.name.localeCompare(b.item.name),
  )
  return scored.slice(0, boards_max).map((entry) => entry.item)
}

function match_agents(input: JumpInput, needle: string, recency: Map<string, number>): JumpAgent[] {
  const names = new Map(input.boards.map((session) => [session.id, board_label(session)]))
  const scored: { item: JumpAgent; score: number; recent: number }[] = []

  for (const agent of input.agents) {
    const board_name = names.get(agent.board) ?? 'Scratch pad'
    const detail =
      agent.text !== ''
        ? agent.text
        : agent.state === 'asks'
          ? 'Waiting on you'
          : agent.state === 'working'
            ? 'Working'
            : 'Listening'
    const score =
      needle === ''
        ? 1
        : Math.max(
            text_score(agent.name, needle) * 3,
            text_score(board_name, needle) * 2,
            text_score(detail, needle),
          )

    if (score === 0) continue

    scored.push({
      item: {
        kind: 'agent',
        key: `${agent.board}:${agent.name}`,
        agent,
        board_name,
        detail,
      },
      score,
      recent: recency.get(agent.board) ?? 0,
    })
  }

  const priority = (state: AgentNow['state']) =>
    state === 'asks' ? 2 : state === 'working' ? 1 : 0

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      priority(b.item.agent.state) - priority(a.item.agent.state) ||
      b.recent - a.recent ||
      a.item.agent.name.localeCompare(b.item.agent.name),
  )
  return scored.slice(0, agents_max).map((entry) => entry.item)
}

export function jump_search(input: JumpInput): JumpResults {
  assert(Array.isArray(input.boards), 'boards list is an array')
  const needle = input.query.trim().toLowerCase()
  const recency = board_recency(input.visits)
  const boards = match_boards(input, needle, recency)
  const agents = match_agents(input, needle, recency)
  return { boards, agents, flat: [...boards, ...agents] }
}
