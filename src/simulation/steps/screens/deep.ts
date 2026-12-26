// A board of many pages, whose shapes lie inside many others, very far away, or are very small or
// large. The list of its pages has each of them in its order, under its own name and number, and
// a page or a file one goes to from there is what is seen then.

import { pdf_type } from '../../../shared/artifact'
import { pages_max } from '../../../shared/page_name'
import { pick, pick_weighted } from '../../outside/chance'
import type { Prng } from '../../prng'
import { Hand, type Pointer } from '../../screen/hand'
import { Keys } from '../../screen/keys'
import type { Page } from '../../screen/page'
import { Canvas, id_make, rich } from '../../pen/drawing'
import type { RecordLike } from '../../pen/ledger'
import type { Pen } from '../../pen/pen'
import { settled, waited } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { pen_draws, words_of } from '../requests/drawing'
import { pointer_some } from './hands'
import { board_of, page_calm, until } from './pages'
import { board_path, pen_beside } from './scripts'
import { mixed } from './scripts_any'

const came_ms_max = 10_000
const goes_max = 5
const deep_most = 200
const mark = /zq[0-9a-z]{8}/

type There = { readonly id: string; readonly file: string; readonly name: string }

// How far from the middle of the drawing, and how large, a thing may be that a person or an agent
// puts there.
const far = [0, 0, 300, 20_000, -20_000, 400_000, -400_000]
const wide = [1, 4, 90, 90, 90, 900, 9000]

// One page: a chain of groups and frames, and in the last of them a file and a shape.
function page_filled(canvas: Canvas, prng: Prng, page: string, count: number, deep: number) {
  const records: RecordLike[] = []
  let parentId = page
  const at = { x: pick(prng, far), y: pick(prng, far) }
  for (let depth = 0; depth < deep; depth += 1) {
    const frame = prng.chance(0.4)
    const shape = canvas.shape(frame ? 'frame' : 'group',
      frame ? { w: 9500, h: 9500, name: '', color: 'black' } : {},
      { parentId, ...depth === 0 ? at : { x: 0, y: 0 } })
    records.push(shape)
    parentId = shape.id
  }
  const geo = (given: Record<string, unknown>, w: number) => canvas.shape('geo', {
    geo: 'rectangle', color: 'black', fill: 'solid', w, h: w, font: 'draw', align: 'middle',
    verticalAlign: 'middle', url: '', growY: 0, dash: 'draw', scale: 1, flipX: false,
    flipY: false, labelColor: 'black', size: 'm', richText: rich(''),
  }, { parentId, ...deep === 0 ? at : { x: 0, y: 0 }, ...given })
  const hash = [...Array(64)].map(() => prng.below(16).toString(16)).join('')
  const filename = `file ${count} ${hash.slice(0, 8)}`
  const file = geo({ meta: { pdf: hash, filename, bytes: 1000 + count, type: pdf_type } },
    pick(prng, wide))
  records.push(file)
  // A group holds two at least.
  for (const one of records.filter(({ type }) => type === 'group')) {
    records.push(canvas.shape('geo', { ...file.props }, { parentId: one.id, x: 0, y: 0 }))
  }
  return { records, file: file.id }
}

export const pages_in = (pen: Pen) => [...pen.records().values()]
  .filter(({ typeName }) => typeName === 'page')
  .sort((a, b) => String(a.index) < String(b.index) ? -1 : 1)

async function pages_put(world: World, prng: Prng, pen: Pen): Promise<There[]> {
  const canvas = new Canvas(pen, prng, words_of(world, prng, pen), true)
  const room = pages_max - pages_in(pen).length
  const count = Math.min(room, pick_weighted(prng, [[2, 4], [6, 2], [pages_max, 1]]))
  const made: There[] = []
  const put: RecordLike[] = []
  let index = String(pages_in(pen).at(-1)?.index ?? 'a1')
  // One of them is as deep as may be: it takes as much work as all the others.
  const deepest = prng.below(Math.max(1, count))
  for (let at = 0; at < count; at += 1) {
    index = pen.tools.index_above(index)
    const name = prng.chance(0.4) ? `Page ${prng.between(1, 9)}` : canvas.words('page name', 60)
    const id = id_make(prng, 'page')
    put.push({ id, typeName: 'page', name, index, meta: {} })
    const deep = at === deepest ? pick(prng, [20, 20, 60, 60, 60, deep_most]) : prng.below(4)
    const { records, file } = page_filled(canvas, prng, id, at, deep)
    put.push(...records)
    made.push({ id, name, file })
  }
  await pen_draws(world, pen, `${count} pages, deep and far`, { put, remove: [] })
  await waited(world, () => pen.settled, came_ms_max)
  return made.filter(({ id }) => pen.records().has(id))
}

