// Agents the person runs in a terminal of their own: one joins a board, its terminal is closed, and
// it is started again with the same private file.

import { command_judged, command_start } from '../../agents/command_checks'
import { session_start, sessions_of, type Way } from '../../agents/by_hand'
import { ledger_of, type Agent } from '../../agents/ledger'
import { woken_of } from '../../agents/receiver'
import { untroubled } from '../../agents/untroubled'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { boards_list } from '../boards'
import { board_rests, chat_read, looked } from './life'

const way_some = (prng: Prng): Way => ({
  spool: prng.chance(0.4), pipe: prng.chance(0.4), waiters: pick(prng, [1, 1, 2, 3]),
  hears: pick(prng, ['nothing', 'nothing', 'each', 'stays']),
})

// It listens, and takes up what waited for somebody to come.
async function listens(
  world: World, prng: Prng, agent: Agent, way = way_some(prng),
): Promise<void> {
  session_start(world, agent, way)
  if (!world.calm) return
  const well = untroubled(world)
  const member = ledger_of(world).member(agent)
  const came = await looked(world, world.stage, agent.board, ({ members, listening = [] }) =>
    members?.some(({ id, label }) => id === member && listening.includes(label)) ?? false)
  if (well()) world.works('listen from a terminal', { ok: came, status: 0, text: agent.binding })
  await board_rests(world, prng, world.stage, agent.board, 'answer what waited for a terminal')
}

// An agent joins a board, and listens there. Null when the board has no room for it.
export async function agent_joins(
  world: World, prng: Prng, board: string, more: Partial<Way> = {}, wanted: string | null = null,
): Promise<Agent | null> {
  const cwd = `${world.mac.home}/notes`
  world.mac.files.make_folder(cwd)
  const number = prng.below(1e6)
  const out = `${cwd}/by-hand-${number}.binding`
  // Now and then as one is called that is there.
  const members = prng.chance(0.1) ? (await chat_read(world.stage, board))?.members ?? [] : []
  const label = wanted ?? (members.length > 0 ? pick(prng, members).label : `Hand${number}`)
  const made = { name: 'whiteboard-join', works: false,
    args: ['whiteboard-join', '--session', board, '--label', label, '--out', out,
      '--json'] }
  const child = command_start({ world, by: world.you, cwd, env: world.mac.env }, made)
  await command_judged(world, made, child)
  // A board has room for so many.
  if (child.ending?.code !== 0) return null
  const ledger = ledger_of(world)
  ledger.joined(out, board)
  const agent = ledger.agents.get(out)!
  await listens(world, prng, agent, { ...way_some(prng), ...more })
  return agent
}

const joins: Step = {
  name: 'an agent joins from a terminal', weight: 2.5, calm: true,
  run: async (world, prng) => {
    if (!world.serving()) return
    const boards = (await boards_list(world.stage)).sessions.filter(({ id }) => id !== 'default')
    if (boards.length > 0) await agent_joins(world, prng, pick(prng, boards).id)
  },
}

const closed: Step = {
  name: 'the terminal of an agent is closed', weight: 0.7,
  run: (world, prng) => {
    const all = [...sessions_of(world)]
    if (all.length === 0) return
    const { program } = pick(prng, all)
    world.note(`the terminal of ${program.pid} is closed`)
    program.signal(pick(prng, ['SIGHUP', 'SIGHUP', 'SIGKILL']))
  },
}

const goes_on: Step = {
  name: 'an agent in a terminal goes on', weight: 0.8, calm: true,
  run: async (world, prng) => {
    const at_work = new Set([...sessions_of(world)].map(({ agent }) => agent))
    const files = [...ledger_of(world).agents.values()].filter((agent) =>
      agent.binding.includes('/by-hand-') && !at_work.has(agent) && !woken_of(world).has(agent))
    if (files.length === 0 || !world.serving()) return
    const agent = pick(prng, files)
    if (world.calm) {
      const member = ledger_of(world).member(agent)
      const { members = [] } = await chat_read(world.stage, agent.board) ?? {}
      if (!members.some(({ id }) => id === member)) return
    }
    await listens(world, prng, agent)
  },
}

// The same agent in a second terminal: only one of them listens at a time, and the other goes on
// when that one is gone.
const opened_twice: Step = {
  name: 'an agent is opened in a second terminal', weight: 0.5,
  run: (world, prng) => {
    const all = [...sessions_of(world)]
    if (all.length === 0) return
    const { agent, way } = pick(prng, all)
    session_start(world, agent, prng.chance(0.7) ? way : way_some(prng))
    world.note(`an agent of ${agent.board} is opened in a second terminal`)
  },
}

export const by_hand_steps: readonly Step[] = [joins, closed, goes_on, opened_twice]
