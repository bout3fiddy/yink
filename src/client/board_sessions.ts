// The list of boards as a page sees it. A page asks for the list and, shown it, to be told of the
// next (list_poll.ts), one request at a time, so a name set on another device, or by an agent's
// first cleanup, shows up without a reload. Creating and renaming answer with the board as it now
// is, which is merged into the list at once; a list requested before that merge is dropped rather
// than allowed to undo it.

import { useCallback, useEffect, useState } from 'react'
import { named_read, presence_read, type BoardPresence, type BoardsNamed } from './agent_presence'
import { page_write } from './page_generation'
import { ListEdits } from './list_edits'
import { kept_read, kept_write } from './kept'
import { list_poll, list_read } from './list_poll'
import { assert } from '../shared/assert'
import { news_valid, type BoardNews } from '../shared/board_news'
import {
  arranged_consistent,
  project_id_pattern,
  projects_consistent,
  type BoardProject,
  type Filing,
} from '../shared/board_project'
import { board_id_pattern, type BoardSession } from '../shared/board_session'
import {
  board_projects_count_max,
  board_sessions_count_max,
  path_sessions,
  path_sessions_rename,
  path_sessions_delete,
  path_sessions_move,
  path_projects,
  path_projects_rename,
  path_projects_delete,
  path_projects_move,
  type Role,
} from '../shared/constants'

export type SessionsState = {

  // Null until there is a list: at Home the one this device kept, else the first to arrive.
  readonly list: readonly BoardSession[] | null

  // Whether the computer has answered since the page opened. Until then a board missing from
  // the list may only be newer than the list.
  readonly answered: boolean

  // The projects the boards are filed in, from the same answer as the list.
  readonly projects: readonly BoardProject[]

  // The boards in no project, in the order a person gave them. See `boards_loose`.
  readonly arranged: readonly string[]

  // Each board's latest answers, for the mark on a board that holds something unread.
  readonly news: Readonly<Record<string, BoardNews>>

  // The boards where an agent is at work now.
  readonly working: readonly string[]

  // The boards where an agent is there now, at work or waiting for words.
  readonly listening: readonly string[]
  readonly presence: BoardPresence

  // Each board's agents in the order they joined, by which Home draws them as their chat does.
  readonly named: BoardsNamed

  // The board did not answer the last request for the list.
  readonly failed: boolean
  merge(session: BoardSession, created?: boolean): void
  remove(id: string): void

  // Applies a change the board has confirmed to the projects, ahead of the next list.
  file(change: (projects: readonly BoardProject[]) => readonly BoardProject[]): void

  // Files everything as `filing` has it, ahead of the next list: one board or project put in
  // another place by hand. Its boards in no project are in the order the page lists them. The
  // list is not asked for again until the computer has kept the move, or refused it.
  place(filing: Filing, kept: Promise<unknown>): void
}

type Listed = {
  sessions: readonly BoardSession[]
  projects: readonly BoardProject[]
  arranged: readonly string[]
  news: Readonly<Record<string, BoardNews>>
  working: readonly string[]
  listening: readonly string[]
  presence: BoardPresence
  named: BoardsNamed
}

export type CreateOutcome =
  { kind: 'created'; session: BoardSession } | { kind: 'full' } | { kind: 'failed' }

export type RenameOutcome = { kind: 'renamed'; session: BoardSession } | { kind: 'failed' }

type Marks = Pick<Listed, 'news' | 'working' | 'listening' | 'presence' | 'named'>

const marks_of = ({ news, working, listening, presence, named }: Listed): Marks => ({
  news,
  working,
  listening,
  presence,
  named,
})

const marks_none: Marks = { news: {}, working: [], listening: [], presence: {}, named: {} }

const request_timeout_ms = 5000

