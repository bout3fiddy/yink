// What the host does between a board and the Claude Code it runs, with no clock, process or
// network of its own: each thing that happens goes in, and what to do about it comes out. The
// person's requests are handed to Claude as they come, even mid-turn, so a second message
// steers the work in hand; one from someone else, such as another agent asking, waits for the
// turn to end and has a turn of its own. The person never waits for such a turn: it is paused
// once its step in hand has ended, and goes on after theirs. Claude's steps become the request's
// work line; its last words are the answer. A request the person stops ends the turn it is in.

import type { ThinkingWanted } from '../shared/agent_models'
import { assert } from '../shared/assert'
import { member_id_valid, member_label_valid } from '../shared/board_member'
import { helpers_of_tasks } from '../shared/agent_helpers'
import { address_set, addressed_to } from '../shared/addressed'
import { gifs_said, gifs_told_valid } from '../shared/gifs'
import { lane_of, type Joined, type Who } from '../shared/board_news'
import {
  type Turn,
  carried_message,
  message_length_max,
  reply_text_valid,
  reply_size_bytes_max,
  request_text_clean,
  type WorkflowMark,
} from '../shared/whiteboard'

type Ack = Extract<HostAction, { kind: 'ack' }>

// Written before handing work over, then replaced with the answer before sending it. Work the
// agent was stopped in from outside is marked with how many times it has been cut so; work
// paused for the person is marked too, with none when nothing has cut it.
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

// An agent stopped from outside goes on with a request this many times by itself. Stopped in it
// once more, the person is asked: the request itself may be what stops it.
export const cuts_max = 3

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

  // Another board (and page) the person was viewing when they sent this message, plus its local
  // board folder if one exists on disk.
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

  // Set when a guest wrote it and the person let it through.
  guest_name?: string

  workflow?: WorkflowMark

  agent_sent?: true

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
]

export type ListenerGone = { code: number | null; reason: string; ran_ms: number }

export function relisten_after(gone: ListenerGone, waited_ms: number): number | null {
  assert(gone.ran_ms >= 0, 'a listener ran for a while')
  assert(waited_ms >= 0 && waited_ms <= relisten_ms_max, 'the last wait was within its bounds')

  if (listener_reasons_final.includes(gone.reason)) return null

  // A listener can spend its whole lifetime waiting for the server to come back.
  if (waited_ms === 0) return relisten_ms_first
  if (gone.reason !== 'daemon_gone' && gone.ran_ms >= relisten_ms_max) return relisten_ms_first

  return Math.min(waited_ms * 2, relisten_ms_max)
}

// A program nobody here ended was stopped from outside: it is started again at once, in its own
// conversation. One that keeps ending soon after it starts cannot work, and is let go as before.
// How many times in a row it has come back, or null when it is not to.
export const return_ms_short = 60_000
export const returns_max = 3

