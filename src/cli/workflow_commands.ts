// The workflow commands: list a board's workflows and their runs, add one, change its words,
// trigger or whether it is active, play it, stop a run, or remove it. A bound agent speaks for
// its own board; the person, on this computer, for any.

import { assert } from '../shared/assert'
import { board_id_pattern, board_query } from '../shared/board_session'
import { generation_headers } from '../shared/generation'
import { uuid_v7 } from '../runtime/runtime'
import {
  schedule_days_read,
  schedule_minute_read,
  schedule_said,
} from '../shared/workflow_schedule'
import {
  path_workflows,
  workflow_id_pattern,
  type Run,
  type Workflow,
  type WorkflowState,
} from '../shared/workflows'
import { api_request, board_find } from './board_client'
import { data_directory } from './board_process'
import type { Options } from './commands'
import { failure, success, type Outcome } from './output'
import { binding_read } from './whiteboard_file'
import { binding_headers, machine_headers } from './whiteboard_scope'

export const workflow_commands = [
  'workflow-list',
  'workflow-add',
  'workflow-change',
  'workflow-play',
  'workflow-stop',
  'workflow-remove',
] as const

export type WorkflowCommand = (typeof workflow_commands)[number]

type Asked = {
  readonly port: number
  readonly path: string
  readonly headers: Record<string, string>
}

type Answer = { readonly status: number; readonly body: Record<string, unknown> }

const usage = (command: string, message: string) =>
  failure('usage_error', message, { action: 'fix_usage', command: `yink ${command} --help` })

const not_running = () =>
  failure('not_running', 'Could not reach the running board.', {
    action: 'run',
    command: 'yink start',
  })

