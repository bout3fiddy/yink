// An agent puts something in its folders that is to lead Yink's programs astray (agents/astray.ts),
// and work goes on there: agents are started and asked, run their commands, and pages are looked
// at.

import { astray_of } from '../../agents/astray'
import { ledger_of } from '../../agents/ledger'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Kit } from '../../world/run'
import type { World } from '../../world/world'
import { yours } from '../boards'
import { agent_start, staffed, words_sent } from './life'
import { command_runs } from './terminal'

// What makes Yink's programs look into the folders of a board's agents.
async function goes_on(world: World, prng: Prng, board: string): Promise<void> {
  const browser = yours(world, prng)
  const agents = [...ledger_of(world).agents.values()].filter((one) =>
    one.board === board && one.ended_ms === null)
  const asks = () => words_sent(world, prng, browser, board)
  const commands = () => command_runs(world, prng, board, agents.length === 0 ? null
    : pick(prng, agents))
  await pick(prng, [
    asks, asks, commands, commands, commands,
    async () => {
      await agent_start(world, prng, browser, board)
      await staffed(world, browser, board)
      await asks()
    },
    () => browser.ask('/api/latest'),
    () => browser.ask(`/api/board/prompt?session=${board}`),
  ])()
}

export const astray_kit: Kit = {
  // What is put there makes much go another way, so that most runs are left without.
  share: 0.3,
  setup: (world) => void astray_of(world),
  steps: [{
    name: 'an agent puts something in the place of a file', weight: 14,
    run: async (world, prng) => {
      const board = astray_of(world).puts(prng)
      if (board === null) return
      if (prng.chance(0.4)) astray_of(world).puts(prng)
      for (let left = prng.between(1, 4); left > 0; left -= 1) await goes_on(world, prng, board)
    },
  }],
}
