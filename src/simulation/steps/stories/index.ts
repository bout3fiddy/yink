// Stories: many things of one kind done one after another in a calm moment, each held against what
// Yink’s documentation says of it.

import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Kit } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { boards_list } from '../boards'
import { door_story } from './door'
import { flows_story } from './flows'
import { ideas_story } from './ideas'
import { rest_story } from './rest'

// What is counted for all boards together needs more than two.
const boards_wanted = [2, 2, 3, 4] as const

// Some boards, in any order, and new ones where there are too few.
async function boards_some(world: World, prng: Prng): Promise<string[]> {
  const listed = async () => (await boards_list(world.stage)).sessions.map(({ id }) => id)
    .filter((id) => id !== 'default')
  const wanted = pick(prng, boards_wanted)
  while ((await listed()).length < wanted) {
    const mark = world.mark('board name', world.you, null)
    const { ok, json } = await world.stage.ask('/api/sessions', { json: { name: mark.word } })
    const id = (json?.session as { id?: string } | undefined)?.id
    if (!ok || id === undefined) break
    mark.board = id
    world.boards.add(id)
  }
  const all = await listed()
  const some: string[] = []
  while (all.length > 0) some.push(...all.splice(all.indexOf(pick(prng, all)), 1))
  return some
}

type Story = (world: World, prng: Prng, boards: readonly string[]) => Promise<void>
const story = (name: string, tells: Story): Step => ({
  name, weight: 0.3, calm: 3, much: true,
  run: async (world, prng) => {
    // Each needs all to be well from its beginning to its end, and Yink as the documentation
    // of this release has it.
    if (!world.calm || !world.serving() || world.release_older()) return
    await tells(world, prng, await boards_some(world, prng))
  },
})

export const stories_kit: Kit = {
  steps: [
    story('agents suggest what is to be done, again and again', ideas_story),
    story('guests come to the door, again and again', door_story),
    story('workflows run at their times, day after day', flows_story),
    story('agents rest, wake and leave, again and again', rest_story),
  ],
}
