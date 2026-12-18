// What the host does between a board and the Claude Code it runs, with no clock, process or
// network of its own: each thing that happens goes in, and what to do about it comes out. The
// person's requests are handed to Claude as they come, even mid-turn, so a second message
// steers the work in hand; one from someone else, such as another agent asking, waits for the
// turn to end and has a turn of its own. Claude's steps become the request's work line; its last
// words are the answer. A request the person stops ends the turn it is in.

import type { ThinkingWanted } from '../shared/agent_models'
import { assert } from '../shared/assert'
import { member_label_valid } from '../shared/board_member'
import { address_set, addressed_to } from '../shared/addressed'
import { lane_of, type Joined, type Who } from '../shared/board_news'
import {
  type Turn,
  carried_message,
  message_length_max,
  reply_text_valid,
  reply_size_bytes_max,
} from '../shared/whiteboard'

type Ack = Extract<HostAction, { kind: 'ack' }>

// Written before handing work over, then replaced with the answer before sending it.
export type WorkKept = { readonly id: string; readonly answer?: Ack }
export type WorkStore = {
  read(): readonly WorkKept[]
  write(kept: readonly WorkKept[]): void
}
export const work_kept_max = 256

export type HostAction =
  | { kind: 'write'; line: string }
  | { kind: 'recall'; id: string }
  | { kind: 'unsure'; id: string; key: string }
  | {
      kind: 'ack'
      id: string
      state: 'received' | 'working' | 'updated' | 'failed'
      turn?: Turn
      message?: string
      said?: string
    }
  | { kind: 'named'; name: string }
  | { kind: 'ask'; key: string; tool: string; input: Record<string, unknown> }

  // Words of the agent's own to be said on the board: the answer to a message of the host's,
  // which has no request there to be answered under.
  | { kind: 'say'; text: string }

  // The agent's program never echoed the message that named it: it does not speak as the host
  // expects, so no request could be told apart from another, and none would ever be answered.
  | { kind: 'unechoed' }

// A request as the listener prints it: only what the host reads of it.
export type HostRequest = {
  id: string
  state: string
  text?: string
  transcript?: string

  // The page the person was on, named only on a board of several pages, and its name.
  page?: string
  page_name?: string
  include_sketch?: boolean
  crop?: unknown
  crops?: unknown
  pictures_count?: number
  voice?: unknown
  video?: unknown
  selection?: unknown
  selected_shapes?: unknown
  take?: unknown
  takes?: unknown
  hydrated?: string
  asked_by?: string
  asked_from?: string

  // Set when a guest wrote it and the person let it through.
  guest_name?: string

  // The model and level the person chose, when the agent works at another: taken up first.
  thinking?: ThinkingWanted
}

// Said under a request whose turn went on with the person's next message.
export { carried_message }

// Said of a request in a turn that the person stopped from a later one.
export const stopped_along_message = 'Stopped, with the message after it.'

// Why a listener stopped decides what comes after it. Ended on the board, the board it joined
// gone, or the boards' data deleted, the agent's work there is over. Anything else, such as a
// request its code could not read once the board was updated, or a signal from any process (a
// listener stopped so exits 0), and a fresh listener takes over, running the code as it is now:
// the agent stays. The host's own stop is no stop here: it is ending already. Listeners that
// keep stopping are started again less and less often.
export const relisten_ms_first = 1000
export const relisten_ms_max = 60_000
const listener_reasons_final = [
  'binding_rejected',
  'invalid_binding',
  'generation_changed',
  'board_gone',
  'daemon_gone',
]

export type ListenerGone = { code: number | null; reason: string; ran_ms: number }

export function relisten_after(gone: ListenerGone, waited_ms: number): number | null {
  assert(gone.ran_ms >= 0, 'a listener ran for a while')
  assert(waited_ms >= 0 && waited_ms <= relisten_ms_max, 'the last wait was within its bounds')

  if (listener_reasons_final.includes(gone.reason)) return null

  if (gone.ran_ms >= relisten_ms_max || waited_ms === 0) return relisten_ms_first

  return Math.min(waited_ms * 2, relisten_ms_max)
}

// An earlier chat, as an agent that carries it on reads it: by the name of the agent that began
// it, else of one heard in it.
export type Earlier = { began: string; lines: string }

