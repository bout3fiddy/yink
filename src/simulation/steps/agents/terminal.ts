// Commands of Yink's run in a terminal, by the person whose computer it is or by a program they
// gave an agent's private file to.

import type { Command } from '../../../cli/command_names'
import {
  command_judged, command_start, printed_json, type Who,
} from '../../agents/command_checks'
import { command_made, type Given } from '../../agents/commands'
import { ledger_of, type Agent } from '../../agents/ledger'
import { pick } from '../../outside/chance'
import type { Program } from '../../outside/program'
import type { Prng } from '../../prng'
import { settled, type Check } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { boards_list } from '../boards'
import { flows_read, run_rests } from './flows'
import { board_rests, chat_read } from './life'

const folder = 'notes'

// Whose private file is used, if any: that of an agent there now, or of one that is no more.
// In a calm moment, only that of one the board counts among its members.
export async function agent_some(
  world: World, prng: Prng, boards: readonly string[],
): Promise<Agent | null> {
  const ledger = ledger_of(world)
  const all = [...ledger.agents.values()]
  if (all.length === 0 || !prng.chance(world.calm ? 0.5 : 0.4)) return null
  const agent = pick(prng, all)
  if (!world.calm) return agent
  if (agent.ended_ms !== null || !boards.includes(agent.board)) return null
  if (world.mac.files.text(agent.binding) === null) return null
  const { members = [] } = await chat_read(world.stage, agent.board) ?? {}
  return members.some(({ id }) => id === ledger.member(agent)) ? agent : null
}

// In a calm moment, what a command began ends before anything else is done.
// Nobody gives a command to a computer that sleeps.
export async function awake(world: World): Promise<void> {
  const asleep_ms = world.mac.asleep_until_ms - world.clock.elapsed_ms()
  if (asleep_ms > 0) await settled(world, asleep_ms + 100)
}

export async function all_rests(world: World, prng: Prng, board: string): Promise<void> {
  const runs = (await flows_read(world.stage))?.runs ?? []
  const since_ms = world.mac.date_ms() - 60_000
  for (const run of runs) {
    if (run.phase !== 'ended' && run.started_at_ms > since_ms) {
      await run_rests(world, prng, world.stage, run)
    }
  }
  await board_rests(world, prng, world.stage, board, 'answer what a command asks')
}

// Mostly a few, one after another.
async function command_run(world: World, prng: Prng): Promise<void> {
  const count = prng.chance(0.4) ? 1 : prng.between(2, 5)
  for (let at = 0; at < count; at += 1) await command_any(world, prng)
}

async function command_any(world: World, prng: Prng): Promise<void> {
  if (!world.serving() && prng.chance(0.8)) return
  const boards = (await boards_list(world.stage)).sessions.map(({ id }) => id)
    .filter((id) => id !== 'default')
  if (boards.length === 0) return
  const agent = await agent_some(world, prng, boards)
  await command_runs(world, prng, agent?.board ?? pick(prng, boards), agent)
}

// Who runs a command on a board, and what they may know before it.
export function given_of(
  world: World, prng: Prng, board: string, agent: Agent | null,
): { who: Who; given: Given } {
  const { mac } = world
  const cwd = `${mac.home}/${folder}`
  mac.files.make_folder(cwd)
  const who = { world, by: agent?.person ?? world.you, cwd, env: mac.env }
  const events = ledger_of(world).requests.flatMap((one) =>
    one.board === board && one.id !== null ? [one.id] : [])
  const ask = async (args: readonly string[]) => {
    const child = command_start(who, { args })
    await ended(world, child)
    return printed_json(child.printed.out)
  }
  const binding = agent?.binding ?? null
  return { who, given: { world, prng, by: who.by, board, binding, cwd, events, ask } }
}

export const ended = (world: World, child: Program): Promise<void> =>
  new Promise((done) => void child.on_end.add(() => void world.clock.after(0, null, done)))

// One command on a board: any there is, or the one that is named.
export async function command_runs(
  world: World, prng: Prng, board: string, agent: Agent | null, name?: Command,
): Promise<void> {
  const { who, given } = given_of(world, prng, board, agent)
  const made = await command_made(given, name)
  if (made === null) return
  await command_judged(world, made, command_start(who, made))
  if (world.calm) await all_rests(world, prng, board)
  if (made.name !== 'stop') return
  // Whoever stops it starts it again when they want it back.
  await settled(world, prng.between(1, 60_000))
  world.board_start_again()
}

export const terminal_steps: readonly Step[] = [
  { name: 'a command is run in a terminal', weight: 14, calm: true, run: command_run },
]

// What is switched off is refused, as it should be: nobody does it while all is to work.
export const switches_off = ({ calm }: World, { name }: { readonly name: string }): boolean =>
  calm && name === 'feature-off'

// A person who switched something off for a while has it again before all is tried once more.
export const features_on: Check = async (world) => {
  const { features_off } = ledger_of(world)
  if (!world.serving()) return
  const { json } = await world.stage.ask('/api/features')
  for (const [name, on] of Object.entries((json?.features ?? {}) as Record<string, unknown>)) {
    if (on === false) features_off.add(name)
  }
  for (const name of features_off) {
    const { code, err } = await world.command(['feature-on', '--name', name])
    if (code === 0) features_off.delete(name)
    else world.finding('the rest keeps working', 'a feature stays off',
      `With nothing wrong, ${name} cannot be switched on again.`, err)
  }
}
