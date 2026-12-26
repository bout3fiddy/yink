// What stands on a board that a page shows, beside plain drawing: things a person uses where they
// stand. They come while the page is open, from another device or from an agent, and are tapped,
// dragged and left again. The steps know nothing of what each is for.

import { feature_names, features } from '../../../shared/features'
import { Canvas, deeds } from '../../pen/drawing'
import { kind_records, kind_some } from '../../pen/kinds'
import { session_file } from '../../agents/by_hand'
import { ledger_of } from '../../agents/ledger'
import { pick, pick_weighted, prng_named } from '../../outside/chance'
import { frame_of } from '../../screen/frames'
import { Hand, type Pointer } from '../../screen/hand'
import type { Page } from '../../screen/page'
import { settled, waited } from '../../world/run'
import type { Step } from '../../world/step'
import type { Prng } from '../../prng'
import { anywhere } from '../../world/person'
import type { World } from '../../world/world'
import { agent_joins } from '../agents/by_hand'
import { command_runs } from '../agents/terminal'
import { yours } from '../boards'
import { pen_draws, pen_open, pens_of, words_of } from '../requests/drawing'
import { at_page, label_of, line_some, pointer_some, press_some } from './hands'
import { board_of, page_shown, devices } from './pages'

const came_ms_max = 10_000

// Somebody else puts something there, in what this page shows. Gives the names of its shapes.
async function things_put(
  world: World, prng: Prng, board: string, page: Page | null, only: string | null = null,
): Promise<string[]> {
  const came: string[] = []
  const pens = pens_of(world)
  const there = pens.there().find((one) => one.board === board && one.guest === null)
  const pen = there ?? await pen_open(world, yours(world, prng), board)
  await waited(world, () => pen?.settled ?? true, came_ms_max)
  if (pen === null || pen.store === null || !pen.there) return came
  const { width, height } = page?.device.size ?? { width: 1200, height: 800 }
  const hand = page === null || page.program.gone ? null : new Hand(world, page)
  const count = only === null ? prng.between(1, 3) : 1
  for (let at = 0; at < count && pen.there; at += 1) {
    const from = { x: width * prng.fraction() * 0.7, y: height * (0.1 + prng.fraction() * 0.6) }
    const { x, y } = hand?.on_paper(from) ?? from
    const canvas = new Canvas(pen, prng, words_of(world, prng, pen))
    const kind = only ?? kind_some(world.seed, prng)
    const drawn = only !== null || prng.chance(0.85)
      ? { put: kind_records(canvas, x, y, kind), remove: [] } : deeds['a shape']![1](canvas)
    world.note(`something comes to ${board} at ${Math.round(x)} ${Math.round(y)}`)
    await pen_draws(world, pen, 'something for a page to show', drawn)
    came.push(...drawn.put.map(({ id }) => id))
  }
  if (there === undefined && prng.chance(0.7)) pens.close(pen, true)
  return came
}

const page_there = (world: World, prng: Prng): Page | null => {
  const pages = devices(world).map(page_shown).filter((page) =>
    page !== null && board_of(page) !== null)
  return pages.length > 0 ? pick(prng, pages) : null
}

const comes: Step = {
  name: 'something to use comes onto a board on a screen', weight: 3, calm: true,
  run: async (world, prng) => {
    const page = page_there(world, prng)
    if (page === null) return
    const came = await things_put(world, prng, board_of(page)!, page)
    // Whoever sees it come mostly tries it at once.
    if (!world.calm && !page.program.gone && prng.chance(0.6)) {
      await settled(world, prng.between(200, 2000))
      await used(world, prng, page, came)
    }
  },
}

// An agent of the board, or one that joins it now, adds to what the page shows.
const agent_adds: Step = {
  name: 'an agent changes a board on a screen', weight: 3, calm: true,
  run: async (world, prng) => {
    const page = page_there(world, prng)
    const board = page === null ? null : board_of(page)
    if (board === null || board === 'default' || !world.serving()) return
    // Runs without the part that has agents.
    if (world.mac.stand_at(session_file) === undefined) return
    const there = [...ledger_of(world).agents.values()].filter((agent) =>
      agent.board === board && agent.ended_ms === null)
    const agent = there.length > 0 ? pick(prng, there) : await agent_joins(world, prng, board)
    if (agent === null) return
    const count = world.calm ? 1 : prng.between(1, 3)
    for (let at = 0; at < count; at += 1) {
      await command_runs(world, prng, board, agent, 'whiteboard-edit')
    }
  },
}

// Some have switched on what a build leaves off (src/shared/features.ts).
async function features_first(world: World, prng: Prng): Promise<void> {
  if (!prng.chance(0.5)) return
  for (const name of feature_names) {
    if (features[name].on || prng.chance(0.3)) continue
    const { code, err } = await world.command(['feature-on', '--name', name])
    world.note(`${name} is switched on: ${code} ${err.slice(0, 80)}`)
  }
}

async function board_begun(world: World): Promise<string | undefined> {
  const { word } = world.mark('board name', world.you, anywhere)
  const answer = await world.stage.ask('/api/sessions', { json: { name: word } })
  return answer.json?.session?.id
}

// A board where an agent has worked for a while: what it drew, and what it left for later.
async function worked_before(world: World, prng: Prng): Promise<void> {
  const board = await board_begun(world)
  if (board === undefined || world.mac.stand_at(session_file) === undefined) return
  const agent = await agent_joins(world, prng, board)
  if (agent === null) return
  const left = ['workflow-add', 'todo-add', 'whiteboard-show'] as const
  const count = prng.between(1, 4)
  for (let at = 0; at < count; at += 1) {
    await command_runs(world, prng, board, agent, 'whiteboard-edit')
  }
  for (const one of left) {
    if (prng.chance(0.8)) await command_runs(world, prng, board, agent, one)
  }
}

