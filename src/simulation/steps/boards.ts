// Boards and projects: made, named, moved, put in order and deleted, by the person on any of their
// devices, several at once.

import { pick } from '../outside/chance'
import type { Prng } from '../prng'
import type { Browser } from '../world/browser'
import type { Effect } from '../world/effects'
import { unsure, type SlotRead } from '../world/slots'
import { anywhere } from '../world/person'
import type { Kit } from '../world/run'
import type { Step } from '../world/step'
import type { World } from '../world/world'

type Listed = {
  sessions: { id: string; name: string | null }[]
  projects: { id: string; name: string; parent?: string; boards: string[] }[]
}

// One of the person's own browsers that is there now.
export function yours(world: World, prng: Prng): Browser {
  const there = world.browsers.filter((browser) =>
    browser.person === world.you && !browser.program.gone && browser.paged &&
    (!world.calm || browser === world.stage || world.paired.has(browser)))
  return there.length === 0 ? world.stage : pick(prng, there)
}

export async function boards_list(browser: Browser): Promise<Listed> {
  const { json } = await browser.ask('/api/sessions')
  return json?.sessions === undefined ? { sessions: [], projects: [] } : json as Listed
}

// As a name is kept: Yink takes the spaces around it and between its words together.
export const clean = (name: unknown) =>
  typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : unsure

export const board_name: SlotRead = async (world, name) => {
  const { sessions } = await boards_list(world.stage)
  // No answer: there is always a board.
  if (sessions.length === 0) return unsure
  return sessions.find(({ id }) => name.endsWith(id))?.name
}
const project_name: SlotRead = async (world, name) => {
  const { sessions, projects } = await boards_list(world.stage)
  if (sessions.length === 0) return unsure
  return projects.find(({ id }) => name.endsWith(id))?.name
}

export const board_made: Step = {
  name: 'a board is made', weight: 5, calm: true, makes: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const { projects } = prng.chance(0.4) ? await boards_list(browser) : { projects: [] }
    // Where it is becomes known with the answer, which may be lost.
    const mark = world.mark('board name', browser.person, anywhere)
    const name = world.words(prng, mark, 80)
    const project = projects.length > 0 ? pick(prng, projects).id : undefined
    const json = { ...(prng.chance(0.9) && { name }), ...(project && { project }) }
    const asked_ms = world.clock.elapsed_ms()
    const answer = await browser.ask('/api/sessions', { json })
    const made = answer.json?.session?.id ?? answer.error ?? ''
    world.note(`a board is made: ${answer.status} ${made}`)
    world.works('make a board', answer)
    const id = answer.json?.session?.id as string | undefined
    if (!answer.ok || id === undefined) return
    world.boards.add(id)
    if (json.name === undefined) return
    mark.board = id
    world.slots.write(`board name ${id}`, board_name, clean(name), asked_ms)(answer)
  },
}

const board_renamed: Step = {
  name: 'a board is renamed', weight: 5, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const { sessions } = await boards_list(browser)
    if (sessions.length === 0) return
    const { id } = pick(prng, sessions)
    const mark = world.mark('board name', browser.person, id)
    const name = world.words(prng, mark, 80)
    const answer = await browser.ask('/api/sessions/rename', { json: { session: id, name } })
    world.note(`board ${id} is renamed: ${answer.status} ${answer.error ?? ''}`)
    world.works('rename a board', answer)
  },
}

const board_deleted: Step = {
  name: 'a board is deleted', weight: 1.5, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const { sessions } = await boards_list(browser)
    if (sessions.length < 2) return
    const { id, name } = pick(prng, sessions)
    world.board_ending(id)
    const json = { session: id, ...(prng.chance(0.7) && { name }) }
    const answer = await browser.ask('/api/sessions/delete', { json })
    world.note(`board ${id} is deleted: ${answer.status} ${answer.error ?? ''}`)
    if (json.name !== undefined) world.works('delete a board', answer)
    if (answer.ok) world.board_ended(id)
  },
}

