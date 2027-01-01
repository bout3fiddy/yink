import { board_query } from '../shared/board_session'
import { project_id_pattern } from '../shared/board_project'
import { generation_headers } from '../shared/generation'
import {
  path_todos,
  todo_date_valid,
  todo_key_clean,
  todo_note_clean,
  todo_note_length_max,
  todo_title_clean,
  todos_state_valid,
  type TodoItem,
} from '../shared/todos'
import { api_request, board_find } from './board_client'
import { data_directory } from './board_process'
import { invalid_response, unconfirmed, type Options } from './commands'
import { exit_codes, failure, success, type Outcome } from './output'
import { binding_read } from './whiteboard_file'
import {
  binding_headers,
  leaked_text,
  machine_headers,
  private_credential_refusal,
} from './whiteboard_scope'

const help_of = (command: string) => `yink ${command} --help`
const credential_hex = /(?:^|[^0-9a-f])[0-9a-f]{64}(?:[^0-9a-f]|$)/iu

function machine_key_readable(): boolean {
  try {
    return /^Bearer [0-9a-f]{64}$/u.test(machine_headers().authorization)
  } catch {
    return false
  }
}

function secret_fields(
  fields: readonly (string | undefined)[],
  command: string,
): Outcome | null {
  const present = fields.filter((text): text is string => text !== undefined)
  const joined = present.join('')
  const unverified = !machine_key_readable() && credential_hex.test(joined)
  if (present.some(leaked_text) || leaked_text(joined) || unverified) {
    return failure('usage_error', private_credential_refusal, {
      action: 'fix_usage',
      command: help_of(command),
    })
  }
  return null
}

function board_stuck(state: { readonly pid: number; readonly port: number }): Outcome {
  return failure('not_responding',
    `A board process (pid ${state.pid}) holds port ${state.port} but does not answer.`,
    { action: 'ask_human', message: `Stop process ${state.pid}, then run yink start.` })
}

async function daemon_find(): Promise<
  { readonly port: number; readonly generation: string | undefined } | Outcome
> {
  const found = await board_find(data_directory())
  if (found.kind === 'not_responding') return board_stuck(found.state)
  if (found.kind !== 'running') {
    return failure('not_running', 'No board is running on this computer.', {
      action: 'run',
      command: 'yink start',
    }, exit_codes.not_running)
  }
  return { port: found.status.port, generation: found.status.generation }
}

function binding_load(binding_path: string) {
  try {
    return binding_read(binding_path)
  } catch (error) {
    const raw =
      error instanceof SyntaxError
        ? 'The binding file is not valid JSON.'
        : error instanceof Error
          ? error.message
          : 'Invalid binding file.'
    const message = raw.endsWith('.') ? raw : `${raw}.`
    return failure('invalid_binding', message, {
      action: 'ask_human',
      message: 'Check the binding path and use a private binding file.',
    })
  }
}

function line_of(item: TodoItem): string {
  const due = item.due_date ? `  due ${item.due_date}` : ''
  const who = item.who ? `  (${item.who})` : ''
  return `  [${item.status}] ${item.title}${due}${who}  ${item.id}`
}

export async function todo_list(options: Options): Promise<Outcome> {
  if (options.project !== undefined && !project_id_pattern.test(options.project)) {
    return failure('usage_error', 'Pass --project <id> from project-list: 16 hex digits.', {
      action: 'fix_usage',
      command: help_of('todo-list'),
    })
  }
  const daemon = await daemon_find()
  if ('kind' in daemon) return daemon

  const answer = await api_request(daemon.port, path_todos, null, machine_headers())
  if (answer.kind === 'unreachable') {
    const found = await board_find(data_directory())
    if (found.kind === 'not_responding') return board_stuck(found.state)
    if (found.kind === 'running') {
      return failure('todos_failed', 'Could not reach the running board.', {
        action: 'retry',
        command: 'yink todo-list --json',
      })
    }
    return failure('not_running', 'Could not reach the running board.', {
      action: 'run',
      command: 'yink start',
    }, exit_codes.not_running)
  }
  if (answer.status !== 200) {
    const body = answer.body as { error?: string; message?: string }
    return failure(body.error ?? 'todos_failed', body.message ?? 'Could not read to-dos.', {
      action: 'retry',
      command: 'yink todo-list --json',
    })
  }
  if (!todos_state_valid(answer.body)) return invalid_response()

  const state = answer.body
  const filtered =
    options.project !== undefined
      ? state.items.filter((one) => one.project === options.project)
      : state.items
  const open = filtered.filter((one) => one.status === 'open')
  const suggested = filtered.filter((one) => one.status === 'suggested')
  const lines = [
    `${open.length} open, ${suggested.length} suggested:`,
    ...open.map(line_of),
    ...suggested.map(line_of),
  ]
  const quiet = [...open, ...suggested]
    .map((one) => `${one.id}\t${one.status}\t${one.title}`)
    .join('\n')
  return success('todos', lines.join('\n'), quiet, {
    version: state.version,
    items: filtered,
    muted_boards: state.muted_boards,
  })
}

function validate_common(options: Options, command: string): string | Outcome {
  const title = options.title ? todo_title_clean(options.title) : null
  if (title === null) {
    return failure('usage_error', 'Pass --title <words> with a short one-line title.', {
      action: 'fix_usage',
      command: help_of(command),
    })
  }
  if (options.due !== undefined && !todo_date_valid(options.due)) {
    return failure('usage_error', 'Pass --due as YYYY-MM-DD.', {
      action: 'fix_usage',
      command: help_of(command),
    })
  }
  if (options.key !== undefined && todo_key_clean(options.key) === null) {
    return failure('usage_error', 'Pass --key with lowercase letters, digits, or : . - _ /.', {
      action: 'fix_usage',
      command: help_of(command),
    })
  }
  return title
}

