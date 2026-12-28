// Commands given something odd, missing, too long or too many while nothing else goes on. One that
// is refused says why and leaves all as it was. What the command does not even ask the board for,
// the board itself refuses as well: a page or another program asks without the command.

import { command_start, printed_json, said_check, type Who } from '../../agents/command_checks'
import { command_made, oddly, type Made } from '../../agents/commands'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import { differences, told } from '../../world/checks'
import { of_the_program } from '../../world/moves'
import { settled } from '../../world/run'
import { places_open } from '../../world/unfinished'
import type { Step } from '../../world/step'
import { odd_value } from '../../world/words'
import type { View } from '../../world/views'
import { json_of, type Recorded, type World } from '../../world/world'
import { boards_list } from '../boards'
import { flows_read } from './flows'
import { chat_read, ended as item_ended } from './life'
import { agent_some, all_rests, ended, given_of } from './terminal'

type Named = Made & { readonly name: string }
type Swap = { readonly was: string; readonly is: string }

// Programs that only show something say nothing of how it went, and one ends the board.
const left_out = new Set(['stop', 'pair', 'whiteboard-key'])
const long_max = 20_000
const after_ms = 200
const rest_ms_max = 30_000

function odd_text(prng: Prng): string {
  // Each length has its chance, short or long.
  if (prng.chance(0.4)) return 'long '.repeat(long_max).slice(0, long_max ** prng.fraction() | 0)
  const one = odd_value(prng)
  return (typeof one === 'string' ? one : JSON.stringify(one)).replaceAll('\0', '')
}

// Files anywhere but in the board's own folder, which is looked at through what the board tells.
function files_seen({ mac, place }: World): Map<string, string> {
  return new Map([...mac.files.all()].flatMap(({ file, node }) =>
    // A program that listens writes beside its private file all the time.
    node.kind === 'file' && !file.startsWith(place.data) && !file.includes('.spool/')
      ? [[file, `${node.ino} ${node.size} ${node.mtime_ms}`] as const] : []))
}

// Whether an agent that was started before is still on its way, or one is at work: it joins or
// answers meanwhile by itself.
const others_go_on = (world: World, views: View) => places_open(views).length > 0 ||
  world.work_goes_on.some((goes_on) => goes_on()) ||
  [...views.values()].some((view) =>
    (view as { starting?: unknown } | null)?.starting !== undefined)

// Does something that is to change nothing when it is refused. Whether it was.
export async function nothing_changes(
  world: World, name: string, about: string, act: () => Promise<boolean>,
): Promise<void> {
  const [views, files] = [await told(world), files_seen(world)]
  const { server } = world
  const before = others_go_on(world, views)
  if (!(await act())) return
  await settled(world, after_ms)
  if (world.server !== server || !world.serving()) return
  if (before || others_go_on(world, views)) return
  const now = files_seen(world)
  const changed = [...new Set([...files.keys(), ...now.keys()])].filter((file) =>
    files.get(file) !== now.get(file))
  if (changed.length > 0) {
    world.finding('the rest keeps working', `refused, and files changed: ${name}`,
      `The command ${name} was refused, and changed files all the same.`,
      `${about}\n${changed.slice(0, 5).join('\n')}`)
  }
  differences(world, views, await told(world), {
    words: `${name} was refused (${about.slice(0, 300)})`, key: `refused, and changed: ${name}`,
    exempt: of_the_program,
  })
}

// Runs it, and says whether it was refused, and what it asked the board to do.
async function runs(world: World, who: Who, made: Named) {
  const before = new Set(world.asked)
  const child = command_start(who, made)
  await ended(world, child)
  const { code } = child.ending!
  const { out, err } = child.printed
  if (code !== null && code <= 128) {
    said_check(world, made, { code, out, err }, made.args.join(' ').slice(0, 600))
  }
  const said = printed_json(out)
  if (code === 0 && said !== null) made.done?.(said)
  const asked = world.asked.filter((one) =>
    !before.has(one) && one.method !== 'GET' && one.body !== null && one.by === who.by)
  // Another agent began to draw and gave up: what it did until then is its own.
  return { refused: code !== 0 && said?.code !== 'draw_refused', asked }
}

const swapped = (value: unknown, swaps: readonly Swap[]): unknown => {
  if (Array.isArray(value)) return value.map((one) => swapped(one, swaps))
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([name, one]) =>
      [name, swapped(one, swaps)]))
  }
  const swap = swaps.find(({ was }) => was === String(value))
  if (swap === undefined) return value
  return typeof value === 'number' && swap.is.trim() !== '' && !Number.isNaN(Number(swap.is))
    ? Number(swap.is) : swap.is
}

// What a command asked, with other values in the places of those it was given.
function asked_with(asked: Recorded, swaps: readonly Swap[]): Recorded {
  const body = JSON.stringify(swapped(json_of(asked.body), swaps))
  return { ...asked, body: new TextEncoder().encode(body) }
}

