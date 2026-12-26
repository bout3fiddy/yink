// A thing changes under the finger. For each kind of thing that has a row on the page, another
// page of the same person ends it, names it anew or does whatever its row offers, just while a
// finger is on it here, or while what it opened stands open. The same with shapes on a board.

import { pick } from '../../outside/chance'
import type { Finger } from '../../screen/finger'
import { Hand } from '../../screen/hand'
import { Keys } from '../../screen/keys'
import type { Page } from '../../screen/page'
import type { Prng } from '../../prng'
import type { RecordLike } from '../../pen/ledger'
import type { Pen } from '../../pen/pen'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { rest, unmarked } from './conventions'
import { unlike } from './failing'
import { fresh_open, still } from './fresh'
import { thing_changes, things_end, things_make, things_told, type Made } from './named'
import { board_of, page_calm, path_some, until } from './pages'
import { board_shapes, pen_beside } from './scripts'
import { mixed } from './scripts_any'

const some_of_each = ['to-do', 'to-do', 'to-do', 'project', 'project', 'board', 'board',
  'workflow', 'workflow']
const places_max = 5
const rows_max = 3
const shapes_max = 5
const deep_max = 3
const came_ms = 1500
const ends = /^(cancel|close|dismiss|not now|keep)\b/i

const marks_in = (text: string): string[] => [...new Set(text.match(/zq[0-9a-z]{8}/g) ?? [])]

// A part of the page that is about one thing: it has a name of its own, and something to press.
export type Row = { readonly box: Element; readonly kind: string; readonly mark: string }
const row_like = 'li,[role="listitem"],[role="row"],[role="option"],[role="menuitem"]'
const classed = (one: Element | null) => one?.getAttribute('class')?.split(' ')[0] ?? ''

// The row it is in: one of several alike, or itself where it stands alone.
function row_around(one: Element): Element {
  const named = one.closest(row_like)
  if (named !== null) return named
  for (let at = one; at.parentElement !== null && at.tagName !== 'BODY'; at = at.parentElement) {
    const alike = [...at.parentElement.children].filter((other) => classed(other) === classed(at))
    if (alike.length > 1 && classed(at) !== '') return at
  }
  return one
}
export function rows_of(hand: Hand): Row[] {
  const boxes = new Map<Element, Row>()
  for (const one of hand.pressables()) {
    if (one.closest('.tl-canvas') !== null) continue
    const box = row_around(one)
    if (boxes.has(box)) continue
    const words = `${box.textContent} ${[...box.querySelectorAll('[aria-label]')]
      .map((each) => each.getAttribute('aria-label')).join(' ')}`
    const [mark] = marks_in(words)
    if (mark === undefined) continue
    boxes.set(box, { box, mark, kind: `${classed(box.parentElement)} ${classed(box)}` })
  }
  return [...boxes.values()]
}

export const within = (hand: Hand, box: Element): Element[] =>
  hand.pressables().filter((one) => box.contains(one))

class Both {
  readonly hand: Hand
  readonly other: Hand
  readonly tried: string[] = []
  readonly ways = new Set<string>()

  constructor(
    readonly world: World, readonly prng: Prng, readonly page: Page, readonly beside: Page,
    readonly made: Made[],
  ) {
    this.hand = new Hand(world, page)
    this.other = new Hand(world, beside)
  }

  get gone(): boolean {
    return [this.page, this.beside].some((one) => one.program.gone || one.closed)
  }

  find(rule: string, words: string, detail: string): void {
    const { world, page } = this
    world.finding('a page does what it says', rule, words, `${detail}\n${
      this.tried.slice(-3).join('\n')}\n${page.device.name}, page ${page.number}, ${
      page.entry.url}`)
  }
}

const kind_of = ({ device }: Page) => device.touch ? 'touch' : 'mouse'

