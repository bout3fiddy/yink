// Spend one quiet action on a history that has not yet been checked in this seed. The other
// choices, including the kind of restart, remain random. A missed precondition is not coverage.

import { untroubled } from '../agents/untroubled'
import { pick } from '../outside/chance'
import type { Prng } from '../prng'
import type { Comparison } from '../world/comparisons'
import type { Kit } from '../world/run'
import type { World } from '../world/world'
import { lost_reply, retry_play } from './explore_play'
import { prompt_limit, stale_edit, task_round_trip } from './explore_edits'

type Choice = {
  checked: Comparison
  paired?: boolean
  board?: boolean
  try_it: (world: World, prng: Prng) => Promise<void>
}

const choices: readonly Choice[] = [
  { checked: 'lost Play reply', board: true, try_it: lost_reply },
  { checked: 'stale instructions', board: true, paired: true, try_it: stale_edit },
  { checked: 'prompt limit', paired: true, try_it: prompt_limit },
  { checked: 'to-do round trip', try_it: task_round_trip },
]

export function next_choice(
  compared: ReadonlySet<Comparison>, prng: Prng, paired: boolean, board: boolean,
): Choice {
  const ready = choices.filter((one) => (!one.paired || paired) && (!one.board || board))
  const untried = ready.filter(({ checked }) => !compared.has(checked))
  return pick(prng, untried.length === 0 ? ready : untried)
}

export const explore_kit: Kit = {
  explore: {
    name: 'another way through a change', weight: 1,
    run: async (world, prng) => {
      if (!world.calm || world.release_older() || !untroubled(world)()) return
      const paired = [...world.paired].some(({ program }) => !program.gone)
      const board = [...world.boards].some((id) => id !== 'default')
      const choice = next_choice(world.compared, prng, paired, board)
      world.note(`explore: ${choice.checked}`)
      await choice.try_it(world, prng)
    },
  },
  checks: [retry_play],
}