export type It = {
  readonly world: World; readonly page: Page; readonly hand: Hand; readonly pen: Pen
  readonly kind: Pointer; readonly find: (key: string, words: string, detail: string) => void
}
export const shown_ids = (hand: Hand): string[] =>
  [...hand.document.querySelectorAll('.tl-shape[data-shape-id]')]
    .map((one) => one.getAttribute('data-shape-id')!)

// At a computer the pages stand in a box of their own, and elsewhere on the board's home.
const boxed = '.pages li[data-page]'
const listed = '.board-home__pages .rail__item'
// Of what lies over the rest, as the box may lie over the home.
export const items = (hand: Hand) =>
  [...(hand.front() ?? hand.document).querySelectorAll(`${boxed},${listed}`)]
const opens = ['.pages-pill__button', '.title__board']

const press = async (it: It, selector: string, named = ''): Promise<boolean> => {
  const one = it.hand.pressables().find((each) => each.matches(selector) &&
    said_of(each).includes(named))
  if (one === undefined) return false
  await it.hand.press(one, it.kind)
  return it.hand.there
}
// Its own words, and those said to people who cannot see it, each part by itself.
const said_of = (one: Element): string => [one, ...one.querySelectorAll('*')].flatMap((part) =>
  [part.getAttribute('aria-label') ?? '', part.childElementCount === 0 ? part.textContent : ''])
  .filter((words) => words !== '').join(' | ')

export async function list_opened(it: It): Promise<boolean> {
  const { world, hand } = it
  if (items(hand).length > 0) return true
  // On a tablet or a phone the name of the board stands folded away.
  if (await press(it, '.title--strip[data-folded="true"] .title__menu')) await settled(world, 600)
  for (const way of opens) {
    if (!(await press(it, way))) continue
    await until(world, () => items(hand).length > 0 || !hand.there, came_ms_max)
    if (items(hand).length > 0) return hand.there
  }
  return false
}

// What a page is called: by the words somebody gave it, or by its number among the pages.
export function called(pen: Pen, id: string): string {
  const pages = pages_in(pen)
  const at = pages.findIndex((one) => one.id === id)
  return mark.exec(String(pages[at]?.name))?.[0] ?? `Page ${at + 1}`
}
export const calls = (one: Element, name: string): boolean =>
  new RegExp(`\\b${name}\\b`, 'i').test(said_of(one))

// Each page stands in the list under its name.
function list_judged({ hand, pen, find }: It, made: readonly There[]): void {
  const all = items(hand)
  const ids = all.flatMap((one) => one.getAttribute('data-page') ?? [])
  const due = pages_in(pen).map(({ id }) => id).reverse()
  if (ids.length > 0 && !Bun.deepEquals(ids, due)) {
    return find('the list of pages is another', 'The list of a board’s pages does not have each ' +
      'page once, the newest first.', `due ${due.join(' ')}\nis ${ids.join(' ')}`)
  }
  const wrong = made.map(({ id }) => ({ id, name: called(pen, id) })).filter(({ id, name }) => {
    if (ids.length > 0) return !calls(all[ids.indexOf(id)]!, name)
    return !all.some((one) => calls(one, name))
  })
  if (wrong.length === 0) return
  find('a page is called otherwise', 'In the list of pages one does not stand under its name, or ' +
    'under its number when it has none.', `${JSON.stringify(wrong.slice(0, 5))}\n${
    all.map((one) => said_of(one).slice(0, 80)).join('\n').slice(0, 1500)}`)
}

export const page_whose = (pen: Pen, id: string): string => {
  let at = pen.records().get(id)
  while (at?.typeName === 'shape') at = pen.records().get(String(at.parentId))
  return at?.id ?? ''
}

// What is on the page gone to is there, and nothing of another.
async function front_judged(it: It, there: There): Promise<boolean> {
  const { world, hand, pen, find } = it
  const own = () => shown_ids(hand).includes(there.file)
  const others = () => shown_ids(hand).filter((id) => pen.records().has(id) &&
    page_whose(pen, id) !== there.id)
  await until(world, () => own() && others().length === 0 || !hand.there, came_ms_max)
  if (!hand.there) return false
  if (own() && others().length === 0) return true
  find('another page is in front', 'After a page was chosen in the list, not all of it is there, ' +
    'or some of another is.', `${there.id}: its file is there ${own()}, of others ${
    others().slice(0, 5).join(' ')}`)
  return false
}