type ChatLine = { at_ms: number; who: string; text: string }

// What an earlier chat holds, named by the id of the agent that began it, as plain lines with who
// said each, oldest first: the person's messages, the answers under them and what its agents said
// unasked. Only the latest lines are kept, each cut short, so the chat is read in one message.
export function earlier_lines(
  chat: string,
  items: readonly EarlierItem[],
  messages: readonly EarlierMessage[],
  joined: Joined,
): Earlier | undefined {
  assert(member_label_valid(chat), 'a chat is named by the id of the agent that began it')
  const lines: ChatLine[] = []
  const agents: Who[] = []

  for (const item of items) {
    if (lane_of(joined, item.claim, item.text) !== chat) continue

    if (item.claim !== undefined) agents.push(item.claim)

    const said = item.heard ?? unaddressed(item.text, item.claim?.label)
    lines.push({ at_ms: item.created_at_ms, who: 'Person', text: said.trim() || '(a drawing)' })

    if (item.reply !== null && item.claim !== undefined) {
      const at_ms = item.answered_at_ms ?? item.created_at_ms
      lines.push({ at_ms, who: item.claim.label, text: item.reply })
    }
  }

  for (const message of messages) {
    if (message.author === undefined || lane_of(joined, message.author, null) !== chat) continue

    agents.push(message.author)
    lines.push({ at_ms: message.created_at_ms, who: message.author.label, text: message.text })
  }

  const kept = lines.sort((a, b) => a.at_ms - b.at_ms).slice(-earlier_lines_max)
  assert(kept.length <= earlier_lines_max, 'only the latest lines are read')
  const began = (agents.find((agent) => agent.id === chat) ?? agents[0])?.label

  if (began === undefined) return undefined

  const said = kept.map(({ who, text }) => {
    const cut = text.length > earlier_line_chars ? `${text.slice(0, earlier_line_chars)}…` : text
    return `${who}: ${cut}`
  })
  return { began, lines: said.join('\n\n') }
}

// The person's words, without the name of the agent they were sent to.
function unaddressed(text: string | null, to: string | undefined): string {
  const said = (text ?? '').trim()
  return to !== undefined && addressed_to(said, [to]) === to ? address_set(said, [to], null) : said
}

const earlier_lines_max = 40
const earlier_line_chars = 1500

type EarlierItem = {
  readonly claim?: Who
  readonly text: string | null
  readonly heard?: string
  readonly reply: string | null
  readonly created_at_ms: number
  readonly answered_at_ms: number | null
}
type EarlierMessage = {
  readonly author?: Who
  readonly text: string
  readonly created_at_ms: number
}

const naming_uuid = '00000000-0000-4000-8000-000000000000'
const names_fallback = ['Fennel', 'Wren', 'Juniper', 'Pip', 'Sorrel', 'Tansy', 'Bramble', 'Moss']

type RunningTurn =
  | { phase: 'idle'; ids: [] }
  | { phase: 'running' | 'interrupting'; ids: string[] }

export class HostCore {
  // Handed to Claude and not yet taken into a turn, by the uuid of the message that carried it.
  private readonly sent = new Map<string, string>()

  // Taken into the turn now running, in the order they were taken.
  private turn: RunningTurn = { phase: 'idle', ids: [] }

  // Who sent each request in hand. One from someone else waits in held, in order, until the
  // turn ends: it is not the sender's next message, and its answer is not theirs.
  private readonly from = new Map<string, string>()

  // The name of the agent that asked each request in hand that another agent asked.
  private readonly asked_by = new Map<string, string>()
  private readonly held: HostRequest[] = []
  private readonly stopped = new Set<string>()
  private readonly said = new Map<string, string>()
  private kept: readonly WorkKept[]
  // Waiting for the vendor's run, then for the person's choice under its question key.
  private readonly recovering = new Map<string, { request: HostRequest; key?: string }>()

  private naming = false
  private naming_echoed = false

  // The host's own messages in hand, by the id the host gave each: none is a request of the
  // board's, so the board is told nothing of them but their answers.
  private readonly owned = new Set<string>()
  private readonly asks = new Map<string, { request_id: string; input: Record<string, unknown> }>()