function note_missing(options: Options, command: string): Outcome | null {
  if (todo_note_clean(options.note) !== null) return null
  return failure(
    'note_required',
    `Pass --note <words>, plain text of at most ${todo_note_length_max} characters: exactly what ` +
      'the person has to do, where (page, link or file), and what finishes it.',
    { action: 'fix_usage', command: help_of(command) },
  )
}

export async function todo_suggest(options: Options): Promise<Outcome> {
  const command = 'todo-suggest'
  if (!options.binding) {
    return failure('usage_error', 'Pass --binding <file> to suggest a to-do.', {
      action: 'fix_usage',
      command: help_of(command),
    })
  }
  const title = validate_common(options, command)
  if (typeof title !== 'string') return title
  const unnoted = note_missing(options, command)
  if (unnoted !== null) return unnoted
  const secret = secret_fields([title, options.note, options.key], command)
  if (secret !== null) return secret
  const binding = binding_load(options.binding)
  if ('kind' in binding) return binding
  const daemon = await daemon_find()
  if ('kind' in daemon) return daemon

  const payload = {
    action: 'suggest',
    title,
    ...(options.note !== undefined ? { note: options.note } : {}),
    ...(options.due !== undefined ? { due_date: options.due } : {}),
    ...(options.key !== undefined ? { key: options.key } : {}),
    ...(options.event !== undefined ? { event: options.event } : {}),
    ...(options.replace !== undefined ? { replace: options.replace } : {}),
  }
  const answer = await api_request(
    daemon.port,
    `${path_todos}?${board_query(binding.session)}`,
    JSON.stringify(payload),
    binding_headers(binding),
  )
  if (answer.kind === 'unreachable') return unconfirmed('yink todo-list --json')
  const body = answer.body as {
    error?: string
    message?: string
    item?: TodoItem
    deduped?: boolean
    existing?: TodoItem[]
  }
  if (answer.status >= 500) return unconfirmed('yink todo-list --json')
  if (answer.status !== 200) {
    return failure(
      body.error ?? 'suggest_refused',
      body.message ?? 'Could not suggest that to-do.',
      { action: 'fix_usage', command: help_of(command) },
      1,
      body.existing !== undefined ? { existing: body.existing } : undefined,
    )
  }
  if (body.item === undefined && body.deduped !== true) {
    return unconfirmed('yink todo-list --json')
  }
  if (body.item === undefined) {
    return success('todo_suggested', `Updated: ${title}`, '', { deduped: true })
  }
  const verb = body.deduped ? 'Updated' : 'Suggested'
  return success('todo_suggested', `${verb}: ${body.item.title} (${body.item.id})`, body.item.id, {
    item: body.item,
    deduped: body.deduped === true,
  })
}

export async function todo_add(options: Options): Promise<Outcome> {
  const command = 'todo-add'
  const title = options.title ? todo_title_clean(options.title) : null
  if (title === null) {
    return failure('usage_error', 'Pass --title <words> with a short one-line title.', {
      action: 'fix_usage',
      command: help_of(command),
    })
  }
  if (options.due !== undefined && !todo_date_valid(options.due)) {
    return failure('usage_error', 'Pass --due as YYYY-MM-DD.', {
      action: 'fix_usage',
      command: help_of(command),
    })
  }
  const unnoted = options.binding !== undefined ? note_missing(options, command) : null
  if (unnoted !== null) return unnoted
  const secret = secret_fields([title, options.note, options.key], command)
  if (secret !== null) return secret

  const daemon = await daemon_find()
  if ('kind' in daemon) return daemon

  let query = path_todos
  let headers: Record<string, string> = {
    ...machine_headers(),
    ...generation_headers(daemon.generation),
  }
  if (options.binding !== undefined) {
    const binding = binding_load(options.binding)
    if ('kind' in binding) return binding
    query = `${path_todos}?${board_query(binding.session)}`
    headers = binding_headers(binding)
  }

  const payload = {
    action: 'add',
    title,
    ...(options.note !== undefined ? { note: options.note } : {}),
    ...(options.due !== undefined ? { due_date: options.due } : {}),
    ...(options.key !== undefined ? { key: options.key } : {}),
    ...(options.project !== undefined ? { project: options.project } : {}),
    ...(options['requested-by'] !== undefined ? { requested_by: options['requested-by'] } : {}),
  }
  const answer = await api_request(daemon.port, query, JSON.stringify(payload), headers)
  if (answer.kind === 'unreachable') return unconfirmed('yink todo-list --json')
  const body = answer.body as {
    error?: string
    message?: string
    item?: TodoItem
    deduped?: boolean
  }
  if (answer.status >= 500) return unconfirmed('yink todo-list --json')
  if (answer.status !== 200) {
    return failure(body.error ?? 'add_refused', body.message ?? 'Could not add that to-do.', {
      action: 'fix_usage',
      command: help_of(command),
    })
  }
  if (body.item === undefined && body.deduped !== true) {
    return unconfirmed('yink todo-list --json')
  }
  if (body.item === undefined) {
    return success('todo_added', `Added: ${title}`, '', { deduped: true })
  }
  return success('todo_added', `Added: ${body.item.title} (${body.item.id})`, body.item.id, {
    item: body.item,
    deduped: body.deduped === true,
  })
}