// People open pages on a computer where Yink was used before.
export async function things_first(world: World): Promise<void> {
  const prng = prng_named(world.seed, 'things on the first board')
  await features_first(world, prng)
  if (prng.chance(0.7)) await things_put(world, prng, 'default', null)
  if (prng.chance(0.75)) await worked_before(world, prng)
  // One that is full of plain notes and nothing else.
  if (prng.chance(0.2)) {
    const board = await board_begun(world)
    if (board !== undefined) await things_put(world, prng, board, null, 'crowd')
  }
}

// The buttons and marks that stand over the board, by its shapes or in them. Those that are there
// whatever is on it are pressed like any other of the page.
const parts_on = (hand: Hand): Element[] => hand.pressables().filter((one) =>
  one.closest('.tl-container') !== null &&
  !one.matches('.strip__button,a,[class^="tl-watermark"] *'))

// What runs in a frame of its own, once the page lets the presses through to it.
async function pressed_within(world: World, prng: Prng, hand: Hand): Promise<void> {
  const frames = [...hand.document.querySelectorAll('iframe')].map(frame_of)
    .filter((frame) => frame !== null)
  if (frames.length === 0) return
  world.note(`${hand.page.device.name}, page ${hand.page.number}: presses in what runs there`)
  await hand.act(() => void pick(prng, frames).press((count) => prng.below(count)))
}

// The whole drawing is brought into sight, by the button that does so.
export async function all_seen(world: World, hand: Hand, kind: Pointer): Promise<void> {
  const button = hand.pressables().find((one) => one.getAttribute('aria-label') === 'Fit drawing')
  if (button === undefined) return
  world.note(`${hand.page.device.name}, page ${hand.page.number}: looks at the whole drawing`)
  await hand.press(button, kind)
  await settled(world, 800)
}

// A tool pressed again is put down. With nothing in the hand, a finger or the mouse moves, taps and
// starts what is drawn; with a tool it draws over it.
export async function hand_emptied(world: World, hand: Hand, kind: Pointer): Promise<void> {
  const held = hand.pressables().find((one) =>
    one.matches('.strip__button[aria-pressed="true"]'))
  if (held === undefined) return
  world.note(`${hand.page.device.name}, page ${hand.page.number}: puts down ${label_of(held)}`)
  await hand.press(held, kind)
  await settled(world, 300)
}

// What came last, when it is given, is used more than the rest of the drawing.
async function used(
  world: World, prng: Prng, page: Page, came: readonly string[] = [],
): Promise<void> {
  const hand = new Hand(world, page)
  // Whoever has a Pencil mostly writes with it, and uses a finger for this.
  const kind: Pointer = page.device.touch && prng.chance(0.5) ? 'touch' : pointer_some(page, prng)
  const count = prng.between(2, 7)
  if (prng.chance(0.7)) await hand_emptied(world, hand, kind)
  if (prng.chance(0.3)) await all_seen(world, hand, kind)
  const shapes = () => {
    const all = hand.shapes()
    const fresh = all.filter((shape) => came.includes(shape.getAttribute('data-shape-id') ?? ''))
    return fresh.length > 0 && prng.chance(0.8) ? fresh : all
  }
  if (came.length > 0 && shapes().length === 0) await all_seen(world, hand, kind)
  let one: Element | null = null
  for (let at = 0; at < count && !page.program.gone; at += 1) {
    const canvas = hand.canvas()
    if (canvas === null) return press_some(world, prng, page)
    const what = pick_weighted(prng, [['shape', 8], ['part', 3], ['one of them', 5], ['paper', 1]])
    if (what === 'one of them') {
      await press_some(world, prng, page, '.tl-html-layer,.tl-shape,.sketch,.scripts,.views')
      await settled(world, prng.between(50, 1500))
      continue
    }
    // Often the same once more: what was started is played with, and stopped.
    if (one === null || !one.isConnected || prng.chance(0.6)) {
      const all = what === 'paper' ? [] : what === 'part' ? parts_on(hand) : shapes()
      one = all.length > 0 ? pick(prng, all) : canvas
    }
    const how = pick_weighted(prng, [['tap', 6], ['drag', 3], ['hold', 0.7]])
    world.note(`${page.device.name}, page ${page.number}: ${how} by ${kind} on ${label_of(one)}`)
    if (prng.chance(0.2)) await pressed_within(world, prng, hand)
    else if (how === 'drag') {
      const line = line_some(prng, hand.middle(one), prng.between(20, 250))
      for (const finger of await hand.draw(kind, one, [line]) ?? []) await finger.up()
    } else {
      await hand.press(one, kind, how === 'tap' ? prng.between(20, 150) : prng.between(500, 1500))
    }
    await settled(world, prng.between(0, pick(prng, [100, 1000, 12_000])))
  }
}

const uses: Step = {
  name: 'somebody uses what stands on a board', weight: 6,
  run: at_page(async (world, prng, page) => {
    const board = board_of(page)
    const empty = board !== null && new Hand(world, page).shapes().length === 0
    const came = empty && prng.chance(0.7) ? await things_put(world, prng, board, page) : []
    if (came.length > 0) await settled(world, 1000)
    if (!page.program.gone) await used(world, prng, page, came)
  }),
}

export const thing_steps: readonly Step[] = [comes, agent_adds, uses]