export function use_sessions(role: Role): SessionsState {
  // Only the pen's: the stage's own address opens the first board listed, which a kept list
  // would name wrongly.
  const [kept] = useState(() =>
    role === 'draw' ? kept_read('sessions', sessions_parse) : null,
  )
  const [answered, answered_set] = useState(false)
  const [list, list_set] = useState<readonly BoardSession[] | null>(kept?.sessions ?? null)
  const [projects, projects_set] = useState<readonly BoardProject[]>(kept?.projects ?? [])
  const [arranged, arranged_set] = useState<readonly string[]>(kept?.arranged ?? [])
  const [marks, marks_set] = useState<Marks>(kept === null ? marks_none : marks_of(kept))
  const [failed, failed_set] = useState(false)
  // A list requested before a change made here is known to be older than it.
  const [edits] = useState(() => new ListEdits())
  useEffect(() => list_poll({
    read: list_read(path_sessions),
    parse: sessions_parse,
    failed: failed_set,
    edits,
    keep: (text) => kept_write('sessions', text),
    refused: () => {
      answered_set(false)
      list_set(null)
      projects_set([])
      arranged_set([])
      marks_set(marks_none)
      failed_set(false)
    },
    show: (sessions) => {
      answered_set(true)
      list_set(sessions.sessions)
      projects_set(sessions.projects)
      arranged_set(sessions.arranged)
      marks_set(marks_of(sessions))
    },
  }), [edits])

  const merge = useCallback((session: BoardSession, created = false) => {
    assert(board_id_pattern.test(session.id), 'a merged board has a valid id')
    edits.made()
    list_set((previous) => list_merged(previous, session, created))
  }, [edits])

  const remove = useCallback((id: string) => {
    edits.made()
    list_set((previous) => previous?.filter((session) => session.id !== id) ?? null)
    projects_set((previous) => projects_without(previous, id))
  }, [edits])

  const file = useCallback<SessionsState['file']>((change) => {
    edits.made()
    projects_set(change)
  }, [edits])

  const place = useCallback<SessionsState['place']>((filing, kept) => {
    void edits.saving(kept)
    projects_set(filing.projects)
    arranged_set(filing.loose)
  }, [edits])

  return { list, answered, projects, arranged, ...marks, failed, merge, remove, file, place }
}

// The list with `session` as the board now has it: in its place, or last when just made.
function list_merged(
  previous: readonly BoardSession[] | null,
  session: BoardSession,
  created: boolean,
): readonly BoardSession[] | null {
  const others = (previous ?? []).filter((candidate) => candidate.id !== session.id)
  const index = (previous ?? []).findIndex((candidate) => candidate.id === session.id)

  if (index < 0) return created ? [...others, session] : previous

  return [...others.slice(0, index), session, ...others.slice(index)]
}

// Only what a page needs, checked: a list from the board is still read as untrusted.
function sessions_parse(text: string): Listed | null {
  let json: unknown

  try {
    json = JSON.parse(text)
  } catch {
    return null
  }

  const sessions = (json as { sessions?: unknown } | null)?.sessions

  if (!Array.isArray(sessions) || sessions.length > board_sessions_count_max) return null

  if (!sessions.every(session_valid)) return null

  const ids = new Set(sessions.map((session) => session.id))

  if (ids.size !== sessions.length) return null

  // A board from before projects sends none.
  const projects = (json as { projects?: unknown }).projects ?? []

  if (!Array.isArray(projects) || projects.length > board_projects_count_max) return null

  if (!projects.every(project_valid) || !projects_consistent(projects, ids)) return null

  // The boards in no project, as a person arranged them. A board from before that sends none.
  const arranged = (json as { arranged?: unknown }).arranged ?? []
  const named =
    Array.isArray(arranged) && arranged.every((id): id is string => typeof id === 'string')

  if (!named || !arranged_consistent(arranged, projects, ids)) return null

  // A board from before the marks sends no news, and news that cannot be read marks nothing.
  // One from before the dots says nowhere an agent is there, and one from before Home drew
  // agents as their chats do names no board's agents.
  const { news, working, listening, presence, named: drawn } = json as Record<string, unknown>
  return {
    sessions,
    projects,
    arranged,
    presence: presence_read(presence, ids),
    named: named_read(drawn, ids),
    news: news_valid(news) ? news : {},
    working: Array.isArray(working) ? working.filter((id) => ids.has(id)) : [],
    listening: Array.isArray(listening) ? listening.filter((id) => ids.has(id)) : [],
  }
}

function project_valid(value: unknown): value is BoardProject {
  if (value === null || typeof value !== 'object') return false

  const project = value as Record<string, unknown>
  return (
    typeof project.id === 'string' &&
    project_id_pattern.test(project.id) &&
    typeof project.name === 'string' &&
    typeof project.created_at_ms === 'number' &&
    Array.isArray(project.boards) &&
    project.boards.every((board) => typeof board === 'string' && board_id_pattern.test(board)) &&
    (project.parent === undefined ||
      (typeof project.parent === 'string' && project_id_pattern.test(project.parent)))
  )
}

