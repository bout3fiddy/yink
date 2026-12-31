import { helpers_max, tasks_line, type Helper } from '../shared/agent_helpers'
import { assert } from '../shared/assert'
import { carried_message, events_count_max } from '../shared/whiteboard'

export type CodexThread = {
  readonly cwd: string
  readonly approval: 'never' | 'on-request' | 'untrusted'
  readonly sandbox: 'danger-full-access' | 'workspace-write' | 'read-only'
  readonly reviewer?: 'auto_review'
  readonly instructions: string
  readonly model?: string
  readonly effort?: string

  readonly ephemeral?: boolean

  readonly resume?: string
}

export type Bridged = {
  readonly host: Record<string, unknown>[]

  readonly codex: string[]

  readonly failed?: string
}

type Message = Record<string, unknown>
type Call = 'initialize' | 'thread' | 'interrupt' | { uuid: string }

const object_of = (value: unknown): Message | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Message) : null

export function codex_answers(resume: string, value: unknown): ReadonlyMap<string, string> {
  const thread = value as { id?: unknown; turns?: unknown } | null
  const answers = new Map<string, string>()
  if (thread?.id !== resume || !Array.isArray(thread.turns)) return answers

  for (const turn of thread.turns.slice(-events_count_max)) {
    if (!Array.isArray(turn?.items)) continue
    const ids: string[] = []
    let words: string | null = null
    for (const item of turn.items) {
      if (item?.type === 'userMessage') {
        words = null
        const block = item.content?.[0]
        if (block?.type !== 'text' || typeof block.text !== 'string') continue
        const header = /^[^\n]+ says on the board \(request ([a-f0-9-]{36})\):\n\n/u
        const id = header.exec(block.text)?.[1]
        if (id === undefined) continue
        answers.delete(id)
        ids.push(id)
      } else if (item?.type === 'agentMessage' && item.phase === 'final_answer') {
        words = typeof item.text === 'string' ? item.text : null
      }
    }

    if (turn.status !== 'completed' || turn.error || !words?.trim()) continue
    for (const id of ids) answers.set(id, id === ids.at(-1) ? words : carried_message)
  }
  return answers
}

const client = { name: 'yink', title: 'Yink', version: '1' }
const unanswerable = { code: -32601, message: 'The board cannot answer this.' }

export class CodexBridge {
  private next_id = 1
  private readonly calls = new Map<number, Call>()
  private state:
    | { phase: 'starting'; held: { uuid: string; text: string }[] }
    | { phase: 'idle'; thread: string }
    | { phase: 'running' | 'interrupting'; thread: string; turn: string }
    = { phase: 'starting', held: [] }

  private leveled = false
  private words = ''
  private readonly asks = new Map<string, number | string>()
  private readonly files = new Map<string, string>()

  private readonly helpers = new Map<string, Helper>()

  constructor(private thread: CodexThread) {}

  level(model: string, effort: string): void {
    assert(model !== '' && effort !== '', 'a level names its model and effort')
    this.thread = { ...this.thread, model, effort }
    this.leveled = true
  }

  session_id(): string | null {
    if (this.state.phase === 'starting') return null

    assert(this.state.thread !== '', 'a thread is named')
    return this.state.thread
  }

  open(): string[] {
    assert(this.next_id === 1, 'the handshake comes first')
    const { cwd, approval, sandbox, reviewer, instructions, model, ephemeral, resume } = this.thread
    const base = {
      cwd,
      approvalPolicy: approval,
      ...(reviewer !== undefined && { approvalsReviewer: reviewer }),
      sandbox,
      developerInstructions: instructions,
      ...(model !== undefined && { model }),
    }
    const init = this.call('initialize', 'initialize', { clientInfo: client, capabilities: null })
    const start =
      resume !== undefined
        ? this.call('thread', 'thread/resume', { threadId: resume, ...base })
        : this.call('thread', 'thread/start', { ...base, ...(ephemeral === true && { ephemeral }) })
    return [init, JSON.stringify({ method: 'initialized' }), start]
  }

