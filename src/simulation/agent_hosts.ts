// Several agent hosts on one board, each the real HostCore, all answering through the real
// BoardEvents, with every clock and chance under one seed. Each host's Claude is a fake engine:
// it echoes each message it takes, works a turn of random length, and sometimes asks another
// agent and waits for the answer inside its turn, as `whiteboard-ask --wait` does. The person
// sends messages and stops them; a host sends messages of its own. What must hold:
//
//   Ends            Every request ends, and within a bound.
//   Person first    A person's message waits behind at most one turn spent on another agent's
//                   question.
//   Right place     An answer goes under the request the turn was for, and no other.
//   No ring         No agents wait on one another's answers round a ring: such an ask is
//                   refused, by `ask_waits_on_asker` as `ask_route` uses it.
//   Busy            The host says it is busy whenever its engine runs a turn.

import { carried_message, stopped_along_message, HostCore } from '../cli/agent_host_core'
import type { HostAction, HostRequest } from '../cli/agent_host_core'
import { ask_waits_on_asker, type AgentPlace, type Holding } from '../server/ask_waits'
import { BoardEvents } from '../server/board_events'
import { assert } from '../shared/assert'
import type { BoardMember } from '../shared/board_member'
import { Prng } from './prng'
import { SimulatedDisk } from './simulated_disk'
import { globals_install, VirtualTime } from './virtual_time'

export type Waits = (asker: AgentPlace, asked: AgentPlace, held: Holding) => boolean

export type HostsOptions = {
  readonly seed: number
  readonly agents_count: number
  readonly minutes: number
  readonly waits?: Waits
}

export const hosts_stats_zero = {
  person_messages: 0,
  person_stops: 0,
  host_own: 0,
  host_says: 0,
  turns: 0,
  question_turns: 0,
  carried: 0,
  asks: 0,
  asks_answered: 0,
  asks_timed_out: 0,
  asks_refused_waiting: 0,
  asks_refused_deep: 0,
  person_held_behind_question: 0,
  question_turns_paused: 0,
}
export type HostsStats = typeof hosts_stats_zero

export type HostsRun = {
  readonly stats: HostsStats
  readonly violations: readonly string[]
  readonly trace_hash: string
}

const board = 'b'.repeat(16)
const hash = 'a'.repeat(16)
const labels = ['Alder', 'Birch', 'Cedar', 'Daisy', 'Elder', 'Fern']
const tick_ms = 250
const turn_ms = [2_000, 20_000] as const
const wait_ms = [5_000, 120_000] as const

// No request may take longer than this, from sent to ended: a turn, a wait for an answer in
// it, a turn on another agent's question first, and room for the chain of asks under it.
export const request_bound_ms = 15 * 60_000

// The board is left alone this long after the last thing the person does, for all to end.
const drain_ms = 2 * request_bound_ms

// An agent asks one thing at a time.
const ask_step = 'ask'

type Line = { readonly uuid: string; readonly text: string }
type Blocked = { readonly event: string; readonly to: Agent; readonly until_ms: number }
type Turn = {
  readonly started_ms: number
  end_ms: number
  readonly ids: string[]
  question: boolean
  ask_at_ms: number | null
  blocked: Blocked | null
  interrupted: boolean
}
type Agent = {
  readonly member: BoardMember
  readonly core: HostCore
  readonly pending: Line[]
  turn: Turn | null
  readonly delivered: Set<string>

  // When each of the person's requests reached the host, until its turn takes it.
  readonly arrived: Map<string, number>
  readonly question_turns: { start_ms: number; end_ms: number }[]
}

export function simulate_hosts(options: HostsOptions): HostsRun {
  assert(options.agents_count >= 2 && options.agents_count <= labels.length, 'a few agents')
  const time = new VirtualTime()
  const prng = new Prng(options.seed)
  const restore = globals_install(time, prng)

  try {
    return new Hosts(time, prng, options).run(options.minutes * 60_000)
  } finally {
    restore()
  }
}

class Hosts {
  private readonly events = BoardEvents.open(new SimulatedDisk())
  private readonly agents: Agent[]
  private readonly stats: HostsStats = { ...hosts_stats_zero }
  private readonly violations: string[] = []
  private readonly created = new Map<string, number>()
  private readonly ended = new Map<string, number>()
  private readonly asked = new Set<string>()
  private readonly waits: Waits
  private made = 0
  private trace = 0x811c9dc5

  constructor(
    private readonly time: VirtualTime,
    private readonly prng: Prng,
    options: HostsOptions,
  ) {
    this.waits = options.waits ?? ask_waits_on_asker
    this.agents = labels.slice(0, options.agents_count).map((label, index) => ({
      member: { id: `m-${'c'.repeat(16)}-${index + 1}`, label },
      core: new HostCore(() => this.uuid()),
      pending: [],
      turn: null,
      delivered: new Set(),
      arrived: new Map(),
      question_turns: [],
    }))
    this.events.staffed(
      this.agents.map((agent) => agent.member),
      () => true,
    )
  }

