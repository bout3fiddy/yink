import { helpers_max, tasks_line, type Helper } from '../shared/agent_helpers'
import { assert } from '../shared/assert'
import { message_length_max } from '../shared/whiteboard'

type Message = Record<string, unknown>

export type Bridged = {
  readonly host: Message[]

  readonly agy: string[]

  readonly interrupt?: boolean
}

export class AgyBridge {
  private instructions: string | null

  private words = ''
  private told = 0
  private line = ''
  private readonly begun = new Set<number>()
  private conversation_id: string | null = null

  private readonly helpers = new Map<string, Helper>()

  private phase: 'idle' | 'running' | 'steering' | 'interrupting' | 'settling' = 'idle'
  private readonly queued: { uuid: string; text: string }[] = []
  private readonly active = new Set<number>()
  private owed = false

  constructor(instructions: string | null, conversation_id: string | null = null) {
    assert(instructions === null || instructions !== '', 'agy is told what the board is')
    assert(conversation_id === null || conversation_id !== '', 'a conversation is named')
    this.instructions = instructions
    this.conversation_id = conversation_id
  }

  host(line: string): Bridged {
    const message = JSON.parse(line) as Message

    if (message.type === 'control_request') {
      if (this.phase !== 'settling') this.phase = 'interrupting'
      return { host: [], agy: [], interrupt: true }
    }

    if (message.type !== 'user') return { host: [], agy: [] }

    const uuid = String(message.uuid ?? '')
    assert(uuid !== '', 'a user message carries a uuid')
    const text = user_text(message)
    const told = this.instructions === null ? text : `${this.instructions}\n\n${text}`
    this.instructions = null

    if (this.phase !== 'idle') {
      this.queued.push({ uuid, text: told })
      return { host: [], agy: [] }
    }

    this.phase = 'running'
    return { host: [replay(uuid)], agy: [user_event(told)] }
  }

  waiting(): boolean {
    return this.phase === 'running' && this.queued.length > 0
  }

  steer(): Bridged {
    if (!this.waiting() || this.helpers.size > 0 || this.conversation_id === null) {
      return { host: [], agy: [] }
    }

    this.phase = 'steering'
    return { host: [], agy: [], interrupt: true }
  }

  conversation(): string | null {
    assert(this.conversation_id === null || this.conversation_id !== '', 'a conversation is named')
    return this.conversation_id
  }

  agy(event: Message): Bridged {
    if (event.event === 'init' && typeof event.conversation_id === 'string') {
      this.conversation_id = event.conversation_id
    }

    const model = (event.init as Message | undefined)?.model
    if (event.event === 'init' && typeof model === 'string') {
      return { host: [{ type: 'system', subtype: 'init', model }], agy: [] }
    }

    if (event.event === 'step_update') {
      const step = (event.step_update ?? {}) as Message
      const host = [...this.stepped(step), ...this.step_ended(step)]
      const between = step.step_type === 'tool' && step.state === 'DONE' && this.active.size === 0
      return between ? { ...this.steer(), host } : { host, agy: [] }
    }

    if (event.event !== 'result') return { host: [], agy: [] }

    const result = (event.result ?? {}) as Message
    if (this.phase === 'steering' && result.status !== 'SUCCESS') return { host: [], agy: [] }

    const steering = this.phase === 'steering'
    const ended = [...this.helpers_ended(), this.ended(result)]
    if (steering || this.phase === 'interrupting' || this.phase === 'settling') {
      this.phase = 'settling'
      return { host: ended, agy: [] }
    }

    this.phase = 'idle'
    const next = this.next()
    return { host: [...ended, ...next.host], agy: next.agy }
  }

  resumed(): Bridged {
    if (this.phase === 'steering') return this.steered()

    assert(this.phase === 'interrupting' || this.phase === 'settling', 'resumed follows Stop')
    const host: Message[] = this.helpers_ended()
    if (this.phase === 'interrupting') {
      host.push({ type: 'result', subtype: 'error', is_error: true, result: 'interrupted' })
    }
    this.reset_turn()
    this.phase = 'idle'
    const next = this.next()
    return { host: [...host, ...next.host], agy: next.agy }
  }

