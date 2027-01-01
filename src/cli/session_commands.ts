import { generation_headers } from '../shared/generation'
import { assert } from '../shared/assert'
import {
  board_draw_path,
  board_id_pattern,
  board_label,
  board_namers,
  type BoardSession,
} from '../shared/board_session'
import {
  board_sessions_count_max as sessions_count_max,
  path_sessions,
  path_sessions_rename,
} from '../shared/constants'
import { api_request, board_find, type ApiAnswer } from './board_client'
import { data_directory } from './board_process'
import {
  command_session_list,
  daemon_upgrade,
  invalid_response,
  not_running,
  session_unknown,
  unconfirmed,
  type Options,
} from './commands'
import { failure, success, type Outcome } from './output'
import { leaked_text, private_credential_refusal } from './whiteboard_scope'

const command_project_list = 'yink project-list --json'

const agent_namer_headers = (): Record<string, string> =>
  process.env.YINK_BOARD !== undefined || process.env.TLDRAW_SYNC_BOARD !== undefined
    ? { 'x-board-namer': 'agent' }
    : {}

export async function session_list(): Promise<Outcome> {
  const port = await board_port()

  if (typeof port !== 'number') return port

  const answer = await api_request(port, path_sessions, null)

  if (answer.kind === 'unreachable') {
    const held = await board_find(data_directory())
    if (held.kind === 'running') {
      return failure('sessions_failed', 'Could not reach the running board.', {
        action: 'retry',
        command: command_session_list,
      })
    }
    return not_running(held)
  }

  if (answer.status !== 200) return answer_failure(answer)

  if (!Array.isArray(answer.body.sessions)) return invalid_response()

  const shaped = answer.body.sessions
    .slice(0, sessions_count_max)
    .map(session_shape)

  if (shaped.some((session) => session === null)) return invalid_response()

  const sessions = shaped as BoardSession[]
  const listed = sessions.map((session) => ({
    ...session,
    label: `${board_label(session)} (${session.id})`,
    stage_url: stage_url(port, session),
  }))
  const lines = listed.map((session) => {
    const named = session.named_by === null ? '' : `  (named by ${session.named_by})`
    return `  ${session.id.padEnd(16)}  ${board_label(session)}${named}`
  })
  const human = [`${sessions.length} ${sessions.length === 1 ? 'board' : 'boards'}:`, ...lines]
  assert(listed.length <= sessions_count_max, 'a listing is bounded')
  return success('sessions', human.join('\n'), sessions.map((session) => session.id).join('\n'), {
    sessions: listed,
  })
}

export async function session_create(options: Options): Promise<Outcome> {
  if (options.name !== null && leaked_text(options.name)) return credential_refusal()

  const found = await board_find(data_directory())

  if (found.kind !== 'running') return not_running(found)

  if (found.status.native_only !== true) return daemon_upgrade()

  const { port, generation } = found.status
  const filed = options.project === undefined ? {} : { project: options.project }
  const body = JSON.stringify({ name: options.name, ...filed })
  const headers = { ...generation_headers(generation), ...agent_namer_headers() }
  const answer = await api_request(port, path_sessions, body, headers)

  if (answer.kind === 'unreachable') return unconfirmed(command_session_list)

  if (answer.status !== 200) return answer_failure(answer)

  const session = session_shape(answer.body.session)

  if (session === null) return unconfirmed(command_session_list)

  const url = stage_url(port, session)
  return success(
    'session_created',
    `Created ${board_label(session)} (${session.id}): ${url}`,
    session.id,
    { session, stage_url: url },
  )
}

export async function session_rename(options: Options): Promise<Outcome> {
  if (options.session === null || options.name === null) {
    return failure('usage_error', 'Name the board with --session <id> and its name with --name.', {
      action: 'fix_usage',
      command: 'yink session-rename --help',
    })
  }

  if (leaked_text(options.name)) return credential_refusal()

  const found = await board_find(data_directory())

  if (found.kind !== 'running') return not_running(found)

  const { port, generation } = found.status
  const body = JSON.stringify({ session: options.session, name: options.name })
  const headers = { ...generation_headers(generation), ...agent_namer_headers() }
  const answer = await api_request(port, path_sessions_rename, body, headers)

  if (answer.kind === 'unreachable') return unconfirmed(command_session_list)

  if (answer.status === 404) return session_unknown(options.session)

  if (answer.status !== 200) return answer_failure(answer)

  const session = session_shape(answer.body.session)

  if (session === null || session.id !== options.session) return unconfirmed(command_session_list)

  return success(
    'session_renamed',
    `Renamed ${session.id} to “${board_label(session)}”.`,
    session.id,
    { session },
  )
}

export async function board_port(): Promise<number | Outcome> {
  const found = await board_find(data_directory())

  if (found.kind !== 'running') return not_running(found)

  assert(found.status.port > 0, 'a running board has a port')
  return found.status.port
}

export function session_shape(value: unknown): BoardSession | null {
  if (value === null || typeof value !== 'object') return null
  const session = value as BoardSession

  if (
    typeof session.id !== 'string' || !board_id_pattern.test(session.id) ||
    !(session.name === null || typeof session.name === 'string') ||
    !(session.named_by === null || board_namers.includes(session.named_by)) ||
    !(
      typeof session.created_at_ms === 'number' &&
      Number.isFinite(session.created_at_ms) &&
      session.created_at_ms >= 0
    )
  )
    return null

  return session
}

function stage_url(port: number, session: BoardSession): string {
  assert(port > 0, 'a running board has a port')
  return `http://localhost:${port}${board_draw_path(session.id)}`
}

function answer_failure(answer: Extract<ApiAnswer, { kind: 'answer' }>): Outcome {
  const code =
    typeof answer.body.code === 'string' && /^[a-z_]+$/.test(answer.body.code)
      ? answer.body.code
      : 'request_failed'
  const message_raw =
    typeof answer.body.message === 'string'
      ? answer.body.message
      : `The board answered ${answer.status}.`
  const message = message_raw.endsWith('.') ? message_raw : `${message_raw}.`

  if (code === 'sessions_full') {
    return failure(code, message, {
      action: 'ask_human',
      message: 'Every board slot is taken; reuse an existing board.',
    })
  }

  if (code === 'invalid_name') {
    return failure(code, message, {
      action: 'fix_usage',
      command: 'yink session-create --help',
    })
  }

  if (code === 'malformed_project' || code === 'unknown_project') {
    return failure(code, message, { action: 'retry', command: command_project_list })
  }

  return failure(code, message, { action: 'retry', command: command_session_list })
}

function credential_refusal(): Outcome {
  return failure('usage_error', private_credential_refusal, {
    action: 'fix_usage',
    command: 'yink session-create --help',
  })
}