  run(active_ms: number): HostsRun {
    const start = this.time.now_ms()

    while (this.time.now_ms() - start < active_ms) this.tick(true)

    const quiet = this.time.now_ms()

    while (this.time.now_ms() - quiet < drain_ms && !this.settled()) this.tick(false)

    this.check_ended()
    const trace_hash = (this.trace >>> 0).toString(16).padStart(8, '0')
    return { stats: this.stats, violations: this.violations, trace_hash }
  }

  private tick(active: boolean): void {
    this.time.run_next(this.time.now_ms() + tick_ms)

    if (active) this.person()

    for (const agent of this.agents) {
      if (this.prng.chance(0.6)) this.listen(agent)
    }

    for (const agent of this.agents) this.engine(agent)

    this.endings()
    this.check_busy()
    this.check_ring()
  }

  // The person writes to an agent, now and then stops a request, and a host says something of
  // its own, as when the drawer gives a drawing back.
  private person(): void {
    if (this.prng.chance(0.012)) this.message(this.pick())

    if (this.prng.chance(0.004)) this.stop()

    if (this.prng.chance(0.004)) {
      const agent = this.pick()
      this.stats.host_own += 1
      this.apply(agent, agent.core.own(`A note of the host's own, ${this.made++}.`))
    }
  }

  private message(agent: Agent): void {
    const n = this.next()
    const text = `@${agent.member.label} Draw thing ${n}.`
    const request = { request_id: request_id(n), text, include_sketch: false }
    const made = this.events.queue('sketch_notify', hash, this.time.now_ms(), event_id(n), request)

    if (typeof made === 'string') return

    this.stats.person_messages += 1
    this.created.set(made.id, this.time.now_ms())
  }

  private stop(): void {
    const open = this.events.outstanding().filter((event) => event.asked === undefined)
    const event = open[this.prng.below(open.length + 1)]

    if (event === undefined) return

    const stopped = this.events.stop(event.id, this.time.now_ms())

    if (typeof stopped === 'string') return

    this.stats.person_stops += 1
    const holder = this.agents.find((agent) => agent.member.id === event.claim?.id)

    if (holder !== undefined) this.apply(holder, holder.core.stop(event.id))
  }

  // The agent's listener hands its host what the board holds for it, each request once.
  private listen(agent: Agent): void {
    for (const event of this.events.poll(agent.member)) {
      if (agent.delivered.has(event.id)) continue

      this.note(`deliver ${agent.member.label} ${event.id.slice(-3)} ${event.asked ? 'Q' : 'P'}`)

      agent.delivered.add(event.id)
      const request: HostRequest = {
        id: event.id,
        state: event.state,
        text: event.text,
        ...(event.asked === undefined ? {} : { asked_by: event.asked.by.label }),
      }

      if (event.asked === undefined) agent.arrived.set(event.id, this.time.now_ms())

      this.apply(agent, agent.core.request(request))
    }
  }

  // One step of the agent's Claude: start a turn, take a message into it, ask, wait, or end.
  private engine(agent: Agent): void {
    const turn = agent.turn

    if (turn === null) {
      if (agent.pending.length > 0) this.turn_start(agent)

      return
    }

    if (turn.blocked !== null) return this.waiting(agent, turn, turn.blocked)

    if (agent.pending.length > 0 && this.prng.chance(0.3)) this.take(agent)

    if (turn.ask_at_ms !== null && this.time.now_ms() >= turn.ask_at_ms) {
      turn.ask_at_ms = null
      this.ask(agent, turn)
      return
    }

    if (this.time.now_ms() >= turn.end_ms) this.turn_end(agent, turn)
  }

  private turn_start(agent: Agent): void {
    const now = this.time.now_ms()
    const length = this.prng.between(...turn_ms)
    agent.turn = {
      started_ms: now,
      end_ms: now + length,
      ids: [],
      question: false,
      ask_at_ms: this.prng.chance(0.5) ? now + this.prng.below(length) : null,
      blocked: null,
      interrupted: false,
    }
    this.stats.turns += 1
    this.take(agent)
  }

  // The engine echoes the message it takes into its turn.
  private take(agent: Agent): void {
    const line = agent.pending.shift()
    const turn = agent.turn
    assert(line !== undefined && turn !== null, 'a turn takes a message it was given')

    for (const id of request_ids(line.text)) {
      turn.ids.push(id)

      if (this.asked.has(id)) turn.question = true

      const arrived = agent.arrived.get(id)

      if (arrived !== undefined) this.person_taken(agent, id, arrived)
    }

    this.note(`take ${agent.member.label} ${line.uuid}`)
    this.apply(agent, agent.core.claude({ type: 'user', isReplay: true, uuid: line.uuid }))
  }

