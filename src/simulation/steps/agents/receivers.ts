// Agents whose requests Yink hands to a program of the person's own, at a socket file: it is set
// up from a terminal, falls over, is started again, and is switched off.

import { command_judged, command_start, printed_json } from '../../agents/command_checks'
import { sessions_of } from '../../agents/by_hand'
import type { Json } from '../../agents/commands'
import { ledger_of, type Agent } from '../../agents/ledger'
import { receiver_start, woken_of, type Woken } from '../../agents/receiver'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { boards_list } from '../boards'
import { board_rests, chat_read } from './life'

// As many as a board hands requests to.
const receivers_max = 4

const cwd_of = (world: World) => `${world.mac.home}/notes`

export async function wake_said(
  world: World, agent: Agent, action: readonly string[], works: boolean,
): Promise<Json | null> {
  const made = { name: 'whiteboard-wake', works,
    args: ['whiteboard-wake', ...action, '--binding', agent.binding, '--json'] }
  const child = command_start(
    { world, by: agent.person, cwd: cwd_of(world), env: world.mac.env }, made)
  await command_judged(world, made, child)
  return child.ending?.code === 0 ? printed_json(child.printed.out) : null
}

async function joined(world: World, prng: Prng): Promise<Agent | null> {
  const boards = (await boards_list(world.stage)).sessions.filter(({ id }) => id !== 'default')
  if (boards.length === 0) return null
  const board = pick(prng, boards).id
  const number = prng.below(1e6)
  const out = `${cwd_of(world)}/by-hand-${number}.binding`
  const args = ['whiteboard-join', '--session', board, '--label', `Woken${number}`, '--out', out,
    '--json']
  const made = { name: 'whiteboard-join', works: false, args }
  const child = command_start(
    { world, by: world.you, cwd: cwd_of(world), env: world.mac.env }, made)
  await command_judged(world, made, child)
  if (child.ending?.code !== 0) return null
  const ledger = ledger_of(world)
  ledger.joined(out, board)
  return ledger.agents.get(out)!
}

const set_up: Step = {
  name: 'an agent is woken through a receiver', weight: 1.2, calm: true,
  run: async (world, prng) => {
    if (!world.serving()) return
    world.mac.files.make_folder(cwd_of(world))
    const all = woken_of(world)
    const at_work = new Set([...sessions_of(world)].map(({ agent }) => agent))
    const idle = [...ledger_of(world).agents.values()].filter((agent) =>
      agent.binding.includes('/by-hand-') && !at_work.has(agent) && !all.has(agent))
    const some = !world.calm && idle.length > 0 && prng.chance(0.4)
      ? pick(prng, idle) : await joined(world, prng)
    if (some === null) return
    const taken = new Set([...all.values()].map(({ name }) => name))
    const name = `notes-${prng.below(1000)}`
    if (taken.has(name)) return
    const woken: Woken = { agent: some, name, program: null }
    // Now and then it is started only after it was named.
    const later = !world.calm && prng.chance(0.2)
    if (!later) receiver_start(world, woken)
    const works = world.calm && all.size < receivers_max
    const told = await wake_said(world, some, ['enable', '--receiver', name], works)
    if (later) receiver_start(world, woken)
    // Without an answer it may be switched on all the same: that is looked at before all rests.
    all.set(some, woken)
    if (told === null) return
    if (world.calm) {
      await board_rests(world, prng, world.stage, some.board, 'answer what waited for a receiver')
    }
  },
}

const falls: Step = {
  name: 'a receiver ends or is started again', weight: 1,
  run: (world, prng) => {
    const all = [...woken_of(world).values()]
    if (all.length === 0) return
    const woken = pick(prng, all)
    if (woken.program?.gone === false) {
      woken.program.signal(pick(prng, ['SIGKILL', 'SIGTERM']))
    } else receiver_start(world, woken)
  },
}

const looked_after: Step = {
  name: 'somebody looks how a receiver does', weight: 1, calm: true,
  run: async (world, prng) => {
    const all = [...woken_of(world).values()]
    if (all.length === 0 || !world.serving()) return
    const { agent } = pick(prng, all)
    const off = prng.chance(0.3)
    const told = await wake_said(world, agent, [off ? 'disable' : 'status'],
      await has_place(world, agent))
    if (off && told !== null) switched_off(world, agent)
  },
}

async function has_place(world: World, agent: Agent): Promise<boolean> {
  const { members = [] } = await chat_read(world.stage, agent.board) ?? {}
  return members.some(({ id }) => id === ledger_of(world).member(agent))
}

function switched_off(world: World, agent: Agent): void {
  const all = woken_of(world)
  all.get(agent)?.program?.signal('SIGTERM')
  all.delete(agent)
}

// Before all comes to rest the person sees to each: one that fell over is started again, and where
// nobody knows whether a request was done, which `status` says, it is switched off. A command that
// failed says nothing of it: Yink may hand it requests as before.
export async function receivers_rest(world: World): Promise<void> {
  for (const woken of [...woken_of(world).values()]) {
    const { agent } = woken
    const told = await wake_said(world, agent, ['status'], false)
    const [on, error] = told === null ? [await has_place(world, agent), null]
      : [told.enabled === true, told.last_error ?? null]
    if (!on) switched_off(world, agent)
    else if (error !== null && !String(error).startsWith('not_started')) {
      if (await wake_said(world, agent, ['disable'], true) !== null) switched_off(world, agent)
    } else if (woken.program?.gone !== false) receiver_start(world, woken)
  }
}

// Whether Yink says itself that it does not know what became of a request it handed to a receiver
// of this board: it hands over no other until the person has seen to it, which they then do.
export async function handed_unsure(world: World, board: string): Promise<boolean> {
  for (const { agent } of [...woken_of(world).values()]) {
    if (agent.board !== board) continue
    const told = await wake_said(world, agent, ['status'], false)
    const error = told?.last_error ?? null
    if (error === null || String(error).startsWith('not_started')) continue
    if (await wake_said(world, agent, ['disable'], true) !== null) switched_off(world, agent)
    return true
  }
  return false
}

export const receiver_steps: readonly Step[] = [set_up, falls, looked_after]
