import { effort_valid, model_pattern } from '../shared/agent_models'
import { assert } from '../shared/assert'
import { board_id_pattern, board_query } from '../shared/board_session'
import { generation_headers } from '../shared/generation'
import { uuid_v7 } from '../runtime/runtime'
import {
  schedule_date_valid,
  schedule_days_read,
  schedule_ended,
  schedule_minutes,
  schedule_minutes_read,
  schedule_said,
  schedule_times,
  zone_local,
  type Schedule,
} from '../shared/workflow_schedule'
import {
  path_workflows,
  workflow_id_pattern,
  workflow_key_pattern,
  workflows_state_valid,
  type Run,
  type Workflow,
  type WorkflowState,
  type WorkflowThinking,
} from '../shared/workflows'
import { api_request, board_find } from './board_client'
import { workflow_commands, type WorkflowCommand } from './command_names'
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

type Asked = {
  readonly port: number
  readonly path: string
  readonly headers: Record<string, string>
}

type Answer = { readonly status: number; readonly body: Record<string, unknown> }

const usage = (command: string, message: string) =>
  failure('usage_error', message, { action: 'fix_usage', command: `yink ${command} --help` })

const credential_text = (value: string | null | undefined) =>
  typeof value === 'string' && leaked_text(value)

const fields_credential = (options: Options): boolean =>
  [options.name, options.recipe, options['done-means']].some(credential_text)

const not_running = () =>
  failure('not_running', 'Could not reach the running board.', {
    action: 'run',
    command: 'yink start',
  }, exit_codes.not_running)

async function unreachable(): Promise<Outcome> {
  const found = await board_find(data_directory())
  if (found.kind === 'not_responding') {
    const { pid, port } = found.state
    return failure('not_responding',
      `A board process (pid ${pid}) holds port ${port} but does not answer.`,
      { action: 'ask_human', message: `Stop process ${pid}, then run yink start.` })
  }
  if (found.kind === 'running') {
    return failure('workflows_failed', 'Could not reach the running board.', {
      action: 'retry',
      command: 'yink workflow-list --json',
    })
  }
  return not_running()
}

