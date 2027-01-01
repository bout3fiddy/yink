import { generation_headers } from '../shared/generation'
import { assert } from '../shared/assert'
import {
  arranged_consistent,
  boards_loose,
  project_boards,
  project_id_pattern,
  project_of,
  projects_consistent,
  project_path,
  projects_ordered,
  type BoardProject,
} from '../shared/board_project'
import { board_label, type BoardSession } from '../shared/board_session'
import {
  path_projects,
  path_projects_move,
  path_sessions,
  path_sessions_move,
} from '../shared/constants'
import { api_request, board_find } from './board_client'
import { data_directory } from './board_process'
import { session_shape } from './session_commands'
import {
  invalid_response,
  not_running,
  session_unknown,
  unconfirmed,
  type Options,
} from './commands'
import { failure, success, type Outcome } from './output'
import { leaked_text, private_credential_refusal } from './whiteboard_scope'

const command_list = 'yink project-list --json'

type Listed = {
  sessions: BoardSession[]
  projects: BoardProject[]
  arranged?: string[]
  port: number
  generation: string | null
}

export async function project_list(): Promise<Outcome> {
  const listed = await list_read()

  if ('kind' in listed) return listed

  const { sessions, projects } = listed

  const human = projects_ordered(projects).flatMap((project) => {
    const indent = '  '.repeat(project_path(projects, project.id).length)
    const line = (session: BoardSession) =>
      `${indent}  ${session.id.padEnd(16)}  ${board_label(session)}`
    const boards = project_boards(project, sessions).map(line)
    return [`${indent}${project.id}  ${project.name}`, ...boards]
  })
  const line = (session: BoardSession) => `    ${session.id.padEnd(16)}  ${board_label(session)}`
  const loose = boards_loose(projects, sessions, listed.arranged ?? [])

  if (loose.length > 0) human.push('  In no project', ...loose.map(line))

  const count = `${projects.length} ${projects.length === 1 ? 'project' : 'projects'}:`
  assert(loose.length <= sessions.length, 'loose boards are listed boards')
  return success(
    'projects',
    [count, ...human].join('\n'),
    projects.map((project) => project.id).join('\n'),
    { projects, loose: loose.map((session) => session.id) },
  )
}

export async function project_create(options: Options): Promise<Outcome> {
  if (options.name === null) {
    return usage('Name the project with --name.', 'project-create')
  }

  if (leaked_text(options.name)) {
    return usage(private_credential_refusal, 'project-create')
  }

  const found = await board_find(data_directory())

  if (found.kind !== 'running') return not_running(found)

  if (options.in !== undefined && !project_id_pattern.test(options.in)) {
    return usage('--in takes a project id from project-list: 16 hex digits.', 'project-create')
  }

  const { port, generation } = found.status
  const body = JSON.stringify({ name: options.name, parent: options.in ?? null })
  const answer = await api_request(port, path_projects, body, generation_headers(generation))

  if (answer.kind === 'unreachable') return unconfirmed(command_list)

  if (answer.status !== 200) return refused(answer.body, answer.status)

  const project = project_shape(answer.body.project)
  if (project === null) return unconfirmed(command_list)
  const human = `Created the project ${project.name} (${project.id}).`
  return success('project_created', human, project.id, { project })
}

export async function session_move(options: Options): Promise<Outcome> {
  const to = options.project ?? null
  const loose = options.loose === true

  if (options.session === null || (to === null) === !loose) {
    const message = 'Name the board with --session <id>, and --project <id> or --loose.'
    return usage(message, 'session-move')
  }

  if (to !== null && !project_id_pattern.test(to)) {
    return usage('--project takes an id from project-list: 16 hex digits.', 'session-move')
  }

  const listed = await list_read()

  if ('kind' in listed) return listed

  if (!listed.sessions.some((session) => session.id === options.session)) {
    return session_unknown(options.session)
  }

  const from = project_of(listed.projects, options.session)?.id ?? null
  const body = JSON.stringify({ session: options.session, project: to, from })
  const headers = generation_headers(listed.generation)
  const answer = await api_request(listed.port, path_sessions_move, body, headers)

  if (answer.kind === 'unreachable') return unconfirmed(command_list)

  if (answer.status !== 200) return refused(answer.body, answer.status)

  const project = to === null ? null : project_shape(answer.body.project)
  if (to === null ? answer.body.project !== null : project?.id !== to) {
    return unconfirmed(command_list)
  }
  const where = project === null ? 'no project' : `${project.name} (${project.id})`
  return success('session_moved', `Moved ${options.session} to ${where}.`, options.session, {
    session: options.session,
    project,
  })
}

