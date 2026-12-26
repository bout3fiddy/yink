// Two things with one name: boards, projects or workflows that the person calls the same. Yink
// knows each by its number, so nothing that is done to one, or told of it, is of the other.
// Pages of one name are made by the pen (pen/drawing.ts).

import { pick } from '../outside/chance'
import type { Prng } from '../prng'
import type { Kit } from '../world/run'
import { anywhere } from '../world/person'
import type { Step } from '../world/step'
import type { World } from '../world/world'
import { boards_list, yours } from './boards'
import { path_workflows } from './requests/workflows'

type Named = { path: string; json: (id: string, name: string) => object; ids: string[] }

async function things(world: World, prng: Prng): Promise<Named & { kind: string }> {
  const browser = yours(world, prng)
  const { sessions, projects } = await boards_list(browser)
  const { json } = await browser.ask(path_workflows)
  const ids = (all: readonly { id: string }[]) => all.map(({ id }) => id)
  const all = {
    'board name': { path: '/api/sessions/rename', ids: ids(sessions),
      json: (session: string, name: string) => ({ session, name }) },
    'project name': { path: '/api/projects/rename', ids: ids(projects),
      json: (project: string, name: string) => ({ project, name }) },
    'workflow name': { path: path_workflows, ids: ids(json?.workflows ?? []),
      json: (id: string, name: string) => ({ action: 'change', id, name }) },
  }
  const kind = pick(prng, ['board name', 'board name', 'project name', 'workflow name'] as const)
  return { kind, ...all[kind] }
}

const named_alike: Step = {
  name: 'two things are given one name', weight: 1.5, calm: 2,
  run: async (world, prng) => {
    const { kind, path, json, ids } = await things(world, prng)
    if (ids.length < 2) return
    const first = pick(prng, ids)
    const second = pick(prng, ids.filter((id) => id !== first))
    const mark = world.mark(kind, world.you, anywhere)
    mark.shared = true
    const name = world.words(prng, mark, 60)
    for (const id of [first, second]) {
      const answer = await yours(world, prng).ask(path, { json: json(id, name) })
      world.note(`${id} is given a ${kind} that another has: ${answer.status}`)
      world.works(`give two one ${kind}`, answer)
    }
  },
}

export const alike_kit: Kit = { steps: [named_alike] }