  host(line: string): string[] {
    const message = JSON.parse(line) as Message

    if (message.type === 'user') return this.said(String(message.uuid), user_text(message))

    if (message.type === 'control_request') return this.interrupt()

    if (message.type === 'control_response') return this.allowed(message)

    return []
  }

  codex(message: Message): Bridged {
    const { id, method } = message
    const params = object_of(message.params) ?? {}

    if (typeof method !== 'string') return this.returned(message)

    if (id !== undefined) return this.asked(id as number | string, method, params)

    const other = typeof params.threadId === 'string' && params.threadId !== this.session_id()
    return { host: other ? [] : this.noticed(method, params), codex: [] }
  }

  private call(call: Call, method: string, params: object): string {
    const id = this.next_id++
    this.calls.set(id, call)
    return JSON.stringify({ id, method, params })
  }

  private said(uuid: string, text: string): string[] {
    if (this.state.phase === 'starting') {
      this.state.held.push({ uuid, text })
      return []
    }

    const { effort, model } = this.thread
    const turn = {
      threadId: this.state.thread,
      clientUserMessageId: uuid,
      input: [{ type: 'text', text, text_elements: [] }],
      ...(effort !== undefined && { effort }),
      ...(this.leveled && model !== undefined && { model }),
    }
    return [this.call({ uuid }, 'turn/start', turn)]
  }

  private interrupt(): string[] {
    if (!('turn' in this.state)) return []

    this.state.phase = 'interrupting'
    const params = { threadId: this.state.thread, turnId: this.state.turn }
    return [this.call('interrupt', 'turn/interrupt', params)]
  }

  private allowed(message: Message): string[] {
    const response = object_of(message.response) ?? {}
    const id = this.asks.get(String(response.request_id))

    if (id === undefined) return []

    this.asks.delete(String(response.request_id))
    const behavior = object_of(response.response)?.behavior

    const decision = behavior === 'allow' ? 'accept' : 'decline'
    return [JSON.stringify({ id, result: { decision } })]
  }

  private returned(message: Message): Bridged {
    const call = this.calls.get(Number(message.id))
    this.calls.delete(Number(message.id))
    const error = object_of(message.error)?.message
    const why = typeof error === 'string' ? error : 'Codex refused.'

    if (call === 'thread') {
      const started = object_of(message.result)
      const thread = object_of(started?.thread)
      const model = typeof started?.model === 'string' ? started.model : undefined
      const said = model === undefined ? [] : [{ type: 'system', subtype: 'init', model }]
      return typeof thread?.id === 'string' && thread.id !== ''
        ? { host: said, codex: this.thread_ready(thread.id) }
        : { host: [], codex: [], failed: `Codex could not start: ${why}` }
    }

    if (typeof call === 'object' && message.error !== undefined) {
      const failed = 'turn' in this.state
        ? [{ type: 'refused', uuid: call.uuid, result: why, is_error: true }]
        : [replay(call.uuid), result('error', why, true)]
      return { host: failed, codex: [] }
    }

    return { host: [], codex: [] }
  }

  private helper_seen(item: Message): Message[] {
    const thread = item.agentThreadId
    if (typeof thread !== 'string' || thread === '') return []

    const before = this.helpers.size
    const known = this.helpers.has(thread)

    if (item.kind === 'started' && !known && this.helpers.size < helpers_max) {
      const path = typeof item.agentPath === 'string' ? item.agentPath : ''
      const at = item.startedAtMs
      const since_ms = Number.isSafeInteger(at) && (at as number) >= 0 ? (at as number) : Date.now()
      const text = path.split('/').at(-1)!.replace(/[_-]+/gu, ' ').trim()
      this.helpers.set(thread, { id: thread, text, since_ms })
    }

    if (item.kind === 'completed' || item.kind === 'interrupted') this.helpers.delete(thread)

    assert(this.helpers.size <= helpers_max, 'the helpers are bounded')
    const changed = this.helpers.size !== before
    return changed ? [tasks_line([...this.helpers.values()])] : []
  }

