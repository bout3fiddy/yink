// Two of a kind that are called the same. They come by two names, so that it is known which row is
// whose, and are then given one name for both, a plain one or that of something every object has.
// Each thing one can press in the row of the one does what it does to that one alone.

import { pick } from '../../outside/chance'
import { Hand } from '../../screen/hand'
import { Keys } from '../../screen/keys'
import type { Page } from '../../screen/page'
import type { Prng } from '../../prng'
import { names_of_all } from '../../world/classes'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { row_done, rows_of, ways_on, within, type Row } from './gone'
import { page_calm, until } from './pages'
import { kinds, thing_ends, thing_made, told } from './named'
import { mixed } from './scripts_any'

const seen_ms_max = 8000
const ways_max = 7
const tries_max = 4

type Pair = {
  readonly world: World; readonly prng: Prng; readonly page: Page; readonly hand: Hand
  readonly kind: string; readonly ids: readonly string[]; readonly rows: readonly Row[]
}

// The rows of both, on whatever part of the page shows them.
async function rows_found(
  world: World, prng: Prng, hand: Hand, marks: readonly string[],
): Promise<Row[] | null> {
  const found = () => marks.map((mark) => rows_of(hand).find((row) => row.mark === mark &&
    row.box.querySelectorAll('li').length === 0))
  for (let count = 0; count < ways_max && hand.there; count += 1) {
    if (await until(world, () => !found().includes(undefined), count === 0 ? 1500 : 500)) {
      const rows = found() as Row[]
      return rows[0]!.box === rows[1]!.box ? null : rows
    }
    const ways = hand.pressables().filter((one) => one.matches(ways_on))
    if (ways.length === 0) await new Keys(hand).key('Escape')
    else await hand.press(pick(prng, ways), hand.page.device.touch ? 'touch' : 'mouse')
    await settled(world, 600)
  }
  return null
}

// Something in the row of one is pressed, down to its last yes. The other stays as it is.
async function one_pressed(it: Pair, at: number): Promise<boolean> {
  const { world, prng, page, hand, kind, ids, rows } = it
  const [mine, others] = [ids[at]!, ids[1 - at]!]
  if (!hand.there || !rows[at]!.box.isConnected || within(hand, rows[at]!.box).length === 0) {
    return false
  }
  const by = world.stage
  const list = async () => new Map((await kinds[kind]!.list(by)).map((one) => [one.id, one]))
  const before = await list()
  const done = await row_done(world, prng, hand, rows[at]!)
  await settled(world, 500)
  const after = await list()
  world.note(`${page.device.name}, page ${page.number}: of two ${kind}s called the same, the ${
    at === 0 ? 'first' : 'second'}: ${done.join(', then ')}`)
  if (before.has(others) && told(before.get(others)) !== told(after.get(others))) {
    world.finding('a page does what it says', `does it to another of the same name: ${kind}`,
      `Of two ${kind}s with one name, what is pressed in the row of the one is done to the other.`,
      `${done.join(', then ')}\npressed ${mine}: ${told(before.get(mine))}, now ${
        told(after.get(mine))}\nother ${others}: ${told(before.get(others))}, now ${
        told(after.get(others))}\n${page.device.name}, page ${page.number}`)
  }
  await new Keys(hand).key('Escape')
  await settled(world, 300)
  return true
}

async function kind_tried(world: World, prng: Prng, page: Page, kind: string): Promise<void> {
  const { list, name } = kinds[kind]!
  const by = world.stage
  const hand = new Hand(world, page)
  const made = [await thing_made(world, kind), await thing_made(world, kind)]
    .filter((one) => one !== null)
  const [ids, words] = [made.map(({ id }) => id), made.map(({ mark }) => mark)]
  if (ids.length === 2) {
    const rows = await rows_found(world, prng, hand, words)
    if (rows !== null) {
      const both = prng.chance(0.6) ? pick(prng, names_of_all) : `both ${words[0]}`
      for (const id of ids) await name(by, id, both)
      const shown = () => rows.every(({ box }) => box.textContent?.includes(both))
      const same = await until(world, () => !hand.there || shown(), seen_ms_max)
      world.note(`two ${kind}s are called ${both}: ${same}`)
      const it: Pair = { world, prng, page, hand, kind, ids, rows }
      for (let count = 0; same && count < tries_max; count += 1) {
        if (!(await one_pressed(it, prng.below(2)))) break
      }
    } else world.note(`the rows of two ${kind}s are not found`)
  }
  const left = new Set((await list(by)).map(({ id }) => id))
  for (const id of ids.filter((one) => left.has(one))) {
    await thing_ends(world, kind, id)
  }
}

const two_alike: Step = {
  name: 'two of a kind are called the same', weight: 1.5, calm: 3,
  run: async (world, prng) => {
    if (!world.calm) return
    const page = await page_calm(world, prng, ({ entry }) =>
      new URL(entry.url).pathname === '/', async () => '/')
    if (page === null) return
    page.device.hand = true
    try {
      for (const kind of mixed(prng, Object.keys(kinds)).slice(0, 2)) {
        if (!page.program.gone && !page.closed) await kind_tried(world, prng, page, kind)
      }
    } finally {
      page.device.hand = false
    }
  },
}

export const alike_steps: readonly Step[] = [two_alike]
