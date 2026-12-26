// The person's list of what is to be done: written, changed, ticked, moved between projects and
// deleted on several devices at once, while agents add to it.

import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Json } from '../../world/effects'
import { unsure, type SlotRead } from '../../world/slots'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { boards_list, clean, yours } from '../boards'
import { suggestion_check, suggestion_limits } from './lists'
import { record, record_check, untouched_check, Versions } from './receipts'
import { read_once, row_made, type Asked, type Left, type Row, type Rule } from './watch'

export const path_todos = '/api/todos'
const fields = ['title', 'note', 'status', 'due_date', 'project', 'key'] as const
type Todo = {
  id: string; title: string; note: string | null; status: 'suggested' | 'open' | 'done'
  due_date: string | null; project: string | null; board: string | null; key: string | null
}

const listed = async (world: World) =>
  ((await read_once(world, path_todos))?.items ?? null) as Todo[] | null

const read: SlotRead = async (world, name) => {
  const [, id, field] = name.split(' ')
  const all = await listed(world)
  if (all === null) return unsure
  return all.find((one) => one.id === id)?.[field as keyof Todo]
}

export const todos_row: Row = {
  kind: 'to-do', order: 'newest first',
  read: async (world) => {
    const items = await listed(world)
    if (!Array.isArray(items)) return []
    suggestion_limits(world, items)
    return items.map(({ id, title, note }) => ({ id, place: '', text: `${title} ${note}` }))
  },
}

// Those the person wrote or took up. What an agent only suggests goes by itself after a week.
const taken = new WeakMap<World, Set<unknown>>()
const taken_of = (world: World): Set<unknown> => {
  const all = taken.get(world) ?? new Set()
  taken.set(world, all)
  return all
}

// Which one a key stands for. Another added with it may write that one, also when nobody hears so.
const keyed = new WeakMap<World, Map<unknown, unknown>>()
const keyed_of = (world: World): Map<unknown, unknown> => {
  const all = keyed.get(world) ?? new Map()
  keyed.set(world, all)
  return all
}

// As Yink keeps words of several lines, and a day.
const note_kept = (note: unknown) => typeof note !== 'string' ? null
  : note.replace(/\r\n?/g, '\n').trim() || null
const cleared = (value: unknown) => value === '' ? null : value

// What a new item, a repeated add and a partial edit promise, independent of the returned item.
// An agent's project comes from its board. An explicit empty project moves a personal item out.
function values({ json, bound }: Asked, repeated = false) {
  const { action, title, note, due_date, status, project, key } = json
  if (action === 'update') return {
    title: title === undefined ? undefined : clean(title),
    note: note === undefined ? undefined : note_kept(note),
    due_date: cleared(due_date), status, project: cleared(project),
  }
  const none = repeated ? undefined : null
  return {
    title: clean(title), note: note_kept(note) ?? none, due_date: cleared(due_date) ?? none,
    status: 'open', key: typeof key === 'string' ? key.trim().toLowerCase() : null,
    project: bound ? undefined : cleared(project) ?? null,
  }
}

const left = (id: unknown, held: Partial<Record<typeof fields[number], unknown>>): Left[] =>
  Object.entries(held).filter(([, value]) => value !== undefined)
    .map(([field, value]) => ({ name: `to-do ${id} ${field}`, value, read }))

function sets(world: World, asked: Asked): Left[] {
  const { by, json } = asked
  const { action, status, key } = json
  if (action === 'add' && keyed_of(world).has(key)) {
    const same = keyed_of(world).get(key)
    return fields.map((field) => ({ name: `to-do ${same} ${field}`, value: unsure, read }))
  }
  const { id } = json
  if (!/^(you|removed)$/.test(by.kind) || typeof id !== 'string') return []
  if (action === 'delete' || action === 'skip') {
    return fields.map((field) => ({ name: `to-do ${id} ${field}`, value: undefined, read }))
  }
  if (action === 'keep') taken_of(world).add(id)
  if (action === 'update' && status !== undefined) taken_of(world).add(id)
  if (action !== 'update' || !taken_of(world).has(id)) return []
  return left(id, values(asked))
}