  // What the agent is told of the board with a request, after its words: the board's brief with
  // the first, and the note of each page it has not been told of yet. None by default.
  constructor(
    private readonly uuid: () => string,
    private readonly context: (request: HostRequest) => string | null = () => null,
    private readonly person: () => string | null = () => null,
    private readonly store?: WorkStore,
  ) {
    this.kept = store?.read().slice(-work_kept_max) ?? []
  }

  // Replace all the records of a turn together. Without a store they live for this host alone.
  private keep(remove: readonly string[], add: readonly WorkKept[] = []): void {
    const rest = this.kept.filter(({ id }) => !remove.includes(id))
    if (rest.length === this.kept.length && add.length === 0) return

    const next = [...rest, ...add].slice(-work_kept_max)
    this.store?.write(next)
    this.kept = next
  }

  // Before it joins, the agent chooses what it is called on the board, apart from the names
  // there and, as far as it can, from those on the person's other boards.
  // An agent that carries on an earlier chat reads that chat first, in the same message.
  begin(
    taken: readonly string[],
    board: string | null,
    earlier?: Earlier,
    elsewhere: readonly string[] = [],
  ): HostAction[] {
    assert(!this.naming && this.sent.size === 0, 'naming comes first')
    this.naming = true
    const others = taken.length > 0 ? ` Already on it: ${taken.join(', ')}.` : ''
    const used = elsewhere.filter((name) => !taken.includes(name))
    const apart =
      used.length > 0 ? [`On the person's other boards: ${used.join(', ')}; choose another.`] : []
    const place = board === null ? 'a shared whiteboard' : `the whiteboard "${board}"`
    const carried =
      earlier === undefined
        ? []
        : [
            `You carry on a chat there that ${earlier.began} began, whose agents have left. This`,
            'is that chat so far, oldest first. Read it: the person goes on from it with you.',
            `\n\n${earlier.lines}\n\n`,
          ]
    const text = [
      `You are joining ${place} as an agent the people there talk to.${others}`,
      ...carried,
      'Choose a name for yourself to be shown on the board: one short, memorable word, letters',
      'only, not Claude and not a name already there.',
      ...apart,
      'Reply with the name alone, at once: the board is told you with the first request.',
    ].join(' ')
    return [{ kind: 'write', line: user_line(naming_uuid, text) }]
  }

  // The name is settled, given or not: a late reply to the naming is no answer to anyone.
  naming_done(): void {
    this.naming = false
  }

  // A name for when the agent gave none that can be shown.
  static name_fallback(taken: readonly string[]): string {
    const name = names_fallback.find((candidate) => !taken.includes(candidate)) ?? 'Agent'
    assert(member_label_valid(name), 'a fallback name can be shown')
    return name
  }

  // A message of the host's own, such as a drawing the drawer gave back: it goes on with the
  // person's work, so it is the person's, and a message of theirs steers it as any other. It is
  // not on the board, so the board is told only its answer, said in the agent's name.
  own(text: string): HostAction[] {
    assert(text.trim() !== '', 'the host says something')
    const id = `host-${this.uuid()}`
    this.owned.add(id)
    return this.request({ id, state: 'own', text })
  }

  request(request: HostRequest): HostAction[] {
    assert(!this.naming, 'requests come once the agent has joined')
    const { id, state } = request
    if (this.stopped.has(id)) return []

    // Neither an answer nor a question can go on a queued request. Repeat a lost receipt
    // even when we already have the work in hand.
    const receipt: Ack[] = state === 'queued' ? [{ kind: 'ack', id, state: 'received' }] : []
    if (this.held_all().includes(id)) return receipt

    const kept = this.kept.find(one => one.id === id)
    if (kept?.answer) return [...receipt, kept.answer]
    if (kept || state === 'working') {
      this.recovering.set(id, { request })
      return [...receipt, { kind: 'recall', id }]
    }

    return this.dispatch(request, receipt)
  }

  recalled(id: string, words: string | null): HostAction[] {
    const pending = this.recovering.get(id)
    if (!pending || pending.key !== undefined) return []

    if (words !== null) {
      const message = answer_text(words, false)
      return this.recovered({ kind: 'ack', id, state: 'updated', message })
    }

    pending.key = this.uuid()
    return [{ kind: 'unsure', id, key: pending.key }]
  }

