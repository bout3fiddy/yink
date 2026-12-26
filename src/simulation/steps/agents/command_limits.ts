// How long a word or how large a number a command takes is found by trying: the same command is run
// again and again with one of its values longer or larger, until the most that is taken is known.
// One more is refused in words. Between the two stands a number that Yink's source calls a limit.

import { command_start, printed_json, said_check } from '../../agents/command_checks'
import { command_made, type Made } from '../../agents/commands'
import { uuid_v7 } from '../../agents/commands_canvas'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { boards_list } from '../boards'
import { largest, limit_between, type Tried } from '../requests/limits'
import { agent_some, all_rests, ended, given_of, switches_off } from './terminal'

type Named = Made & { readonly name: string }
// One of the words of a command, and what it becomes.
type Value = { readonly at: number; readonly kind: 'text' | 'number'; readonly size: number }

// These end the board, wait for somebody, or only show something.
const left_out = /^(stop|start|pair|update|install|whiteboard-(key|listen|next|poll|ask))$/
const most = { text: 200_000, number: Number.MAX_SAFE_INTEGER }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/
// Said when it is not the size that is wrong.
const refused_code = /usage|invalid|too_|limit|large|long/

function value_some(prng: Prng, { args }: Named): Value | null {
  const all = args.flatMap((one, at): Value[] => {
    const option = args[at - 1] ?? ''
    if (!option.startsWith('--') || one.startsWith('-') || one === '' || one.includes('/') ||
      uuid.test(one) || /binding|session|board|member|key/.test(option)) return []
    return [/^\d+$/.test(one) ? { at, kind: 'number', size: Number(one) }
      : { at, kind: 'text', size: one.length }]
  })
  return all.length === 0 ? null : pick(prng, all)
}

type Again = { readonly args: string[]; readonly kept: () => void }

// The same as a new command, with words and a name of its own. `kept` is called once it was taken:
// its words belong where those of the first do.
export function command_anew(
  world: World, prng: Prng, { args }: Pick<Made, 'args'>,
): Again {
  const marks = world.marks.in(args.join(' ')).map((was) => {
    const { kind, author, board, tried, shown_on } = was
    const is = world.mark(kind, author, board, tried)
    if (shown_on !== undefined) is.shown_on = shown_on
    return { was, is }
  })
  return {
    args: args.map((one) => uuid.test(one) ? uuid_v7(prng, world.mac.date_ms())
      : marks.reduce((now, { was, is }) => world.marks.renamed(now, was, is), one)),
    kept: () => {
      for (const { was, is } of marks) is.board = was.board
    },
  }
}

// Blanks around words are not counted by whoever takes them off.
const with_size = (word: string, { kind }: Value, size: number): string =>
  kind === 'number' ? String(size) : word.trim().slice(0, size).padEnd(size, 'a')

async function limit_looked_for(world: World, prng: Prng): Promise<void> {
  const boards = (await boards_list(world.stage)).sessions.map(({ id }) => id)
    .filter((id) => id !== 'default')
  if (boards.length === 0) return
  const agent = await agent_some(world, prng, boards)
  const board = agent?.board ?? pick(prng, boards)
  const { who, given } = given_of(world, prng, board, agent)
  const first = await command_made(given)
  const value = first === null || left_out.test(first.name) || switches_off(world, first) ? null
    : value_some(prng, first)
  if (first === null || value === null) return
  const about = `${first.name} ${first.args[value.at - 1]}`
  let tries = 0
  const last = new Map<Tried, string>()
  const fits = async (size: number): Promise<Tried> => {
    const { args, kept } = command_anew(world, prng, first)
    args[value.at] = with_size(args[value.at]!, value, size)
    const child = command_start(who, { ...first, args })
    tries += 1
    await ended(world, child)
    const { code } = child.ending!
    const { out, err } = child.printed
    if (code === null || code > 128) return 'other'
    said_check(world, first, { code, out, err }, args.join(' ').slice(0, 600))
    const json = printed_json(out)
    if (code === 0 && json !== null) {
      first.done?.(json)
      kept()
    }
    const why = String(json?.code ?? err)
    const tried = code === 0 ? 'taken' : refused_code.test(why) ? 'refused' : 'other'
    last.set(tried, args[value.at]!)
    return tried
  }
  // The name of something there is may be no letter longer, whatever the limit.
  for (const near of [value.size, value.size + 1]) if (await fits(near) !== 'taken') return
  const size = await largest({ size: value.size + 1, step: 1 }, most[value.kind], fits)
  // Others may have been refused for how many there were: the last of each is run once more.
  const found = size !== null && await fits(size) === 'taken' && await fits(size + 1) === 'refused'
  if (!found) return world.note(`no limit is found: ${about}, after ${tries} tries`)
  const json = (tried: Tried) => ({
    value: value.kind === 'number' ? Number(last.get(tried)) : last.get(tried),
  })
  const named = limit_between(json('taken'), json('refused'), { way: ['value'], kind: value.kind })
  world.note(`${about}: ${size} is the most, ${named ?? 'which has no name'}, ${tries} tries`)
  if (named === null) {
    world.finding('a limit is where it is said to be', `no limit is called so: ${about}`,
      `The most that ${about} takes is ${size}, and nothing in Yink’s source is a limit of that.`,
      `yink ${first.args.join(' ').slice(0, 900)}`)
  }
  await all_rests(world, prng, board)
}

export const command_limit_steps: readonly Step[] = [{
  name: 'how much a command takes is found by trying', weight: 2.5, calm: 3, much: true,
  run: async (world, prng) => {
    if (world.serving()) await limit_looked_for(world, prng)
  },
}]