// There somebody presses something of its row, and what comes of that, down to the last yes.
export async function row_done(
  world: World, prng: Prng, other: Hand, row: Row,
): Promise<string[]> {
  const done: string[] = []
  // It may stand in a new row by now.
  const box = row.box.isConnected ? row.box
    : rows_of(other).find(({ kind, mark }) => kind === row.kind && mark === row.mark)?.box ?? null
  for (let deep = 0; deep < deep_max && other.there; deep += 1) {
    const front = other.front()
    const menu = [...other.document.querySelectorAll('[role="menu"]')].at(-1) ?? null
    const from: Element | null = deep === 0 ? box : front ?? menu
    if (from === null) break
    const all = within(other, from).filter((one) => !ends.test(one.textContent ?? ''))
    // What opens more is what the rest is behind.
    const more = all.filter((one) => one.hasAttribute('aria-haspopup'))
    const some = deep === 0 && more.length > 0 && prng.chance(0.6) ? more : all
    if (some.length === 0) break
    const one = pick(prng, some)
    done.push(unmarked(one))
    await other.press(one, kind_of(other.page))
    await settled(world, 250)
    const [field] = other.writables().filter((each) => each.matches('input') &&
      other.document.activeElement === each)
    if (field !== undefined) {
      const keys = new Keys(other)
      await keys.write('new', 'keys', 5)
      await keys.key('Enter')
    }
  }
  await settled(world, 250)
  return done
}

// What becomes of it, or of one that stands in the same list, while the finger is on it.
async function changes(it: Both, there: Row, mine: string[]): Promise<string[]> {
  const { world, prng, made } = it
  const its = made.find(({ mark }) => mark === there.mark)
  if (its === undefined || prng.chance(0.3)) return row_done(world, prng, it.other, there)
  const one = prng.chance(0.5) ? its : pick(prng, made.filter(({ kind }) => kind === its.kind))
  made.splice(made.indexOf(one), 1)
  mine.push(one.mark)
  return [await thing_changes(world, prng, one)]
}

async function row_tried(it: Both, row: Row, there: Row): Promise<void> {
  const { world, prng, page, hand } = it
  const [one] = mixed(prng, within(hand, row.box))
  if (one === undefined) return
  const words = () => row.box.isConnected ? row.box.outerHTML : ''
  const [was, label] = [words(), unmarked(one)]
  const mine = marks_in(`${row.box.outerHTML} ${there.box.outerHTML}`)
  let finger: Finger | null = null
  const how = prng.chance(0.6) ? 'under the finger' : 'while it is open'
  if (how === 'under the finger') {
    finger = hand.finger(kind_of(page), one, hand.middle(one))
    if (!(await finger.down())) return finger.lost()
  } else {
    await hand.press(one, kind_of(page))
    await settled(world, 400)
  }
  const done = await changes(it, there, mine)
  await until(world, () => it.gone || words() !== was, came_ms)
  it.tried.push(`${row.kind}: ${label} ${how}; there: ${done.join(', then ')}`)
  world.note(`${page.device.name}, page ${page.number}: ${it.tried.at(-1)}`)
  if (it.gone) return
  const [had, at] = [await things_told(world), board_of(page)]
  if (finger !== null) await finger.up()
  else {
    const front = hand.front() ?? [...hand.document.querySelectorAll('[role="menu"]')].at(-1)
    const all = front ? within(hand, front) : within(hand, row.box)
    if (all.length > 0) await hand.press(pick(prng, all), kind_of(page))
  }
  await settled(world, 800)
  if (it.gone) return
  const has = await things_told(world)
  // What was pressed led to another board than the one its row is about.
  const led = board_of(page)
  const before = led === null || led === at ? undefined : had.get(`board ${led}`)
  if (before !== undefined && !was.includes(led!) && !mine.some((mark) => before.includes(mark))) {
    it.find(`another board opens: ${label}`, `${label} was pressed while its thing changed ` +
      'elsewhere, and a board opened that its row is not about.', `${led}: ${before}\n${
      was.slice(0, 600)}`)
  }
  const others = [...had].filter(([name, told]) => has.get(name) !== told &&
    !mine.some((mark) => told.includes(mark)))
  if (others.length > 0) {
    it.find(`something else is changed: ${label}`, `${label} was pressed while its thing changed ` +
      'elsewhere, and that was done to another thing.', others.slice(0, 4).map(([name, told]) =>
      `${name}: ${told}, now ${has.get(name) ?? 'gone'}`).join('\n'))
  }
  await new Keys(hand).key('Escape')
}