const inside = (hand: Hand, id: string): string | null => {
  const one = hand.document.querySelector(`.tl-shape[data-shape-id="${id}"]`)
  const board = hand.canvas()?.getBoundingClientRect()
  if (one === null || board === undefined) return 'not there'
  const { x, y, width, height } = one.getBoundingClientRect()
  const [across, down] = [x + width / 2, y + height / 2]
  return hand.look().drawn(one) && across >= board.left && across <= board.right &&
    down >= board.top && down <= board.bottom && width <= board.width + 1 &&
    height <= board.height + 1 ? null : `at ${across}, ${down}, ${width} wide`
}

// Its file, chosen among the files of the board, is brought into sight whole.
async function file_gone_to(it: It, there: There): Promise<void> {
  const { world, hand, pen, kind, find } = it
  const name = String((pen.records().get(there.file)?.meta as { filename?: string })?.filename)
  const row = '.board-files__go,.board-home__file'
  if (!(await press(it, row, name))) {
    // Only where the board shows files at all, and more of them than stand there.
    if (!(await press(it, '.board-home__all button')) &&
      !(await press(it, '.pages__switch-tab', 'file'))) return
    const shown = () => hand.document.querySelectorAll('.board-files__go')
    await until(world, () => shown().length > 0 || !hand.there, came_ms_max)
    const found = [...shown()].find((one) => said_of(one).includes(name))
    if (!hand.there) return
    if (found === undefined) {
      return find('a file is not listed', 'A file on a page of the board is not in the list of ' +
        'its files.', `${name}\n${[...shown()].map(said_of).join('\n').slice(0, 1000)}`)
    }
    await hand.press(found, kind)
  }
  await until(world, () => inside(hand, there.file) === null || !hand.there, came_ms_max)
  const where = inside(hand, there.file)
  if (where === null || !hand.there) return
  find('gone to, and not in sight', 'After a file was chosen in the list of the board’s files, ' +
    'the board does not show it whole.', `${name} on ${there.id}: ${where}\n${
    JSON.stringify(pen.records().get(there.file)).slice(0, 500)}`)
}

async function gone_to(it: It, prng: Prng, made: readonly There[], there: There): Promise<void> {
  const { world, hand, pen, kind } = it
  const canvas = hand.canvas()
  // Seen from very near or very far when one goes.
  if (canvas !== null && prng.chance(0.5)) {
    const by = pick(prng, [-300, 300])
    for (let count = 0; count < 12; count += 1) await hand.wheel(canvas, by, true)
  }
  if (!(await list_opened(it)) || !hand.there) return
  list_judged(it, made)
  if (prng.chance(0.5)) return file_gone_to(it, there)
  const name = called(pen, there.id)
  const item = items(hand).find((one) => one.getAttribute('data-page') === there.id) ??
    items(hand).find((one) => calls(one, name))
  const button = item?.querySelector('button')
  if (!button) return
  await hand.press(button, kind)
  await front_judged(it, there)
  await settled(world, 100)
}

const deep_step: Step = {
  name: 'a board of many pages, deep and far', weight: 2, calm: 2,
  run: async (world, prng) => {
    if (!world.calm) return
    const page = await page_calm(world, prng, (one) => board_of(one) !== null,
      () => board_path(world, prng))
    if (page === null) return
    const board = board_of(page)!
    const pen = await pen_beside(world, prng, board)
    const hand = new Hand(world, page)
    if (pen === null || !hand.there || hand.canvas() === null) return
    const before = new Set(pen.records().keys())
    const made = await pages_put(world, prng, pen)
    const find = (key: string, words: string, detail: string) =>
      world.finding('every page shows what it was told', `many pages: ${key}`, words,
        `${page.device.name}, page ${page.number}, board ${board}\n${detail}`)
    const it: It = { world, page, hand, pen, kind: pointer_some(page, prng), find }
    await settled(world, 500)
    let count = 0
    for (const there of mixed(prng, made).slice(0, goes_max)) {
      if (!hand.there || page.connected().size === 0) break
      await gone_to(it, prng, made, there)
      count += 1
    }
    if (hand.there && items(hand).length > 0) await new Keys(hand).key('Escape')
    world.note(`${page.device.name}, page ${page.number}: goes to ${count} of ${made.length} pages`)
    await pages_away(world, hand, pen, before)
  },
}

// All of it goes again, so that what follows is as quick as before.
async function pages_away(world: World, hand: Hand, pen: Pen, before: ReadonlySet<string>) {
  if (!pen.there) return
  const remove = [...pen.records().keys()].filter((id) => !before.has(id))
  await pen_draws(world, pen, 'those pages are taken away', { put: [], remove })
  await until(world, () => !hand.there || shown_ids(hand).every((id) => pen.records().has(id)),
    came_ms_max)
}

export const deep_steps: readonly Step[] = [deep_step]
