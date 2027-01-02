import type { ThinkingWanted } from '../shared/agent_models'
import { assert } from '../shared/assert'
import { member_id_valid, member_label_valid } from '../shared/board_member'
import { helpers_of_tasks } from '../shared/agent_helpers'
import { address_set, addressed_to } from '../shared/addressed'
import { answer_titled } from '../shared/agent_marks'
import { answer_asks } from '../shared/drawn_asks'
import { gifs_said, gifs_told_valid } from '../shared/gifs'
import { lane_of, type Joined, type Who } from '../shared/board_news'
import {
  type Turn,
  carried_message,
  message_length_max,
  reply_text_valid,
  reply_size_bytes_max,
  request_text_clean,
  stopped_message,
  type WorkflowMark,
} from '../shared/whiteboard'
import { leaked_text, private_credential_refusal } from './whiteboard_scope'

type Ack = Extract<HostAction, { kind: 'ack' }>

export type WorkKept = {
  readonly id: string
  readonly answer?: Ack
  readonly cut?: number
  readonly paused?: true
}
export type WorkStore = {
  read(): readonly WorkKept[]
  write(kept: readonly WorkKept[], cuts?: Readonly<Record<string, number>>): void
  read_cuts?(): Readonly<Record<string, number>>
}
export const work_kept_max = 256
const cuts_in_memory = new WeakMap<WorkStore, Readonly<Record<string, number>>>()

export const cuts_max = 3

export const late_ticks = 3

export const agent_wait_ticks = 60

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
      rebind?: true
    }
  | { kind: 'named'; name: string }
  | { kind: 'ask'; key: string; tool: string; input: Record<string, unknown> }

  | { kind: 'say'; text: string }

  | { kind: 'unechoed' }

export type HostRequest = {
  id: string
  state: string
  text?: string
  transcript?: string

  page?: string
  page_name?: string

  viewing_board?: string
  viewing_board_name?: string
  viewing_page?: string
  viewing_page_name?: string
  viewing_folder?: string
  include_sketch?: boolean
  crop?: unknown
  crops?: unknown
  pictures_count?: number
  gifs?: unknown
  voice?: unknown
  video?: unknown
  selection?: unknown
  selected_shapes?: unknown
  take?: unknown
  takes?: unknown
  hydrated?: string
  asked_by?: string
  asked_from?: string

  guest_name?: string

  workflow?: WorkflowMark

  agent_sent?: true

  thinking?: ThinkingWanted
}

export { carried_message }

export const stopped_along_message = 'Stopped, with the message after it.'

export const relisten_ms_first = 1000
export const relisten_ms_max = 60_000
const listener_reasons_final = [
  'binding_rejected',
  'invalid_binding',
  'generation_changed',
  'board_gone',
]

export type ListenerGone = { code: number | null; reason: string; ran_ms: number }

export function relisten_after(gone: ListenerGone, waited_ms: number): number | null {
  assert(gone.ran_ms >= 0, 'a listener ran for a while')
  assert(waited_ms >= 0 && waited_ms <= relisten_ms_max, 'the last wait was within its bounds')

  if (listener_reasons_final.includes(gone.reason)) return null

  if (waited_ms === 0) return relisten_ms_first
  if (gone.reason !== 'daemon_gone' && gone.ran_ms >= relisten_ms_max) return relisten_ms_first

  return Math.min(waited_ms * 2, relisten_ms_max)
}

export const return_ms_short = 60_000
export const returns_max = 3

export function returns_after(returns: number, ran_ms: number): number | null {
  assert(ran_ms >= 0, 'a program ran for a while')
  assert(returns >= 0 && returns <= returns_max, 'the returns before this were bounded')

  if (ran_ms >= return_ms_short) return 1
  return returns < returns_max ? returns + 1 : null
}

export type Earlier = { began: string; lines: string }

type ChatLine = { at_ms: number; who: string; text: string }

export function earlier_lines(
  chat: string,
  items: readonly EarlierItem[],
  messages: readonly EarlierMessage[],
  joined: Joined,
): Earlier | undefined {
  assert(member_id_valid(chat), 'a chat is named by the id of the agent that began it')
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
    let cut = text
    if (text.length > earlier_line_chars) {
      cut = ''
      for (const character of text) {
        if (cut.length + character.length > earlier_line_chars) break
        cut += character
      }
      cut += '…'
    }
    return `${who}: ${cut}`
  })
  return { began, lines: said.join('\n\n') }
}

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
  | { phase: 'idle'; requests: [] }
  | { phase: 'running' | 'interrupting' | 'pausing'; requests: HostRequest[] }

export class HostCore {
  private readonly sent = new Map<string, HostRequest>()

  private turn: RunningTurn = { phase: 'idle', requests: [] }

  private sender: 'person' | 'guest' | { agent: string } | null = null
  private readonly held: HostRequest[] = []

  private readonly steps = new Set<string>()

  private helping = false
  private readonly stopped = new Set<string>()
  private readonly saved_work = new Set<string>()
  private readonly finished = new Set<string>()
  private readonly said = new Map<string, string>()
  private readonly spoken = new Map<string, string>()
  private kept: readonly WorkKept[]
  private readonly recovering = new Map<string, { request: HostRequest; key?: string }>()

  private readonly cuts = new Map<string, number>()
  private readonly rebounds = new Set<string>()
  private readonly last_turn = new Map<string, string>()
  private readonly after_stop = new Map<string, ReadonlySet<string>>()

  private readonly asking = new Map<string, 'late' | 'stopped'>()