  private recovered(answer: Ack): HostAction[] {
    this.keep([answer.id], [{ id: answer.id, answer }])
    this.recovering.delete(answer.id)
    return [answer]
  }

  private dispatch(request: HostRequest, actions: Ack[]): HostAction[] {
    const [first] = this.hand()

    // Only the person's message carries on the person's turn. Any other request waits for the
    // turn to end, an agent's even when its own question is in hand: once written, a request
    // cannot be called back, and one Claude had not taken by the turn's end would run a turn of
    // its own while the person's next message waited through it.
    const steers = sender_of(request) === '' && this.from.get(first ?? '') === ''

    if (first !== undefined && !steers) {
      this.held.push(request)
      const agent = this.asked_by.get(first)

      // The person's message held while the agent answers another agent says so, so a chat
      // that seems still has its reason.
      if (agent === undefined || request.asked_by !== undefined) return actions

      return actions.map((action) => ({ ...action, message: `Answering ${agent} first.` }))
    }

    return this.outward([...actions, this.handed(request)])
  }

  private handed(request: HostRequest): HostAction {
    const sender = sender_of(request)
    assert(
      this.hand().every((id) => this.from.get(id) === sender),
      'the requests in hand are from one sender',
    )
    if (!this.owned.has(request.id)) this.keep([request.id], [{ id: request.id }])
    const uuid = this.uuid()
    this.sent.set(uuid, request.id)
    this.from.set(request.id, sender)
    if (request.asked_by !== undefined) this.asked_by.set(request.id, request.asked_by)

    if (this.owned.has(request.id)) return { kind: 'write', line: user_line(uuid, request.text!) }

    const told = this.context(request)
    const words = request_words(request, this.person())
    const text = told === null ? words : `${words}\n\n${told}`
    return { kind: 'write', line: user_line(uuid, text) }
  }

  // Each line Claude prints, parsed.
  claude(message: Record<string, unknown>): HostAction[] {
    const type = message.type

    if (type === 'user' && message.isReplay === true && typeof message.uuid === 'string') {
      if (this.naming && message.uuid === naming_uuid) this.naming_echoed = true

      return this.outward(this.taken(message.uuid))
    }

    if (type === 'assistant') return this.outward(this.stepped(message))

    if (type === 'said') return this.outward(this.spoke(message))

    if (type === 'result') return this.outward(this.ended(message))

    if (type === 'control_request') return this.asked(message)

    return []
  }

  // The person stopped a request on the board. The board has ended it already.
  stop(id: string): HostAction[] {
    const held = this.held.findIndex((request) => request.id === id)

    if (this.recovering.delete(id) || held >= 0) {
      if (held >= 0) this.held.splice(held, 1)
      this.keep([id])
      return []
    }

    const waiting = [...this.sent.values()].includes(id)

    if (this.owned.has(id) || (!waiting && !this.turn.ids.some(one => one === id))) return []

    this.stopped.add(id)

    if (waiting || this.turn.phase !== 'running') return []

    this.turn.phase = 'interrupting'
    return [interrupt(this.uuid())]
  }

  // Only an explicit yes to this request's question hands it over again, as its original
  // sender. The ordinary rules for steering and waiting still apply.
  answer(key: string, allow: boolean): HostAction[] {
    for (const [id, pending] of this.recovering) {
      if (pending.key !== key) continue
      if (!allow) {
        return this.recovered({ kind: 'ack', id, state: 'failed', message: 'Not run again.' })
      }

      this.recovering.delete(id)
      return this.dispatch(pending.request, [])
    }

    const ask = this.asks.get(key)

    if (ask === undefined) return []

    this.asks.delete(key)
    const response = allow
      ? { behavior: 'allow', updatedInput: ask.input }
      : { behavior: 'deny', message: 'The person said no on the board.' }
    const line = JSON.stringify({
      type: 'control_response',
      response: { subtype: 'success', request_id: ask.request_id, response },
    })
    return [{ kind: 'write', line }]
  }

  // Every request of the board's the host holds: those handed to Claude, then those waiting.
  holding(): readonly string[] {
    return this.held_all().filter((id) => !this.owned.has(id))
  }