const project_made: Step = {
  name: 'a project is made', weight: 2, calm: true, makes: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const { projects } = await boards_list(browser)
    const mark = world.mark('project name', browser.person, null)
    const name = world.words(prng, mark, 80)
    const parent = projects.length > 0 && prng.chance(0.5) ? pick(prng, projects).id : null
    const asked_ms = world.clock.elapsed_ms()
    const answer = await browser.ask('/api/projects', { json: { name, parent } })
    world.note(`a project is made: ${answer.status} ${answer.json?.project?.id ?? ''}`)
    if (parent === null) world.works('make a project', answer)
    const id = answer.json?.project?.id as string | undefined
    if (!id) return
    world.slots.write(`project name ${id}`, project_name, clean(name), asked_ms)(answer)
  },
}

const project_changed: Step = {
  name: 'a project is renamed, moved or deleted', weight: 3, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const { projects } = await boards_list(browser)
    if (projects.length === 0) return
    const { id, parent, name } = pick(prng, projects)
    const other = pick(prng, projects)
    const how = pick(prng, ['rename', 'rename', 'move', 'delete'] as const)
    if (how === 'rename') {
      const mark = world.mark('project name', browser.person, null)
      const next = world.words(prng, mark, 80)
      const renamed = await browser.ask(
        '/api/projects/rename', { json: { project: id, name: next } })
      return world.works('rename a project', renamed)
    }
    if (how === 'move') {
      const to = prng.chance(0.3) ? null : other.id
      const json = {
        project: id, to, from: parent ?? null,
        ...(prng.chance(0.3) && { index: world.calm ? 0 : prng.below(4) }),
      }
      const moved = await browser.ask('/api/projects/move', { json })
      if (to === null) world.works('take a project out of another', moved)
      return
    }
    world.slots.end(`project name ${id}`)
    const answer = await browser.ask('/api/projects/delete', { json: { project: id, name } })
    world.note(`project ${id} is deleted: ${answer.status}`)
    return world.works('delete a project', answer)
  },
}

const board_filed: Step = {
  name: 'a board is moved or put in order', weight: 3, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const { sessions, projects } = await boards_list(browser)
    if (sessions.length === 0) return
    const { id } = pick(prng, sessions)
    const from = projects.find(({ boards }) => boards.includes(id))?.id ?? null
    if (prng.chance(0.6)) {
      const project = projects.length === 0 || prng.chance(0.3) ? null : pick(prng, projects).id
      const index = { index: world.calm ? 0 : prng.below(5) }
      const json = { session: id, project, from, ...(prng.chance(0.5) && index) }
      const moved = await browser.ask('/api/sessions/move', { json })
      // The first board stays outside of projects.
      return id === 'default' ? undefined : world.works('move a board', moved)
    }
    const inside = projects.find((one) => one.id === from)?.boards ??
      sessions.filter((one) => !projects.some(({ boards }) => boards.includes(one.id)))
        .map((one) => one.id)
    const boards = [...inside]
    for (let at = boards.length - 1; at > 0; at -= 1) {
      const to = prng.below(at + 1)
      ;[boards[at], boards[to]] = [boards[to]!, boards[at]!]
    }
    const ordered = await browser.ask('/api/sessions/order', { json: { project: from, boards } })
    return world.works('put boards in order', ordered)
  },
}

const effects: Effect[] = [
  {
    path: '/api/sessions/rename',
    slot: ({ session, name }) => typeof session !== 'string' ? null
      : { name: `board name ${session}`, read: board_name, value: clean(name) },
  },
  {
    path: '/api/projects/rename',
    slot: ({ project, name }) => typeof project !== 'string' ? null
      : { name: `project name ${project}`, read: project_name, value: clean(name) },
  },
]

const steps: Step[] = [
  board_made, board_renamed, board_deleted, project_made, project_changed, board_filed,
]

export const boards_kit: Kit = { steps, effects }
