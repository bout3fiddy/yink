// The person goes away and leaves the computer on: every page is closed or its device put aside,
// and hours pass. Agents nobody needs may go then, and are to be back when they are asked.

import { ledger_of } from '../../agents/ledger'
import { woken_of } from '../../agents/receiver'
import { pick, pick_weighted } from '../../outside/chance'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { pens_of } from '../requests/drawing'
import { devices } from '../screens/pages'
import { chat_read, free, words_sent } from './life'

const hour_ms = 3600_000
const back_ms = 60_000

export function pages_left(world: World, away_ms: number): void {
  const pens = pens_of(world)
  for (const pen of pens.there()) if (pen.browser.computer === world.mac) pens.close(pen, true)
  for (const device of devices(world)) {
    if (device.browser.computer !== world.mac) continue
    for (const tab of [...device.tabs]) device.tab_close(tab)
  }
  const now_ms = world.clock.elapsed_ms()
  for (const computer of new Set(world.browsers.map((one) => one.computer))) {
    if (computer !== world.mac && computer.asleep_until_ms <= now_ms) computer.sleep(away_ms)
  }
}

// The boards with agents that are there or asleep, and take what they are asked.
async function boards_staffed(world: World): Promise<string[]> {
  const ids = new Set([...ledger_of(world).agents.values()].filter((agent) =>
    agent.ended_ms === null && !woken_of(world).has(agent)).map(({ board }) => board))
  const staffed: string[] = []
  for (const id of ids) {
    if (free(world, await chat_read(world.stage, id)).length > 0) staffed.push(id)
  }
  return staffed
}

export async function asked_again(world: World, prng: Prng): Promise<void> {
  const boards = await boards_staffed(world)
  if (boards.length > 0) await words_sent(world, prng, world.stage, pick(prng, boards))
}

const away: Step = {
  name: 'the person is away for hours', weight: 0.7, calm: true,
  run: async (world, prng) => {
    // Each hour takes long to run, so few are of days. A computer that sleeps is another step's.
    const most = world.calm ? 1.5 : pick_weighted(prng, [[3, 20], [8, 3], [60, 1]])
    const away_ms = prng.between(0.6 * hour_ms, most * hour_ms)
    world.note(`the person is away for ${(away_ms / hour_ms).toFixed(1)} hours`)
    pages_left(world, away_ms)
    if (!world.calm) {
      world.skip_ms = away_ms + back_ms
      return
    }
    world.much_went_on = true
    await settled(world, away_ms + back_ms)
    await asked_again(world, prng)
  },
}

export const away_steps: readonly Step[] = [away]