  // The requests of the board's handed to Claude: those not yet taken, then the turn's; the
  // last is in front.
  in_hand(): readonly string[] {
    return this.hand().filter((id) => !this.owned.has(id))
  }

  private held_all(): readonly string[] {
    return [...this.hand(), ...this.held.map(request => request.id), ...this.recovering.keys()]
  }

  private hand(): readonly string[] {
    return [...this.sent.values(), ...this.turn.ids]
  }

  // What the board is told of the host's own messages: nothing but an answer, which is said.
  private outward(actions: HostAction[]): HostAction[] {
    return actions.flatMap((action): HostAction[] => {
      if (action.kind !== 'ack' || !this.owned.has(action.id)) return [action]

      if (action.state !== 'updated' && action.state !== 'failed') return []

      this.owned.delete(action.id)
      const said = action.message
      const passed = [carried_message, stopped_along_message]
      return said === undefined || passed.includes(said) ? [] : [{ kind: 'say', text: said }]
    })
  }

  // Whether Claude has work in hand, so a new message would wait for a step to end.
  busy(): boolean {
    return this.sent.size > 0 || this.turn.phase !== 'idle'
  }

  private taken(uuid: string): HostAction[] {
    const id = this.sent.get(uuid)

    if (id === undefined) return []

    this.sent.delete(uuid)
    if (this.turn.phase === 'idle') this.turn = { phase: 'running', ids: [] }
    this.turn.ids.push(id)

    if (this.stopped.has(id)) {
      if (this.turn.phase === 'interrupting') return []

      this.turn.phase = 'interrupting'
      return [interrupt(this.uuid())]
    }

    const first = this.turn.ids.find(one => !this.owned.has(one))
    if (first === undefined) return []
    return [{ kind: 'ack', id, state: 'working', turn: { id: first, part: 'active' } }]
  }

  // A progress update belongs to the newest request in this turn.
  private spoke(message: Record<string, unknown>): HostAction[] {
    const id = this.turn.ids.filter((held) => !this.stopped.has(held)).at(-1)
    const text = typeof message.text === 'string' ? message.text.trim() : ''

    if (id === undefined || this.naming || text === '') return []

    return [{ kind: 'ack', id, state: 'working', said: answer_text(text, false) }]
  }

  private stepped(message: Record<string, unknown>): HostAction[] {
    const id = this.turn.ids.filter((held) => !this.stopped.has(held)).at(-1)

    if (id === undefined || this.naming) return []

    const content = (message.message as { content?: unknown } | undefined)?.content
    const blocks = Array.isArray(content) ? content : []
    const actions: HostAction[] = []

    for (const block of blocks) {
      if (!block || typeof block !== 'object' || block.type !== 'tool_use') continue

      // A bridge whose agent says what a step is for gives that line with the step.
      const input = (block.input ?? {}) as Record<string, unknown>
      const step =
        typeof block.line === 'string' ? block.line : step_text(String(block.name), input)

      if (step === null) continue

      if (step === this.said.get(id)) continue

      this.said.set(id, step)
      actions.push({ kind: 'ack', id, state: 'working', message: step })
    }

    return actions
  }

  private ended(message: Record<string, unknown>): HostAction[] {
    const words = typeof message.result === 'string' ? message.result : ''

    if (this.naming) {
      this.naming = false
      const named: HostAction = { kind: 'named', name: name_from(words) ?? '' }
      return this.naming_echoed ? [named] : [{ kind: 'unechoed' }, named]
    }

    const turn = this.turn.ids
    const interrupted = this.turn.phase === 'interrupting'
    const first = turn.find(one => !this.owned.has(one))
    this.turn = { phase: 'idle', ids: [] }
    const open = turn.filter((id) => !this.stopped.has(id))

    for (const id of turn) {
      this.said.delete(id)
      this.stopped.delete(id)
      this.from.delete(id)
      this.asked_by.delete(id)
    }

    const answered = this.answered(open, interrupted, message, words, first)
    this.keep(turn, answered.flatMap(answer =>
      this.owned.has(answer.id) ? [] : [{ id: answer.id, answer }],
    ))
    return [...answered, ...this.released()]
  }

  // The board took an answer: a request sent again after it is the board's to refuse. One it
  // did not take, a failure or a refusal, is given again.
  heard(action: Ack, status: number): void {
    if (status === 200 && this.kept.some(one => one.answer === action)) this.keep([action.id])
  }