  private thread_ready(id: string): string[] {
    assert(this.state.phase === 'starting', 'one thread for each Codex')
    const { held } = this.state
    this.state = { phase: 'idle', thread: id }
    return held.flatMap(({ uuid, text }) => this.said(uuid, text))
  }

  private noticed(method: string, params: Message): Message[] {
    if (method === 'turn/started') {
      if (this.state.phase === 'starting') return []
      const turn = object_of(params.turn)
      const id =
        turn !== null && (typeof turn.id === 'string' || typeof turn.id === 'number')
          ? String(turn.id)
          : ''
      if (id === '') return []
      this.state = { phase: 'running', thread: this.state.thread, turn: id }
      this.words = ''
      return []
    }

    if (method === 'turn/completed') {
      const turn = object_of(params.turn)
      return turn === null ? [] : [this.turn_ended(turn)]
    }

    if (method === 'thread/tokenUsage/updated') return context_used(params.tokenUsage)

    if (method === 'account/rateLimits/updated') return plan_used(params.rateLimits)

    const item = object_of(params.item) ?? {}

    if (item.type === 'subAgentActivity') return this.helper_seen(item)

    if (
      method === 'item/completed' &&
      item.type === 'agentMessage' &&
      item.phase !== 'commentary'
    ) {
      this.words = typeof item.text === 'string' ? item.text : this.words
      return []
    }

    if (method === 'item/completed' && item.type === 'agentMessage') {
      const text = typeof item.text === 'string' ? item.text.trim() : ''
      return text === '' ? [] : [{ type: 'said', text }]
    }

    if (method === 'item/completed') return step_ended(item)

    if (method !== 'item/started') return []

    if (item.type === 'userMessage') {
      return typeof item.clientId === 'string' ? [replay(item.clientId)] : []
    }

    const step = step_of(item)

    if (step === null) return []

    if (item.type === 'fileChange') this.files.set(String(item.id), String(step.input.file_path))

    const content = [{ type: 'tool_use', id: String(item.id), name: step.name, input: step.input }]
    return [{ type: 'assistant', message: { content } }]
  }

  private turn_ended(turn: Message): Message {
    const status = turn.status
    const error = object_of(turn.error)?.message
    const words = this.words !== '' ? this.words : typeof error === 'string' ? error : ''
    if (this.state.phase !== 'starting') this.state = { phase: 'idle', thread: this.state.thread }
    this.words = ''
    this.files.clear()
    return result(status === 'completed' ? 'success' : String(status), words, status === 'failed')
  }

  private asked(id: number | string, method: string, params: Message): Bridged {
    const key = `codex-${id}`
    const tool =
      method === 'item/commandExecution/requestApproval'
        ? { name: 'Bash', input: { command: shell_unwrapped(String(params.command ?? '')) } }
        : method === 'item/fileChange/requestApproval'
          ? { name: 'Edit', input: { file_path: this.files.get(String(params.itemId)) ?? '' } }
          : null

    if (tool === null) return { host: [], codex: [JSON.stringify({ id, error: unanswerable })] }

    this.asks.set(key, id)
    const request = { subtype: 'can_use_tool', tool_name: tool.name, input: tool.input }
    return { host: [{ type: 'control_request', request_id: key, request }], codex: [] }
  }
}

function step_ended(item: Message): Message[] {
  if (step_of(item) === null) return []

  const command = item.type === 'commandExecution'
  const output = command && typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : ''
  const failed = command && typeof item.exitCode === 'number' && item.exitCode !== 0
  const came = { type: 'tool_result', tool_use_id: String(item.id), content: output }
  return [{ type: 'user', message: { content: [{ ...came, is_error: failed }] } }]
}

