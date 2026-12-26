// Codex as Yink runs it: `codex app-server`, which speaks JSON-RPC in lines, and `codex exec`,
// which answers one text.

import type { Prng } from '../prng'
import { pick } from '../outside/chance'
import type { Program } from '../outside/program'
import type { World } from '../world/world'
import { Ai, type End, type Helper, type Message, type Tongue } from './ai'
import { files_change, type Tool, type ToolName } from './tools'
import { binding_told } from './claude'
import { ledger_of } from './ledger'
import { note_writes } from './notes'
import { start_told } from './start_told'
import {
  Conversations, lines_read, Printer, signals_heard, type Entry,
} from './wire'

const levels = (...all: string[]) => all.map((reasoningEffort) => ({ reasoningEffort }))
const models = [
  { model: 'gpt-large', displayName: 'GPT Large', description: 'For hard work', isDefault: true,
    supportedReasoningEfforts: levels('low', 'medium', 'high') },
  { model: 'gpt-small', displayName: 'GPT Small', description: 'Quick',
    supportedReasoningEfforts: levels('minimal', 'low') },
  { model: 'gpt-old', displayName: 'GPT Old', description: '', hidden: true },
]
type Turn = { id: string; status: string; items: Entry[]; error?: Entry | null }

type Thread = { id: string; ephemeral: boolean; turns: Turn[] }

const file_of = (input: Entry) => input.file_path ?? input.notebook_path