  private answered(
    open: readonly string[],
    interrupted: boolean,
    message: Record<string, unknown>,
    words: string,
    first: string | undefined,
  ): Ack[] {
    if (open.length === 0) return []

    if (interrupted) {
      return open.map((id) => ({
        kind: 'ack',
        id,
        state: 'failed',
        message: stopped_along_message,
        ...(first && { turn: { id: first, part: 'stopped' as const } }),
      }))
    }

    const failed = message.is_error === true || message.subtype !== 'success'
    const answer = answer_text(words, failed)

    // The answer goes under the newest request of the board's, and is said only when the turn
    // was the host's alone.
    const last = open.filter((id) => !this.owned.has(id)).at(-1) ?? open.at(-1)!
    return [
      ...open
        .filter((id) => id !== last)
        .map((id): Ack => ({
          kind: 'ack', id, state: 'updated', message: carried_message,
          ...(first && { turn: { id: first, part: 'carried' } }),
        })),
      {
        kind: 'ack', id: last, state: failed ? 'failed' : 'updated', message: answer,
        ...(first && { turn: { id: first, part: 'answer' } }),
      },
    ]
  }

  // Once Claude has nothing in hand, what was held is handed to it: the person's messages first
  // and together, however long another agent has waited; else the oldest agent's request alone,
  // so that none is left over to run a turn of its own while the person's next one waits.
  private released(): HostAction[] {
    if (this.busy() || this.held.length === 0) return []

    const person = this.held.filter((request) => sender_of(request) === '')
    const handing = person.length > 0 ? person : [this.held[0]!]
    const rest = this.held.filter((request) => !handing.includes(request))
    this.held.splice(0, this.held.length, ...rest)
    assert(handing.length > 0, 'a held request is released')
    assert(new Set(handing.map(sender_of)).size === 1, 'what is handed over is from one sender')
    return handing.map((request) => this.handed(request))
  }

  private asked(message: Record<string, unknown>): HostAction[] {
    const request = message.request as Record<string, unknown> | undefined
    const request_id = message.request_id

    if (request?.subtype !== 'can_use_tool' || typeof request_id !== 'string') return []

    const key = this.uuid()
    const input = (request.input ?? {}) as Record<string, unknown>
    this.asks.set(key, { request_id, input })
    return [{ kind: 'ask', key, tool: String(request.tool_name), input }]
  }
}

// Who a request is from: the person, or an agent of a board, named as the board names it.
function sender_of(request: HostRequest): string {
  if (request.guest_name !== undefined) return `${request.guest_name}, a guest,`
  return request.asked_by === undefined ? '' : `${request.asked_by} ${request.asked_from ?? ''}`
}

export const interrupt = (request_id: string): { kind: 'write'; line: string } => ({
  kind: 'write',
  line: JSON.stringify({ type: 'control_request', request_id, request: { subtype: 'interrupt' } }),
})

export function user_line(uuid: string, text: string): string {
  return JSON.stringify({
    type: 'user',
    uuid,
    session_id: '',
    parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'text', text }] },
  })
}

// Whose message a request is, as an agent is told: a guest or an agent by name, else the
// person by the name they gave in Settings.
export function request_sender(request: HostRequest, person: string | null): string {
  if (request.guest_name !== undefined) return `${request.guest_name}, a guest,`
  if (request.asked_by === undefined) return person ?? 'The person'
  if (request.asked_from === undefined) return `${request.asked_by}, an agent,`
  return `${request.asked_by}, an agent of board ${request.asked_from} in this project,`
}

