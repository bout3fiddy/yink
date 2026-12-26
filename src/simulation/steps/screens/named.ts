// The things a person gives a name and finds in a list: how a run makes, reads, names and ends
// them, and what of each a person gave it.

import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import type { World } from '../../world/world'
import { anywhere } from '../../world/person'
import { workflow_noted } from '../../agents/ledger'
import { flows_read } from '../agents/flows'
import { boards_list } from '../boards'
import { path_todos } from '../requests/todos'

type Thing = { readonly id: string } & Readonly<Record<string, unknown>>
type Kind = {
  list(by: Browser): Promise<readonly Thing[]>
  make(by: Browser, name: string): Promise<string | undefined>
  name(by: Browser, id: string, name: string): Promise<unknown>
  end(by: Browser, id: string): Promise<unknown>
}

export const kinds: Readonly<Record<string, Kind>> = {
  board: {
    list: async (by) => (await boards_list(by)).sessions as never,
    make: async (by, name) =>
      (await by.ask('/api/sessions', { json: { name } })).json?.session?.id,
    name: (by, id, name) => by.ask('/api/sessions/rename', { json: { session: id, name } }),
    end: (by, id) => by.ask('/api/sessions/delete', { json: { session: id } }),
  },
  project: {
    list: async (by) => (await boards_list(by)).projects as never,
    make: async (by, name) =>
      (await by.ask('/api/projects', { json: { name, parent: null } })).json?.project?.id,
    name: (by, id, name) => by.ask('/api/projects/rename', { json: { project: id, name } }),
    end: (by, id) => by.ask('/api/projects/delete', { json: { project: id } }),
  },
  'to-do': {
    list: async (by) => (await by.ask(path_todos)).json?.items ?? [],
    make: async (by, title) =>
      (await by.ask(path_todos, { json: { action: 'add', title } })).json?.item?.id,
    name: (by, id, title) => by.ask(path_todos, { json: { action: 'update', id, title } }),
    end: (by, id) => by.ask(path_todos, { json: { action: 'delete', id } }),
  },
  workflow: {
    list: async (by) => (await flows_read(by))?.workflows ?? [],
    make: async (by, name) => {
      const { sessions } = await boards_list(by)
      const board = sessions.find(({ id }) => id !== 'default') ?? sessions[0]
      const json = { action: 'add', board: board?.id, name, recipe: name }
      return (await by.ask('/api/workflows', { json })).json?.workflow?.id
    },
    name: (by, id, name) => by.ask('/api/workflows', { json: { action: 'change', id, name } }),
    end: (by, id) => by.ask('/api/workflows', { json: { action: 'remove', id } }),
  },
}

// What of a thing a person gives it. The rest tells of when it was used.
const given = ['name', 'title', 'status', 'parent', 'project', 'note', 'due_date', 'muted',
  'recipe', 'schedule']
export const told = (thing: Thing | undefined): string => thing === undefined ? 'gone'
  : JSON.stringify(given.map((name) => thing[name] ?? null))

// All there is of them, by kind and number.
export async function things_told(world: World): Promise<Map<string, string>> {
  const all = new Map<string, string>()
  for (const [kind, { list }] of Object.entries(kinds)) {
    for (const one of await list(world.stage)) all.set(`${kind} ${one.id}`, told(one))
  }
  return all
}

export type Made = { readonly kind: string; readonly id: string; readonly mark: string }
// It ends by a request of the person's own computer, and its name is looked at no more.
export async function thing_ends(world: World, kind: string, id: string): Promise<unknown> {
  if (kind === 'board') world.board_ending(id)
  else if (kind === 'workflow') workflow_noted(world, id, null)
  else world.slots.end(`${kind} name ${id}`)
  const answer = await kinds[kind]!.end(world.stage, id)
  if (kind === 'board') world.board_ended(id)
  return answer
}

// One more of a kind, with a word of its own by which it is found on a page.
export async function thing_made(world: World, kind: string): Promise<Made | null> {
  const { word } = world.mark(kind === 'to-do' ? kind : `${kind} name`, world.you, anywhere)
  const id = await kinds[kind]!.make(world.stage, word)
  if (id !== undefined && kind === 'workflow') workflow_noted(world, id, word)
  return id === undefined ? null : { kind, id, mark: word }
}

// Some more of those that cost little.
export async function things_make(world: World, some: readonly string[]): Promise<Made[]> {
  const made: Made[] = []
  for (const kind of some) {
    const one = await thing_made(world, kind)
    if (one !== null) made.push(one)
  }
  return made
}

// One of them ends or gets another name, by a request and not by a hand.
export async function thing_changes(world: World, prng: Prng, one: Made): Promise<string> {
  if (prng.chance(0.6)) {
    await thing_ends(world, one.kind, one.id)
    return `${one.kind} ${one.mark} is taken away`
  }
  await kinds[one.kind]!.name(world.stage, one.id, `now ${one.mark}`)
  return `${one.kind} ${one.mark} is named anew`
}

export async function things_end(world: World, made: readonly Made[]): Promise<void> {
  const left = await things_told(world)
  for (const { kind, id } of made) {
    if (left.has(`${kind} ${id}`)) await thing_ends(world, kind, id)
  }
}
