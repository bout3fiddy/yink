// Claude Code as Yink runs it: lines of JSON each way (`--input-format stream-json`), a question
// which models it has, and one answer to a text for notes.

import { pick } from '../outside/chance'
import type { Program } from '../outside/program'
import type { Prng } from '../prng'
import type { World } from '../world/world'
import { Ai, type End, type Helper, type Message, type Tongue } from './ai'
import type { Tool } from './tools'
import { ledger_of } from './ledger'
import { note_writes } from './notes'
import { start_told } from './start_told'
import {
  Conversations, lines_read, Printer, signals_heard, type Entry,
} from './wire'

const models = [
  { value: 'default', resolvedModel: 'claude-opus', displayName: 'Default', description: 'Opus' },
  { value: 'opus', resolvedModel: 'claude-opus', displayName: 'Opus', description: 'For most work',
    supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'fable', resolvedModel: 'claude-fable', displayName: 'Fable', description: 'Hard work',
    supportsEffort: true, supportedEffortLevels: ['low', 'high'] },
  { value: 'sonnet', resolvedModel: 'claude-sonnet', displayName: 'Sonnet', description: 'Quick' },
  { value: 'haiku', resolvedModel: 'claude-haiku', displayName: 'Haiku', description: 'Quickest' },
  { value: 'claude-opus-1', resolvedModel: 'claude-opus-1', displayName: 'Opus 1', overflow: true },
]
const usage = { input_tokens: 20_000, cache_read_input_tokens: 600_000, output_tokens: 200 }

export function after(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name)
  return at < 0 ? undefined : args[at + 1]
}

// The place on a board that a program is told of in its instructions.
export const binding_told = (text: string) =>
  /(?:binding is |--binding )"?(\/\S+?\.binding)\b/.exec(text)?.[1] ?? null

type Asked = { current: { id: string; tool: Tool } | null }

function tongue_of(
  world: World, program: Program, printer: Printer, session_id: string, asked: Asked,
): Tongue {
  const args = program.options.argv.slice(1)
  const model = after(args, '--model') ?? 'opus'
  const print = (message: Entry) => printer.json({ session_id, ...message })
  const assistant = (content: object[]) =>
    print({ type: 'assistant', parent_tool_use_id: null,
      message: { role: 'assistant', model: `claude-${model}`, content, usage } })
  return {
    begins: () => {
      if (!args.includes('--no-session-persistence')) {
        conversations(program).write(session_id, { at: 1 })
      }
      print({ type: 'system', subtype: 'init', model: `claude-${model}`, cwd: program.cwd,
        tools: ['Bash', 'Read'], apiKeySource: 'none' })
    },
    took: ({ id, text }: Message) => {
      if (args.includes('--replay-user-messages')) {
        print({ type: 'user', isReplay: true, uuid: id, parent_tool_use_id: null,
          message: { role: 'user', content: [{ type: 'text', text }] } })
      }
    },
    says: (text) => assistant([{ type: 'text', text }]),
    step_begins: ({ id, name, input }) => assistant([{ type: 'tool_use', id, name, input }]),
    step_ends: ({ id }, output, failed) => print({ type: 'user', parent_tool_use_id: null,
      message: { role: 'user', content: [
        { type: 'tool_result', tool_use_id: id, content: output, is_error: failed }] } }),
    asks: (tool) => {
      asked.current = { id: program.random_uuid(), tool }
      print({ type: 'control_request', request_id: asked.current.id, request: {
        subtype: 'can_use_tool', tool_name: tool.name, input: tool.input, tool_use_id: tool.id } })
    },
    helpers: (now: readonly Helper[]) => print({
      type: 'system', subtype: 'background_tasks_changed',
      tasks: now.map(({ id, text, since_ms }) =>
        ({ task_id: id, task_type: 'local_agent', description: text, start_time: since_ms })),
    }),
    line: (text) => printer.line(text),
    odd: () => pick(program.random, [
      'Warning: the setting is deprecated.', '{"type":"stream_event","event":{}}', '[]', 'null',
      '{"type":"system","subtype":"status","status":"compacting"}', '{"type":"tool_progress"}', '',
      '{"type":"assistant","message":{"content":[null,{"type":"thinking","thinking":""}]}}',
    ]),
    ends: (end, text) => {
      if (end === 'interrupted') {
        assistant([{ type: 'text', text: '[Request interrupted by user]' }])
      }
      if (end === 'answered') assistant([{ type: 'text', text }])
      const resetsAt = Math.floor(world.mac.date_ms() / 1000) + 9000
      print({ type: 'rate_limit_event', rate_limit_info: {
        unifiedWindows: { five_hour: { utilization: program.random.fraction(), resetsAt } } } })
      print({ type: 'result', ...result(end, text, program.random), num_turns: 1,
        modelUsage: { [`claude-${model}`]: { contextWindow: 1_000_000 } } })
    },
  }
}