  private steered(): Bridged {
    assert(this.queued.length > 0, 'work is paused for a message')
    const cut = [...this.helpers_ended(), ...[...this.active].map(tool_ended)]
    this.reset_turn()
    this.owed = true
    this.phase = 'running'
    const taken = this.queued.splice(0, 1)
    const text = [...taken.map((one) => one.text), restarted_note].join('\n\n')
    return { host: [...cut, ...taken.map(({ uuid }) => replay(uuid))], agy: [user_event(text)] }
  }

  private step_ended(step: Message): Message[] {
    const index = Number(step.step_index)
    if (step.step_type !== 'tool' || step.state !== 'DONE') return []

    return this.active.delete(index) ? [tool_ended(index)] : []
  }

  private helpers_ended(): Message[] {
    if (this.helpers.size === 0) return []

    this.helpers.clear()
    return [tasks_line([])]
  }

  private helper_started(step: Message, index: number): Message[] {
    const info = (step.subagent_info ?? {}) as Message
    const listed = Array.isArray(info.subagents) ? (info.subagents as Message[]) : []
    const before = this.helpers.size

    for (const one of listed) {
      const id = typeof one?.conversation_id === 'string' ? one.conversation_id : ''
      if (id === '' || this.helpers.has(id) || this.helpers.size >= helpers_max) continue

      const text = typeof one.role === 'string' ? one.role : ''
      this.helpers.set(id, { id, text, since_ms: Date.now() })
    }

    assert(this.helpers.size <= helpers_max, 'the helpers are bounded')

    if (this.begun.has(index) || this.helpers.size === before) return []

    this.begun.add(index)
    const roles = listed.map((one) => (typeof one?.role === 'string' ? one.role : '')).join(', ')
    const tool = { type: 'tool_use', name: 'Agent', input: { description: roles } }
    const asked = { type: 'assistant', message: { content: [tool] } }
    return [asked, tasks_line([...this.helpers.values()])]
  }

  private reset_turn(): void {
    this.words = ''
    this.told = 0
    this.line = ''
    this.owed = false
    this.begun.clear()
    this.active.clear()
  }

  private ended(done: Message): Message {
    const status = String(done.status ?? 'SUCCESS')
    const error = (done.error as { message?: unknown } | string | undefined) ?? ''
    const why = typeof error === 'string' ? error : String(error.message ?? '')
    const response = typeof done.response === 'string' ? done.response : ''
    const whole = response !== '' ? response : this.words
    const after = this.told === 0 ? whole : this.words.slice(this.told).trim() || this.line
    const words = after !== '' ? after : why
    this.reset_turn()
    const failed = status === 'ERROR' || status === 'INVALID'
    const subtype = status === 'SUCCESS' ? 'success' : status.toLowerCase()
    return { type: 'result', subtype, is_error: failed, result: words }
  }

  private next(): Bridged {
    assert(this.phase === 'idle', 'the next turn starts only when idle')
    const waiting = this.queued.shift()
    if (waiting === undefined) return { host: [], agy: [] }

    this.phase = 'running'
    return { host: [replay(waiting.uuid)], agy: [user_event(waiting.text)] }
  }

  private spoken(): { line: string; said: string } {
    const text = this.words.slice(this.told).trim()
    this.told = this.words.length
    assert(this.told <= this.words.length, 'only what was written is told')
    const short = !this.owed && !text.includes('\n') && [...text].length <= message_length_max
    if (text !== '') this.owed = false
    this.line = short ? text : ''
    return short ? { line: text, said: '' } : { line: '', said: text }
  }

