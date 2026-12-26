// Somebody talks to an agent that hears: one in a terminal, whose program for recordings turns
// them into words (`agents/hearing.ts`).

import '../../agents/commands'
import { sessions_of } from '../../agents/by_hand'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import { settled, waited } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { agent_joins } from '../agents/by_hand'
import { take_tell } from '../agents/carried'
import { boards_list, yours } from '../boards'
import { pen_open, pens_of } from './drawing'
import { talk_drawn } from './takes'
import { recording_sent } from './talk'

const opens_ms_max = 30_000

// The board of an agent that hears. Where there is none, the person starts one first.
async function board_heard(world: World, prng: Prng): Promise<string | null> {
  if (!world.serving() || world.mac.asleep_until_ms > world.clock.elapsed_ms()) return null
  const boards = (await boards_list(world.stage)).sessions.map(({ id }) => id)
    .filter((id) => id !== 'default')
  if (boards.length === 0) return null
  const there = [...sessions_of(world)].filter(({ way, agent, listener }) =>
    way.hears !== 'nothing' && listener?.gone === false && boards.includes(agent.board))
  if (there.length > 0 && prng.chance(0.9)) return pick(prng, there).agent.board
  const board = pick(prng, boards)
  const hears = pick(prng, ['each', 'stays', 'stays'] as const)
  const agent = await agent_joins(world, prng, board, { hears })
  await settled(world, 3000)
  return agent === null ? null : board
}

const talked: Step = {
  name: 'somebody talks to an agent that hears', weight: 2.5, calm: true,
  run: async (world, prng) => {
    const board = await board_heard(world, prng)
    if (board === null) return
    const browser = yours(world, prng)
    if (prng.chance(0.5)) return void await recording_sent(world, prng, browser, board)
    const open = pens_of(world).there().find((pen) => pen.board === board && pen.guest === null)
    const pen = open ?? await pen_open(world, browser, board)
    if (pen === null || !(await waited(world, () => pen.settled || !pen.there, opens_ms_max)) ||
      !pen.there) return
    const take = await talk_drawn(world, prng, pen)
    if (take !== null && prng.chance(0.8)) await take_tell(world, prng, pen.browser, take)
  },
}

export const spoken_steps: readonly Step[] = [talked]