// One added with the key of one that is there is that one, with what was left out kept.
function makes(world: World, asked: Asked, answer: Json): Left[] {
  const { action, key } = asked.json
  const item = answer.item as Todo | undefined
  if (action !== 'add' || typeof item?.id !== 'string') return []
  if (typeof key === 'string') keyed_of(world).set(key, item.id)
  taken_of(world).add(item.id)
  if (answer.deduped !== true) row_made(world, todos_row, item.id, asked)
  return left(item.id, values(asked, answer.deduped === true))
}

const versions = new Versions()

function receipt(world: World, asked: Asked, answer: Json): void {
  const { action, id } = asked.json
  const state = answer.state as Json | undefined
  const list = asked.bound ? undefined : { rows: state?.items }
  if (list && typeof id === 'string') suggestion_check(world, action, id, answer, list.rows)
  const before = asked.bound ? [] :
    versions.before(asked.server, state?.version, state?.items, answer.changed === true)
  if (action !== 'add' && action !== 'update') return
  const wanted = values(asked, answer.deduped === true)
  const item = answer.item
  const what = `${action} to-do`
  record_check(world, what, { ...wanted, id: action === 'update' ? id : undefined }, item, list)
  if (!record(item)) return
  const was = before.find((row) => row.id === item.id)
  if (was !== undefined) untouched_check(world, what, fields, wanted, was, item)
}

export const todo_rules: readonly Rule[] = [{ path: path_todos, sets, makes, receipt }]

function day(world: World, prng: Prng): string {
  const day_ms = 24 * 3600_000
  const at_ms = world.mac.date_ms() + (prng.below(400) - 30) * day_ms
  if (world.calm || prng.chance(0.9)) return new Date(at_ms).toISOString().slice(0, 10)
  return pick(prng, ['2027-02-29', '2028-02-29', '0000-01-01', '9999-12-31', '2027-13-01', '', 'x'])
}

function written(world: World, prng: Prng): Json {
  const mark = world.mark('to-do', world.you, null)
  const noted = world.mark('to-do note', world.you, null)
  return {
    title: world.words(prng, mark, 140),
    ...(prng.chance(0.4) && { note: prng.chance(0.2) ? '' : world.words(prng, noted, 400) }),
    ...(prng.chance(0.4) && { due_date: day(world, prng) }),
  }
}

const todo_added: Step = {
  name: 'a to-do is written', weight: 4, calm: true, makes: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const { projects } = prng.chance(0.4) ? await boards_list(browser) : { projects: [] }
    const json = {
      action: 'add', ...written(world, prng),
      ...(projects.length > 0 && { project: pick(prng, projects).id }),
      ...(prng.chance(0.2) && { key: `key-${prng.below(4)}` }),
    }
    const answer = await browser.ask(path_todos, { json })
    world.note(`a to-do is written: ${answer.status} ${answer.json?.item?.id ?? ''}`)
    world.works('write a to-do', answer)
  },
}

const todo_changed: Step = {
  name: 'a to-do is changed', weight: 6, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const { items = [] } = ((await browser.ask(path_todos)).json ?? {}) as { items?: Todo[] }
    if (items.length === 0) return
    const { id, status } = pick(prng, items)
    const told = pick(prng, ['tick', 'tick', 'words', 'words', 'project', 'delete'] as const)
    const how = status !== 'suggested' ? told : pick(prng, ['keep', 'keep', 'skip'] as const)
    let json: Json = { action: how, id }
    if (how === 'tick') json = { action: 'update', id, status: status === 'done' ? 'open' : 'done' }
    if (how === 'words') json = { action: 'update', id, ...written(world, prng) }
    if (how === 'project') {
      const { projects } = await boards_list(browser)
      const project = projects.length > 0 && prng.chance(0.7) ? pick(prng, projects).id : null
      json = { action: 'update', id, project }
    }
    const answer = await browser.ask(path_todos, { json })
    world.note(`a to-do: ${how} ${id}: ${answer.status} ${answer.json?.error ?? ''}`)
    world.works(`change a to-do (${how})`, answer)
  },
}

const board_muted: Step = {
  name: 'what a board suggests is no longer wanted', weight: 0.6, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const { sessions } = await boards_list(browser)
    if (sessions.length === 0) return
    const json = { action: 'mute_board', board: pick(prng, sessions).id, muted: prng.chance(0.6) }
    world.works('mute a board', await browser.ask(path_todos, { json }))
  },
}

export const todo_steps: readonly Step[] = [todo_added, todo_changed, board_muted]