const own_headers = /^(content-type|authorization|x-board-.*)$/

async function board_asked(world: World, made: Named, asked: Recorded): Promise<void> {
  const about = `${asked.path}\n${Buffer.from(asked.body!).toString().slice(0, 600)}`
  const headers = Object.fromEntries(Object.entries(asked.headers).filter(([name]) =>
    own_headers.test(name)))
  await nothing_changes(world, `${made.name}, asked of the board`, about, async () => {
    const answer = await world.stage.ask(asked.path, {
      method: asked.method, headers, body: Buffer.from(asked.body!), bare: true,
    })
    if (!answer.ok) return true
    world.finding('nobody changes what is not theirs', `the board takes it: ${made.name}`,
      `What the command ${made.name} refuses, the board does when it is asked itself.`,
      `yink ${made.args.join(' ').slice(0, 900)}\n${about}\n${answer.text.slice(0, 300)}`)
    return false
  })
}

// Whether nobody works on anything any more: what agents do meanwhile changes a board as well.
async function at_rest(world: World, boards: readonly string[]): Promise<boolean> {
  for (let wait_ms = 100; wait_ms < rest_ms_max; wait_ms *= 2) {
    const chats = await Promise.all(boards.map((id) => chat_read(world.stage, id)))
    const flows = await flows_read(world.stage)
    if (chats.every((chat) => chat !== null && (chat.items ?? []).every(item_ended) &&
      (chat.asked ?? []).every(item_ended)) &&
      flows?.runs.every(({ phase }) => phase === 'ended')) return true
    await settled(world, wait_ms)
  }
  return false
}

async function limit_tried(world: World, prng: Prng): Promise<void> {
  const boards = (await boards_list(world.stage)).sessions.map(({ id }) => id)
    .filter((id) => id !== 'default')
  if (boards.length === 0) return
  const agent = await agent_some(world, prng, boards)
  const board = agent?.board ?? pick(prng, boards)
  const { who, given } = given_of(world, prng, board, agent)
  const first = await command_made(given)
  if (first === null || left_out.has(first.name)) return
  if (prng.chance(0.5)) {
    if (!(await at_rest(world, boards))) return
    const odd = { ...first, args: oddly(prng, first.args) }
    await nothing_changes(world, odd.name, `yink ${odd.args.join(' ')}`.slice(0, 900),
      async () => (await runs(world, who, odd)).refused)
    return all_rests(world, prng, board)
  }
  // Once as it should be, then the same command again with one value that is odd.
  const well = await runs(world, who, first)
  await all_rests(world, prng, board)
  const next = await command_made(given, first.name)
  if (next === null || !world.serving() || !(await at_rest(world, boards))) return
  const values = next.args.flatMap((one, at) =>
    at > 1 && next.args[at - 1]!.startsWith('--') && !one.startsWith('--') &&
      next.args[at - 1] !== '--binding' ? [at] : [])
  if (values.length === 0) return
  const at = pick(prng, values)
  const odd_words = odd_text(prng)
  const odd = { ...next, args: next.args.map((one, place) => place === at ? odd_words : one) }
  let own = false
  await nothing_changes(world, odd.name, `yink ${odd.args.join(' ')}`.slice(0, 900), async () => {
    const { refused, asked } = await runs(world, who, odd)
    own = refused && asked.length === 0
    return refused
  })
  const last = well.asked.at(-1)
  // One that begins as an option does is refused for how the line is written, not for what it says.
  if (own && last !== undefined && first.args.length === odd.args.length &&
    first.args[at - 1] === odd.args[at - 1] && !odd.args[at]!.startsWith('-')) {
    const swaps = first.args.map((was, place) => ({ was, is: odd.args[place]! }))
      .filter(({ was, is }) => was !== is)
    const asked = asked_with(last, swaps)
    const without = asked_with(last, swaps.filter(({ is }) => is !== odd.args[at]))
    // Only when that value goes to the board at all.
    const goes = Buffer.compare(asked.body!, without.body!) !== 0
    if (goes && world.serving()) await board_asked(world, odd, asked)
  }
  await all_rests(world, prng, board)
}

export const limit_steps: readonly Step[] = [{
  name: 'a command is given something odd', weight: 2, calm: true,
  run: async (world, prng) => {
    // At other times agents and the person now and then write one wrong: agents/commands.ts.
    if (world.calm && world.serving()) await limit_tried(world, prng)
  },
}]

const files_seen_original = files_seen
const staged_recording = /\/(?:board-ear|board-early|board-take)-[^/]+\//
;(files_seen as unknown as (world: World) => Map<string, string>) = (world: World) =>
  new Map([...files_seen_original(world)].filter(([file]) => !staged_recording.test(file)))