export function returns_after(returns: number, ran_ms: number): number | null {
  assert(ran_ms >= 0, 'a program ran for a while')
  assert(returns >= 0 && returns <= returns_max, 'the returns before this were bounded')

  if (ran_ms >= return_ms_short) return 1
  return returns < returns_max ? returns + 1 : null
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
  | { phase: 'idle'; requests: [] }
  | { phase: 'running' | 'interrupting' | 'pausing'; requests: HostRequest[] }

export class HostCore {
  // Handed to Claude and not yet taken into a turn, by the uuid of the message that carried it.
  private readonly sent = new Map<string, HostRequest>()

  // Taken into the turn now running, in the order they were taken.
  private turn: RunningTurn = { phase: 'idle', requests: [] }

  // Only the person can have several requests in hand. A guest or another agent has one
  // turn to itself, including while its first message still awaits an echo.
  private sender: 'person' | 'guest' | { agent: string } | null = null
  private readonly held: HostRequest[] = []

  // The steps of the turn in hand that have begun and not ended, by their ids.
  private readonly steps = new Set<string>()

  // Whether helpers of the agent's are at work: an interrupt would end them, their work lost.
  private helping = false
  private readonly stopped = new Set<string>()
  private readonly saved_work = new Set<string>()
  // Requests whose final outcome the board already holds, so a stale delivery never re-runs them.
  private readonly finished = new Set<string>()
  private readonly said = new Map<string, string>()
  private readonly spoken = new Map<string, string>()
  private kept: readonly WorkKept[]
  // Waiting for the vendor's run, then for the person's choice under its question key.
  private readonly recovering = new Map<string, { request: HostRequest; key?: string }>()

  // How many times each request in hand was cut, for as long as it is in hand.
  private readonly cuts = new Map<string, number>()
  private readonly rebounds = new Set<string>()
  private readonly after_stop = new Map<string, ReadonlySet<string>>()

  private naming = false
  private naming_echoed = false

  // The host's own messages in hand, by the id the host gave each: none is a request of the
  // board's, so the board is told nothing of them but their answers.
  private readonly owned = new Set<string>()
  private readonly asks = new Map<string, { request_id: string; input: Record<string, unknown> }>()

  // What the agent is told of the board with a request, after its words: the board's brief with
  // the first, and the note of each page it has not been told of yet. None by default.
  // An agent that can only be stopped by ending its program is not paused.
  constructor(
    private readonly uuid: () => string,
    private readonly context: (request: HostRequest) => string | null = () => null,
    private readonly person: () => string | null = () => null,
    private readonly store?: WorkStore,
    private readonly pauses = true,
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

  // Replace all the records of a turn together. Without a store they live for this host alone.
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
    this.after_stop.delete(id)
    this.finished.delete(id)
    this.finished.add(id)
    if (this.finished.size > work_kept_max) {
      this.finished.delete(this.finished.keys().next().value!)
    }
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
    if (this.stopped.has(id) || this.finished.has(id)) return []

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

    // Its conversation holds what the agent had done, so it goes on, and nobody is asked.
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
    if (sender !== null && (sender !== 'person' || !personal(request))) {
      this.held.push(request)

      // The person's message held while the agent answers another agent says whose.
      if (typeof sender !== 'object' || !personal(request)) return [...actions, ...this.paused()]

      const message = this.pauses && !this.helping
        ? `Pausing ${sender.agent}'s work for you.`
        : `Answering ${sender.agent} first.`
      return [...actions.map(action => ({ ...action, message })), ...this.paused()]
    }

    return this.outward([...actions, this.handed(request)])
  }

  // The person's message goes before the work of anyone else: that turn is interrupted, once no
  // step or helper of it is at work, so none is left half done (formal/Turns.tla, Pausing).
  private paused(): HostAction[] {
    if (!this.pauses || this.sender === null || this.sender === 'person') return []

    if (this.turn.phase !== 'running' || this.steps.size > 0 || this.helping) return []

    if (!this.held.some((one) => personal(one) && !this.owned.has(one.id))) return []

    this.turn.phase = 'pausing'
    return [interrupt(this.uuid())]
  }

  // A helper's own steps are part of the step that asked it.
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
    const uuid = this.uuid()
    this.sent.set(uuid, request)
    this.sender = request.asked_by !== undefined ? { agent: request.asked_by }
      : request.workflow !== undefined ? { agent: `workflow ${request.workflow.name}` }
      : request.guest_name !== undefined ? 'guest'
      : request.agent_sent === true ? { agent: 'an agent' }
      : 'person'

    if (this.owned.has(request.id)) return { kind: 'write', line: user_line(uuid, request.text!) }

    const told = this.context(request)
    const words = request_words(request, this.person())
    const note = cut === undefined ? null : paused ? paused_note : cut_note
    const parts = [words, note, told]
    const text = parts.filter((part) => part !== null).join('\n\n')
    return { kind: 'write', line: user_line(uuid, text) }
  }

  // Each line Claude prints, parsed.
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
      return this.outward(this.stepped(message))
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

  // The person stopped a request on the board. The board has ended it already.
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
    return [...this.sent.values(), ...this.turn.requests].map(request => request.id)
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
    return this.sender !== null
  }

  unheard(): Ack[] {
    return this.kept.flatMap((one) =>
      one.answer === undefined
        ? []
        : [{ kind: 'ack', id: one.id, state: 'received' as const }, one.answer],
    )
  }

  // A finished answer is kept until the board has it: the host may not leave without leaving
  // a way for it to be delivered.
  owes(): boolean {
    return this.kept.some((one) => one.answer !== undefined)
  }

  // Recovery, kept work or an unacknowledged answer holds the host open: it cannot sleep or
  // retire while it still owes the board work or an answer.
  idle(): boolean {
    return !this.busy() && this.recovering.size === 0 && this.kept.length === 0
  }

  // The supervisor replaced a silent engine. The listener stays up, so there may be no
  // redelivery. Recover even an unechoed message, but hand waiting senders over as usual.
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

  // What the person stopped has ended on the board already: it is never taken up again.
  private stopped_forget() {
    for (const id of this.stopped) {
      if (!this.owned.has(id)) this.remember_finished(id)
    }
    this.keep([...this.stopped])
  }

  // The agent was stopped from outside, and its conversation is kept. The requests in hand are
  // marked on disk before anything else, so whichever host opens that conversation next, this one
  // or its successor, goes on with them (formal/Claims.tla, Cut).
  cut(): void {
    this.stopped_forget()
    const in_hand = [...this.turn.requests, ...this.sent.values()]
    const hand = in_hand.filter(({ id }) => !this.owned.has(id) && !this.stopped.has(id))
    const marked = hand.map(({ id }): WorkKept => {
      const cut = (this.cuts.get(id) ?? 0) + 1
      return cut > cuts_max ? { id } : { id, cut }
    })
    this.keep(hand.map(({ id }) => id), marked)
    for (const request of hand) this.recovering.set(request.id, { request })
    for (const request of in_hand) this.owned.delete(request.id)
    this.hand_clear()
    assert(!this.busy(), 'nothing is in the hand of an agent that was stopped')
  }

  // The same host opens the conversation again: each request cut is looked up as any whose end
  // is not known, and what waited behind them is handed over.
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
    this.asks.clear()
  }

  // The program exited. This host is leaving, but a crash before it tells the board must
  // leave a successor the same failures, including for requests still waiting their turn.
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

    const first = this.turn.requests.find(one => !this.owned.has(one.id))?.id
    if (first === undefined) return []
    return [
      {
        kind: 'ack',
        id,
        state: 'working',
        turn: { id: first, part: 'active' },
        ...(first === id ? {} : this.rebound(id)),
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

  // A periodic heartbeat from the host while a long-running child job keeps the engine quiet.
  heartbeat(message: string): HostAction[] {
    const id = this.turn.requests.filter(one => !this.stopped.has(one.id)).at(-1)?.id
    const text = message.trim()

    if (id === undefined || this.naming || text === '' || text === this.said.get(id)) return []

    this.said.set(id, text)
    return this.outward([{ kind: 'ack', id, state: 'working', message: text }])
  }

  // A progress update belongs to the newest request in this turn.
  private spoke(message: Record<string, unknown>): HostAction[] {
    const id = this.turn.requests.filter(one => !this.stopped.has(one.id)).at(-1)?.id
    const text = typeof message.text === 'string' ? message.text.trim() : ''

    if (id === undefined || this.naming || text === '') return []

    return [{ kind: 'ack', id, state: 'working', said: answer_text(text, false) }]
  }

  private stepped(message: Record<string, unknown>): HostAction[] {
    const id = this.turn.requests.filter(one => !this.stopped.has(one.id)).at(-1)?.id

    if (id === undefined || this.naming) return []

    const content = (message.message as { content?: unknown } | undefined)?.content
    const blocks = Array.isArray(content) ? content : []
    const actions: HostAction[] = []

    // Claude Code writes mid-turn progress updates as text blocks alongside a tool_use block.
    // Bridges that already emit their own `said` messages set `line` on tool_use, so skip those.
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
        actions.push({ kind: 'ack', id, state: 'working', said: answer_text(prose, false) })
      }
    }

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
      const failed = message.is_error === true || message.subtype !== 'success'
      const named: HostAction = { kind: 'named', name: failed ? '' : (name_from(words) ?? '') }
      return this.naming_echoed ? [named] : [{ kind: 'unechoed' }, named]
    }

    const turn = this.turn.requests.map(request => request.id)
    const interrupted = this.turn.phase === 'interrupting'
    const stopped_turn = new Set(
      this.turn.requests.filter(({ id }) => this.stopped.has(id)).map(({ id }) => id),
    )
    const after = interrupted && message.subtype !== 'success'
      ? this.turn.requests.filter(({ id }) => this.is_after_stop(id, stopped_turn))
      : []
    const after_ids = new Set(after.map(({ id }) => id))

    // A turn that ended by itself before it could be paused is answered as any other.
    const pausing = this.turn.phase === 'pausing' && message.subtype !== 'success'
    const waiting = pausing ? this.turn.requests.filter(({ id }) => !this.stopped.has(id)) : []
    const first = turn.find(one => !this.owned.has(one))
    const turn_requests = this.turn.requests
    this.turn = { phase: 'idle', requests: [] }
    this.steps.clear()
    if (this.sent.size === 0) this.sender = null
    const open = turn.filter((id) => !this.stopped.has(id) && !after_ids.has(id))
    const saved = interrupted && message.subtype !== 'success'
      ? open.filter((id) => this.saved_work.has(id))
      : []
    const saved_requests = turn_requests.filter(({ id }) => saved.includes(id))

    for (const id of turn) {
      this.said.delete(id)
      this.spoken.delete(id)
      this.after_stop.delete(id)
      this.saved_work.delete(id)
      if (this.stopped.delete(id) && !this.owned.has(id)) this.remember_finished(id)
    }

    assert(this.said.size === 0 && this.spoken.size === 0, 'an ended turn leaves no progress state')

    if (waiting.length > 0) return [...this.set_aside(waiting), ...this.released()]

    const answered = this.answered(
      open.filter((id) => !saved.includes(id)), interrupted, message, words, first,
    )
    this.keep(turn, [
      ...answered.flatMap(answer =>
        this.owned.has(answer.id) ? [] : [{ id: answer.id, answer }],
      ),
      ...after.filter(({ id }) => !this.owned.has(id)).map(({ id }) => ({ id })),
      ...saved.filter((id) => !this.owned.has(id))
        .map((id) => this.paused_kept(id)),
    ])
    this.held.unshift(...after)
    if (after.length > 0) {
      const handed = this.released()
      this.held.unshift(...saved_requests)
      return [...answered, ...handed]
    }
    this.held.unshift(...saved_requests)
    return [...answered, ...this.released()]
  }

  // Work paused for the person waits ahead of any other agent's. It is marked on disk, so that a
  // host started again before then goes on with it as this one would.
  private set_aside(requests: readonly HostRequest[]): Ack[] {
    assert(this.sender === null, 'only a turn that has ended is set aside')
    this.held.unshift(...requests)
    this.keep(
      requests.map(({ id }) => id),
      requests.map(({ id }) => this.paused_kept(id)),
    )
    const message = `Paused: ${this.person() ?? 'a person'} goes first.`
    return requests.map(({ id }) => ({ kind: 'ack', id, state: 'working', message }))
  }

  private paused_kept(id: string): WorkKept {
    const cut = this.cuts.get(id) ?? 0
    return cut === 0 ? { id, cut: 0 } : { id, cut, paused: true }
  }

  // The board took an answer: remember it as finished so a stale delivery is never run again,
  // and drop its kept copy. One it did not take, a failure or a refusal, stays owed.
  heard(action: Ack, status: number): void {
    if (status === 200 && this.kept.some(one => one.answer === action)) this.finish(action.id)
  }

  // The board's chat already holds a final outcome for a request we kept an obligation for: drop
  // the kept record so a lost 200 followed by a 409 retry does not hold the host open forever.
  settled(id: string): void {
    if (this.held_all().includes(id) || !this.kept.some((one) => one.id === id)) return

    this.finish(id)
  }

  // A complete chat read names every request the board still holds. Kept work for a request no
  // longer there ended and was retired while this host slept, so it is not owed.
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
  ): Ack[] {
    if (open.length === 0) return []

    if (interrupted) {
      return open.map((id) => ({
        kind: 'ack',
        id,
        state: 'failed',
        message: stopped_along_message,
        ...(first && { turn: { id: first, part: 'stopped' as const } }),
        ...this.rebound(id),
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
          ...this.rebound(id),
        })),
      {
        kind: 'ack', id: last, state: failed ? 'failed' : 'updated', message: answer,
        ...(first && { turn: { id: first, part: 'answer' } }),
        ...this.rebound(last),
      },
    ]
  }

  // Once Claude has nothing in hand, what was held is handed to it: the person's messages first
  // and together, however long another agent has waited; else the oldest agent's request alone,
  // so that none is left over to run a turn of its own while the person's next one waits.
  private released(): HostAction[] {
    if (this.busy() || this.held.length === 0) return []

    const person = this.held.filter(personal)
    const handing = person.length > 0 ? person : [this.held[0]!]
    const rest = this.held.filter((request) => !handing.includes(request))
    this.held.splice(0, this.held.length, ...rest)
    assert(handing.length > 0, 'a held request is released')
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

// Told with a request the agent was stopped in, after the person's words.
export const cut_note = [
  'You were stopped from outside while you had this request in hand. Your conversation was kept:',
  'go on from where it ends, and do not start over. The step you were in may or may not have',
  'happened, so check before you do it again. Commands and helpers you left running may have',
  'ended. If you had not begun this request, begin it now.',
].join(' ')

// Told with a request whose work was paused for the person's message, when it goes on.
export const paused_note = [
  'You had begun this request when a message from the person came first, which paused it. Go on',
  'from where you stopped, and do not start over: the steps that ended are done, and commands',
  'you left running may still run. No words of your answer have been sent: give it whole, from',
  'its beginning, even if you had begun to write it.',
].join(' ')

// Told alone, when the agent was stopped with no request in hand and work of its own going on.
export const cut_own_note = [
  'You were stopped from outside, and your conversation was kept. Commands and helpers you left',
  'running have ended without their results reaching you. Check what became of them, start again',
  'any whose result you still need, and finish what you told the person you would do. Your answer',
  'to this message is said on the board, so keep it to what the person needs to know.',
].join(' ')

const personal = (request: HostRequest) =>
  request.workflow === undefined &&
  request.guest_name === undefined &&
  request.asked_by === undefined &&
  request.agent_sent !== true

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
  if (request.workflow !== undefined) return `${request.workflow.name}, a workflow,`
  if (request.guest_name !== undefined) return `${request.guest_name}, a guest,`
  if (request.asked_by === undefined) {
    return request.agent_sent === true ? 'An agent' : (person ?? 'The person')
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

  const viewed = viewing_sentence(request, person)

  if (viewed !== null) parts.push(viewed)

  const carried: string[] = []

  if (request.voice !== undefined) {
    const sound = 'a recording of sound, such as music, not speech: listen, do not transcribe it'
    const speech = request.transcript === undefined ? 'a recording, not yet heard' : 'a recording'
    carried.push((request.voice as { raw?: unknown }).raw === true ? sound : speech)
  }

  if (request.crop !== undefined) carried.push('pictures')

  // Something the person filmed or chose: saved with whiteboard-video, and seen with its tools.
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
  const clean = request_text_clean(
    words.replace(/\r\n?/gu, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/gu, ''),
  ).trim()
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