// What a shape is, apart from where it stands among the others.
const plain = ({ index: _, ...rest }: RecordLike & { index?: unknown }) => rest

async function shape_tried(it: Both, pen: Pen, one: Element): Promise<void> {
  const { world, prng, page, hand } = it
  const id = one.getAttribute('data-shape-id')!
  const all = board_shapes(pen)
  const record = all.get(id)
  if (record === undefined) return
  const middle = hand.middle(one)
  const finger = hand.finger(kind_of(page), one, middle)
  if (!(await finger.down())) return finger.lost()
  const drags = prng.chance(0.5)
  if (drags) await finger.move({ x: middle.x + 20, y: middle.y + 12 })
  const what = pick(prng, ['taken away', 'moved', 'locked', 'moved to a group'] as const)
  const put = what === 'taken away' ? [] : what === 'moved to a group' ? grouped(pen, record)
    : [{ ...record, ...(what === 'locked' ? { isLocked: true } : { x: Number(record.x) + 77 }) }]
  // The page may move it on meanwhile, so that it need not be as it was put.
  pen.draw(put, what === 'taken away' ? with_ties(all, id) : [])
  await until(world, () => pen.settled, came_ms)
  const due = board_shapes(pen)
  it.tried.push(`a ${String(record.type)} is ${what} under the finger${drags ? ', dragged' : ''}`)
  if (it.gone) return
  await settled(world, prng.between(0, 300))
  if (drags) await finger.move({ x: middle.x + 40, y: middle.y + 24 })
  await finger.up()
  await settled(world, 1500)
  await until(world, () => pen.settled, came_ms)
  const now = board_shapes(pen)
  if (what === 'taken away' && now.has(id)) {
    it.find('a shape is back', 'A shape somebody erased while a finger was on it here is there ' +
      'again once that is lifted.', JSON.stringify(now.get(id)).slice(0, 700))
  }
  const near = new Set([id, ...[...due.values()].filter(({ parentId, fromId, toId }) =>
    [parentId, fromId, toId].includes(id)).flatMap((each) => [each.id, String(each.fromId)])])
  // A group of one is no group: what was in it stands by itself then. A locked one stays, empty.
  const lone = (group: unknown) => due.get(String(group))?.type === 'group' &&
    [...now.values()].filter(({ parentId }) => parentId === group).length < 2
  for (const [other, before] of due) {
    const after = now.get(other)
    if (before.typeName !== 'shape' || before.type === 'arrow') continue
    if (near.has(other) || lone(other) || lone(before.parentId)) continue
    if (after !== undefined && Bun.deepEquals(plain(after), plain(before))) continue
    return it.find(`another shape ${after === undefined ? 'is gone' : 'changed'}`,
      'A shape changed elsewhere while a finger was on it, and another one than that went or ' +
      'changed.', `was ${JSON.stringify(before).slice(0, 600)}\nis ${
      JSON.stringify(after)?.slice(0, 600)}`)
  }
}

const with_ties = (all: ReadonlyMap<string, RecordLike>, id: string): string[] => {
  const gone = [id]
  for (const one of gone) {
    gone.push(...[...all.values()].filter(({ parentId }) => parentId === one)
      .map((each) => each.id))
  }
  const ties = [...all.values()].filter(({ typeName, fromId, toId }) => typeName === 'binding' &&
    [fromId, toId].some((end) => gone.includes(String(end))))
  const arrows = ties.map(({ fromId }) => String(fromId))
  return [...ties.map((one) => one.id), ...new Set([...arrows, ...gone])]
}

const grouped = (_: Pen, record: RecordLike): RecordLike[] => {
  const group = { id: `${record.id}g`, typeName: 'shape', type: 'group', x: record.x, y: record.y,
    rotation: 0, index: record.index, parentId: record.parentId, isLocked: false, opacity: 1,
    meta: {}, props: {} } as unknown as RecordLike
  const beside = { ...record, id: `${record.id}h`, meta: {}, parentId: group.id, x: 90, y: 0 }
  return [group, { ...record, parentId: group.id, x: 0, y: 0 }, beside]
}

