// Antigravity CLI (`agy`), on the person's own Google sign-in, spoken to as the host speaks to
// Claude Code. agy already prints and reads lines of JSON (--input-format and --output-format
// stream-json), so the bridge only renames: each line the host writes for Claude becomes agy's
// `user` event, and each event agy prints becomes the line Claude Code would have printed. It
// has no process of its own, so the same HostCore drives Claude, Codex or agy.
//
// Unlike Claude Code and Codex, agy runs one turn per user event rather than folding a mid-turn
// message into the turn in hand. The bridge therefore holds any message that arrives mid-turn (or
// during a Stop restart) and hands it to agy — and replays it to HostCore — only when its own
// turn starts, so an earlier turn's result never closes a later request early.
//
// agy's headless mode has no way to ask the person before acting (a control request makes it
// exit 2), so how it asks is decided when it starts: see agy_argv.

import { helpers_max, tasks_line, type Helper } from '../shared/agent_helpers'
import { assert } from '../shared/assert'
import { message_length_max } from '../shared/whiteboard'

type Message = Record<string, unknown>

export type Bridged = {
  // What the host reads, as Claude Code would have printed it.
  readonly host: Message[]

  // What goes to agy.
  readonly agy: string[]

  // Whether the turn in hand is to be stopped.
  readonly interrupt?: boolean
}

export class AgyBridge {
  // What agy is told of the board, said once before the first message: it has no flag for it.
  private instructions: string | null

  // All agy wrote this turn, how much of it was told before a step, and the last short line
  // of that, which stands as the answer when nothing follows the last step.
  private words = ''
  private told = 0
  private line = ''
  private readonly begun = new Set<number>()
  private conversation_id: string | null = null

  // agy's helpers, by their conversations. agy says when one starts but not when it ends: it
  // keeps the turn open until the helper has answered, so a turn's end is the end of its helpers.
  private readonly helpers = new Map<string, Helper>()

  // One turn runs in agy at a time; later messages wait here until that turn (or Stop) ends.
  private phase: 'idle' | 'running' | 'interrupting' | 'settling' = 'idle'
  private readonly queued: { uuid: string; line: string }[] = []

  constructor(instructions: string | null, conversation_id: string | null = null) {
    assert(instructions === null || instructions !== '', 'agy is told what the board is')
    assert(conversation_id === null || conversation_id !== '', 'a conversation is named')
    this.instructions = instructions
    this.conversation_id = conversation_id
  }

  // A line the host wrote for Claude, as agy takes it.
  host(line: string): Bridged {
    const message = JSON.parse(line) as Message

    if (message.type === 'control_request') {
      // A repeated Stop must remember a result already received from the old process.
      if (this.phase !== 'settling') this.phase = 'interrupting'
      return { host: [], agy: [], interrupt: true }
    }

    if (message.type !== 'user') return { host: [], agy: [] }

    const uuid = String(message.uuid ?? '')
    assert(uuid !== '', 'a user message carries a uuid')
    const text = user_text(message)
    const told = this.instructions === null ? text : `${this.instructions}\n\n${text}`
    this.instructions = null
    const sent = JSON.stringify({
      event: 'user',
      message: { content: [{ type: 'text', text: told }] },
    })

    if (this.phase !== 'idle') {
      this.queued.push({ uuid, line: sent })
      return { host: [], agy: [] }
    }

    this.phase = 'running'
    return { host: [replay(uuid)], agy: [sent] }
  }

  // The conversation agy works in, to start it again in when it has been stopped.
  conversation(): string | null {
    assert(this.conversation_id === null || this.conversation_id !== '', 'a conversation is named')
    return this.conversation_id
  }

  // An event agy printed: what the host reads of it, and the next queued message when a turn ends.
  agy(event: Message): Bridged {
    if (event.event === 'init' && typeof event.conversation_id === 'string') {
      this.conversation_id = event.conversation_id
    }

    // The model it works with, as Claude Code says it when it starts, for the agent's sheet.
    const model = (event.init as Message | undefined)?.model
    if (event.event === 'init' && typeof model === 'string') {
      return { host: [{ type: 'system', subtype: 'init', model }], agy: [] }
    }

    if (event.event === 'step_update') {
      return { host: this.stepped((event.step_update ?? {}) as Message), agy: [] }
    }

    if (event.event !== 'result') return { host: [], agy: [] }

    const ended = [...this.helpers_ended(), this.ended((event.result ?? {}) as Message)]
    if (this.phase === 'interrupting' || this.phase === 'settling') {
      this.phase = 'settling'
      return { host: ended, agy: [] }
    }

    this.phase = 'idle'
    const next = this.next()
    return { host: [...ended, ...next.host], agy: next.agy }
  }

  // Called once agy has been restarted after Stop: closes any turn that died before printing a
  // result, then starts the next queued message on the fresh process.
  resumed(): Bridged {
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

  private helpers_ended(): Message[] {
    if (this.helpers.size === 0) return []

    this.helpers.clear()
    return [tasks_line([])]
  }

  // A helper agy started, as Claude's step of asking one and its list of the helpers at work.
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
    this.begun.clear()
  }

  private ended(done: Message): Message {
    const status = String(done.status ?? 'SUCCESS')
    const error = (done.error as { message?: unknown } | string | undefined) ?? ''
    const why = typeof error === 'string' ? error : String(error.message ?? '')
    const response = typeof done.response === 'string' ? done.response : ''
    // agy's response repeats all it wrote. After a step the answer is only what followed it.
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
    return { host: [replay(waiting.uuid)], agy: [waiting.line] }
  }

  // What agy wrote since the last step. A short line is its word on the step that follows, as
  // a description is Claude's; only more than that is a message of its own to the person.
  private spoken(): { line: string; said: string } {
    const text = this.words.slice(this.told).trim()
    this.told = this.words.length
    assert(this.told <= this.words.length, 'only what was written is told')
    const short = !text.includes('\n') && [...text].length <= message_length_max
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
    const { line, said } = this.spoken()
    const info = (step.tool_info ?? {}) as Message
    const sent = info.parameters
    const input = typeof sent === 'object' && sent !== null ? (sent as Message) : {}
    const tool = { type: 'tool_use', ...claude_tool(step.tool_name, input) }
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

const given = (input: Message): Message =>
  Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined))

// agy's tools under Claude's names and inputs, which the board's step lines are written for.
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
    // Its own bookkeeping, as Claude's to-do list is: no line of its own.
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

// How much of its plan agy has left, from `agy usage --json`, as Claude Code says it: the
// windows of the group of models the agent works with, each used in part until it is whole
// again. Nothing when agy said nothing of that group.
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