  private stepped(step: Message): Message[] {
    if (step.step_type === 'agent_response' && typeof step.text_delta === 'string') {
      this.words += step.text_delta
      return []
    }

    const index = Number(step.step_index)

    if (step.step_type === 'subagent') return this.helper_started(step, index)

    if (step.step_type !== 'tool' || typeof step.tool_name !== 'string') return []

    if (this.begun.has(index)) return []

    this.begun.add(index)
    this.active.add(index)
    const { line, said } = this.spoken()
    const info = (step.tool_info ?? {}) as Message
    const sent = info.parameters
    const input = typeof sent === 'object' && sent !== null ? (sent as Message) : {}
    const tool = { type: 'tool_use', id: tool_id(index), ...claude_tool(step.tool_name, input) }
    const content =
      line === ''
        ? [tool]
        : [
            { type: 'text', text: line },
            { ...tool, line },
          ]
    const message = { type: 'assistant', message: { content } }
    return said === '' ? [message] : [{ type: 'said', text: said }, message]
  }
}

export const restarted_note = [
  'Your work was paused for this. The step you were in and commands running in the background were',
  'ended: check them, and start again any you still need.',
].join(' ')

const tool_id = (index: number) => `agy-${index}`

const tool_ended = (index: number): Message => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: tool_id(index), content: '' }] },
})

const user_event = (text: string) =>
  JSON.stringify({ event: 'user', message: { content: [{ type: 'text', text }] } })

const given = (input: Message): Message =>
  Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined))

function claude_tool(name: string, input: Message): { name: string; input: Message } {
  switch (name) {
    case 'run_command':
      return {
        name: 'Bash',
        input: given({
          command: input.CommandLine,
          description: input.toolSummary,
        }),
      }
    case 'read_file':
      return { name: 'Read', input: given({ file_path: input.Path }) }
    case 'write_file':
      return { name: 'Write', input: given({ file_path: input.Path }) }
    case 'edit_file':
      return { name: 'Edit', input: given({ file_path: input.Path }) }
    case 'search_web':
      return { name: 'WebSearch', input: { query: input.query } }
    case 'invoke_subagent':
      return { name: 'Agent', input: { description: input.Role } }
    case 'call_mcp_tool':
      return {
        name: `mcp__${String(input.ServerName)}__${String(input.ToolName)}`,
        input: {},
      }
    case 'schedule': {
      const secs = typeof input.DurationSeconds === 'number' ? input.DurationSeconds : null
      const description =
        secs !== null && secs >= 60
          ? `Waiting ${Math.round(secs / 60)} min`
          : secs !== null && secs > 0
            ? `Waiting ${Math.round(secs)}s`
            : 'Waiting'
      return { name: 'Bash', input: { description } }
    }
    case 'manage_task':
    case 'manage_subagents':
    case 'update_steps':
      return { name: 'TodoWrite', input: {} }
    default:
      return { name, input }
  }
}

const replay = (uuid: string): Message => ({ type: 'user', isReplay: true, uuid })

function user_text(message: Message): string {
  const content = (message.message as { content?: unknown } | undefined)?.content
  const blocks = Array.isArray(content) ? (content as Message[]) : []
  return blocks
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n\n')
}

export function agy_quota(said: unknown, model: string | undefined): Message | null {
  const groups = ((said as Message | null)?.command as Message | undefined)?.data as
    | Message
    | undefined
  const listed = Array.isArray(groups?.groups) ? (groups.groups as Message[]) : []
  const gemini = model === undefined || model.startsWith('gemini')
  const group = listed.find((one) => {
    const name = typeof one?.name === 'string' ? one.name : ''
    return gemini ? /gemini/iu.test(name) : /claude|gpt/iu.test(name)
  })
  const buckets = Array.isArray(group?.buckets) ? (group.buckets as Message[]).slice(0, 8) : []
  const windows: Record<string, { utilization: number; resetsAt: number }> = {}

  for (const [index, bucket] of buckets.entries()) {
    const left = bucket?.remaining_fraction
    const at_ms = typeof bucket?.reset_time === 'string' ? Date.parse(bucket.reset_time) : NaN
    if (typeof left !== 'number' || !(left >= 0 && left <= 1) || !Number.isFinite(at_ms)) continue
    windows[String(index)] = { utilization: 1 - left, resetsAt: at_ms / 1000 }
  }

  assert(Object.keys(windows).length <= 8, 'a plan has a few windows')
  if (Object.keys(windows).length === 0) return null
  return { type: 'rate_limit_event', rate_limit_info: { unifiedWindows: windows } }
}
