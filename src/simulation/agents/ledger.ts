// What the run knows of the agents and of what was asked of them, apart from what Yink says: who
// asked what, what each agent's program was handed, and what it answered. The checks compare the
// board with it.

import type { Program } from '../outside/program'
import type { Mark } from '../world/marks'
import { Person } from '../world/person'
import type { World } from '../world/world'
import type { How } from './ai'
import type { Form } from './forms'

// One place on a board, by the private file that holds its rights. Every program that is started
// for that place works for the same agent.
export type Agent = {
  readonly binding: string
  readonly board: string
  readonly person: Person
  // When the person was told that it has ended. Null while it may work.
  ended_ms: number | null
  // The programs of Yink that ran it, one after another.
  readonly hosts: Set<Program>
}

// Words said along with drawing: the shapes drawn with each of them, one after another.
export type Take = { readonly id: string; readonly phrases: readonly (readonly string[])[] }

export type Request = {
  readonly board: string
  readonly request_id: string
  readonly mark: Mark | null
  readonly sent_ms: number
  // What came with it: pictures, in their order, a recording, a video, chosen shapes as they were
  // then, and words said along with drawing.
  readonly pictures?: readonly Uint8Array[]
  readonly sound?: Uint8Array
  readonly video?: Uint8Array
  // What the board said of a video that went down the page's own line, where nobody sees its bytes.
  readonly film?: { readonly bytes: number; readonly sha256: string }
  readonly shapes?: readonly object[]
  // Shapes that a page named by their ids alone.
  readonly chosen?: readonly string[]
  readonly take?: Take
  // The page of the board they looked at.
  readonly page?: string
  // The board's own number for it, once it said so.
  id: string | null
  outcome: 'waiting' | 'accepted' | 'refused' | 'unknown'
  stopped: boolean
}

// A request in the hands of an agent's program. `again` when it was told that it had it before.
export type Handed = {
  readonly id: string
  readonly program: Program
  readonly at_ms: number
  readonly again: boolean
  readonly text: string
  // What the board said of it besides its words, if the program was handed that.
  readonly raw: Record<string, unknown> | null
  // By a host at a calm moment, when nothing of it has a reason to be missing.
  readonly whole?: boolean
}

export type PageNote = {
  readonly word: string; readonly board: string | null; readonly from: readonly string[]
}

export type Answer = {
  readonly mark: Mark
  readonly agent: Agent
  // How its turn ended: `answered`, or in an error. `unheard` is an answer the board may have.
  readonly end: string
  // The requests of the turn it ends, the last of which it stands under.
  readonly ids: readonly string[]
  readonly program: Program
  readonly host: Program | null
  readonly at_ms: number
  // How long that host could tell the board of it before it ended, if it has.
  host_told_ms: number | null
  // How long after it its own program ended, if it did so while it was to go on.
  program_ended_ms: number | null
}

// A choice of the person's on what an agent asked: what they were shown, and what they said.
export type Choice = {
  readonly board: string
  readonly id: string
  readonly shown: string
  readonly said: string
  readonly at_ms: number
  used: boolean
}

// How a turn is to end, and the requests it ended with once it did.
export type TurnEnd = { readonly board: string; readonly how: How; ids: readonly string[] | null }

// How long what was sent to an agent may take to reach its program.
const on_the_way_ms = 1000

// How the simulated programs behave in this run: 0 never goes wrong, 1 often does.
type Temper = { trouble: number; slow: number }

// The word a workflow's recipe holds from a date on, or null once the workflow is taken away.
type Recipe = {
  readonly word: string | null
  readonly date_ms: number
  readonly ahead_ms: number
}

export class Ledger {
  readonly agents = new Map<string, Agent>()
  readonly requests: Request[] = []
  readonly handed: Handed[] = []
  readonly answers: Answer[] = []
  readonly choices: Choice[] = []
  // How the next answers are to be written, one after another, at a calm moment.
  readonly forms: Form[] = []
  // How the next turns of agents of a board are to end, one after another, at a calm moment.
  readonly turn_ends: TurnEnd[] = []
  // What the next agents asked for a name call themselves, at a calm moment.
  readonly names_next: string[] = []
  readonly ais = new Set<Program>()
  // The conversation each of them goes on with, and how it is to think.
  readonly talks = new Map<Program, { readonly id: string; readonly how: string }>()
  // What each workflow was to do, and from when. Null from when it was taken away.
  readonly recipes = new Map<string, Recipe[]>()
  // The run each key of a workflow played: the same key is the same run.
  readonly plays = new Map<string, string>()
  // The requests of runs the person stopped.
  readonly runs_stopped = new Set<string>()
  // Files with edits that were sent to a board, to be sent again.
  readonly edits: { readonly board: string; readonly file: string }[] = []
  // The shapes of each board as an agent last read them.
  readonly read = new Map<string, readonly string[]>()
  // The agents whose program, or its helper that draws, waits for a yes or no: one for each wait.
  readonly asking = new Set<{ readonly agent: Agent }>()
  // The questions the person is answering now.
  readonly answering = new Set<string>()
  // What the person switched off, to be switched on again when all comes to rest.
  readonly features_off = new Set<string>()
  // Notes of boards an AI program was to make shorter, and what it gave for them.
  // Notes written on a page, each by its mark, and the words of others they were written from.
  readonly page_notes: PageNote[] = []
  readonly shortened: { readonly before: string; readonly said: string }[] = []
  readonly temper: Temper = { trouble: 0, slow: 0 }
  // While a story is told the agents answer what they are asked, and do nothing else.
  only_answers = false
  // The step of the run in which all is to come to rest: new work is short then, and goes well.
  private calm_step = -1

