import type { Program } from '../outside/program'
import type { Mark } from '../world/marks'
import { Person } from '../world/person'
import type { World } from '../world/world'
import type { How } from './ai'
import type { Form } from './forms'

export type Agent = {
  readonly binding: string
  readonly board: string
  readonly person: Person
  ended_ms: number | null
  readonly hosts: Set<Program>
}

export type Take = { readonly id: string; readonly phrases: readonly (readonly string[])[] }

export type Request = {
  readonly board: string
  readonly request_id: string
  readonly mark: Mark | null
  readonly sent_ms: number
  readonly pictures?: readonly Uint8Array[]
  readonly sound?: Uint8Array
  readonly video?: Uint8Array
  readonly film?: { readonly bytes: number; readonly sha256: string }
  readonly shapes?: readonly object[]
  readonly chosen?: readonly string[]
  readonly take?: Take
  readonly page?: string
  id: string | null
  outcome: 'waiting' | 'accepted' | 'refused' | 'unknown'
  stopped: boolean
}

export type Handed = {
  readonly id: string
  readonly program: Program
  readonly at_ms: number
  readonly again: boolean
  readonly text: string
  readonly raw: Record<string, unknown> | null
  readonly whole?: boolean
}

export type PageNote = {
  readonly word: string; readonly board: string | null; readonly from: readonly string[]
}

export type Answer = {
  readonly mark: Mark
  readonly agent: Agent
  readonly end: string
  readonly ids: readonly string[]
  readonly program: Program
  readonly host: Program | null
  readonly at_ms: number
  host_told_ms: number | null
  program_ended_ms: number | null
}

export type Choice = {
  readonly board: string
  readonly id: string
  readonly shown: string
  readonly said: string
  readonly at_ms: number
  used: boolean
}

export type TurnEnd = { readonly board: string; readonly how: How; ids: readonly string[] | null }

const on_the_way_ms = 1000

type Temper = { trouble: number; slow: number }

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
  readonly forms: Form[] = []
  readonly turn_ends: TurnEnd[] = []
  readonly names_next: string[] = []
  readonly ais = new Set<Program>()
  readonly talks = new Map<Program, { readonly id: string; readonly how: string }>()
  readonly recipes = new Map<string, Recipe[]>()
  readonly plays = new Map<string, string>()
  readonly runs_stopped = new Set<string>()
  readonly edits: { readonly board: string; readonly file: string }[] = []
  readonly read = new Map<string, readonly string[]>()
  readonly asking = new Set<{ readonly agent: Agent }>()
  readonly answering = new Set<string>()
  readonly features_off = new Set<string>()
  readonly page_notes: PageNote[] = []
  readonly shortened: { readonly before: string; readonly said: string }[] = []
  readonly temper: Temper = { trouble: 0, slow: 0 }
  only_answers = false
  private calm_step = -1

  readonly told_by_others = new Set<string>()
  readonly at_work = new Set<() => boolean>()

  constructor(private readonly world: World) {
    world.work_goes_on.push(() => [...this.at_work].some((works) => works()))
  }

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

  joined(binding: string, board: string): void {
    this.agent_new(binding, board)
  }

  ended(board: string, member: string): void {
    const agent = [...this.agents.values()].find((one) =>
      one.board === board && this.member(one) === member)
    if (agent === undefined || agent.ended_ms !== null) return
    agent.ended_ms = this.world.clock.elapsed_ms()
    agent.person.end(agent.ended_ms + on_the_way_ms)
  }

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