  // Person first: of the turns on another agent's question, at most one ran between the
  // person's message reaching the host and its turn taking it.
  private person_taken(agent: Agent, id: string, arrived_ms: number): void {
    agent.arrived.delete(id)
    const now = this.time.now_ms()
    const behind = agent.question_turns.filter(
      (turn) => turn.end_ms > arrived_ms && turn.start_ms < now,
    ).length

    if (behind > 0) this.stats.person_held_behind_question += 1

    if (behind > 1) {
      this.violate(`${id} waited behind ${behind} turns on agents' questions`)
    }
  }

  // The engine runs `whiteboard-ask --wait` on another agent, routed as `ask_route` routes it.
  private ask(agent: Agent, turn: Turn): void {
    const others = this.agents.filter((one) => one !== agent)
    const to = others[this.prng.below(others.length)]!
    const progress = { type: 'text', text: `Asking ${to.member.label} for help.` }
    const step = {
      type: 'tool_use',
      id: ask_step,
      name: 'Bash',
      input: { description: `Asking ${to.member.label}` },
    }
    this.apply(
      agent,
      agent.core.claude({ type: 'assistant', message: { content: [progress, step] } }),
    )
    const asker = { board, member: agent.member.id }
    const asked = { board, member: to.member.id }
    const holding: Holding = (place) => this.events.answering(place.member)
    const waited_on = this.waits(asker, asked, holding)
    const n = this.next()
    const request = { request_id: request_id(n), text: `Question ${n}`, include_sketch: false }
    const by = { by: agent.member, to: to.member }
    const now = this.time.now_ms()
    const made = this.events.ask(by, hash, now, event_id(n), request, undefined, waited_on)
    this.note(
      `ask ${agent.member.label} ${to.member.label} ${typeof made === 'string' ? made : 'ok'}`,
    )

    if (typeof made === 'string') this.asking_ended(agent)

    if (made === 'waiting_on_you') this.stats.asks_refused_waiting += 1

    if (made === 'too_deep') this.stats.asks_refused_deep += 1

    if (typeof made === 'string') return

    this.stats.asks += 1
    this.asked.add(made.id)
    this.created.set(made.id, now)
    const until_ms = now + this.prng.between(...wait_ms)
    turn.blocked = { event: made.id, to, until_ms }
  }

  // The ask's Bash call holds the turn until the answer comes or the wait runs out.
  private waiting(agent: Agent, turn: Turn, blocked: Blocked): void {
    // A request the board has let go of had ended: only an ended one is let go.
    const read = this.events.asked_by(blocked.event, agent.member.id)
    const answered = read === null || read.state === 'updated' || read.state === 'failed'

    if (!answered && this.time.now_ms() < blocked.until_ms) return

    this.stats[answered ? 'asks_answered' : 'asks_timed_out'] += 1
    turn.blocked = null
    turn.end_ms = Math.max(turn.end_ms, this.time.now_ms())
    this.asking_ended(agent)
  }

  // The ask's step is over: the host may pause the turn for the person now, and not before.
  private asking_ended(agent: Agent): void {
    const content = [{ type: 'tool_result', tool_use_id: ask_step, content: '' }]
    this.apply(agent, agent.core.claude({ type: 'user', message: { content } }))
  }

  private turn_end(agent: Agent, turn: Turn): void {
    agent.turn = null

    if (turn.question) {
      this.stats.question_turns += 1
      agent.question_turns.push({ start_ms: turn.started_ms, end_ms: this.time.now_ms() })
    }

    const last = turn.ids.at(-1)
    const words = last === undefined ? 'Host done.' : answer_for(last)
    const failed = turn.interrupted
    const result = {
      type: 'result',
      subtype: failed ? 'error_during_execution' : 'success',
      is_error: failed,
      result: words,
    }
    this.note(`end ${agent.member.label} ${words}`)
    this.apply(agent, agent.core.claude(result))
    const state = agent.core as unknown as {
      said: Map<string, string>
      spoken: Map<string, string>
    }
    if (state.said.size > 0 || state.spoken.size > 0) {
      this.violate(`${agent.member.label} retained step or progress text after turn end`)
    }
  }

  // What the host says to do: write to its engine, or tell the board.
  private apply(agent: Agent, actions: readonly HostAction[]): void {
    for (const action of actions) {
      if (action.kind === 'write') this.write(agent, action.line)
      else if (action.kind === 'ack') this.acked(agent, action)
      else if (action.kind === 'say') this.said(agent, action.text)
      else this.violate(`${agent.member.label}: unexpected ${action.kind}`)
    }
  }