export function commands_begun(
  listed: string,
  codex: number,
  since_ms: number,
  now_ms: number,
): number[] {
  assert(since_ms <= now_ms, 'a turn started in the past')
  const begun: number[] = []

  for (const row of listed.split('\n')) {
    const [pid, ppid, etime] = row.trim().split(/\s+/u)

    if (Number(ppid) !== codex || etime === undefined) continue

    if (now_ms - age_ms(etime) >= since_ms) begun.push(Number(pid))
  }

  assert(!begun.includes(codex), 'Codex is not its own child')
  return begun
}

export function age_ms(etime: string): number {
  const [days, clock] = etime.includes('-') ? etime.split('-') : ['0', etime]
  const [seconds = 0, minutes = 0, hours = 0] = clock!.split(':').map(Number).reverse()
  return (((Number(days) * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000
}

export function interrupting(line: string): boolean {
  return (JSON.parse(line) as Message).method === 'turn/interrupt'
}

const replay = (uuid: string): Message => ({ type: 'user', isReplay: true, uuid })

const result = (subtype: string, words: string, is_error: boolean): Message => ({
  type: 'result',
  subtype,
  is_error,
  result: words,
})

function user_text(message: Message): string {
  const content = (message.message as { content?: unknown } | undefined)?.content
  const blocks = Array.isArray(content) ? (content as Message[]) : []
  return blocks
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n\n')
}

export function step_of(item: Message): { name: string; input: Message } | null {
  const text = (value: unknown) => (typeof value === 'string' ? value : '')

  switch (item.type) {
    case 'commandExecution': {
      const actions = Array.isArray(item.commandActions) ? (item.commandActions as Message[]) : []
      const only = actions.length === 1 ? actions[0]! : null

      if (only?.type === 'read') return { name: 'Read', input: { file_path: text(only.path) } }

      if (only?.type === 'search') {
        return { name: 'Grep', input: { pattern: text(only.query) || text(only.command) } }
      }

      return { name: 'Bash', input: { command: shell_unwrapped(text(item.command)) } }
    }
    case 'fileChange': {
      const changes = Array.isArray(item.changes) ? (item.changes as Message[]) : []
      return { name: 'Edit', input: { file_path: text(changes[0]?.path) } }
    }
    case 'webSearch':
      return { name: 'WebSearch', input: { query: text(item.query) } }
    case 'imageView':
      return { name: 'Read', input: { file_path: text(item.path) } }
    case 'mcpToolCall':
      return { name: `mcp__${text(item.server)}__${text(item.tool)}`, input: {} }
    case 'dynamicToolCall':
      return { name: text(item.tool) || 'a tool', input: {} }
    case 'collabAgentToolCall':
      return { name: 'Agent', input: { description: text(item.prompt) } }
    default:
      return null
  }
}

export function shell_unwrapped(command: string): string {
  const wrapped = /^(?:\S*\/)?(?:ba|z)?sh -l?c '([\s\S]*)'$/u.exec(command)
  return wrapped === null ? command : wrapped[1]!.replaceAll(`'\\''`, `'`)
}

function context_used(usage: unknown): Message[] {
  if (typeof usage !== 'object' || usage === null) return []

  const { last, modelContextWindow: window } = usage as Message
  if (typeof last !== 'object' || last === null || typeof window !== 'number') return []

  const { inputTokens: input, outputTokens: output } = last as Message
  const tokens = (typeof input === 'number' ? input : 0) + (typeof output === 'number' ? output : 0)
  return [{ type: 'context_used', tokens, window }]
}

function plan_used(limits: unknown): Message[] {
  if (typeof limits !== 'object' || limits === null) return []

  const windows: Message = {}
  for (const name of ['primary', 'secondary']) {
    const window = (limits as Message)[name] as Message | null | undefined
    if (typeof window?.usedPercent !== 'number' || typeof window.resetsAt !== 'number') continue
    windows[name] = { utilization: window.usedPercent / 100, resetsAt: window.resetsAt }
  }

  if (Object.keys(windows).length === 0) return []

  return [{ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: windows } }]
}