  private readonly cut_with_stopped = new Set<string>()
  private readonly worded = new Set<string>()
  private readonly waited = new Map<string, number>()
  private readonly agent_waits = new Map<string, number>()
  private readonly let_in = new Set<string>()
  private prose: { readonly id: string; readonly text: string } | null = null
  private resting = false

  private naming = false
  private naming_echoed = false

  private readonly owned = new Set<string>()
  private readonly asks = new Map<string, { request_id: string; input: Record<string, unknown> }>()

  constructor(
    private readonly uuid: () => string,
    private readonly context: (request: HostRequest) => string | null = () => null,
    private readonly person: () => string | null = () => null,
    private readonly store?: WorkStore,
    private readonly helpers_stay = false,
  ) {
    this.kept = store?.read().slice(-work_kept_max) ?? []
    const kept_ids = new Set(this.kept.map(({ id }) => id))
    const cuts = (store && cuts_in_memory.get(store)) ?? store?.read_cuts?.() ?? {}
    for (const [id, count] of Object.entries(cuts)) {
      if (kept_ids.has(id) && Number.isSafeInteger(count) && count > 0 && count <= cuts_max) {
        this.cuts.set(id, count)
      }
    }
  }

  private write_kept(kept: readonly WorkKept[]): void {
    const ids = new Set(kept.map(({ id }) => id))
    const cuts = Object.fromEntries(
      [...this.cuts].filter(([id, count]) => count > 0 && ids.has(id)),
    )
    this.store?.write(kept, cuts)
    if (this.store !== undefined) cuts_in_memory.set(this.store, cuts)
    for (const id of this.cuts.keys()) {
      if (!ids.has(id)) this.cuts.delete(id)
    }
  }

  private keep(remove: readonly string[], add: readonly WorkKept[] = []): void {
    const rest = this.kept.filter(({ id }) => !remove.includes(id))
    if (rest.length === this.kept.length && add.length === 0) return

    const next = [...rest, ...add].slice(-work_kept_max)
    this.write_kept(next)
    this.kept = next
  }

  private finish(id: string): void {
    this.keep([id])
    this.remember_finished(id)
  }

  private remember_finished(id: string): void {
    if (this.cuts.delete(id)) this.write_kept(this.kept)
    this.rebounds.delete(id)
    this.last_turn.delete(id)
    this.after_stop.delete(id)
    this.cut_with_stopped.delete(id)
    this.finished.delete(id)
    this.finished.add(id)
    if (this.finished.size > work_kept_max) {
      this.finished.delete(this.finished.keys().next().value!)
    }
  }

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

  naming_done(): void {
    this.naming = false
  }

  static name_fallback(taken: readonly string[]): string {
    const held = new Set(taken.map((label) => label.toLowerCase()))
    const free = (name: string) => !held.has(name.toLowerCase())
    let name = names_fallback.find(free)
    const base = names_fallback[0]!
    for (let n = 2; name === undefined; n++) {
      if (free(`${base}${n}`)) name = `${base}${n}`
    }
    assert(member_label_valid(name), 'a fallback name can be shown')
    return name
  }

  own(text: string): HostAction[] {
    assert(text.trim() !== '', 'the host says something')
    const id = `host-${this.uuid()}`
    this.owned.add(id)
    return this.request({ id, state: 'own', text })
  }

