// Antigravity's `agy` as Yink runs it: events in lines each way, one turn for each message, and
// stopped only by the interrupt a terminal sends, which ends it.

import { pick } from '../outside/chance'
import type { Program } from '../outside/program'
import type { World } from '../world/world'
import { Ai, type Helper, type Message, type Tongue } from './ai'
import { after, binding_told } from './claude'
import { ledger_of } from './ledger'
import { start_told } from './start_told'
import type { Tool } from './tools'
import { Conversations, lines_read, Printer, signals_heard, type Entry } from './wire'

const models = 'Fetching models…\ngemini-pro-high\tGemini Pro (High)\n' +
  'gemini-pro-low\tGemini Pro (Low)\ngemini-flash\tGemini Flash\nclaude-opus\tClaude Opus\n'

// Asked one thing, it answers and ends. Whether it was such a question.
function asked_once(world: World, program: Program): boolean {
  const args = program.options.argv.slice(1)
  const { random } = program
  const after_ms = () => random.between(50, 4000)
  const answers = (text: string) => void world.clock.after(after_ms(), program, () => {
    program.output(1, Buffer.from(text))
    program.finish({ code: random.chance(0.95) ? 0 : 1, signal: null, error: null })
  })
  if (args.at(-1) === 'models') {
    answers(models)
    return true
  }
  if (args.at(-2) !== 'usage') return false
  const reset_time = new Date(world.mac.date_ms() + 9e6).toISOString()
  const buckets = [{ remaining_fraction: random.fraction(), reset_time }]
  answers(JSON.stringify({ command: { data: { groups: [{ name: 'Gemini', buckets }] } } }))
  return true
}

const parts = { Bash: 'run_command', Read: 'read_file', WebSearch: 'search_web',
  Edit: 'edit_file', Write: 'write_file', NotebookEdit: 'edit_file', Agent: 'invoke_subagent',
  Grep: 'grep_search', Glob: 'find_by_name', WebFetch: 'read_url_content', Skill: 'schedule',
  TodoWrite: 'manage_task', ToolSearch: 'update_steps', mcp__maps__find: 'call_mcp_tool' } as const
const renamed = ({ name, input }: Tool): Entry =>
  name === 'mcp__maps__find' ? { ServerName: 'maps', ToolName: 'find', Arguments: input }
    : name === 'Skill' ? { DurationSeconds: String(input.args).length * 9 }
    : { CommandLine: input.command, toolSummary: input.description,
      Path: input.file_path ?? input.notebook_path, query: input.query ?? input.pattern,
      Url: input.url }

const conversations = (program: Program) =>
  new Conversations(program, '/Users/ada/.gemini/antigravity')

function tongue_of(program: Program, printer: Printer, conversation_id: string): Tongue {
  const print = (event: string, inner: Entry) =>
    printer.json({ event, conversation_id, [event]: inner })
  let index = 0
  let response = ''
  const steps = new Map<string, number>()
  const wrote = (text: string) => {
    response += text
    print('step_update', { step_type: 'agent_response', step_index: ++index, text_delta: text })
  }
  return {
    begins: () => {
      response = ''
      conversations(program).write(conversation_id, { at: 1 })
    },
    took: () => {},
    says: wrote,
    step_begins: (tool) => {
      steps.set(tool.id, ++index)
      if (tool.name === 'Agent') return
      print('step_update', { step_type: 'tool', step_index: index, status: 'RUNNING',
        tool_name: parts[tool.name], tool_info: { parameters: renamed(tool) } })
    },
    step_ends: ({ id, name }, output) => {
      if (name === 'Agent') return
      print('step_update', { step_type: 'tool', step_index: steps.get(id), status: 'DONE',
        tool_name: parts[name], tool_info: { output } })
    },
    asks: () => {},
    helpers: (now: readonly Helper[]) => {
      if (now.length === 0) return
      const subagents = now.map(({ id, text }) => ({ conversation_id: id, role: text }))
      print('step_update', { step_type: 'subagent', step_index: ++index,
        subagent_info: { subagents } })
    },
    line: (text) => printer.line(text),
    odd: () => pick(program.random, ['I0101 agy.go:12] ready', '{"event":"heartbeat"}', '[]', '{}',
      '{"event":"step_update"}', '{"event":"step_update","step_update":{"step_type":"plan"}}']),
    ends: (end, text) => {
      if (end === 'answered') {
        // Written as it comes, in a few pieces.
        const at = program.random.below(text.length + 1)
        for (const piece of [text.slice(0, at), text.slice(at)]) if (piece !== '') wrote(piece)
      }
      const status = end === 'answered' || end === 'nothing' ? 'SUCCESS'
        : end === 'interrupted' ? 'CANCELLED' : pick(program.random, ['ERROR', 'ERROR', 'INVALID'])
      const failed = status === 'ERROR' || status === 'INVALID'
      const why = end === 'limit' ? 'RESOURCE_EXHAUSTED: quota exceeded' : text
      const error = program.random.chance(0.7) ? { message: why } : why
      print('result', { status, response, ...(failed && { error }) })
    },
  }
}

export function agy_live(world: World, program: Program): void {
  if (asked_once(world, program)) return
  const args = program.options.argv.slice(1)
  const { random } = program
  const named = after(args, '--conversation')
  const conversation_id = named ?? program.random_uuid()
  if (named !== undefined && conversations(program).read(named) === null) {
    program.output(2, Buffer.from('conversation not found\n'))
    return program.finish({ code: 1, signal: null, error: null })
  }
  const printer = new Printer(world, program)
  const tongue = tongue_of(program, printer, conversation_id)
  const ai = new Ai(world, program, tongue, { waits_for_helpers: true })
  ledger_of(world).talks.set(program,
    { id: conversation_id, how: after(args, '--model') ?? 'as it likes' })
  signals_heard(world, ai)
  program.on('SIGINT', () => {
    ai.interrupt()
    world.clock.after(random.below(800), program, () =>
      ai.end({ code: random.chance(0.5) ? 130 : 0, signal: null, error: null }))
  })
  world.clock.after(random.below(500), program, () =>
    printer.json({ event: 'init', conversation_id,
      init: { model: after(args, '--model') ?? 'gemini-pro-high' } }))
  lines_read(program, (line) => {
    const message = JSON.parse(line) as { event: string; message: { content: Entry[] } }
    if (message.event !== 'user') return
    const text = message.message.content.map((part) => String(part.text)).join('\n')
    const binding = binding_told(text)
    if (binding !== null && ai.agent === null) agent_known(world, ai, binding)
    if (binding !== null) start_told(world, program, text)
    if (text.includes('You are the drawer')) ai.draws = true
    ai.hear({ id: '', text: said_of(text) } satisfies Message)
  }, () => ai.closed())
  const known = agy_places.get(world)?.get(conversation_id)
  if (known !== undefined) agent_known(world, ai, known)

  function agent_known(world: World, ai: Ai, binding: string) {
    ai.agent = ledger_of(world).agent(binding, program)
    const places = agy_places.get(world) ?? new Map<string, string>()
    agy_places.set(world, places.set(conversation_id, binding))
  }
}

// It is told of its place in the first message of a conversation only, and remembers.
const agy_places = new WeakMap<World, Map<string, string>>()

// What the person said: after the instructions that come with the first message.
function said_of(text: string): string {
  const at = text.search(/(?:^|\n\n)[^\n]+ (?:says on the board \(request |hands you this to draw)/)
  const naming = text.lastIndexOf('You are joining ')
  return at >= 0 ? text.slice(at).trimStart() : naming >= 0 ? text.slice(naming) : text
}
