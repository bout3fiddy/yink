import { assert } from '../shared/assert'

export const exit_codes = {
  success: 0,
  failure: 1,
  not_running: 2,
  board_empty: 3,
  not_ready: 4,
  conflict: 5,
} as const

export type ExitCode = (typeof exit_codes)[keyof typeof exit_codes]

export type NextAction =
  | { action: 'run'; command: string }
  | { action: 'retry'; command: string }
  | { action: 'ask_human'; message: string }
  | { action: 'fix_usage'; command: string }

export type Outcome =
  | {
      kind: 'success'
      code: string
      human: string
      quiet: string
      data: Record<string, unknown>
    }
  | {
      kind: 'failure'
      code: string
      message: string
      next_action: NextAction
      exit_code: Exclude<ExitCode, 0>

      data?: Record<string, unknown>
    }

export type OutputMode = 'human' | 'quiet' | 'json'

export function success(
  code: string,
  human: string,
  quiet: string,
  data: Record<string, unknown>,
): Outcome {
  assert(/^[a-z_]+$/.test(code), 'a code is snake_case')
  assert(!('status' in data) && !('code' in data), 'a command says its status and code once')
  return { kind: 'success', code, human, quiet, data }
}

export function failure(
  code: string,
  message: string,
  next_action: NextAction,
  exit_code: Exclude<ExitCode, 0> = exit_codes.failure,
  data?: Record<string, unknown>,
): Outcome {
  assert(/^[a-z_]+$/.test(code), 'a code is snake_case')
  assert(message.endsWith('.'), 'a message is a full sentence')
  return data === undefined
    ? { kind: 'failure', code, message, next_action, exit_code }
    : { kind: 'failure', code, message, next_action, exit_code, data }
}

export function outcome_print(outcome: Outcome, mode: OutputMode): ExitCode {
  if (outcome.kind === 'success') {
    if (mode === 'json') {
      const { status: _status, code: _code, ...data } = outcome.data
      line_write({ status: 'success', code: outcome.code, ...data })
    } else if (mode === 'quiet') {
      if (outcome.quiet.length > 0) stream_write(process.stdout, `${outcome.quiet}\n`)
    } else {
      stream_write(process.stdout, `${outcome.human}\n`)
    }
    return exit_codes.success
  }

  if (mode === 'json') {
    line_write({
      ...outcome.data,
      status: 'failure',
      code: outcome.code,
      message: outcome.message,
      next_action: outcome.next_action,
      exit_code: outcome.exit_code,
    })
  } else {
    stream_write(
      process.stderr,
      `${outcome.message}\nNext: ${next_action_text(outcome.next_action)}\n`,
    )
  }
  return outcome.exit_code
}

function next_action_text(next_action: NextAction): string {
  if (next_action.action === 'ask_human') return next_action.message
  if (next_action.action === 'fix_usage') return `see ${next_action.command}`
  return `run ${next_action.command}`
}

export let printed: Promise<void> = Promise.resolve()

function stream_write(stream: NodeJS.WriteStream, text: string): void {
  const prior = printed
  const wrote = new Promise<void>((left) => stream.write(text, () => left()))
  printed = prior.then(() => wrote)
}

export function progress_print(line: string): void {
  stream_write(process.stdout, `${line}\n`)
}

function line_write(value: Record<string, unknown>): void {
  stream_write(process.stdout, `${JSON.stringify(value)}\n`)
}