// Where to ask and as whom: the bound agent's board, or the person on this computer.
async function asked_as(options: Options, command: string): Promise<Asked | Outcome> {
  const found = await board_find(data_directory())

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
    const message = error instanceof Error ? error.message : 'Invalid binding file.'
    return usage(command, message.endsWith('.') ? message : `${message}.`)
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

export function when_said(workflow: Workflow, state: WorkflowState): string {
  const trigger = workflow.trigger

  if (trigger.kind === 'manual') return 'Manual'

  if (trigger.kind === 'schedule') return schedule_said(trigger.days, trigger.minute)

  const up = state.workflows.find((w) => w.id === trigger.workflow)
  return `After ${up?.name ?? 'a removed workflow'}`
}

function run_said(run: Run | undefined): string {
  if (run === undefined) return 'never run'

  return run.outcome === null ? 'running' : run.outcome.outcome
}

function line_of(workflow: Workflow, state: WorkflowState): string {
  const last = state.runs.filter((r) => r.workflow === workflow.id).at(-1)
  const paused = workflow.active ? '' : '  paused'
  const when = when_said(workflow, state)
  return `  ${workflow.name}  (${when}, ${run_said(last)}${paused})  ${workflow.id}`
}

export async function workflow_list(options: Options): Promise<Outcome> {
  const asked = await asked_as(options, 'workflow-list')

  if ('kind' in asked) return asked

  const answer = await ask(asked, null)

  if (answer === null) return not_running()

  if (answer.status !== 200) return refused(answer, 'workflow-list', 'Could not read workflows.')

  const state = answer.body as unknown as WorkflowState
  const board = options.board
  const shown = state.workflows.filter((w) => board === undefined || w.board === board)
  const lines = [`${shown.length} workflows:`, ...shown.map((w) => line_of(w, state))]
  const quiet = shown.map((w) => `${w.id}\t${w.active ? 'active' : 'paused'}\t${w.name}`)
  const runs = state.runs.filter((r) => shown.some((w) => w.id === r.workflow))
  return success('workflows', lines.join('\n'), quiet.join('\n'), { workflows: shown, runs })
}

// The trigger the options ask for: --manual, --after <id>, or --at <HH:MM> with --days. Null
// when none is asked; a usage failure when one is malformed.
function trigger_of(options: Options, command: string): Record<string, unknown> | null | Outcome {
  const asked = [options.manual === true, options.after !== undefined, options.at !== undefined]

  if (asked.filter(Boolean).length > 1) {
    return usage(command, 'Pass one of --manual, --after or --at.')
  }

  if (options.manual === true) return { kind: 'manual' }

  if (options.after !== undefined) {
    if (!workflow_id_pattern.test(options.after)) {
      return usage(command, '--after takes a workflow id from workflow-list.')
    }

    return { kind: 'after', workflow: options.after }
  }

  if (options.at === undefined) {
    return options.days === undefined ? null : usage(command, 'Pass --at with --days.')
  }

  const minute = schedule_minute_read(options.at)
  const days = schedule_days_read(options.days ?? 'daily')

  if (minute === null) return usage(command, '--at takes a time of day such as 09:00.')

  if (days === null) return usage(command, '--days takes daily, weekdays or names like mon,thu.')

  return { kind: 'schedule', days, minute }
}

function active_of(options: Options, command: string): boolean | undefined | Outcome {
  if (options.active === undefined) return undefined

  if (options.active === 'yes' || options.active === 'no') return options.active === 'yes'

  return usage(command, '--active takes yes or no.')
}

// The fields an add or a change sends: its words, trigger and whether it is active.
function fields_of(options: Options, command: string): Record<string, unknown> | Outcome {
  const trigger = trigger_of(options, command)
  const active = active_of(options, command)

  if (trigger !== null && 'kind' in trigger && trigger.kind === 'failure') return trigger as Outcome

  if (typeof active === 'object') return active

  return {
    ...(options.name !== null && { name: options.name }),
    ...(options.recipe !== undefined && { recipe: options.recipe }),
    ...(trigger !== null && { trigger }),
    ...(active !== undefined && { active }),
  }
}

async function post(options: Options, command: string, body: Record<string, unknown>) {
  const asked = await asked_as(options, command)

  if ('kind' in asked) return asked

  const answer = await ask(asked, body)

  if (answer === null) return not_running()

  if (answer.status !== 200) return refused(answer, command, 'The board refused that.')

  return answer.body
}

export async function workflow_add(options: Options): Promise<Outcome> {
  const command = 'workflow-add'
  const fields = fields_of(options, command)

  if ('kind' in fields) return fields as Outcome

  if (options.name === null || options.recipe === undefined) {
    return usage(command, 'Pass --name <words> and --recipe <what to do>.')
  }

  if (options.binding === undefined && !board_id_pattern.test(options.board ?? '')) {
    return usage(command, 'Pass --board <id> from session-list, or --binding <file>.')
  }

  const board = options.binding === undefined ? { board: options.board } : {}
  const answer = await post(options, command, { action: 'add', ...fields, ...board })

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
  const id = id_of(options, command)
  const fields = fields_of(options, command)

  if (typeof id !== 'string') return id

  if ('kind' in fields) return fields as Outcome

  if (Object.keys(fields).length === 0) {
    return usage(command, 'Pass what to change: --name, --recipe, a trigger or --active.')
  }

  const answer = await post(options, command, { action: 'change', id, ...fields })

  if ('kind' in answer) return answer as Outcome

  const workflow = answer.workflow as Workflow
  assert(workflow.id === id, 'the workflow changed is the one named')
  return success('workflow_changed', `Changed: ${workflow.name}`, workflow.id, { workflow })
}

export async function workflow_play(options: Options): Promise<Outcome> {
  const command = 'workflow-play'
  const id = id_of(options, command)

  if (typeof id !== 'string') return id

  // The same key is the same run: a retried play starts it once.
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
  'workflow-remove': workflow_remove,
}

export function workflow_command(command: WorkflowCommand, options: Options): Promise<Outcome> {
  assert(workflow_commands.includes(command), 'a workflow command')
  return handlers[command](options)
}