  private write(agent: Agent, line: string): void {
    const message = JSON.parse(line) as { type: string; uuid?: string; message?: unknown }

    if (message.type === 'user') {
      const content = (message.message as { content: { text: string }[] }).content
      agent.pending.push({ uuid: message.uuid!, text: content[0]!.text })
      return
    }

    assert(message.type === 'control_request', 'the host writes messages and interrupts')
    const turn = agent.turn

    if (turn === null) return this.violate(`${agent.member.label}: interrupt with no turn`)

    // Stop may cut a step short. A pause for the person never does.
    const phase = (agent.core as unknown as { turn: { phase: string } }).turn.phase

    if (phase === 'pausing') {
      this.stats.question_turns_paused += 1
      if (turn.blocked !== null) this.violate(`${agent.member.label}: paused within a step`)
    }

    turn.interrupted = true
    turn.blocked = null
    turn.end_ms = this.time.now_ms()
  }

  // Right place: an answer is the one the turn gave, under the request it was for.
  private acked(agent: Agent, ack: Extract<HostAction, { kind: 'ack' }>): void {
    const now = this.time.now_ms()
    const ending = ack.state === 'updated' || ack.state === 'failed'
    const done = this.events.ack(ack.id, ack.state, ack.message, undefined, agent.member.id)
    this.note(`ack ${agent.member.label} ${ack.id} ${ack.state} ${ack.message ?? ''}`)

    if (!ending || typeof done === 'string') return

    if (ack.message === carried_message) this.stats.carried += 1

    const passed = [carried_message, stopped_along_message]

    if (ack.message === undefined || passed.includes(ack.message)) return

    if (ack.message !== answer_for(ack.id)) {
      this.violate(`${ack.id} was answered "${ack.message}" at ${now}`)
    }
  }

  // Only a turn of the host's own messages alone is said, never an answer to a request.
  private said(agent: Agent, text: string): void {
    this.stats.host_says += 1

    if (text !== 'Host done.') this.violate(`${agent.member.label} said "${text}" unasked`)
  }

  private endings(): void {
    const open = new Set(this.events.outstanding().map((event) => event.id))

    for (const id of this.created.keys()) {
      if (!open.has(id) && !this.ended.has(id)) this.ended.set(id, this.time.now_ms())
    }
  }

  // Busy: a turn the engine runs is one the host knows of.
  private check_busy(): void {
    for (const agent of this.agents) {
      if (agent.turn !== null && !agent.core.busy()) {
        this.violate(`${agent.member.label} ran a turn while its host was idle`)
      }
    }
  }

  // No ring: no agent waits on an answer from one that, through others, waits on it.
  private check_ring(): void {
    for (const start of this.agents) {
      let at: Agent | undefined = start

      for (let hop = 0; hop < this.agents.length && at !== undefined; hop++) {
        at = at.turn?.blocked?.to

        if (at === start) {
          this.note('ring')
          return this.violate(`a ring of agents waits on one another through ${start.member.label}`)
        }
      }
    }
  }

  // Ends: every request ended, within the bound.
  private check_ended(): void {
    for (const [id, at_ms] of this.created) {
      const ended = this.ended.get(id)

      if (ended === undefined) this.violate(`${id} never ended`)
      else if (ended - at_ms > request_bound_ms) {
        this.violate(`${id} took ${Math.round((ended - at_ms) / 1000)} s`)
      }
    }
  }

  private settled(): boolean {
    return (
      this.events.outstanding().length === 0 &&
      this.agents.every((agent) => agent.turn === null && agent.pending.length === 0)
    )
  }

  private violate(why: string): void {
    if (this.violations.length < 20) this.violations.push(why)
  }

  private pick(): Agent {
    return this.agents[this.prng.below(this.agents.length)]!
  }

  private next(): number {
    this.made += 1
    return this.made
  }

  private uuid(): string {
    const hex = () => this.prng.below(0x1_0000).toString(16).padStart(4, '0')
    const [a, b, c, d, e] = [hex() + hex(), hex(), hex().slice(1), hex().slice(1), hex()]
    return `${a}-${b}-4${c}-8${d}-${e}${hex()}${hex()}`
  }

  private note(line: string): void {
    // `HOSTS_TRACE=1` prints the run, step by step, to follow a failing seed.
    if (process.env.HOSTS_TRACE) console.log(this.time.now_ms() % 10_000_000, line)
    for (let i = 0; i < line.length; i++) {
      this.trace = Math.imul(this.trace ^ line.charCodeAt(i), 0x01000193)
    }
  }
}

const event_id = (n: number) => n.toString(16).padStart(36, '0')
const request_id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`
const answer_for = (id: string) => `Answered ${id}.`

// The requests a message the host wrote is for, as `request_words` names each.
function request_ids(text: string): string[] {
  return [...text.matchAll(/\(request ([0-9a-f-]{36})\)/gu)].map((found) => found[1]!)
}
