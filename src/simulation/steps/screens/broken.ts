// A page that is opened while its live connections break: as they begin, before the board has said
// anything, in the middle of what it sends of a large drawing, or right after it. Somebody draws
// on meanwhile. Soon after the last break the page has all of the drawing, on each of its pages,
// without being loaded again, and shows what a page opened then shows.

import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import { Hand } from '../../screen/hand'
import type { Page } from '../../screen/page'
import { screens_of } from '../../screen/screens'
import { Canvas, id_make, rich } from '../../pen/drawing'
import type { RecordLike } from '../../pen/ledger'
import type { Pen } from '../../pen/pen'
import { settled, waited } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { pages_max } from '../../../shared/page_name'
import { pen_draws, words_of } from '../requests/drawing'
import { called, calls, items, list_opened, page_whose, pages_in, shown_ids, type It } from './deep'
import { unlike } from './failing'
import { pointer_some } from './hands'
import { board_of, loaded, page_calm, until } from './pages'
import { board_path, board_shapes, pen_beside } from './scripts'

const came_ms = 10_000
// Long enough for a page that tries again by itself, waiting longer each time.
const again_ms_max = 45_000
const breaks_max = 4
const tries_max = 2
const quiet_ms = 1500

// When one breaks: before it is there, after so many messages, or so long after it began.
type When = { readonly heard: number | null; readonly ms: number | null }
const whens: readonly When[] = [
  { heard: null, ms: 0 }, { heard: 0, ms: null }, { heard: 1, ms: null }, { heard: 2, ms: null },
  { heard: 3, ms: null }, { heard: 5, ms: null }, { heard: null, ms: 40 }, { heard: null, ms: 400 },
]
const when_words = ({ heard, ms }: When) =>
  heard === null ? `after ${ms} ms` : `after ${heard} messages`

// Pages with more on them than is sent in one part.
async function pages_put(world: World, prng: Prng, pen: Pen): Promise<string[]> {
  const canvas = new Canvas(pen, prng, words_of(world, prng, pen), true)
  const count = Math.min(prng.between(1, 3), pages_max - pages_in(pen).length)
  const put: RecordLike[] = []
  let index = String(pages_in(pen).at(-1)?.index ?? 'a1')
  for (let at = 0; at < count; at += 1) {
    index = pen.tools.index_above(index)
    const id = id_make(prng, 'page')
    put.push({ id, typeName: 'page', name: canvas.words('page name', 60), index, meta: {} })
    for (let left = prng.between(20, 180); left > 0; left -= 1) {
      put.push(plain_shape(canvas, id, { x: left * 30, y: at * 40 }))
    }
  }
  await pen_draws(world, pen, `${put.length} records on ${count} pages`, { put, remove: [] })
  return put.map(({ id }) => id)
}

const plain_shape = (canvas: Canvas, parentId: string, at: { x: number; y: number }) =>
  canvas.shape('geo', {
    geo: 'rectangle', color: 'black', fill: 'solid', w: 20, h: 20, font: 'draw', align: 'middle',
    verticalAlign: 'middle', url: '', growY: 0, dash: 'draw', scale: 1, flipX: false,
    flipY: false, labelColor: 'black', size: 'm', richText: rich(''),
  }, { parentId, ...at })

// Loads the page again. The first connections break, each at a moment of its own.
async function opened_broken(world: World, prng: Prng, page: Page, whens_now: readonly When[]) {
  const screens = screens_of(world)
  const { device } = page
  const tab = device.shown!
  let broken = 0
  screens.on_socket = (of, path, socket, cut) => {
    const when = whens_now[broken]
    if (of.device !== device || of === page || when === undefined) return
    broken += 1
    world.note(`${device.name}, page ${of.number}: ${path} breaks ${when_words(when)}`)
    if (when.ms !== null) return void world.clock.after(when.ms, null, cut)
    let heard = 0
    if (when.heard === 0) socket.addEventListener('open', cut)
    socket.addEventListener('message', () => {
      heard += 1
      if (heard === when.heard) cut()
    })
  }
  tab.reload()
  const next = await loaded(world, tab)
  await until(world, () => broken >= whens_now.length, came_ms)
  await settled(world, prng.between(0, 600))
  return next
}

const own_shapes = (pen: Pen, page: string): string[] => [...board_shapes(pen).values()]
  .filter(({ id, typeName }) => typeName === 'shape' && page_whose(pen, id) === page)
  .map(({ id }) => id).sort()

