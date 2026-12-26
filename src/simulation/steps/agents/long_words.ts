// Whatever takes words is given long ones, all in a row: each kind of request that was made in the
// run is made anew with a long text in the place of each text somebody wrote. Then all is read
// that anybody is told: what the board tells, what agents are handed, and what each command prints
// that only reads. Whoever is told a part of one of the texts must be able to see that
// (world/whole.ts).

import { command_judged, command_start } from '../../agents/command_checks'
import { given_kinds } from '../../agents/commands_given'
import { ledger_of } from '../../agents/ledger'
import { shuffled } from '../../outside/chance'
import type { Prng } from '../../prng'
import { told } from '../../world/checks'
import { settled } from '../../world/run'
import type { Mark } from '../../world/marks'
import type { Step } from '../../world/step'
import { json_of, type Recorded, type World } from '../../world/world'
import { boards_list } from '../boards'
import { anew, granted } from '../requests/anew'
import { address_of, asker } from '../requests/other_ways'
import { all_rests, switches_off } from './terminal'

const kinds_max = 25
const commands_max = 20
// From the longest that any place takes: the first that is taken shows most.
const lengths = [3900, 1400, 480, 120, 60]
const ends_something = /delete|forget|remove|reset|clear|quit|stop|end|update|pair/

// The same request, with a long text for each text with a mark in it.
function lengthened(world: World, asked: Recorded, length: number): Recorded {
  // A text that stands in two places stays the same in both.
  const longs = new Map<Mark, string>()
  const lengthen = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(lengthen)
    if (typeof value === 'object' && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, lengthen(one)]))
    }
    const [mark] = typeof value === 'string' ? world.marks.in(value) : []
    if (mark === undefined) return value
    if (!longs.has(mark)) longs.set(mark, world.marks.long(mark, length))
    return longs.get(mark)
  }
  return { ...asked, body: Buffer.from(JSON.stringify(lengthen(json_of(asked.body)))) }
}

const has_words = (world: World, { body }: Recorded): boolean =>
  json_of(body) !== null && world.marks.in(Buffer.from(body!).toString('latin1')).length > 0

// One of each address, the last there was.
function kinds_asked(world: World): Recorded[] {
  const kinds = new Map<string, Recorded>()
  for (const one of world.asked) {
    if (one.method !== 'POST' || ends_something.test(one.path) || !has_words(world, one)) continue
    kinds.set(`${address_of(one)} ${one.by.kind}`, one)
  }
  return [...kinds.values()]
}

async function long_sent(world: World, prng: Prng): Promise<number> {
  let taken = 0
  for (const one of shuffled(prng, kinds_asked(world)).slice(0, kinds_max)) {
    const by = asker(world, prng, one)
    if (by === null) continue
    for (const length of lengths) {
      if (!granted(await by.asks(lengthened(world, anew(world, prng, one), length)))) continue
      taken += 1
      break
    }
    by.ends()
  }
  return taken
}

// Every command that was given and asked the board to change nothing, once more.
async function all_read(world: World, prng: Prng): Promise<number> {
  const reads = given_kinds(world, (gave) =>
    gave.code === 0 && !gave.made.odd && gave.changes.length === 0 &&
    !/^(start|stop|install|update|pair)$/.test(gave.made.name) && !switches_off(world, gave.made))
  const some = shuffled(prng, reads).slice(0, commands_max)
  for (const { made: { name, args, input }, by, cwd, env } of some) {
    const child = command_start({ world, by, cwd, env }, { args, input })
    // Its right may have ended, and what it names be gone.
    await command_judged(world, { name, args, works: false }, child)
  }
  return some.length
}

async function long_words(world: World, prng: Prng): Promise<void> {
  if (!world.serving()) return
  const taken = await long_sent(world, prng)
  await settled(world, 1000)
  const { sessions } = await boards_list(world.stage)
  const staffed = new Set([...ledger_of(world).agents.values()].map(({ board }) => board))
  for (const { id } of sessions) if (staffed.has(id)) await all_rests(world, prng, id)
  await told(world)
  const read = await all_read(world, prng)
  world.note(`long words are taken in ${taken} places, and ${read} commands read`)
}

export const long_word_steps: readonly Step[] = [
  { name: 'all that takes words is given long ones', weight: 2.5, calm: 4, much: true,
    run: long_words },
]