// What leads to other rows: a list that is folded, another tab, another place.
export const ways_on = '[aria-expanded="false"],[role="tab"][aria-selected="false"],.rail__place,' +
  '.rail-toggle,.chat-toggle__button,.todo__tab,.home__settings,.settings__row'
const switches = '[role="radio"],[role="switch"],[aria-pressed],[aria-checked]'

// Both pages are taken there, by the same thing on each.
async function goes_on(it: Both): Promise<void> {
  const { world, prng, page, hand, other } = it
  const ways = (one: Hand) => one.pressables().filter((each) =>
    each.matches(ways_on) && !each.matches(switches) && each.closest('.tl-canvas') === null)
  const [mine, there] = [ways(hand), ways(other)]
  const all = mine.filter((one) => there.some((each) => unmarked(each) === unmarked(one)))
  if (all.length === 0) {
    await new Keys(hand).key('Escape')
    await new Keys(other).key('Escape')
    return settled(world, 300)
  }
  const unseen = all.filter((each) => !it.ways.has(unmarked(each)))
  const one = pick(prng, unseen.length > 0 ? unseen : all)
  it.ways.add(unmarked(one))
  const same = there.find((each) => unmarked(each) === unmarked(one))!
  await hand.press(one, kind_of(page))
  await other.press(same, kind_of(it.beside))
  await settled(world, 1000)
}

async function rows_tried(it: Both, kinds: Set<string>): Promise<void> {
  const { prng, hand, other } = it
  for (let count = 0; count < rows_max && !it.gone; count += 1) {
    const rows = rows_of(hand)
    const same = (row: Row) => rows_of(other).find(({ kind, mark }) =>
      kind === row.kind && mark === row.mark)
    const all = mixed(prng, rows.filter((row) => same(row) !== undefined))
    const own = prng.chance(0.6)
      ? all.find(({ mark }) => it.made.some((one) => one.mark === mark)) : undefined
    const row = own ?? all.find(({ kind }) => !kinds.has(kind)) ??
      (count === 0 ? all[0] : undefined)
    if (row === undefined) return
    kinds.add(row.kind)
    await row_tried(it, row, same(row)!)
  }
}

async function shapes_tried(it: Both): Promise<void> {
  const { world, prng, page, hand } = it
  const board = board_of(page)
  if (board === null || it.gone || hand.canvas() === null) return
  const pen = await pen_beside(world, prng, board)
  if (pen === null) return
  for (let count = 0; count < shapes_max && !it.gone && pen.there; count += 1) {
    const all = hand.shapes()
    if (all.length === 0) return
    await shape_tried(it, pen, pick(prng, all))
  }
}

const changes_under_it: Step = {
  name: 'things change under the finger that is on them', weight: 2.5, calm: 4,
  run: async (world, prng) => {
    if (!world.calm) return
    const page = await page_calm(world, prng, () => true, () => path_some(world, prng))
    if (page === null) return
    page.device.hand = true
    const made = await things_make(world, some_of_each)
    const fresh = await fresh_open(world, page)
    try {
      const other = fresh.shown?.page ?? null
      if (other === null) return
      await until(world, () => other.program.gone || other.connected().size > 0, 6000)
      await still(world, other)
      const it = new Both(world, prng, page, other, [...made])
      if (it.gone) return
      await shapes_tried(it)
      const kinds = new Set<string>()
      for (let place = 0; place < places_max && !it.gone; place += 1) {
        await rows_tried(it, kinds)
        if (!it.gone) await goes_on(it)
      }
      if (it.gone) return
      await rest(world, page)
      const [apart] = await unlike({ world, page, gone: it.gone })
      if (apart !== undefined) {
        it.find(`shows what is not there: ${apart.split('\n')[0]}`, 'Things changed elsewhere ' +
          'while a finger was on them, and the page does not show what is there.', apart)
      }
      world.note(`${it.tried.length} things changed under a finger`)
    } finally {
      page.device.hand = false
      fresh.browser.program.finish({ code: 0, signal: null, error: null })
      await things_end(world, made)
    }
  },
}

export const gone_steps: readonly Step[] = [changes_under_it]