  request(request: HostRequest): HostAction[] {
    assert(!this.naming, 'requests come once the agent has joined')
    const { id, state } = request
    if (this.stopped.has(id) || this.finished.has(id)) return []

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

    if (this.owned.has(id)) {
      this.recovering.delete(id)
      if (words === null) return this.dispatch(pending.request, [])
      return this.outward([
        { kind: 'ack', id, state: 'updated', message: answer_text(words, false) },
      ])
    }

    if (words !== null) {
      const message = answer_text(words, false)
      return this.recovered({ kind: 'ack', id, state: 'updated', message })
    }

    const kept = this.kept.find((one) => one.id === id)
    const paused = kept !== undefined && (kept.paused === true || kept.cut === 0)
    const spent = paused &&
      Math.max(kept.cut ?? 0, this.cuts.get(id) ?? 0) >= cuts_max
    if (kept?.cut !== undefined && !spent) {
      this.recovering.delete(id)
      return this.dispatch(pending.request, [])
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
    const sender = this.sender
    const stopping = sender === 'person' && personal(request) &&
      (this.turn.phase === 'interrupting' ||
        [...this.sent.values()].some((one) => this.stopped.has(one.id)))
    if (stopping) this.after_stop.set(request.id, new Set(this.stopped))
    const between = this.turn.phase === 'pausing' || (this.resting && !this.pause_costs())
    if (sender !== null && (sender !== 'person' || !personal(request) || between)) {
      this.held.push(request)

      if (typeof sender !== 'object' || !personal(request)) return [...actions, ...this.paused()]

      const message = this.pause_costs()
        ? `Answering ${sender.agent} first.`
        : `Pausing ${sender.agent}'s work for you.`
      return [...actions.map(action => ({ ...action, message })), ...this.paused()]
    }

    return this.outward([...actions, this.handed(request)])
  }

  private pause_costs(): boolean {
    return this.helping && !this.helpers_stay
  }

  private paused(): HostAction[] {
    if (this.sender === null || this.turn.phase !== 'running') return []

    if (this.steps.size > 0 || this.pause_costs()) return []

    const theirs = this.sender !== 'person' && this.person_waiting().length > 0
    if (theirs || this.resting) return this.pause()

    return this.agents_due() ? this.agents_let_in() : []
  }

  private agents_due(): boolean {
    if (this.sent.size > 0 || this.letting_in()) return false
    if (this.sender === 'person' && this.unanswered().length > 0) return false

    return this.held.some(({ id }) => (this.agent_waits.get(id) ?? 0) >= agent_wait_ticks)
  }

  private agents_let_in(): HostAction[] {
    assert(!this.letting_in(), 'agents are let in once at a time')
    const waiting = this.held.filter(from_agent)
    assert(waiting.length > 0, 'work is paused for agents who wait')
    this.let_in.clear()
    for (const { id } of waiting) this.let_in.add(id)
    return this.pause()
  }

  private letting_in(): boolean {
    return this.held_all().some((id) => this.let_in.has(id))
  }

  private agents_counted(): void {
    const counts = this.held.filter(from_agent)
      .map(({ id }) => [id, (this.agent_waits.get(id) ?? 0) + 1] as const)
    this.agent_waits.clear()
    for (const [id, count] of counts) this.agent_waits.set(id, count)
    assert(this.agent_waits.size <= this.held.length, 'only a held message waits')
  }

  private pause(): HostAction[] {
    assert(this.turn.phase === 'running', 'only running work is paused')
    assert(!this.pause_costs(), 'a pause loses no helper')
    this.turn.phase = 'pausing'
    return [interrupt(`${pause_prefix}${this.uuid()}`)]
  }

  private from_person(request: HostRequest): boolean {
    return personal(request) && !this.owned.has(request.id)
  }

  private unanswered(): HostRequest[] {
    return this.turn.requests.slice(1).filter((one) =>
      this.from_person(one) && !this.stopped.has(one.id) && !this.worded.has(one.id) &&
      !this.asking.has(one.id))
  }

  tick(): HostAction[] {
    if (this.sender === null || this.naming) return []

    this.agents_counted()
    const waiting = this.sender === 'person'
      ? this.unanswered()
      : this.person_waiting()
    const counts = waiting.map(({ id }) => [id, (this.waited.get(id) ?? 0) + 1] as const)
    this.waited.clear()
    for (const [id, count] of counts) this.waited.set(id, count)

    const late = counts.some(([, count]) => count >= late_ticks)
    if (!late) return this.paused()
    if (this.turn.phase !== 'running' || this.pause_costs()) return []

    if (this.sender === 'person') for (const { id } of waiting) this.asking.set(id, 'late')
    return this.pause()
  }

  rest(): HostAction[] {
    assert(this.busy(), 'only work under way is put to rest')
    this.resting = true
    return this.paused()
  }

  rested(): HostAction[] {
    this.resting = false
    return this.released()
  }

  private steps_seen(message: Record<string, unknown>): void {
    if (typeof message.parent_tool_use_id === 'string') return

    const content = (message.message as { content?: unknown } | undefined)?.content

    for (const block of Array.isArray(content) ? content : []) {
      if (block?.type === 'tool_use') this.steps.add(String(block.id))
      if (block?.type === 'tool_result') this.steps.delete(String(block.tool_use_id))
    }
  }

  private handed(request: HostRequest): HostAction {
    assert(
      this.sender === null || (this.sender === 'person' && personal(request)),
      'only the person steers their own turn',
    )
    const kept = this.kept.find((one) => one.id === request.id)
    const cut = kept?.cut
    const paused = kept?.paused === true || cut === 0
    if (!this.owned.has(request.id) &&
      (request.state === 'working' || (kept !== undefined && cut !== 0))) {
      this.rebounds.add(request.id)
    }
    if (!this.owned.has(request.id)) {
      const prior = this.cuts.get(request.id) ?? 0
      const next = cut === undefined ? prior : Math.max(prior, cut)
      if (next !== prior) this.cuts.set(request.id, next)
      try {
        this.keep([request.id], [{ id: request.id }])
      } catch (error) {
        if (next !== prior) {
          if (prior === 0) this.cuts.delete(request.id)
          else this.cuts.set(request.id, prior)
        }
        throw error
      }
    }
    const steers = this.sender === 'person'
    const after_stop = this.cut_with_stopped.delete(request.id)
    const uuid = this.uuid()
    this.sent.set(uuid, request)
    this.sender = request.asked_by !== undefined ? { agent: request.asked_by }
      : request.workflow !== undefined ? { agent: `workflow ${request.workflow.name}` }
      : request.guest_name !== undefined ? 'guest'
      : request.agent_sent === true && !person_spoke(request) ? { agent: 'an agent' }
      : 'person'

    if (this.owned.has(request.id)) return { kind: 'write', line: user_line(uuid, request.text!) }

    const told = this.context(request)
    const words = request_words(request, this.person())
    const why = this.asking.get(request.id)
    const note = why !== undefined ? asking_notes[why]
      : cut !== undefined ? (paused ? paused_note : cut_note)
      : this.let_in.has(request.id) ? let_in_note
      : after_stop ? after_stop_note
      : steers ? steer_note : null
    const parts = [words, note, told]
    const text = parts.filter((part) => part !== null).join('\n\n')
    return { kind: 'write', line: user_line(uuid, text) }
  }

  claude(message: Record<string, unknown>): HostAction[] {
    const type = message.type

    if (type === 'user' && message.isReplay === true && typeof message.uuid === 'string') {
      if (this.naming && message.uuid === naming_uuid) this.naming_echoed = true

      return this.outward(this.taken(message.uuid))
    }

    if (type === 'user') {
      this.steps_seen(message)
      return this.paused()
    }

    if (type === 'assistant') {
      this.steps_seen(message)
      const before = this.words_before(message)
      return this.outward([...before, ...this.stepped(message)])
    }

    if (type === 'said') return this.outward(this.spoke(message))

    if (type === 'refused' && typeof message.uuid === 'string') {
      const failed = this.refused(message.uuid, message)
      if (failed !== null) return this.outward(failed)
      if (!this.naming || message.uuid !== naming_uuid) return []
      this.naming_echoed = true
      return this.outward(this.ended(message))
    }

    if (type === 'result') return this.outward(this.ended(message))

    if (type === 'control_request') return this.asked(message)

    if (type === 'system' && message.subtype === 'background_tasks_changed') {
      this.helping = helpers_of_tasks(message.tasks, 0).length > 0
      return this.paused()
    }

    return []
  }

  stop(id: string): HostAction[] {
    const held = this.held.findIndex((request) => request.id === id)

    if (this.recovering.delete(id) || held >= 0) {
      if (held >= 0) this.held.splice(held, 1)
      this.finish(id)
      return []
    }

    const waiting = [...this.sent.values()].some(request => request.id === id)

    const running = this.turn.requests.some(one => one.id === id)
    if (this.owned.has(id) || (!waiting && !running)) {
      if (!this.owned.has(id)) this.finish(id)
      return []
    }

    this.stopped.add(id)

    if (waiting || this.turn.phase !== 'running') return []

    this.turn.phase = 'interrupting'
    return [interrupt(this.uuid())]
  }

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

  holding(): readonly string[] {
    return this.held_all().filter((id) => !this.owned.has(id))
  }

  in_hand(): readonly string[] {
    return this.hand().filter((id) => !this.owned.has(id))
  }

  private held_all(): readonly string[] {
    return [...this.hand(), ...this.held.map(request => request.id), ...this.recovering.keys()]
  }

  private hand(): readonly string[] {
    return [...this.sent.values(), ...this.turn.requests].map(request => request.id)
  }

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

  busy(): boolean {
    return this.sender !== null
  }

  unheard(): Ack[] {
    return this.kept.flatMap((one) =>
      one.answer === undefined
        ? []
        : [{ kind: 'ack', id: one.id, state: 'received' as const }, one.answer],
    )
  }

  owes(): boolean {
    return this.kept.some((one) => one.answer !== undefined)
  }

  idle(): boolean {
    return !this.busy() && this.recovering.size === 0 && this.kept.length === 0
  }

  restarted(): HostAction[] {
    const actions: HostAction[] = []
    this.stopped_forget()
    for (const request of [...this.turn.requests, ...this.sent.values()]) {
      const { id } = request
      if (this.stopped.has(id)) continue
      this.recovering.set(id, { request })
      actions.push({ kind: 'recall', id })
    }
    this.hand_clear()
    return [...actions, ...this.released()]
  }

  private stopped_forget() {
    for (const id of this.stopped) {
      if (!this.owned.has(id)) this.remember_finished(id)
    }
    this.keep([...this.stopped])
  }

  cut(): void {
    this.stopped_forget()
    const in_hand = [...this.turn.requests, ...this.sent.values()]
    const hand = in_hand.filter(({ id }) => !this.stopped.has(id))
    const marked = hand
      .filter(({ id }) => !this.owned.has(id))
      .map(({ id }): WorkKept => {
        const cut = (this.cuts.get(id) ?? 0) + 1
        return cut > cuts_max ? { id } : { id, cut }
      })
    this.keep(hand.map(({ id }) => id), marked)
    for (const request of hand) this.recovering.set(request.id, { request })
    this.hand_clear()
    assert(!this.busy(), 'nothing is in the hand of an agent that was stopped')
  }

  returned(): HostAction[] {
    const looked = [...this.recovering].flatMap(([id, { key }]): HostAction[] =>
      key === undefined ? [{ kind: 'recall', id }] : [],
    )
    return [...looked, ...this.released()]
  }

  private hand_clear() {
    this.sent.clear()
    this.turn = { phase: 'idle', requests: [] }
    this.sender = null
    this.steps.clear()
    this.helping = false
    this.rebounds.clear()
    this.after_stop.clear()
    this.stopped.clear()
    this.saved_work.clear()
    this.said.clear()
    this.spoken.clear()
    this.asking.clear()
    this.cut_with_stopped.clear()
    this.worded.clear()
    this.waited.clear()
    this.let_in.clear()
    this.prose = null
    this.resting = false
    this.asks.clear()
  }

  gone(message: string): Ack[] {
    const held = this.holding()
    const failed = held.filter(id => !this.stopped.has(id)).map((id): Ack =>
      ({ kind: 'ack', id, state: 'failed', message }),
    )
    this.keep(held, failed.map(answer => ({ id: answer.id, answer })))
    this.recovering.clear()
    this.held.length = 0
    this.hand_clear()
    this.owned.clear()
    const had_cuts = this.cuts.size > 0
    this.cuts.clear()
    if (had_cuts) this.write_kept(this.kept)
    return failed
  }

  private refused(uuid: string, message: Record<string, unknown>): HostAction[] | null {
    const request = this.sent.get(uuid)
    if (request === undefined) return null

    this.sent.delete(uuid)
    const { id } = request
    if (this.stopped.delete(id)) {
      if (!this.owned.has(id)) this.remember_finished(id)
      this.keep([id])
      if (this.turn.phase === 'idle' && this.sent.size === 0) this.sender = null
      return this.released()
    }

    const words = typeof message.result === 'string' ? message.result : ''
    const answer: Ack = {
      kind: 'ack',
      id,
      state: 'failed',
      message: answer_text(words, true),
    }
    this.keep([id], this.owned.has(id) ? [] : [{ id, answer }])
    if (this.turn.phase === 'idle' && this.sent.size === 0) this.sender = null
    return [answer, ...this.released()]
  }

  private taken(uuid: string): HostAction[] {
    const request = this.sent.get(uuid)

    if (request === undefined) return []

    const { id } = request
    this.sent.delete(uuid)
    if (this.turn.phase === 'idle') {
      this.turn = { phase: 'running', requests: [] }
      this.agent_waits.clear()
      this.after_stop.delete(id)
    }
    this.turn.requests.push(request)

    if (this.stopped.has(id)) {
      if (this.turn.phase === 'interrupting') return []

      for (const one of this.turn.requests) {
        if (!this.stopped.has(one.id)) this.saved_work.add(one.id)
      }

      this.turn.phase = 'interrupting'
      return [interrupt(this.uuid())]
    }

    if (this.turn.phase === 'interrupting' && !this.owned.has(id)) {
      this.saved_work.add(id)
    }

    const first = this.turn.requests.find(one => !this.owned.has(one.id))?.id
    if (first === undefined) return []
    const last = this.last_turn.get(id)
    if (last !== undefined && last !== first && !this.owned.has(id)) {
      this.rebounds.add(id)
    }
    this.last_turn.set(id, first)
    const rebound = (first === id ? false : this.rebounds.has(id)) ||
      this.rebounds.has(first)
    return [
      {
        kind: 'ack',
        id,
        state: 'working',
        turn: { id: first, part: 'active' },
        ...(first !== id && rebound ? { rebind: true as const } : {}),
      },
      ...this.paused(),
    ]
  }

  private is_after_stop(id: string, stopped_turn: ReadonlySet<string>): boolean {
    if (this.stopped.has(id)) return false
    const owners = this.after_stop.get(id)
    return owners !== undefined && [...owners].some((owner) => stopped_turn.has(owner))
  }

  private rebound(id: string) {
    return this.rebounds.has(id) ? { rebind: true as const } : {}
  }

  private active_id(): string | undefined {
    const open = this.turn.requests.filter((one) => !this.stopped.has(one.id))
    return (open.filter((one) => !this.owned.has(one.id)).at(-1) ?? open.at(-1))?.id
  }

  heartbeat(message: string): HostAction[] {
    const id = this.active_id()
    const text = status_line(message)

    if (id === undefined || this.naming || text === '' || text === this.said.get(id)) return []

    this.said.set(id, text)
    return this.outward([{ kind: 'ack', id, state: 'working', message: text }])
  }

  private words_reach_all(): void {
    for (const { id } of this.turn.requests) this.worded.add(id)
  }

  private words_before(message: Record<string, unknown>): HostAction[] {
    const id = this.active_id()
    if (id === undefined || this.naming || typeof message.parent_tool_use_id === 'string') return []

    const own = message.message as { content?: unknown; id?: unknown } | undefined
    if (typeof own?.id !== 'string') return []

    const blocks = Array.isArray(own.content) ? own.content : []
    if (blocks.some((block) => block?.type === 'tool_use')) {
      const told = this.prose
      this.prose = null
      if (told === null || this.stopped.has(told.id)) return []
      if (!this.turn.requests.some((one) => one.id === told.id)) return []
      this.spoken.set(told.id, told.text)
      return [{ kind: 'ack', id: told.id, state: 'working', said: answer_text(told.text, false) }]
    }

    const text = blocks
      .flatMap((block) => block?.type === 'text' && typeof block.text === 'string'
        ? [block.text.trim()] : [])
      .filter((part) => part !== '').join('\n\n')
    if (text === '') return []

    const earlier = this.prose?.id === id ? `${this.prose.text}\n\n` : ''
    this.prose = { id, text: `${earlier}${text}` }
    this.words_reach_all()
    return []
  }

  private spoke(message: Record<string, unknown>): HostAction[] {
    const id = this.active_id()
    const text = typeof message.text === 'string' ? message.text.trim() : ''

    if (id === undefined || this.naming || text === '') return []

    this.words_reach_all()

    return [{ kind: 'ack', id, state: 'working', said: answer_text(text, false) }]
  }

  private stepped(message: Record<string, unknown>): HostAction[] {
    const id = this.active_id()

    if (id === undefined || this.naming) return []

    const content = (message.message as { content?: unknown } | undefined)?.content
    const blocks = Array.isArray(content) ? content : []
    const actions: HostAction[] = []

    const raw_tool = blocks.some(
      (block) =>
        block &&
        typeof block === 'object' &&
        block.type === 'tool_use' &&
        typeof (block as { line?: unknown }).line !== 'string',
    )
    if (raw_tool) {
      const prose = blocks
        .filter(
          (block): block is { type: 'text'; text: string } =>
            Boolean(block) &&
            typeof block === 'object' &&
            (block as { type?: unknown }).type === 'text' &&
            typeof (block as { text?: unknown }).text === 'string',
        )
        .map((block) => block.text.trim())
        .filter((part) => part !== '')
        .join('\n\n')
      if (prose !== '' && prose !== this.spoken.get(id)) {
        this.spoken.set(id, prose)
        this.words_reach_all()
        actions.push({ kind: 'ack', id, state: 'working', said: answer_text(prose, false) })
      }
    }

    for (const block of blocks) {
      if (!block || typeof block !== 'object' || block.type !== 'tool_use') continue

      const input = (block.input ?? {}) as Record<string, unknown>
      const step =
        typeof block.line === 'string'
          ? status_text(block.line)
          : step_text(String(block.name), input)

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
      const failed = message.is_error === true || message.subtype !== 'success'
      const named: HostAction = { kind: 'named', name: failed ? '' : (name_from(words) ?? '') }
      return this.naming_echoed ? [named] : [{ kind: 'unechoed' }, named]
    }

    const turn = this.turn.requests.map(request => request.id)
    const interrupted = this.turn.phase === 'interrupting'
    const stopped_turn = new Set(
      this.turn.requests.filter(({ id }) => this.stopped.has(id)).map(({ id }) => id),
    )
    const after_requests = interrupted
      ? this.turn.requests.filter(({ id }) => this.is_after_stop(id, stopped_turn))
      : []
    const after = message.subtype !== 'success' ? after_requests : []
    const after_ids = new Set(after.map(({ id }) => id))

    const pausing = this.turn.phase === 'pausing' && message.subtype !== 'success'
    const waiting = pausing ? this.turn.requests.filter(({ id }) => !this.stopped.has(id)) : []
    const unanswered = this.unanswered().map(({ id }) => id)
    const first = turn.find(one => !this.owned.has(one))
    const turn_requests = this.turn.requests
    this.turn = { phase: 'idle', requests: [] }
    this.steps.clear()
    if (this.sent.size === 0) this.sender = null
    const open = turn.filter((id) => !this.stopped.has(id) && !after_ids.has(id))
    const cut_short = interrupted && message.subtype !== 'success'
    const kept_asks = new Set(interrupted
      ? unanswered.filter((id) => open.includes(id) && !(cut_short && this.saved_work.has(id)))
      : [])
    const whole = message.subtype === 'success'
      ? after_requests.filter(({ id }) => this.worded.has(id)).map(({ id }) => id) : []
    const saved = open.filter((id) =>
      kept_asks.has(id) || (cut_short && this.saved_work.has(id)) ||
      (interrupted && this.owned.has(id) && !whole.includes(id)))
    const saved_requests = turn_requests.filter(({ id }) => saved.includes(id))
    const aside = new Set(waiting.map(({ id }) => id))

    const kept_before = turn_requests.filter(({ id }) => this.asking.get(id) === 'stopped')
    this.forget_progress(turn, aside, kept_asks)

    if (waiting.length > 0) return [...this.set_aside(waiting), ...this.released()]

    if (turn.length === 0) return [...unasked_question(message, words), ...this.released()]

    const answered = [
      ...this.answered(open.filter((id) => !saved.includes(id) && !whole.includes(id)),
        interrupted, message, words, first, [...after_requests, ...kept_before]),
      ...this.answered(whole, false, message, words, first, []),
    ]
    this.keep(turn, [
      ...answered.flatMap(answer =>
        this.owned.has(answer.id) ? [] : [{ id: answer.id, answer }],
      ),
      ...after.filter(({ id }) => !this.owned.has(id)).map(({ id }) => ({ id })),
      ...saved.filter((id) => !this.owned.has(id))
        .map((id) => this.paused_kept(id)),
    ])
    if (after.length > 0) {
      const handed = this.handed_anew(after)
      this.held.unshift(...saved_requests)
      return [...answered, ...handed]
    }
    this.held.unshift(...saved_requests)
    return [...answered, ...this.released()]
  }

  private handed_anew(cut: readonly HostRequest[]): HostAction[] {
    assert(this.turn.phase === 'idle', 'only what an ended turn held is handed anew')
    this.held.unshift(...cut)
    for (const { id } of cut) this.cut_with_stopped.add(id)
    return this.released()
  }

  private forget_progress(
    turn: readonly string[],
    aside: ReadonlySet<string>,
    kept_asks: ReadonlySet<string>,
  ): void {
    assert(this.turn.phase === 'idle', 'only an ended turn forgets its progress')
    this.prose = null

    for (const id of turn) {
      this.said.delete(id)
      this.spoken.delete(id)
      this.after_stop.delete(id)
      this.saved_work.delete(id)
      this.waited.delete(id)
      this.let_in.delete(id)
      if (!aside.has(id)) {
        this.asking.delete(id)
        this.worded.delete(id)
      }
      if (kept_asks.has(id)) this.asking.set(id, 'stopped')
      if (this.stopped.delete(id) && !this.owned.has(id)) this.remember_finished(id)
    }

    assert(this.said.size === 0 && this.spoken.size === 0, 'an ended turn leaves no progress state')
  }

  private set_aside(requests: readonly HostRequest[]): Ack[] {
    assert(this.turn.phase === 'idle', 'only a turn that has ended is set aside')
    this.held.unshift(...requests)
    const ids = requests.map(({ id }) => id).filter((id) => !this.owned.has(id))
    this.keep(ids, ids.map((id) => this.paused_kept(id)))
    const work = this.resting
      ? 'Taking up its new thinking level.'
      : this.letting_in() && this.person_waiting().length === 0
        ? 'Paused: agents who waited go first.'
        : `Paused: ${this.person() ?? 'a person'} goes first.`
    return ids.map((id) => ({
      kind: 'ack', id, state: 'working',
      message: this.asking.has(id) ? 'Answering you next.' : work,
    }))
  }

  private paused_kept(id: string): WorkKept {
    const cut = this.cuts.get(id) ?? 0
    return cut === 0 ? { id, cut: 0 } : { id, cut, paused: true }
  }

  heard(action: Ack, status: number): void {
    if (status === 200 && this.kept.some(one => one.answer === action)) this.finish(action.id)
  }

  settled(id: string): void {
    if (this.held_all().includes(id) || !this.kept.some((one) => one.id === id)) return

    this.finish(id)
  }

  settled_absent(present: ReadonlySet<string>): void {
    for (const one of [...this.kept]) {
      if (!present.has(one.id) && !this.held_all().includes(one.id)) this.finish(one.id)
    }
  }

  private answered(
    open: readonly string[],
    interrupted: boolean,
    message: Record<string, unknown>,
    words: string,
    first: string | undefined,
    plainly_stopped: readonly HostRequest[],
  ): Ack[] {
    if (open.length === 0) return []

    if (interrupted) {
      const open_rebound = first !== undefined && this.rebounds.has(first)
      const plain = new Set(plainly_stopped.map(({ id }) => id))
      return open.map((id) => ({
        kind: 'ack',
        id,
        state: 'failed',
        message: plain.has(id) ? stopped_message : stopped_along_message,
        ...(first && { turn: { id: first, part: 'stopped' as const } }),
        ...(open_rebound && first !== id ? { rebind: true as const } : this.rebound(id)),
      }))
    }

    const failed = message.is_error === true || message.subtype !== 'success'
    const answer = answer_text(words, failed)
    const open_rebound = first !== undefined && this.rebounds.has(first)

    const last = open.filter((id) => !this.owned.has(id)).at(-1) ?? open.at(-1)!
    return [
      ...open
        .filter((id) => id !== last)
        .map((id): Ack => ({
          kind: 'ack', id, state: 'updated', message: carried_message,
          ...(first && { turn: { id: first, part: 'carried' } }),
          ...(open_rebound && first !== id ? { rebind: true as const } : this.rebound(id)),
        })),
      {
        kind: 'ack', id: last, state: failed ? 'failed' : 'updated', message: answer,
        ...(first && { turn: { id: first, part: 'answer' } }),
        ...(open_rebound && first !== last ? { rebind: true as const } : this.rebound(last)),
      },
    ]
  }

  private released(): HostAction[] {
    if (this.busy() || this.resting || this.held.length === 0) return []

    const asking = this.held.filter(({ id }) => this.asking.has(id))
    const person = this.held.filter(personal)
    if (this.person_waiting().length > 0) this.let_in.clear()
    const agent = this.held.find(({ id }) => this.let_in.has(id))
    const handing = asking.length > 0 ? asking
      : agent !== undefined ? [agent]
      : person.length > 0 ? person : [this.held[0]!]
    const rest = this.held.filter((request) => !handing.includes(request))
    this.held.splice(0, this.held.length, ...rest)
    assert(handing.length > 0, 'a held request is released')
    return handing.map((request) => this.handed(request))
  }

  private person_waiting(): HostRequest[] {
    const theirs = this.held.filter((one) => this.from_person(one))
    if (!this.letting_in()) return theirs

    const aside = this.kept.filter((one) => one.paused === true || one.cut === 0)
    return theirs.filter(({ id }) => !aside.some((one) => one.id === id))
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

export const cut_note = [
  'You were stopped from outside while you had this request in hand. Your conversation was kept:',
  'go on from where it ends, and do not start over. The step you were in may or may not have',
  'happened, so check before you do it again. Commands and helpers you left running may have',
  'ended. If you had not begun this request, begin it now.',
].join(' ')

export const paused_note = [
  'You had begun this request when it was paused, for a message from the person or from agents,',
  'or a new thinking level. Go on from where you stopped, and do not start over. The step you',
  'were in may not have finished, and commands and helpers you left running may have ended: check',
  'before you go on. Your last answer has not been sent: give it whole, from its beginning.',
].join(' ')

export const steer_note = [
  'This came while you work. Answer it now, in words, before your next step: what you write',
  'reaches the board at once. Then go on with your work.',
].join(' ')

export const let_in_note = [
  'This waited while you worked, so your work was paused for it. Answer it now, in a few words,',
  'and end your turn: your work comes back to you after. Start no long work for it here: if it',
  'asks for some, say when you will do it. If other messages waited too, they come next.',
].join(' ')

export const after_stop_note = [
  'This came just as the person stopped your other work, and the turn it reached you in was cut',
  'short, so here it is again: it is one message, not two. Do not go on with what was stopped. Do',
  'what this asks, once: if you had begun it, go on from there.',
].join(' ')

const asking_notes = {
  late: [
    'This came while you worked and had no answer yet, so your work was paused for it. Answer it',
    'now, in words, and end your turn: your work comes back to you after.',
  ].join(' '),
  stopped: [
    'The person pressed Stop on the work you had in hand: it is over, so do not go on with it.',
    'This came while you worked and had no answer. Answer it in words, and start nothing new',
    'until they ask for it.',
  ].join(' '),
} as const

export const cut_own_note = [
  'You were stopped from outside, and your conversation was kept. Commands and helpers you left',
  'running have ended without their results reaching you. Check what became of them, start again',
  'any whose result you still need, and finish what you told the person you would do. Your answer',
  'to this message is said on the board, so keep it to what the person needs to know.',
].join(' ')

const person_spoke = (request: HostRequest) =>
  request.voice !== undefined ||
  request.transcript !== undefined ||
  request.take !== undefined ||
  request.takes !== undefined

const personal = (request: HostRequest) =>
  request.workflow === undefined &&
  request.guest_name === undefined &&
  request.asked_by === undefined &&
  (request.agent_sent !== true || person_spoke(request))

const from_agent = (request: HostRequest) =>
  request.asked_by !== undefined || (request.agent_sent === true && !person_spoke(request))

const pause_prefix = 'pause-'

export const pausing = (line: string): boolean =>
  String((JSON.parse(line) as { request_id?: unknown }).request_id).startsWith(pause_prefix)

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

export function request_sender(request: HostRequest, person: string | null): string {
  if (request.workflow !== undefined) return `${request.workflow.name}, a workflow,`
  if (request.guest_name !== undefined) return `${request.guest_name}, a guest,`
  if (request.asked_by === undefined) {
    return request.agent_sent === true && !person_spoke(request)
      ? 'An agent'
      : (person ?? 'The person')
  }
  if (request.asked_from === undefined) return `${request.asked_by}, an agent,`
  return `${request.asked_by}, an agent of board ${request.asked_from},`
}

function viewing_sentence(request: HostRequest, person: string | null): string | null {
  if (request.viewing_board === undefined) return null

  const label =
    request.viewing_board_name === undefined
      ? `board ${request.viewing_board}`
      : `board "${request.viewing_board_name}" (${request.viewing_board})`
  const viewed_page =
    request.viewing_page === undefined
      ? ''
      : request.viewing_page_name === undefined
        ? `, on ${request.viewing_page}`
        : `, on page "${request.viewing_page_name}" (${request.viewing_page})`
  const where =
    request.viewing_folder === undefined
      ? ''
      : ` Its folder is ${request.viewing_folder} (brief.md, AGENTS.md, pages/).`
  return (
    `${person ?? 'The person'} is currently viewing another board: ` +
    `${label}${viewed_page}.${where} ` +
    'Read it if this message refers to what they are viewing. ' +
    `Link shapes there as [words](board:${request.viewing_board} shape:a).`
  )
}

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

  const viewed = viewing_sentence(request, person)

  if (viewed !== null) parts.push(viewed)

  const carried: string[] = []

  if (request.voice !== undefined) {
    const sound = 'a recording of sound, such as music, not speech: listen, do not transcribe it'
    const speech = request.transcript === undefined ? 'a recording, not yet heard' : 'a recording'
    carried.push((request.voice as { raw?: unknown }).raw === true ? sound : speech)
  }

  if (request.crop !== undefined) carried.push('pictures')

  if (request.video !== undefined) carried.push('a video')

  if (request.selection !== undefined) carried.push('a selection of shapes')
  else if (request.include_sketch !== false && request.crop === undefined)
    carried.push('the sketch')

  const { hydrated, viewing_folder: _viewing_folder, gifs, ...raw } = request

  if (carried.length > 0) {
    parts.push(`It came with ${carried.join(', ')}. The request as the board sent it:`)
    parts.push(JSON.stringify(raw))
    if (gifs_told_valid(gifs)) parts.push(gifs_said(gifs, from))
  }

  if (hydrated !== undefined && hydrated !== '') parts.push(hydrated)

  return parts.join('\n\n')
}

const basename = (file: unknown) => (typeof file === 'string' ? file.split('/').pop() : '')

const code = (value: unknown) => `\`${String(value ?? '').replace(/`/gu, "'")}\``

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

  return status_text(said)
}