  // The requests of which another program than the agent's own told the board something, with the
  // agent's right: what stands there of them may be that.
  readonly told_by_others = new Set<string>()
  // Those with something in hand, whether or not the board still waits for it.
  readonly at_work = new Set<() => boolean>()

  constructor(private readonly world: World) {
    world.work_goes_on.push(() => [...this.at_work].some((works) => works()))
  }

  // Which agent a program works for, that was told of this private file.
  agent(binding: string, program: Program): Agent {
    const board = program.options.env.YINK_BOARD ?? ''
    const agent = this.agents.get(binding) ?? this.agent_new(binding, board)
    if (program.parent !== null) agent.hosts.add(program.parent)
    this.ais.add(program)
    this.world.person_is(program, agent.person)
    return agent
  }

  private agent_new(binding: string, board: string): Agent {
    const person = new Person(`agent${this.agents.size + 1}`, 'agent')
    person.allow(board, this.world.clock.elapsed_ms())
    const agent: Agent = { binding, board, person, ended_ms: null, hosts: new Set() }
    this.agents.set(binding, agent)
    return agent
  }

  // Somebody got a place on a board from a terminal: no program of Yink's runs for it.
  joined(binding: string, board: string): void {
    this.agent_new(binding, board)
  }

  // The person ended the member of a board.
  ended(board: string, member: string): void {
    const agent = [...this.agents.values()].find((one) =>
      one.board === board && this.member(one) === member)
    if (agent === undefined || agent.ended_ms !== null) return
    agent.ended_ms = this.world.clock.elapsed_ms()
    // What the board handed over just before is still on its way.
    agent.person.end(agent.ended_ms + on_the_way_ms)
  }

  // The member of the board an agent is, as its private file says.
  member(agent: Agent): string | null {
    return this.member_of(agent.binding)
  }

  member_of(binding: string | null): string | null {
    if (binding === null) return null
    const { node } = this.world.mac.files.find(binding, 0, 'look')
    if (node?.kind !== 'file') return null
    try {
      return (JSON.parse(Buffer.from(node.bytes()).toString()) as { owner?: string }).owner ?? null
    } catch {
      return null
    }
  }

  // Whether what stands there of a request may come of another program: that told the board of it,
  // or of one the agent answered in the same turn, whose end the board then takes for neither.
  told_apart(id: string): boolean {
    const { told_by_others: told } = this
    return told.has(id) ||
      this.answers.some(({ ids }) => ids.includes(id) && ids.some((one) => told.has(one)))
  }

  calm(): boolean {
    return this.world.calm || this.calm_step === this.world.step
  }

  calm_down(): void {
    this.calm_step = this.world.step
  }

  trouble(): number {
    return this.calm() ? 0 : this.temper.trouble
  }

  answered(answer: Omit<Answer, 'at_ms' | 'host_told_ms' | 'program_ended_ms'>): Answer {
    const { world } = this
    const at_ms = world.clock.elapsed_ms()
    const kept: Answer = { ...answer, at_ms, host_told_ms: null, program_ended_ms: null }
    answer.program.on_end.add(({ code }) => {
      if (code === 0 && answer.host === null) return
      kept.program_ended_ms = world.clock.elapsed_ms() - at_ms
    })
    answer.host?.on_end.add(() => {
      const from_ms = Math.max(at_ms, world.server?.started_ms ?? Infinity)
      kept.host_told_ms = world.serving() ? world.clock.elapsed_ms() - from_ms : 0
    })
    this.answers.push(kept)
    return kept
  }
}

// By how much the computer's date is ahead of the run's own clock: it changes when it is set.
export const ahead_ms = ({ mac, clock }: World) => Math.round(mac.date_ms() - clock.elapsed_ms())

export function workflow_noted(world: World, id: unknown, word: string | null): void {
  if (typeof id !== 'string') return
  const { recipes } = ledger_of(world)
  const kept = recipes.get(id) ?? []
  recipes.set(id, [...kept, { word, date_ms: world.mac.date_ms(), ahead_ms: ahead_ms(world) }])
}

export function workflow_played(world: World, id: string, key: string, run: unknown): void {
  const { plays } = ledger_of(world)
  const before = plays.get(`${id} ${key}`)
  if (typeof run !== 'string') return
  plays.set(`${id} ${key}`, run)
  if (before === undefined || before === run) return
  world.finding('every request is done once', 'one play makes two runs',
    'A workflow was played again with the same key, and ran a second time.',
    `${id} ${key}: ${before}, then ${run}`)
}

const ledgers = new WeakMap<World, Ledger>()

export function ledger_of(world: World): Ledger {
  let ledger = ledgers.get(world)
  if (ledger === undefined) ledgers.set(world, ledger = new Ledger(world))
  return ledger
}