// The projects with `session` filed at the top of `to`, or in none.
export function projects_refiled(
  projects: readonly BoardProject[],
  session: string,
  to: string | null,
): readonly BoardProject[] {
  assert(board_id_pattern.test(session), 'a filed board has a valid id')
  return projects_without(projects, session).map((project) =>
    project.id === to ? { ...project, boards: [session, ...project.boards] } : project,
  )
}

// The projects with `project` as the board now has it: in its place, or, new, at the top, as
// the board puts it.
export function projects_with(
  projects: readonly BoardProject[],
  project: BoardProject,
): readonly BoardProject[] {
  if (!projects.some((other) => other.id === project.id)) return [project, ...projects]

  return projects.map((other) => (other.id === project.id ? project : other))
}

function projects_without(projects: readonly BoardProject[], session: string) {
  return projects.map((project) => ({
    ...project,
    boards: project.boards.filter((board) => board !== session),
  }))
}

function session_valid(value: unknown): value is BoardSession {
  if (value === null || typeof value !== 'object') return false

  const session = value as Record<string, unknown>
  return (
    typeof session.id === 'string' &&
    board_id_pattern.test(session.id) &&
    (session.name === null || typeof session.name === 'string') &&
    typeof session.created_at_ms === 'number'
  )
}

// A board made in `project`, or in none, named `name`, or left unnamed.
export async function session_create(
  project: string | null = null,
  name: string | null = null,
): Promise<CreateOutcome> {
  const body = { ...(project === null ? {} : { project }), ...(name === null ? {} : { name }) }
  const response = await post(path_sessions, body)

  if (response === null) return { kind: 'failed' }

  if (response.status === 409) return { kind: 'full' }

  const session = (response.body as { session?: unknown }).session

  if (!response.ok || !session_valid(session)) return { kind: 'failed' }

  return { kind: 'created', session }
}

export async function session_rename(id: string, name: string): Promise<RenameOutcome> {
  assert(board_id_pattern.test(id), 'a renamed board has a valid id')
  const response = await post(path_sessions_rename, { session: id, name })

  if (response === null) return { kind: 'failed' }

  const session = (response.body as { session?: unknown }).session

  if (!response.ok || !session_valid(session)) return { kind: 'failed' }

  return { kind: 'renamed', session }
}

export async function session_delete(session: BoardSession): Promise<boolean> {
  const response = await post(path_sessions_delete, { session: session.id, name: session.name })
  return response?.ok === true && (response.body as { deleted?: unknown }).deleted === session.id
}

// A project as the board now has it, or null when the change was not confirmed. A project is
// made at the top, or in `parent`.
export async function project_create(
  name: string,
  parent: string | null = null,
): Promise<BoardProject | null> {
  return project_answer(await post(path_projects, parent === null ? { name } : { name, parent }))
}

// Files the project in `to`, or at the top, given that it is in `from`, at place `index` among
// the projects there.
export async function project_move(
  project: string,
  to: string | null,
  from: string | null,
  index: number,
): Promise<BoardProject | null> {
  assert(Number.isInteger(index) && index >= 0, 'a place is counted from the top')
  return project_answer(await post(path_projects_move, { project, to, from, index }))
}

export async function project_rename(id: string, name: string): Promise<BoardProject | null> {
  return project_answer(await post(path_projects_rename, { project: id, name }))
}

export async function project_delete(project: BoardProject): Promise<boolean> {
  const response = await post(path_projects_delete, { project: project.id, name: project.name })
  return response?.ok === true && (response.body as { deleted?: unknown }).deleted === project.id
}

// Files `session` in `to`, given that it is in `from`, at place `index` among the boards
// there; null is no project.
export async function session_move(
  session: string,
  to: string | null,
  from: string | null,
  index: number,
) {
  assert(board_id_pattern.test(session), 'a moved board has a valid id')
  assert(Number.isInteger(index) && index >= 0, 'a place is counted from the top')
  const response = await post(path_sessions_move, { session, project: to, from, index })
  return response?.ok === true && (response.body as { session?: unknown }).session === session
}

function project_answer(response: Posted | null): BoardProject | null {
  const project = (response?.body as { project?: unknown } | undefined)?.project
  return response?.ok === true && project_valid(project) ? project : null
}

type Posted = { ok: boolean; status: number; body: object }

async function post(pathname: string, body: object): Promise<Posted | null> {
  try {
    const response = await page_write(pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(request_timeout_ms),
    })
    const parsed = (await response.json()) as unknown
    const object = typeof parsed === 'object' && parsed !== null ? parsed : {}
    return { ok: response.ok, status: response.status, body: object }
  } catch {
    return null
  }
}