const color_sequence = /(?:\u001b\[|\u009b)[0-9;:?]*[ -/]*[@-~]/gu

function colors_stripped(value: string): string {
  return /[\u001b\u009b]/u.test(value) ? value.replace(color_sequence, '') : value
}

function status_text(value: string): string {
  const line = request_text_clean(colors_stripped(value).replace(/\r\n?/gu, '\n'))
    .replace(/\s+/gu, ' ')
    .trim()

  if (leaked_text(line)) return line

  if (line.length <= message_length_max) return line

  const safe_cut = (size: number) => {
    const cut = line.slice(0, Math.max(0, size))
    const last = cut.charCodeAt(cut.length - 1)
    return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut
  }

  let cut = safe_cut(message_length_max - 2)
  const open = (cut.match(/`/gu) ?? []).length % 2 === 1

  if (open) return `${cut}…\``

  const tail_of = (at: number) => {
    const next = line.codePointAt(at)
    return next === undefined ? '…' : `${String.fromCodePoint(next)}…`
  }
  let tail = tail_of(cut.length)

  if (cut.length + tail.length > message_length_max) {
    cut = safe_cut(message_length_max - tail.length)
    tail = tail_of(cut.length)
  }

  return `${cut}${tail}`
}

function status_line(message: string): string {
  const clean = request_text_clean(colors_stripped(message)).trim()
  if (leaked_text(clean)) return clean
  if (clean.length <= message_length_max) return clean
  let text = ''
  for (const character of clean) {
    if (text.length + character.length > message_length_max) break
    text += character
  }
  return text
}

export function answer_text(words: string, failed: boolean): string {
  const clean = request_text_clean(
    colors_stripped(words)
      .replace(/\r\n?/gu, '\n')
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/gu, ''),
  ).trim()
  const said =
    clean === '' ? (failed ? 'Stopped without an answer.' : 'Done.')
    : leaked_text(clean) ? private_credential_refusal
    : clean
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

function unasked_question(message: Record<string, unknown>, words: string): HostAction[] {
  if (message.is_error === true || message.subtype !== 'success') return []

  const text = answer_text(answer_titled(words).body, false)
  if (answer_asks(text) === null) return []

  assert(text !== '', 'a question has words')
  return [{ kind: 'say', text }]
}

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
