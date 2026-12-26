// What can become of an agent, its programs or its board within a piece of work, at any moment of
// it: a program ends in some way, the vendor's answers badly, or the person does one more thing.

import type { How } from '../../agents/ai'
import { ledger_of } from '../../agents/ledger'
import { pick } from '../../outside/chance'
import type { Program } from '../../outside/program'
import type { Prng } from '../../prng'
import type { World } from '../../world/world'
import { agent_joins } from './by_hand'
import { chat_read, whiteboard } from './life'
import { asked } from './turn_ends'

// One piece of work on a board, and what the person did besides.
export type Work = {
  readonly world: World
  readonly prng: Prng
  readonly board: string
  // The requests that are to end, the runs of workflows, and a command in a terminal.
  readonly requests: string[]
  readonly runs: string[]
  command: Program | null
  // What the person asked for and was told is done.
  readonly stopped: Set<string>
  readonly left: Set<string>
}

type Event = (work: Work) => Promise<unknown> | unknown

export const ais_of = ({ world, board }: Pick<Work, 'world' | 'board'>): Program[] => {
  const { ais, agents } = ledger_of(world)
  const people = new Set([...agents.values()].filter((one) => one.board === board)
    .map(({ person }) => person))
  return [...ais].filter((ai) => !ai.gone && people.has(world.person_of(ai)))
}
export const hosts_of = ({ world, board }: Pick<Work, 'world' | 'board'>): Program[] =>
  [...world.mac.programs.values()].filter(({ options: { argv } }) =>
    argv.includes('agent-host') && argv.includes(board))

const signalled = (name: string, which: (work: Work) => readonly Program[]): Event => (work) => {
  const all = which(work)
  if (all.length > 0) pick(work.prng, all).signal(name)
}
const ends = (code: number): Event => (work) => {
  const [ai] = ais_of(work)
  ai?.finish({ code, signal: null, error: null })
}
const badly = (how: How): Event => ({ world, board }) =>
  void ledger_of(world).turn_ends.push({ board, how, ids: null })

const board_ends = (name: string): Event => ({ world, prng }) => {
  world.server?.signal(name)
  world.clock.after(prng.between(1, 3000), null, () => world.board_start_again())
}

async function request_stops({ world, board, requests, stopped }: Work): Promise<void> {
  const id = requests.at(-1)
  if (id === undefined) return
  for (const one of ledger_of(world).requests) if (one.id === id) one.stopped = true
  const { ok } = await world.stage.ask(`${whiteboard}event/stop?session=${board}`, { json: { id } })
  if (ok) stopped.add(id)
}

async function run_stops({ world, runs, stopped }: Work): Promise<void> {
  const run = runs.at(-1)
  if (run === undefined) return
  const { ok, json } = await world.stage.ask('/api/workflows', { json: { action: 'stop', run } })
  if (ok) stopped.add(run)
  const request = (json?.run as { request_id?: string } | undefined)?.request_id
  if (ok && request !== undefined) ledger_of(world).runs_stopped.add(request)
}

async function asks_more(work: Work): Promise<void> {
  const id = await asked(work.world, work.prng, work.board)
  if (id !== null) work.requests.push(id)
}

async function agent_leaves({ world, prng, board, left }: Work): Promise<void> {
  const members = (await chat_read(world.stage, board))?.members ?? []
  if (members.length === 0) return
  const { id, label } = pick(prng, members)
  const { ok } = await world.stage.ask(`${whiteboard}agent/end?session=${board}`,
    { json: { agent: label } })
  if (!ok) return
  ledger_of(world).ended(board, id)
  left.add(id)
}

async function another_starts({ world, prng, board }: Work): Promise<void> {
  const { startable = [] } = await chat_read(world.stage, board) ?? {}
  if (startable.length === 0) return
  await world.stage.ask(`${whiteboard}agent/start?session=${board}`,
    { json: { agent: pick(prng, startable) } })
}

async function thinks_otherwise({ world, prng, board }: Work): Promise<void> {
  const shown = Object.entries((await chat_read(world.stage, board))?.thinking ?? {})
  if (shown.length === 0) return
  const [member, { efforts }] = pick(prng, shown)
  await world.stage.ask(`${whiteboard}agent/thinking?session=${board}`,
    { json: { member, effort: pick(prng, efforts) } })
}

const command = ({ command: child }: Work) => child === null || child.gone ? [] : [child]

export const events: ReadonlyMap<string, Event> = new Map<string, Event>([
  ['its program ends by itself', ends(0)],
  ['its program ends with an error', ends(1)],
  ['its program has no memory left', ends(137)],
  ['its program is told to end', signalled('SIGTERM', ais_of)],
  ['its program is killed', signalled('SIGKILL', ais_of)],
  ['its host is told to end', signalled('SIGTERM', hosts_of)],
  ['its host is killed', signalled('SIGKILL', hosts_of)],
  ['the board is told to end', board_ends('SIGTERM')],
  ['the board is killed', board_ends('SIGKILL')],
  ['the command is told to end', signalled('SIGTERM', command)],
  ['the command is killed', signalled('SIGKILL', command)],
  ['the turn fails', badly('failed')], ['the plan is used up', badly('limit')],
  ['the vendor is not reached', badly('broken')], ['the turn says nothing', badly('nothing')],
  ['the person stops the request', request_stops],
  ['the person stops the run', run_stops],
  ['the person asks more', asks_more],
  ['the person ends an agent', agent_leaves],
  ['the person starts another agent', another_starts],
  ['the person changes how it thinks', thinks_otherwise],
  ['another agent joins', ({ world, prng, board }) => agent_joins(world, prng, board)],
])

// Whether an event has anything to happen to in this piece of work.
export function fits(name: string, { command: child, runs }: Work): boolean {
  // A command given in a terminal has to do with no agent's program.
  if (name.startsWith('the command')) return child !== null
  if (child !== null && /^(its|the (turn|plan|vendor)) /.test(name)) return false
  return name !== 'the person stops the run' || runs.length > 0
}