async function asked_as(options: Options): Promise<Asked | Outcome> {
  const found = await board_find(data_directory())

  if (found.kind === 'not_responding') {
    const { pid, port } = found.state
    return failure('not_responding',
      `A board process (pid ${pid}) holds port ${port} but does not answer.`,
      { action: 'ask_human', message: `Stop process ${pid}, then run yink start.` })
  }
  if (found.kind !== 'running') return not_running()

  const port = found.status.port
  assert(port > 0, 'a running board has a port')

  if (options.binding === undefined) {
    const headers = { ...machine_headers(), ...generation_headers(found.status.generation) }
    return { port, path: path_workflows, headers }
  }

  try {
    const binding = binding_read(options.binding)
    const path = `${path_workflows}?${board_query(binding.session)}`
    return { port, path, headers: binding_headers(binding) }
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

async function ask(asked: Asked, body: Record<string, unknown> | null): Promise<Answer | null> {
  assert(asked.port > 0 && asked.path.startsWith(path_workflows), 'a workflows request')
  const sent = body === null ? null : JSON.stringify(body)
  const answer = await api_request(asked.port, asked.path, sent, asked.headers)

  if (answer.kind === 'unreachable') return null

  return { status: answer.status, body: answer.body as Record<string, unknown> }
}

function refused(answer: Answer, command: string, fallback: string): Outcome {
  assert(answer.status >= 400, 'only a refusal is told as one')
  const code = typeof answer.body.code === 'string' ? answer.body.code : 'workflow_refused'
  const message = typeof answer.body.message === 'string' ? answer.body.message : fallback
  assert(/^[a-z_]+$/u.test(code), 'a refusal names its code')
  return failure(code, message, { action: 'fix_usage', command: `yink ${command} --help` })
}

export function when_said(workflow: Workflow, now_ms = Date.now()): string {
  const schedule = workflow.schedule

  if (schedule === null || !schedule.on) return 'Manual'

  const said = `Manual and ${schedule_said(schedule.days, schedule_minutes(schedule))}`
  const window = [
    schedule.from === null ? '' : ` from ${schedule.from}`,
    schedule.until === null ? '' : ` until ${schedule.until}`,
    schedule.done === undefined ? '' : ' until it is done',
  ].join('')
  const ended = schedule_ended(schedule, now_ms, zone_local) ? ', ended' : ''
  return `${said}${window}${ended}`
}

function run_said(run: Run | undefined): string {
  if (run === undefined) return 'never run'

  return run.outcome === null ? 'running' : run.outcome.outcome
}

export function thinking_said(thinking: WorkflowThinking | null | undefined): string | null {
  if (!thinking) return null

  const level = thinking.effort === null ? '' : ` at ${thinking.effort}`
  return `${thinking.agent} ${thinking.model}${level}`
}

export function models_said(workflow: Pick<Workflow, 'thinking' | 'fallback'>): string | null {
  const first = thinking_said(workflow.thinking)
  const second = thinking_said(workflow.fallback)
  return first !== null && second !== null ? `${first} → ${second}` : first
}

function line_of(workflow: Workflow, state: WorkflowState): string {
  const last = state.runs.filter((r) => r.workflow === workflow.id).at(-1)
  const said = [when_said(workflow), models_said(workflow), run_said(last)]
  return `  ${workflow.name}  (${said.filter((one) => one !== null).join(', ')})  ${workflow.id}`
}

export async function workflow_list(options: Options): Promise<Outcome> {
  if (options.board !== undefined && !board_id_pattern.test(options.board)) {
    return usage('workflow-list', 'Pass --board <id> from session-list, or leave it out.')
  }
  const asked = await asked_as(options)

  if ('kind' in asked) return asked

  const answer = await ask(asked, null)

  if (answer === null) return await unreachable()

  if (answer.status !== 200) return refused(answer, 'workflow-list', 'Could not read workflows.')

  if (!workflows_state_valid(answer.body)) return invalid_response()

  const state = answer.body
  const board = options.board
  const shown = state.workflows.filter((w) => board === undefined || w.board === board)
  const count = `${shown.length} ${shown.length === 1 ? 'workflow' : 'workflows'}:`
  const lines = [count, ...shown.map((w) => line_of(w, state))]
  const quiet = shown.map(
    (w) => `${w.id}\t${w.schedule?.on === true ? 'scheduled' : 'manual'}\t${w.name}`,
  )
  const runs = state.runs.filter((r) => shown.some((w) => w.id === r.workflow))
  return success('workflows', lines.join('\n'), quiet.join('\n'), { workflows: shown, runs })
}

const date_of = (value: string | undefined, kept: string | null) =>
  value === undefined ? kept : value === 'none' ? null : schedule_date_valid(value) ? value : false

function schedule_of(
  options: Options,
  command: string,
  prior: Schedule | null,
): Record<string, unknown> | undefined | Outcome {
  const asked = [options.at, options.days, options.from, options.until]

  if (asked.every((one) => one === undefined)) return undefined

  const kept = prior === null ? undefined : schedule_minutes(prior)
  const minutes = options.at === undefined ? kept : schedule_minutes_read(options.at)
  const days = options.days === undefined ? prior?.days : schedule_days_read(options.days)
  const from = date_of(options.from, prior?.from ?? null)
  const done = options.until === undefined ? prior?.done !== undefined : options.until === 'done'
  const until = done ? null : date_of(options.until, prior?.until ?? null)

  if (minutes === undefined) return usage(command, 'Pass --at with the times of day it runs.')

  if (minutes === null) {
    return usage(command, '--at takes one to twelve times of day such as 09:00 or 09:00,15:00.')
  }

  if (days === null) return usage(command, '--days takes daily, weekdays or names like mon,thu.')

  if (from === false || until === false) {
    const message = '--from and --until take a day such as 2027-01-31, or none; --until, done too.'
    return usage(command, message)
  }

  const on = prior?.on ?? true
  const times = schedule_times(minutes)
  return { days: days ?? schedule_days_read('daily'), ...times, from, until, on, done }
}

function scheduled_of(options: Options, command: string): boolean | undefined | Outcome {
  if (options.schedule === undefined) return undefined

  if (options.schedule === 'on' || options.schedule === 'off') return options.schedule === 'on'

  return usage(command, '--schedule takes on or off.')
}

function thinking_of(
  options: Options,
  command: string,
  prior: WorkflowThinking | null,
): Record<string, unknown> | undefined | Outcome {
  const { model, thinking } = options

  if (model === undefined && thinking === undefined) return undefined

  if (model === 'none') {
    return usage(command, 'A workflow always has a model: pass one this computer offers.')
  }

  const named = model ?? prior?.model

  if (named === undefined || !model_pattern.test(named)) {
    return usage(command, 'Pass --model with a model this computer offers, such as opus.')
  }

  const effort = thinking === undefined ? (prior?.effort ?? null) : thinking

  if (effort !== 'none' && effort !== null && !effort_valid(effort)) {
    return usage(command, '--thinking takes a level such as low, medium or high, or none.')
  }

  const agent = model === undefined && prior !== null ? { agent: prior.agent } : {}
  return { ...agent, model: named, effort: thinking === 'none' ? null : effort }
}

function fields_of(
  options: Options,
  command: string,
  prior: Workflow | null,
): Record<string, unknown> | Outcome {
  const schedule = schedule_of(options, command, prior?.schedule ?? null)
  const scheduled = scheduled_of(options, command)
  const thinking = thinking_of(options, command, prior?.thinking ?? null)

  if (schedule !== undefined && schedule.kind === 'failure') return schedule as Outcome

  if (typeof scheduled === 'object') return scheduled

  if (thinking && thinking.kind === 'failure') return thinking as Outcome

  return {
    ...(options.name !== null && { name: options.name }),
    ...(options.recipe !== undefined && { recipe: options.recipe }),
    ...(options['done-means'] !== undefined && { done_means: options['done-means'] }),
    ...(schedule !== undefined && { schedule }),
    ...(scheduled !== undefined && { scheduled }),
    ...(thinking !== undefined && { thinking }),
  }
}

async function post(options: Options, command: string, body: Record<string, unknown>) {
  const asked = await asked_as(options)

  if ('kind' in asked) return asked

  const answer = await ask(asked, body)

  if (answer === null) return unconfirmed('yink workflow-list --json')

  if (answer.status === 404 && answer.body.code === 'not_found') {
    const message = typeof answer.body.message === 'string'
      ? answer.body.message
      : 'No such workflow.'
    return failure('not_found', message, {
      action: 'retry',
      command: 'yink workflow-list --json',
    })
  }

  if (answer.status !== 200) {
    const refusal_statuses = [400, 403, 404, 409, 411, 412, 413, 415, 429]
    if (answer.status >= 500 || !refusal_statuses.includes(answer.status)) {
      return unconfirmed('yink workflow-list --json')
    }
    return refused(answer, command, 'The board refused that.')
  }

  if (!write_confirmed(body, answer.body)) return unconfirmed('yink workflow-list --json')

  return answer.body
}

function write_confirmed(
  request: Record<string, unknown>,
  answer: Record<string, unknown>,
): boolean {
  const value = request.action === 'remove'
    ? answer.state
    : request.action === 'play' || request.action === 'stop'
      ? answer.run
      : answer.workflow
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  if (request.action === 'remove') return true

  const result = value as Record<string, unknown>
  if (typeof result.id !== 'string' || !workflow_id_pattern.test(result.id)) return false
  if (request.action === 'stop') return result.id === request.run
  if (request.action === 'play') return result.workflow === request.id
  if (typeof result.name !== 'string') return false
  if (request.action === 'change' && result.id !== request.id) return false
  if (request.action !== 'done') return true
  if (result.id !== request.id || result.schedule === null || typeof result.schedule !== 'object') {
    return false
  }
  const done = (result.schedule as Record<string, unknown>).done
  return done !== null && typeof done === 'object' &&
    typeof (done as Record<string, unknown>).at_ms === 'number'
}

export async function workflow_add(options: Options): Promise<Outcome> {
  const command = 'workflow-add'

  if (fields_credential(options)) return usage(command, private_credential_refusal)

  const fields = fields_of(options, command, null)

  if ('kind' in fields) return fields as Outcome

  if (options.name === null || options.recipe === undefined) {
    return usage(command, 'Pass --name <words> and --recipe <what to do>.')
  }

  if (fields.scheduled !== undefined) return usage(command, 'Pass --schedule to a change.')

  if (options.binding === undefined && !board_id_pattern.test(options.board ?? '')) {
    return usage(command, 'Pass --board <id> from session-list, or --binding <file>.')
  }

  if (options.key !== undefined && !workflow_key_pattern.test(options.key)) {
    return usage(command, 'Pass --key with 1 to 64 letters, digits, _ or -.')
  }

  if (credential_text(options.key)) return usage(command, private_credential_refusal)

  const board = options.binding === undefined ? { board: options.board } : {}
  const request_id = options.key ?? uuid_v7()
  const answer = await post(options, command, {
    action: 'add',
    ...fields,
    ...board,
    request_id,
  })

  if ('kind' in answer) return answer as Outcome

  const workflow = answer.workflow as Workflow
  assert(workflow_id_pattern.test(workflow.id), 'an added workflow has an id')
  return success('workflow_added', `Added: ${workflow.name} (${workflow.id})`, workflow.id, {
    workflow,
  })
}

function id_of(options: Options, command: string): string | Outcome {
  const id = options.id

  if (id === undefined || !workflow_id_pattern.test(id)) {
    return usage(command, 'Pass --id <workflow> from workflow-list.')
  }

  return id
}

export async function workflow_change(options: Options): Promise<Outcome> {
  const command = 'workflow-change'

  if (fields_credential(options)) return usage(command, private_credential_refusal)

  const id = id_of(options, command)

  if (typeof id !== 'string') return id

  const kept = await workflow_kept(options, command, id)

  if ('kind' in kept) return kept

  const fields = fields_of(options, command, kept.workflow)

  if ('kind' in fields) return fields as Outcome

  if (Object.keys(fields).length === 0) {
    return usage(
      command,
      'Pass what to change: --name, --recipe, --at, --from, --until, --schedule or --model.',
    )
  }

  const answer = await post(options, command, {
    action: 'change',
    id,
    version: kept.version,
    ...fields,
  })

  if ('kind' in answer) return answer as Outcome

  const workflow = answer.workflow as Workflow
  assert(workflow.id === id, 'the workflow changed is the one named')
  return success('workflow_changed', `Changed: ${workflow.name}`, workflow.id, { workflow })
}

async function workflow_kept(options: Options, command: string, id: string) {
  const asked = await asked_as(options)

  if ('kind' in asked) return asked

  const answer = await ask(asked, null)

  if (answer === null) return await unreachable()

  if (answer.status !== 200) return refused(answer, command, 'Could not read workflows.')

  if (!workflows_state_valid(answer.body)) return invalid_response()

  const state = answer.body
  const workflow = state.workflows.find((w) => w.id === id)

  if (workflow === undefined) {
    return failure('not_found', 'No such workflow.', {
      action: 'retry',
      command: 'yink workflow-list --json',
    })
  }

  assert(workflow.id === id, 'the workflow found is the one named')
  return { workflow, version: state.version }
}

export async function workflow_play(options: Options): Promise<Outcome> {
  const command = 'workflow-play'
  const id = id_of(options, command)

  if (typeof id !== 'string') return id

  if (options.key !== undefined && !workflow_key_pattern.test(options.key)) {
    return usage(command, 'Pass --key with 1 to 64 letters, digits, _ or -.')
  }

  if (credential_text(options.key)) return usage(command, private_credential_refusal)

  const key = options.key ?? uuid_v7().replaceAll('-', '')
  const answer = await post(options, command, { action: 'play', id, key })

  if ('kind' in answer) return answer as Outcome

  const run = answer.run as Run
  assert(run.workflow === id, 'the run played is of the workflow named')
  return success('workflow_played', `Playing: run ${run.id}`, run.id, { run })
}

export async function workflow_stop(options: Options): Promise<Outcome> {
  const command = 'workflow-stop'
  const run = options.run

  if (run === undefined || !workflow_id_pattern.test(run)) {
    return usage(command, 'Pass --run <id> from workflow-list --json.')
  }

  const answer = await post(options, command, { action: 'stop', run })

  if ('kind' in answer) return answer as Outcome

  const stopped = answer.run as Run
  assert(stopped.id === run, 'the run stopped is the one named')
  return success('workflow_stopped', `Stopped: run ${run}`, run, { run: stopped })
}

export async function workflow_done(options: Options): Promise<Outcome> {
  const command = 'workflow-done'
  const id = id_of(options, command)

  if (typeof id !== 'string') return id

  if (credential_text(options.why)) return usage(command, private_credential_refusal)

  if (options.why === undefined) return usage(command, 'Pass --why with one short line.')

  assert(workflow_id_pattern.test(id), 'a workflow is ended by its id')

  const answer = await post(options, command, { action: 'done', id, why: options.why })

  if ('kind' in answer) return answer as Outcome

  const workflow = answer.workflow as Workflow
  assert(workflow.schedule?.done?.at_ms != null, 'a workflow done has ended')
  assert(workflow.id === id, 'the workflow done is the one named')
  return success('workflow_done', `Done: ${workflow.name}`, id, { workflow })
}

export async function workflow_remove(options: Options): Promise<Outcome> {
  const command = 'workflow-remove'
  const id = id_of(options, command)

  if (typeof id !== 'string') return id

  const answer = await post(options, command, { action: 'remove', id })

  if ('kind' in answer) return answer as Outcome

  assert(typeof answer.state === 'object', 'a removal answers with the state')
  return success('workflow_removed', `Removed: ${id}`, id, {})
}

const handlers: Record<WorkflowCommand, (options: Options) => Promise<Outcome>> = {
  'workflow-list': workflow_list,
  'workflow-add': workflow_add,
  'workflow-change': workflow_change,
  'workflow-play': workflow_play,
  'workflow-stop': workflow_stop,
  'workflow-done': workflow_done,
  'workflow-remove': workflow_remove,
}

export function workflow_command(command: WorkflowCommand, options: Options): Promise<Outcome> {
  assert(workflow_commands.includes(command), 'a workflow command')
  return handlers[command](options)
}