// What Claude is told of a request: the person's words, and what came with them, each with the
// line the listener printed so it can fetch a picture or a recording by the request's id.
export function request_words(request: HostRequest, person: string | null = null): string {
  const words = request.transcript ?? request.text
  const from = request_sender(request, person)
  const parts = [`${from} says on the board (request ${request.id}):`]
  parts.push(words === undefined || words === '' ? '(no words)' : words)

  if (request.page !== undefined) {
    const named = request.page_name === undefined ? '' : `page "${request.page_name}" (`
    const page = `${named}${request.page}${named === '' ? '' : ')'}`
    parts.push(`The board has several pages; this was sent from ${page}. Work there.`)
  }

  const carried: string[] = []

  if (request.voice !== undefined) {
    carried.push(request.transcript === undefined ? 'a recording, not yet heard' : 'a recording')
  }

  if (request.crop !== undefined) carried.push('pictures')

  // Something the person filmed or chose: saved with whiteboard-video, and seen with its tools.
  if (request.video !== undefined) carried.push('a video')

  if (request.selection !== undefined) carried.push('a selection of shapes')
  else if (request.include_sketch !== false && request.crop === undefined)
    carried.push('the sketch')

  const { hydrated, ...raw } = request

  if (carried.length > 0) {
    parts.push(`It came with ${carried.join(', ')}. The request as the board sent it:`)
    parts.push(JSON.stringify(raw))
  }

  if (hydrated !== undefined && hydrated !== '') parts.push(hydrated)

  return parts.join('\n\n')
}

const basename = (file: unknown) => (typeof file === 'string' ? file.split('/').pop() : '')

// A command, a file's name, a pattern or a tool, as code: the board shows it in the code's face
// (chat_markup.ts). A backtick of its own would end the code early, so it is shown as a quote.
const code = (value: unknown) => `\`${String(value ?? '').replace(/`/gu, "'")}\``

// One line of what Claude is doing, from the tool it is using, or null when it says nothing.
export function step_text(tool: string, input: Record<string, unknown>): string | null {
  const said = (() => {
    switch (tool) {
      case 'Bash':
        return typeof input.description === 'string' && input.description !== ''
          ? input.description
          : `Running ${code(String(input.command ?? '').split('\n')[0])}`
      case 'Read':
        return `Reading ${code(basename(input.file_path))}`
      case 'Edit':
      case 'MultiEdit':
      case 'Write':
      case 'NotebookEdit':
        return `Editing ${code(basename(input.file_path ?? input.notebook_path))}`
      case 'Grep':
      case 'Glob':
        return `Searching for ${code(input.pattern)}`
      case 'WebFetch':
        return `Reading ${
          String(input.url ?? '')
            .replace(/^https?:\/\//u, '')
            .split('/')[0]
        }`
      case 'WebSearch':
        return `Searching the web for ${String(input.query ?? '')}`
      case 'Task':
      case 'Agent':
        return `Asking a helper: ${String(input.description ?? '')}`
      case 'TodoWrite':
      case 'ToolSearch':
        return null
      default:
        return `Using ${code(tool.replace(/^mcp__/u, '').replace(/__/gu, ' '))}`
    }
  })()

  if (said === null) return null

  const line = said.replace(/\s+/gu, ' ').trim()
  const points = [...line]

  if (points.length <= message_length_max) return line

  // Cut inside its code, the code is closed after the cut.
  const cut = points.slice(0, message_length_max - 2).join('')
  const open = (cut.match(/`/gu) ?? []).length % 2 === 1
  return open ? `${cut}…\`` : `${cut}${points[message_length_max - 2]}…`
}

// The answer as the board takes it: no control characters, and at most its length.
export function answer_text(words: string, failed: boolean): string {
  const clean = words
    .replace(/\r\n?/gu, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/gu, '')
    .trim()
  const said = clean === '' ? (failed ? 'Stopped without an answer.' : 'Done.') : clean
  // Through bytes and back, so half a character pair never stays in it.
  const bytes = Buffer.from(said, 'utf8')
  const room = reply_size_bytes_max - Buffer.byteLength('…')
  const answer =
    bytes.length <= reply_size_bytes_max
      ? bytes.toString('utf8')
      : `${bytes
          .subarray(0, room)
          .toString('utf8')
          .replace(/\ufffd+$/u, '')}…`
  assert(reply_text_valid(answer), 'an answer the board takes')
  return answer
}

// The first word of the reply, when it can be shown on the board as a name.
export function name_from(words: string): string | null {
  const word = words
    .trim()
    .split(/\s+/u)[0]
    ?.replace(/[^A-Za-z]/gu, '')
  const name = word === undefined || word === '' ? null : word[0]!.toUpperCase() + word.slice(1)

  if (name === null || name.length > 24 || name === 'Claude' || !member_label_valid(name)) {
    return null
  }

  return name
}