// What stands on the page of the board that is in front is all that is drawn there.
async function front_whole(it: It, front: () => string | null): Promise<string | null> {
  const { world, hand, pen } = it
  const wrong = () => {
    const page = front()
    if (page === null) return 'no page of the board is in front'
    const [due, now] = [own_shapes(pen, page), new Set(shown_ids(hand))]
    const lost = due.filter((id) => !now.has(id))
    const more = [...now].filter((id) => !due.includes(id))
    return lost.length + more.length === 0 ? null : `${lost.length} of ${due.length} are missing ${
      lost.slice(0, 4).join(' ')}, ${more.length} too many ${more.slice(0, 4).join(' ')}`
  }
  await until(world, () => !hand.there || wrong() === null, again_ms_max)
  return hand.there ? wrong() : null
}

// The page of the board most of what is shown is of.
const front_of = ({ hand, pen }: It) => (): string | null => {
  const first = shown_ids(hand).find((id) => board_shapes(pen).has(id))
  return first === undefined ? null : page_whose(pen, first)
}

async function whole_judged(it: It, prng: Prng, about: string): Promise<boolean> {
  const { hand, pen, find, kind } = it
  const wrong = await front_whole(it, front_of(it))
  if (!hand.there) return false
  if (wrong !== null) {
    find('not all of the drawing came', 'A page whose connection broke while it was loaded does ' +
      'not get all of the drawing.', `${about}\n${wrong}`)
    return false
  }
  // One of the other pages of the board, which come after what is in front.
  const other = pick(prng, pages_in(pen)).id
  if (own_shapes(pen, other).length === 0 || !(await list_opened(it))) return hand.there
  const name = called(pen, other)
  const item = items(hand).find((one) => one.getAttribute('data-page') === other) ??
    items(hand).find((one) => calls(one, name))
  const button = item?.querySelector('button')
  if (!button) return hand.there
  await hand.press(button, kind)
  const there = await front_whole(it, () => other)
  if (there === null || !hand.there) return hand.there
  find('not all of another page came', 'A page whose connection broke while it was loaded does ' +
    'not have all of another page of the board.', `${about}\n${other}: ${there}`)
  return false
}

async function once(
  world: World, prng: Prng, first: Page, pen: Pen, put: readonly string[],
): Promise<Page | null> {
  const breaks = Array.from({ length: prng.between(1, breaks_max) }, () => pick(prng, whens))
  const page = await opened_broken(world, prng, first, breaks)
  screens_of(world).on_socket = null
  const about = breaks.map(when_words).join(', then ')
  if (page === null || page.program.gone) return null
  // Something is drawn and taken away while the page may not hear of it.
  const canvas = new Canvas(pen, prng, words_of(world, prng, pen), true)
  const more = pages_in(pen).map(({ id }) => plain_shape(canvas, id, { x: 10, y: -60 }))
  const gone = [...board_shapes(pen).values()].filter(({ typeName, type, parentId }) =>
    typeName === 'shape' && type === 'geo' && put.includes(String(parentId)))
    .filter(() => prng.chance(0.1)).map(({ id }) => id)
  pen.draw(more, gone)
  await waited(world, () => pen.settled, came_ms)
  const hand = new Hand(world, page)
  const find = (key: string, words: string, detail: string) =>
    world.finding('every page shows what it was told', `broken off: ${key}`, words,
      `${page.device.name}, page ${page.number}, ${page.entry.url}\n${detail}`)
  const it: It = { world, page, hand, pen, kind: pointer_some(page, prng), find }
  if (!(await whole_judged(it, prng, about))) return null
  await settled(world, quiet_ms)
  const [apart] = await unlike({ world, page, gone: !hand.there })
  if (apart !== undefined && hand.there) {
    find('it shows something else', 'A page whose connection broke while it was loaded shows ' +
      'something else than one opened now.', `${about}\n${apart}`)
    return null
  }
  return hand.there ? page : null
}

const broken_step: Step = {
  name: 'the connection breaks while a page is loaded', weight: 1.5, calm: true,
  run: async (world, prng) => {
    if (!world.calm) return
    let page = await page_calm(world, prng, (one) => board_of(one) !== null && !one.has_road,
      () => board_path(world, prng), ({ shown }) => shown?.page?.has_road !== true)
    if (page === null) return
    const pen = await pen_beside(world, prng, board_of(page)!)
    if (pen === null) return
    const before = new Set(pen.records().keys())
    const put = await pages_put(world, prng, pen)
    const { device } = page
    device.hand = true
    try {
      for (let count = 0; count < tries_max && page !== null; count += 1) {
        page = await once(world, prng, page, pen, put)
      }
    } finally {
      device.hand = false
      screens_of(world).on_socket = null
    }
    if (!pen.there) return
    const remove = [...pen.records().keys()].filter((id) => !before.has(id))
    await pen_draws(world, pen, 'those pages are taken away', { put: [], remove })
  },
}

export const broken_steps: readonly Step[] = [broken_step]
