// Paired histories from the Home and Settings guide. Only change the disputed input. Check
// what another reader sees as well as the response, including after a refused write.

import { untroubled } from '../agents/untroubled'
import { pick } from '../outside/chance'
import type { Prng } from '../prng'
import type { Answer } from '../world/browser'
import type { Json } from '../world/effects'
import type { World } from '../world/world'
import { boards_list } from './boards'
import { record, type Observer } from './requests/receipts'
import { changer } from './requests/settings'

const rule = 'an edit does only what was asked'
type Response = Pick<Answer, 'ok' | 'status'>

export function stale_check(
  world: Observer, response: Response, expected: string, actual: unknown,
): void {
  if (!response.status) return
  world.comparison('stale instructions')
  if (response.status !== 409) {
    world.finding(rule, 'board prompt: missing conflict',
      'A second edit based on old board instructions did not report a conflict.',
      `Status ${response.status}.`)
  }
  if (actual !== expected) {
    world.finding(rule, 'board prompt: conflict lost the first edit',
      'The first edit of the board instructions was lost after a conflicting save.')
  }
}

export async function stale_edit(world: World, prng: Prng): Promise<void> {
  const { stage } = world
  const editor = changer(world, prng)
  if (!editor) return
  const boards = (await boards_list(stage)).sessions.filter(({ id }) => id !== 'default')
  if (boards.length === 0) return
  const board = pick(prng, boards).id
  const path = `/api/board/prompt?session=${board}`
  const well = untroubled(world)
  const { agents_did } = world
  // Two editors opened the same revision. The first saves while the second is typing.
  const base = (await stage.ask(path)).json?.text
  if (typeof base !== 'string' || base.length >= prompt_max ||
      (await editor.ask(path)).json?.text !== base) return
  const text = world.mark('words to agents', world.you, board).word
  const other = world.mark('words to agents', world.you, board).word
  const first = await editor.ask(path, { json: { base, text } })
  const saved = await stage.ask(path)
  if (!well() || agents_did !== world.agents_did) return
  if (!first.ok) return world.works('save the first edit of board instructions', first)
  if (!saved.ok) return world.works('read back the first edit of board instructions', saved)
  if (saved.json?.text !== text) {
    world.finding(rule, 'board prompt: first edit missing',
      'A fresh read did not return the instructions just saved.')
    return
  }
  const answer = await editor.ask(path, { json: { base, text: other } })
  const after = await stage.ask(path)
  if (!well() || agents_did !== world.agents_did) return
  if (!after.ok) return world.works('read board instructions after a conflict', after)
  stale_check(world, answer, text, after.json?.text)
}

const prompt_max = 8000
export function length_check(
  world: Observer, length: number, response: Response, expected: string, actual: unknown,
): void {
  if (!response.status) return
  world.comparison('prompt limit')
  if (response.ok !== (length <= prompt_max) ||
      (length > prompt_max && response.status !== 413)) {
    world.finding(rule, `settings: prompt length ${length}`,
      `The limit on instructions to all agents was applied incorrectly at ${length} characters.`,
      `Status ${response.status}.`)
  }
  if (actual !== expected) {
    world.finding(rule, 'settings: wrong instructions after save',
      'Reading the instructions after a save did not return the last valid text.',
      `Tried ${length} characters.`)
  }
}

export async function prompt_limit(world: World, prng: Prng): Promise<void> {
  const { stage, agents_did } = world
  const editor = changer(world, prng)
  if (!editor) return
  const well = untroubled(world)
  let last = ''
  for (const length of [prompt_max - 1, prompt_max, prompt_max + 1]) {
    const prefix = world.mark('words to agents', world.you, null).word
    const text = prefix.padEnd(length - 1, 'a') + 'z'
    const answer = await editor.ask('/api/settings/prompt', { json: { text } })
    if (answer.unmet || !answer.status) return
    const after = await stage.ask('/api/settings')
    if (!well() || agents_did !== world.agents_did) return
    if (!after.ok) return world.works('read instructions after a save', after)
    if (length <= prompt_max) last = text
    length_check(world, length, answer, last, after.json?.prompt)
  }
}

const path = '/api/todos'
const fields = ['id', 'board', 'title', 'note', 'project', 'due_date', 'key']
export function round_trip_check(
  world: Observer, before: Json, completed: Json | undefined, after: Json | undefined,
): void {
  world.comparison('to-do round trip')
  for (const [status, item] of [['done', completed], ['open', after]] as const) {
    const field = fields.find((name) => before[name] !== item?.[name])
    if (field || item?.status !== status) {
      world.finding(
        rule,
        `to-do: ${status} changed ${field ?? 'status'}`,
        `Marking a to-do ${status} did not preserve the item with its new status.`,
        String(before.id),
      )
    }
  }
}

export async function task_round_trip(world: World, prng: Prng): Promise<void> {
  const { stage } = world
  const { projects } = await boards_list(stage)
  const well = untroubled(world)
  const wanted = {
    action: 'add', title: world.mark('to-do', world.you, null).word,
    note: world.mark('to-do note', world.you, null).word,
    due_date: new Date(world.mac.date_ms()).toISOString().slice(0, 10),
    ...(projects.length && { project: pick(prng, projects).id }),
  }
  const added = await stage.ask(path, { json: wanted })
  const item = added.json?.item
  if (!added.ok) return world.works('add a to-do to complete', added)
  if (!record(item) || typeof item.id !== 'string') return
  const before = { board: null, key: null, project: null, ...wanted, id: item.id }
  const change = (status: string) => stage.ask(path,
    { json: { action: 'update', id: before.id, status } })
  const done = await change('done')
  const completed = await stage.ask(path)
  const open = await change('open')
  const after = await stage.ask(path)
  if (!well()) return
  if (!done.ok || !open.ok) return world.works('complete and reopen a to-do', done.ok ? open : done)
  if (!completed.ok) return world.works('read the completed to-do', completed)
  if (!after.ok) return world.works('read the reopened to-do', after)
  // Only these two changes can have advanced the list. A concurrent edit makes both
  // comparisons ambiguous. The individual receipts are still checked.
  const version = added.json?.version
  if (typeof version !== 'number' || done.json?.version !== version + 1 ||
      completed.json?.version !== version + 1 || !Array.isArray(completed.json.items) ||
      open.json?.version !== version + 2 || after.json?.version !== version + 2 ||
      !Array.isArray(after.json.items)) return
  const own = (row: Json) => row.id === before.id
  round_trip_check(world, before, completed.json.items.find(own), after.json.items.find(own))
}