const conversations = (program: Program) =>
  new Conversations(program, '/Users/ada/.claude/projects/board')

// The model, and how hard it is to think.
const how_told = (args: readonly string[]) =>
  ['--model', '--effort'].map((name) => after(args, name) ?? 'as it likes').join(', ')

export function claude_live(world: World, program: Program): void {
  const args = program.options.argv.slice(1)
  if (after(args, '--input-format') !== 'stream-json') return void note_writes(world, program)
  const printer = new Printer(world, program)
  const print = (message: Entry) => printer.json({ session_id, ...message })
  const system = after(args, '--append-system-prompt') ?? ''
  const resumed = after(args, '--resume')
  const session_id = resumed ?? program.random_uuid()
  const binding = binding_told(system)

  if (resumed !== undefined && conversations(program).read(resumed) === null) {
    program.output(2, Buffer.from(`No conversation found with session ID: ${resumed}\n`))
    print({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0 })
    return program.finish({ code: 1, signal: null, error: null })
  }

  const asked: Asked = { current: null }
  const ai = new Ai(world, program, tongue_of(world, program, printer, session_id, asked))
  ledger_of(world).talks.set(program, { id: session_id, how: how_told(args) })
  if (binding !== null) ai.agent = ledger_of(world).agent(binding, program)
  if (binding !== null) start_told(world, program, system)
  ai.asks_first = !args.includes('--dangerously-skip-permissions')
  ai.draws = system.includes('You are the drawer')
  signals_heard(world, ai)

  lines_read(program, (line) => {
    const message = JSON.parse(line) as Entry
    if (message.type === 'user') {
      const { content } = message.message as { content: { text: string }[] }
      return ai.hear({ id: String(message.uuid), text: content.map(({ text }) => text).join('\n') })
    }
    if (message.type === 'control_response') {
      const { request_id, response } = message.response as { request_id: string; response: Entry }
      if (asked.current?.id !== request_id) return
      const allowed = response.behavior === 'allow'
      asked.current = null
      return ai.told(allowed ? response.updatedInput as Entry : null)
    }
    if (message.type !== 'control_request') return
    const { subtype } = message.request as Entry
    const response = { subtype: 'success', request_id: message.request_id,
      ...(subtype === 'initialize' && { response: { models } }) }
    const answers = () => print({ type: 'control_response', response })
    if (subtype === 'initialize') {
      return void world.clock.after(program.random.between(50, 3000), program, answers)
    }
    answers()
    asked.current = null
    ai.interrupt()
  }, () => ai.closed())
}

const errors = ['error_max_turns', 'error_during_execution', 'error_max_budget_usd',
  'error_max_structured_output_retries']
const limits = ['You have hit your limit · resets 3pm',
  'You\'ve hit your session limit · resets 3pm',
  'You\'ve hit your weekly limit · resets Dec 29, 9am', 'Credit balance is too low',
  'Claude AI usage limit reached|1800000000']
const breaks = ['API Error: 529 ', 'API Error: Connection error. ', 'API Error: 500 ',
  'Invalid API key · Please run /login ', 'Prompt is too long ', 'Request timed out ']

function result(end: End, text: string, random: Prng): Entry {
  const failed = (words: string) => ({ subtype: 'success', is_error: true, result: words })
  if (end === 'interrupted') return { subtype: 'error_during_execution', is_error: true }
  if (end === 'failed') {
    return { subtype: pick(random, errors), is_error: random.chance(0.7),
      ...(random.chance(0.6) ? { result: text } : { errors: [text] }) }
  }
  if (end === 'limit') return failed(pick(random, limits))
  if (end === 'broken') return failed(`${pick(random, breaks)}${text}`)
  if (end === 'answered') return { subtype: 'success', is_error: false, result: text }
  // Nothing at all: an empty text, a blank one, or not even that.
  const none = pick(random, ['', '\n', undefined])
  return { subtype: 'success', is_error: false, ...(none !== undefined && { result: none }) }
}
