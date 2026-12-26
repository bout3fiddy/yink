// Some agents are left alone for hours or days, on boards nobody has open. All but the few that
// Yink keeps ready end their programs then, and take no more of the computer. They keep their
// place on the board, and are back when they are asked. After days, all but a few go for good.

import {
  hibernate_idle_ms_default, kept_agents_min, retire_idle_ms_default, unread_stale_ms_default,
  unread_warm_ms_default, warm_agents_min,
} from '../../../shared/agent_idle'
import { ledger_of, type Agent } from '../../agents/ledger'
import { woken_of } from '../../agents/receiver'
import { untroubled } from '../../agents/untroubled'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import { settled, type Check } from '../../world/run'
import type { World } from '../../world/world'
import { boards_list } from '../boards'
import { asked_again, pages_left } from './away'
import { deaf, hears_gone } from './causes'
import { agent_start, board_rests, chat_read, there } from './life'

const rest_chance = 0.01
// So many that some are not needed.
const agents_wanted = { least: warm_agents_min + 1, most: kept_agents_min + 3 }
const hour_ms = 3600_000
const day_ms = 24 * hour_ms
// Each is looked after once a minute, and has a moment to end.
const late_ms = 10 * 60_000
const days_chance = 0.15
// The computer sleeps for most of these days, and is used for a while on some of them.
const days = { all: 10, apart: 2 }
const used_ms = 70 * 60_000

// How many stay ready, and how many stay at all, however long they have nothing to do.
export const floor = ({ mac: { env } }: World, what: 'WARM' | 'KEPT') =>
  Number(env[`TLDRAW_SYNC_${what}_AGENTS`] ?? (what === 'WARM' ? warm_agents_min : kept_agents_min))

const at_work = ({ hosts, ended_ms }: Agent) =>
  ended_ms === null && [...hosts].some((host) => !host.gone)

// Those of Yink's own agents. One in a terminal is the person's.
const own = (world: World): Agent[] => [...ledger_of(world).agents.values()].filter((agent) =>
  !woken_of(world).has(agent) &&
  [...agent.hosts].some(({ options }) => options.argv.includes('agent-host')))

async function agents_come(world: World, prng: Prng): Promise<void> {
  const { sessions } = await boards_list(world.stage)
  const boards = sessions.map(({ id }) => id).filter((id) => id !== 'default')
  if (boards.length === 0) return
  const wanted = prng.between(agents_wanted.least, agents_wanted.most)
  for (let tries = 0; tries < wanted && own(world).filter(at_work).length < wanted; tries += 1) {
    await agent_start(world, prng, world.stage, pick(prng, boards))
    await settled(world, 2000)
  }
}

// Those of them whose program runs or sleeps, as their board tells, and how many others are there.
type There = { readonly own: ReadonlyMap<Agent, string>; readonly others: number }
async function all_there(world: World): Promise<There> {
  const found = new Map<Agent, string>()
  let count = 0
  for (const { id } of (await boards_list(world.stage)).sessions) {
    if (id !== 'default') count += there(await chat_read(world.stage, id)).length
  }
  for (const board of new Set(own(world).map((agent) => agent.board))) {
    const chat = await chat_read(world.stage, board)
    const names = there(chat)
    for (const agent of own(world)) {
      const id = ledger_of(world).member(agent)
      const member = chat?.members?.find((one) => one.id === id)
      if (agent.board !== board || member === undefined || !names.includes(member.label)) continue
      found.set(agent, `${board} ${id} ${member.label}`)
    }
  }
  return { own: found, others: count - found.size }
}

// One the board does not hear of is never told that it may sleep, and is taken for lost once woken.
const cause = (world: World) => hears_gone(world) ? deaf : ''

function awake_check(world: World, away_ms: number): void {
  const awake = own(world).filter(at_work)
  const warm = floor(world, 'WARM')
  if (awake.length > warm) {
    world.finding('nobody asked for it, so little is done',
      `agents nobody needs stay awake${cause(world)}`,
      `${awake.length} agents still run after hours in which nobody needed one; ${
        warm} are kept ready.`,
      `${Math.round(away_ms / hour_ms)} hours\n${awake.map(({ board, hosts }) =>
        `${board} ${[...hosts].filter((host) => !host.gone).map(({ pid }) => pid)}`).join('\n')}`)
  }
  for (const { board, hosts } of awake) {
    const helpers = [...ledger_of(world).ais].filter((program) =>
      !program.gone && program.parent !== null && hosts.has(program.parent))
    if (helpers.length <= 1) continue
    world.finding('nobody asked for it, so little is done', 'a helper nobody needs stays',
      'An agent that had nothing to do for hours keeps more than one program running.',
      `${board}\n${helpers.map(({ name, pid }) => `${name} ${pid}`).join('\n')}`)
  }
}

function gone_check(world: World, before: There, after: There, away_ms: number): void {
  const [had, has, kept] = [before.own.size, after.own.size, floor(world, 'KEPT')]
  // Of days alone, those are kept that were at work last, whosever they are.
  const least = world.clock.elapsed_ms() < retire_idle_ms_default ? had
    : Math.min(had, Math.max(0, kept - before.others))
  if (has < least) {
    const gone = [...before.own].filter(([agent]) => !after.own.has(agent)).map(([, one]) => one)
    world.finding('what was saved stays saved',
      `agents went while nobody did anything${cause(world)}`,
      `${gone.length} of ${had} agents are gone after ${Math.round(away_ms / hour_ms)
      } hours in which nobody did anything.`, `${before.others} others\n${gone.join('\n')}`)
  }
  if (away_ms < unread_stale_ms_default || has <= kept) return
  world.finding('nobody asked for it, so little is done', 'agents nobody needs never go',
    `${has} agents are kept for days in which nobody needed one; ${kept} are.`,
    [...after.own.values()].join('\n'))
}

// How long, and whether nothing went wrong meanwhile.
async function alone(world: World, prng: Prng): Promise<{ away_ms: number; well: boolean }> {
  const { server } = world
  if (!prng.chance(days_chance)) {
    const least_ms = unread_warm_ms_default + hibernate_idle_ms_default + late_ms
    const away_ms = prng.between(least_ms, 2 * least_ms)
    pages_left(world, away_ms)
    const well = untroubled(world)
    await settled(world, away_ms)
    return { away_ms, well: well() }
  }
  pages_left(world, days.all * day_ms)
  for (let day = 0; day < days.all; day += days.apart) {
    world.mac.sleep(days.apart * day_ms - used_ms)
    await settled(world, days.apart * day_ms)
  }
  return { away_ms: days.all * day_ms, well: world.serving() && server === world.server }
}

export const rest_check: Check = async (world, prng) => {
  if (!prng.chance(rest_chance) || !world.serving() || ledger_of(world).agents.size === 0) return
  ledger_of(world).calm_down()
  await agents_come(world, prng)
  for (const board of new Set(own(world).filter(at_work).map((agent) => agent.board))) {
    await board_rests(world, prng, world.stage, board, 'rest before a while alone')
  }
  if (!world.serving() || own(world).filter(at_work).length === 0) return
  const before = await all_there(world)
  const handed = ledger_of(world).handed.length
  const { away_ms, well } = await alone(world, prng)
  world.note(`${before.own.size} agents were left alone for ${
    (away_ms / hour_ms).toFixed(1)} hours`)
  // A workflow whose time came asked for one.
  if (well && ledger_of(world).handed.length === handed) {
    awake_check(world, away_ms)
    gone_check(world, before, await all_there(world), away_ms)
  }
  world.much_went_on = true
  await asked_again(world, prng)
}
