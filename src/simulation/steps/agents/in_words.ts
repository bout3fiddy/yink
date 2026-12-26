// The commands that list something, read by a person and by a program: what is said in words, what
// `--quiet` prints for another command to take, and what `--json` gives tell of the same things.

import { command_start, printed_json, said_check, type Who } from '../../agents/command_checks'
import { command_made, type Json } from '../../agents/commands'
import type { Command } from '../../../cli/command_names'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { boards_list } from '../boards'
import { agent_some, ended, given_of } from './terminal'

type Thing = { readonly id: string; readonly name: string | null }
type Things = (told: Json) => readonly Thing[]

const of = (list: string, name: string, id = 'id', which = (_: Json) => true): Things => (told) =>
  ((told[list] ?? []) as Json[]).filter(which).map((one) => ({ id: one[id], name: one[name] }))

// What each lists. Those that are done are no longer said of to-dos.
const lists: readonly (readonly [Command, Things])[] = [
  ['session-list', of('sessions', 'name')], ['project-list', of('projects', 'name')],
  ['workflow-list', of('workflows', 'name')], ['feed-list', of('feeds', 'name', 'name')],
  ['feature-list', of('features', 'name', 'name')], ['feed-schema', of('tables', 'name', 'name')],
  ['todo-list', of('items', 'title', 'id', ({ status }) => ['open', 'suggested'].includes(status))],
]

// As it is once printed: half a letter becomes a sign of its own.
const plain = (text: string) => Buffer.from(text).toString().replace(/\s+/g, ' ').trim()

async function printed(world: World, who: Who, name: Command, args: readonly string[]) {
  const child = command_start(who, { args })
  await ended(world, child)
  const { ending, printed: { out, err } } = child
  const code = ending!.code ?? 1
  // Somebody ended it before it was done.
  const cut = child.told_to_end || ending!.signal !== null
  if (!cut && code <= 128) said_check(world, { name, args }, { code, out, err }, args.join(' '))
  return { code, out, cut }
}

// What is said otherwise in words than as data. Null when it is the same.
function words_wrong(things: readonly Thing[], words: string, quiet: string): string | null {
  const lines = words.split('\n').map(plain)
  for (const { id, name } of things) {
    const own = lines.filter((line) => line.includes(id))
    if (own.length === 0) return `${id} is not said`
    if (name !== null && !own.some((line) => line.includes(plain(name)))) {
      return `${name} is not said`
    }
  }
  const count = /^(\d+) \w+:/.exec(words)?.[1]
  if (count !== undefined && Number(count) !== things.length) return `${count} are said`
  const ids = quiet.split('\n').filter((line) => line !== '').map((line) => line.split(/\s/)[0]!)
  // Each may have an order of its own, such as those that are open first.
  return Bun.deepEquals(ids.sort(), things.map(({ id }) => id).sort()) ? null
    : 'others are printed for programs'
}

async function read_in_words(world: World, prng: Prng): Promise<void> {
  const boards = (await boards_list(world.stage)).sessions.map(({ id }) => id)
    .filter((id) => id !== 'default')
  if (boards.length === 0) return
  const agent = prng.chance(0.4) ? await agent_some(world, prng, boards) : null
  const { who, given } = given_of(world, prng, agent?.board ?? pick(prng, boards), agent)
  const [name, things] = pick(prng, lists)
  const made = await command_made(given, name)
  if (made === null) return
  const bare = made.args.filter((one) => !['--json', '--quiet', '-q', '--'].includes(one))
  const data = async () => {
    const { code, out, cut } = await printed(world, who, name, [...bare, '--json'])
    return { code, json: cut ? null : printed_json(out) }
  }
  const first = await data()
  const words = await printed(world, who, name, bare)
  const quiet = await printed(world, who, name, [...bare, '--quiet'])
  const last = await data()
  // Somebody changed it meanwhile.
  if (words.cut || quiet.cut || first.json === null || !Bun.deepEquals(first, last)) return
  const wrong = [words, quiet].some(({ code }) => code !== first.code) ? 'one of them fails'
    : first.code === 0 ? words_wrong(things(first.json), words.out, quiet.out) : null
  if (wrong === null) return
  world.finding('the rest keeps working', `said otherwise in words: ${name}`,
    `What ${name} says in words, or prints for programs, is not what it gives as data.`,
    `yink ${bare.join(' ')}\n${wrong}\n${words.out.slice(0, 700)}\n${quiet.out.slice(0, 700)}\n${
      JSON.stringify(first.json).slice(0, 1500)}`)
}

export const word_steps: readonly Step[] = [{
  name: 'a list is read in words', weight: 1.5, calm: true,
  run: async (world, prng) => {
    if (world.serving()) await read_in_words(world, prng)
  },
}]