const item_of = ({ id, name, input }: Tool): Entry =>
  name === 'Bash'
    ? { type: 'commandExecution', id, command: `/bin/zsh -lc '${
      String(input.command).replaceAll("'", `'\\''`)}'`, commandActions: [{ type: 'unknown' }] }
    : name === 'Read' ? { type: 'commandExecution', id, command: `cat ${input.file_path}`,
      commandActions: [{ type: 'read', path: input.file_path }] }
    : name === 'Agent' ? { type: 'collabAgentToolCall', id, prompt: input.description }
    : name === 'WebSearch' ? { type: 'webSearch', id, query: input.query }
    : files_change.has(name) ? { type: 'fileChange', id,
      changes: [{ path: file_of(input), kind: { type: 'update' } }] }
    : name === 'Grep' || name === 'Glob' ? { type: 'commandExecution', id,
      command: `rg ${input.pattern}`, commandActions: [{ type: 'search',
        command: `rg ${input.pattern}`, query: name === 'Grep' ? input.pattern : null }] }
    : name === 'WebFetch' ? { type: 'webSearch', id, query: input.url }
    : name === 'Skill' ? { type: 'dynamicToolCall', id, tool: input.skill, arguments: input }
    : name === 'TodoWrite' ? { type: 'plan', id, text: 'what is to be done' }
    : name === 'ToolSearch' ? { type: 'imageView', id, path: '/Users/ada/notes/a picture.png' }
    : { type: 'mcpToolCall', id, server: 'maps', tool: 'find' }

export function codex_live(world: World, program: Program): void {
  if (program.options.argv.at(-1) !== 'app-server') return void note_writes(world, program)
  const codex = new Codex(world, program)
  lines_read(program, (line) => codex.told(line), () => codex.ai.closed())
}

class Codex {
  readonly ai: Ai
  private readonly random: Prng
  private readonly printer: Printer
  private readonly kept: Conversations
  private readonly asked = new Map<number, Tool>()
  private asks_count = 0
  private turns_count = 0
  private thread: Thread | null = null
  private turn: Turn | null = null
  private helping: readonly Helper[] = []

  constructor(private readonly world: World, private readonly program: Program) {
    this.random = program.random
    this.printer = new Printer(world, program)
    this.kept = new Conversations(program, '/Users/ada/.codex/sessions')
    const tongue = { ...this.tells_turns(), ...this.tells_steps(), ...this.tells_ends() }
    this.ai = new Ai(world, program, tongue, {
      leaves_children: true, asks_about: new Set<ToolName>(['Bash', ...files_change]),
    })
    signals_heard(world, this.ai)
  }

  private print(message: Entry): void {
    this.printer.json(message)
  }

  private notice(method: string, params: Entry): void {
    this.print({ method, params: { threadId: this.thread!.id, turnId: this.turn?.id, ...params } })
  }

  private save(): void {
    const { thread, kept } = this
    if (thread !== null && !thread.ephemeral) kept.write(thread.id, { turns: thread.turns })
  }

  private tells_turns(): Pick<Tongue, 'begins' | 'took' | 'says'> {
    return {
      begins: () => {
        const id = `turn-${this.program.pid}-${++this.turns_count}`
        this.turn = { id, status: 'inProgress', items: [] }
        this.thread!.turns.push(this.turn)
        this.notice('turn/started', { turn: { id, status: 'inProgress', items: [] } })
      },
      took: ({ id, text }: Message) => {
        const item = { type: 'userMessage', id: `item-${id}`, clientId: id,
          content: [{ type: 'text', text }] }
        this.turn!.items.push(item)
        this.save()
        this.notice('item/started', { item })
        this.notice('item/completed', { item })
      },
      says: (text) => {
        const item = { type: 'agentMessage', id: this.random.below(1e9).toString(36), text,
          phase: 'commentary' }
        this.turn!.items.push(item)
        this.notice('item/started', { item })
        this.notice('item/completed', { item })
      },
    }
  }

  private tells_steps(): Pick<Tongue, 'step_begins' | 'step_ends' | 'asks' | 'helpers' | 'line' |
    'odd'> {
    return {
      step_begins: (tool) => this.notice('item/started', { item: item_of(tool) }),
      step_ends: (tool, output, failed) => this.notice('item/completed', { item: {
        ...item_of(tool), aggregatedOutput: output, exitCode: failed ? 1 : 0,
      } }),
      asks: (tool) => {
        const id = this.asks_count++
        this.asked.set(id, tool)
        const { type, command } = item_of(tool)
        const [threadId, turnId] = [this.thread!.id, this.turn!.id]
        const params = { threadId, turnId, itemId: tool.id,
          ...(command !== undefined && { command }) }
        this.print({ id, method: `item/${type}/requestApproval`, params })
      },
      helpers: (now) => {
        const began = now.filter((one) => !this.helping.includes(one))
        const ended = this.helping.filter((one) => !now.includes(one))
        this.helping = now
        const tell = (kind: string) => ({ id, text }: Helper) =>
          this.notice('item/completed', { item: {
            type: 'subAgentActivity', id: `${id}-${kind}`, kind, agentThreadId: id,
            agentPath: `/root/${text}`,
          } })
        began.forEach(tell('started'))
        ended.forEach(tell('completed'))
      },
      line: (text) => this.printer.line(text),
      odd: () => pick(this.random, [
        '2026-12-26T09:00:00 WARN codex: slow', '{"method":"item/agentMessage/delta","params":{}}',
        '{"method":"account/updated"}', '{"id":999,"result":{}}', '[]', '{"method":7}',
        '{"id":"x1","method":"item/tool/requestUserInput","params":{}}',
      ]),
    }
  }

  private tells_ends(): Pick<Tongue, 'ends'> {
    return {
      ends: (end, text) => {
        const ended = this.turn!
        const said = end === 'answered' || (end === 'nothing' && text !== '')
        if (said) {
          const item = {
            type: 'agentMessage', id: `answer-${ended.id}`, text, phase: 'final_answer',
          }
          ended.items.push(item)
          this.notice('item/started', { item: { ...item, text: '' } })
          this.notice('item/completed', { item })
        }
        ended.status = end === 'interrupted' ? 'interrupted'
          : said || end === 'nothing' ? 'completed' : 'failed'
        ended.error = error_of(end, text, this.random)
        this.save()
        const last = { inputTokens: 1000, outputTokens: this.random.below(90_000) }
        const tokenUsage = { last, modelContextWindow: 200_000 }
        this.notice('thread/tokenUsage/updated', { tokenUsage })
        const primary = { usedPercent: this.random.below(101), resetsAt: 1_800_000_000 }
        this.print({ method: 'account/rateLimits/updated',
          params: { rateLimits: { primary, secondary: null } } })
        this.notice('turn/completed', { turn: { ...ended, items: [] } })
        this.turn = null
      },
    }
  }

  private opened(id: number, params: Entry, turns: Turn[], thread_id: string): void {
    this.thread = { id: thread_id, ephemeral: params.ephemeral === true, turns }
    ledger_of(this.world).talks.set(this.program,
      { id: thread_id, how: String(params.model ?? 'as it likes') })
    const told = String(params.developerInstructions ?? '')
    const binding = binding_told(told)
    if (binding !== null) this.ai.agent = ledger_of(this.world).agent(binding, this.program)
    if (binding !== null) start_told(this.world, this.program, told)
    this.ai.draws = this.thread.ephemeral
    this.ai.asks_first = params.approvalPolicy === 'untrusted'
    this.save()
    this.print({ id, result: { thread: { id: thread_id }, model: params.model ?? 'gpt-large' } })
    this.print({ method: 'thread/started', params: { thread: { id: thread_id } } })
  }

  private called(id: number, method: string, params: Entry): void {
    const fails = (message: string) => this.print({ id, error: { code: -32600, message } })
    if (method === 'initialize') return this.print({ id, result: { userAgent: 'codex' } })
    if (method === 'model/list') {
      return this.print({ id, result: { data: models, nextCursor: null } })
    }
    if (method === 'config/read') return this.print({ id, result: { config: {} } })
    if (method === 'thread/start') return this.opened(id, params, [], this.program.random_uuid())
    if (method === 'thread/resume' || method === 'thread/read') {
      const thread_id = String(params.threadId)
      const read = this.kept.read(thread_id) as { turns: Turn[] } | null
      if (read === null) return fails(`no rollout found for thread id ${thread_id}`)
      if (method === 'thread/resume') return this.opened(id, params, read.turns, thread_id)
      return this.print({ id, result: { thread: { id: thread_id, turns: read.turns } } })
    }
    if (method === 'turn/interrupt') {
      this.print({ id, result: {} })
      this.asked.clear()
      return this.ai.interrupt()
    }
    if (method !== 'turn/start') return fails('unknown method')
    this.print({ id, result: { turn: { id: this.turn?.id ?? 'pending', status: 'inProgress' } } })
    const [input] = params.input as { text: string }[]
    return this.ai.hear({ id: String(params.clientUserMessageId), text: input!.text })
  }

  told(line: string): void {
    const { id, method, params, result } = JSON.parse(line) as Entry
    if (typeof method === 'string') {
      if (id === undefined) return
      const answer = () => this.called(id as number, method, (params ?? {}) as Entry)
      // It answers in the order it was asked.
      return void this.world.clock.after(answer_ms, this.program, answer)
    }
    const tool = this.asked.get(id as number)
    if (tool === undefined) return
    this.asked.delete(id as number)
    const { input } = tool
    this.ai.told((result as Entry | undefined)?.decision !== 'accept' ? null
      : files_change.has(tool.name) ? { file_path: file_of(input) } : input)
  }
}

const answer_ms = 20

const breaks = [['stream disconnected: ', 'responseStreamDisconnected'],
  ['the context window is full: ', 'contextWindowExceeded'], ['unauthorized: ', 'unauthorized'],
  ['the server is overloaded: ', 'serverOverloaded'], ['', 'other'], ['', null]] as const

function error_of(end: End, text: string, random: Prng) {
  if (end === 'limit') {
    return { message: 'You have hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' }
  }
  if (end !== 'failed' && end !== 'broken') return null
  const [before, codexErrorInfo] = pick(random, breaks)
  return { message: `${before}${text}`, codexErrorInfo }
}