export async function project_move(options: Options): Promise<Outcome> {
  const to = options.in ?? null
  const id = options.project

  if (id === undefined || (to === null) === (options.top !== true)) {
    return usage('Name the project with --project <id>, and --in <id> or --top.', 'project-move')
  }

  if (!project_id_pattern.test(id) || (to !== null && !project_id_pattern.test(to))) {
    return usage('--project and --in take ids from project-list: 16 hex digits.', 'project-move')
  }

  const listed = await list_read()

  if ('kind' in listed) return listed

  const from = listed.projects.find((project) => project.id === id)?.parent ?? null
  const body = JSON.stringify({ project: id, to, from })
  const headers = generation_headers(listed.generation)
  const answer = await api_request(listed.port, path_projects_move, body, headers)

  if (answer.kind === 'unreachable') return unconfirmed(command_list)

  if (answer.status !== 200) return refused(answer.body, answer.status)

  const project = project_shape(answer.body.project)
  if (project === null || (project.parent ?? null) !== to) return unconfirmed(command_list)
  const where = to === null ? 'the top' : `${to}`
  return success('project_moved', `Moved ${project.name} (${id}) to ${where}.`, id, { project })
}

function project_shape(value: unknown): BoardProject | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const project = value as Record<string, unknown>
  if (typeof project.id !== 'string' || typeof project.name !== 'string') return null
  if (!project_id_pattern.test(project.id)) return null
  if (project.parent !== undefined && typeof project.parent !== 'string') return null
  if (!Array.isArray(project.boards)) return null
  if (typeof project.created_at_ms !== 'number') return null
  return value as BoardProject
}

async function list_read(): Promise<Listed | Outcome> {
  const found = await board_find(data_directory())

  if (found.kind !== 'running') return not_running(found)

  const { port, generation } = found.status
  const answer = await api_request(port, path_sessions, null)

  if (answer.kind === 'unreachable') {
    const held = await board_find(data_directory())
    if (held.kind === 'running') {
      return failure('projects_failed', 'Could not reach the running board.', {
        action: 'retry',
        command: command_list,
      })
    }
    return not_running(held)
  }

  if (answer.status !== 200) return refused(answer.body, answer.status)

  const { sessions: raw_sessions, projects: raw_projects, arranged: raw_arranged } = answer.body

  if (!Array.isArray(raw_sessions)) return invalid_response()

  if (raw_projects === undefined) {
    return failure('upgrade_required', 'The running board is from before projects.', {
      action: 'ask_human',
      message: 'Restart the board with this version, then try again.',
    })
  }

  if (!Array.isArray(raw_projects)) return invalid_response()

  const sessions = raw_sessions.map(session_shape)

  if (sessions.some((session) => session === null)) return invalid_response()

  const projects = raw_projects.map(project_shape)

  if (projects.some((project) => project === null)) return invalid_response()

  const shaped_sessions = sessions as BoardSession[]
  const shaped_projects = projects as BoardProject[]
  const ids = new Set(shaped_sessions.map((session) => session.id))

  if (!projects_consistent(shaped_projects, ids)) return invalid_response()

  const arranged = raw_arranged ?? []

  if (!Array.isArray(arranged) || !arranged.every((id) => typeof id === 'string')) {
    return invalid_response()
  }

  if (!arranged_consistent(arranged, shaped_projects, ids)) return invalid_response()

  return {
    sessions: shaped_sessions,
    projects: shaped_projects,
    arranged,
    port,
    generation: generation ?? null,
  }
}

function usage(message: string, command: string): Outcome {
  return failure('usage_error', message, {
    action: 'fix_usage',
    command: `yink ${command} --help`,
  })
}

function refused(body: Record<string, unknown>, status: number): Outcome {
  const code =
    typeof body.code === 'string' && /^[a-z_]+$/.test(body.code) ? body.code : 'request_failed'
  const text = typeof body.message === 'string' ? body.message : `The board answered ${status}.`
  const message = text.endsWith('.') ? text : `${text}.`

  if (code === 'projects_full') {
    return failure(code, message, { action: 'ask_human', message: 'Reuse an existing project.' })
  }

  return failure(code, message, { action: 'retry', command: command_list })
}
