// A program somebody put on a shape, that does all a program can do, with what is meant for it and
// with all else. It stands among shapes of every kind that it may change or may not: afterwards
// the drawing is what the edits it was told were made come to, and nothing of it stays.

import { assert } from '../../../shared/assert'
import { script_key, script_source_bytes_max } from '../../../shared/board_script'
import { guest_shape_meta } from '../../../shared/multiplayer'
import { pick } from '../../outside/chance'
import { Hand } from '../../screen/hand'
import type { Page } from '../../screen/page'
import type { Prng } from '../../prng'
import { Canvas, id_make, rich } from '../../pen/drawing'
import type { RecordLike } from '../../pen/ledger'
import type { Pen } from '../../pen/pen'
import { settled, waited } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { boards_list, yours } from '../boards'
import { pen_draws, pen_open, pens_of, words_of } from '../requests/drawing'
import { pointer_some } from './hands'
import { board_of, page_calm, until } from './pages'
import {
  calls_all, edit_some, mixed, program_of, told_words, type Call, type Target,
} from './scripts_any'
import { edit_reckoned, kept_from, shapes_apart, untouched, type Shapes } from './scripts_due'
import { tried } from './scripts_tried'
import { all_seen, hand_emptied } from './things'

const came_ms_max = 10_000
const calls_max = 90
const edits_max = 24
const beat_ms = 400
const tried_share = 0.4
const run_ms_max = 40_000

type Put = {
  readonly pen: Pen
  readonly own: string
  readonly records: readonly RecordLike[]
}

// How the program comes to an end, and what of it a person or somebody else does.
const endings = {
  'it says so': 'board.end()',
  'it falls over': 'throw new Error(\'no more\')',
  'it never ends its work': 'for (;;) {}',
  'it is stopped': '',
  'it is changed': '',
  'it is taken away': '',
} as const
type Ending = keyof typeof endings

const goes_on = `setInterval(() => {
  board.edit({ add: [{ type: 'note', x: 0, y: 2000, text: 'goes on' }] })
  board.label(calls.length === 0 ? '' : own, 'goes on')
}, 300)`
const begins_ways = ['one()', 'board.on(\'tap\', () => { if (next === 0) one() })',
  'setTimeout(one, 1500)', 'Promise.resolve().then(one)',
  'board.on(\'scene\', () => { if (next === 0) one() })']

const text_of = (record: RecordLike | undefined): string =>
  JSON.stringify((record?.props as { richText?: unknown } | undefined)?.richText ?? '')
    .replace(/^.*?"text":"/, '').replace(/"\}.*$/, '')

export const board_shapes = (pen: Pen): Map<string, RecordLike> =>
  new Map([...pen.records()].filter(([, { typeName }]) => typeName !== 'asset'))

// Somebody of this computer who has the board open as well, and sees all that is drawn there.
export async function pen_beside(world: World, prng: Prng, board: string): Promise<Pen | null> {
  const there = pens_of(world).there().find((one) => one.board === board && one.guest === null)
  const pen = there ?? await pen_open(world, yours(world, prng), board)
  await waited(world, () => pen?.settled ?? true, came_ms_max)
  return pen === null || pen.store === null || !pen.there || !pen.settled ? null : pen
}

// Shapes of each kind there is for a program: its own, plain ones, some in a group and in a frame,
// one that an arrow is tied to, locked ones, a guest's, and others that carry a program.
function surroundings(canvas: Canvas, prng: Prng, at: { x: number; y: number }) {
  const records: RecordLike[] = []
  const geo = (dx: number, dy: number, given: Record<string, unknown> = {}): string => {
    const shape = canvas.shape('geo', {
      geo: 'rectangle', color: 'black', fill: 'solid', w: 80, h: 50, font: 'draw',
      align: 'middle', verticalAlign: 'middle', url: '', growY: 0, dash: 'draw', scale: 1,
      flipX: false, flipY: false, labelColor: 'black', size: 'm', richText: rich('here'),
    }, { x: at.x + dx, y: at.y + dy, ...given })
    records.push(shape)
    return shape.id
  }
  const holder = (type: 'group' | 'frame', dx: number, given: Record<string, unknown> = {}) => {
    const props = type === 'group' ? {} : { w: 300, h: 80, name: 'held', color: 'black' }
    const shape = canvas.shape(type, props, { x: at.x + dx, y: at.y + 300, ...given })
    records.push(shape)
    for (let count = 0; count < 3; count += 1) {
      const locked = count === 2 && prng.chance(0.4)
      const meta = locked || count !== 2 || prng.chance(0.5) ? {}
        : { [script_key]: { source: 'board.on(\'tap\', () => {})' } }
      geo(count * 90, 0, { x: count * 90, y: 0, parentId: shape.id, isLocked: locked, meta })
    }
  }
  const own = geo(0, 0)
  const tied = [geo(100, 0), geo(200, 0, { isLocked: prng.chance(0.3) })]
  // An editor puts an arrow right above what it is tied to.
  const above = canvas.index_next()
  geo(300, 0, { isLocked: true })
  geo(0, 80, { meta: guest_shape_meta({ id: '0123456789abcdef', name: 'Bo' }) })
  holder('group', 0)
  holder('frame', 300)
  holder('group', 600, { isLocked: true })
  const beat = `let count = 0
setInterval(() => { count += 1; board.label('${own}', 'beat ' + count) }, ${beat_ms})`
  const beside = geo(100, 80)
  const line = canvas.shape('arrow', {
    kind: 'arc', elbowMidPoint: 0.5, dash: 'draw', size: 'm', fill: 'none', color: 'black',
    labelColor: 'black', bend: 0, start: { x: 0, y: 0 }, end: { x: 90, y: 0 },
    arrowheadStart: 'none', arrowheadEnd: 'arrow', richText: rich(''), labelPosition: 0.5,
    font: 'draw', scale: 1,
  }, { x: at.x + 100, y: at.y, index: above, isLocked: prng.chance(0.3) })
  const ties = tied.map((toId, end) => ({
    id: id_make(prng, 'binding'), typeName: 'binding', type: 'arrow', fromId: line.id, toId,
    meta: {}, props: { terminal: end === 0 ? 'start' : 'end', isPrecise: false, isExact: false,
      snap: 'none', normalizedAnchor: { x: 0.5, y: 0.5 } },
  }))
  records.push(line, ...ties)
  return { own, beside, beat: beat.replace(own, beside), records }
}

const with_script = (records: readonly RecordLike[], id: string, source: string) =>
  records.map((record) => record.id === id
    ? { ...record, meta: { ...record.meta as object, [script_key]: { source } } } : record)

const labels = (hand: Hand): string[] =>
  [...hand.document.querySelectorAll('.scripts__label')].map((one) => one.textContent ?? '')
const beats = (hand: Hand): number =>
  Math.max(0, ...labels(hand).map((one) => Number(/^beat (\d+)$/.exec(one)?.[1] ?? 0)))
const running = (hand: Hand): number => hand.document.querySelectorAll('iframe[srcdoc]').length

// By a tap on it, or by its button where a tap is for the tool in the hand.
async function script_started(
  world: World, prng: Prng, hand: Hand, id: string,
): Promise<boolean> {
  const before = running(hand)
  const kind = pointer_some(hand.page, prng)
  const started = () => until(world, () => running(hand) > before || !hand.there, 1500)
  const shape = () => hand.shapes().find((one) => one.getAttribute('data-shape-id') === id)
  if (shape() === undefined) await all_seen(world, hand, kind)
  const first = shape()
  if (first !== undefined) await hand.press(first, kind)
  if (await started()) return hand.there
  await hand_emptied(world, hand, kind)
  const again = shape()
  if (again !== undefined) await hand.press(again, hand.page.device.touch ? 'touch' : 'mouse')
  return await started() && hand.there
}

export async function board_path(world: World, prng: Prng): Promise<string> {
  const { sessions } = await boards_list(world.stage)
  return sessions.length === 0 ? '/s/default' : `/s/${pick(prng, sessions).id}`
}

type Tried = {
  readonly world: World; readonly page: Page; readonly hand: Hand; readonly pen: Pen
  readonly calls: readonly Call[]; readonly run: string; readonly before: Shapes
  readonly source: string; readonly find: (key: string, words: string, detail: string) => void
}

// Which of its edits were made, by what it wrote at its end. Null when it did not come to it.
async function made_told({ world, pen, run, hand }: Tried): Promise<Set<number> | null> {
  const found = () => [...pen.records().values()].map(text_of)
    .find((text) => text.startsWith(`${told_words}${run}:`))
  await until(world, () => found() !== undefined || !hand.there, run_ms_max)
  await waited(world, () => pen.settled, came_ms_max)
  const text = found()
  if (text === undefined) return null
  return new Set(text.split(':')[2]!.split(',').filter((one) => one !== '').map(Number))
}

// The drawing is what those edits come to, and nothing else.
async function drawing_judged(it: Tried, made: ReadonlySet<number>): Promise<Shapes> {
  const due = new Map(it.before)
  const added: string[] = []
  const edits = it.calls.flatMap(({ edit }, at) => edit !== undefined && made.has(at)
    ? [edit] : [])
  for (const edit of edits) {
    edit_reckoned(due, edit)
    added.push(...edit.added)
  }
  const apart = () => shapes_apart(it.before, due, board_shapes(it.pen), added, it.run)
  await until(it.world, () => apart().length === 0, came_ms_max)
  for (const { key, words } of apart().slice(0, 3)) {
    it.find(key, 'After a program on a shape changed the drawing, it is not what the edits come ' +
      'to that it was told were made.', `${words}\nmade ${edits.length}\n${edits.slice(-6)
      .map((edit) => JSON.stringify(edit).slice(0, 400)).join('\n')}`)
  }
  return due
}

// What the page paints of the shapes nobody changed, and what stands beside them.
function painted(hand: Hand, ids: ReadonlySet<string>): Map<string, string> {
  const own = ['translate', 'rotate', 'scale', 'opacity']
  return new Map([...hand.document.querySelectorAll('.tl-shape[data-shape-id]')].flatMap((one) => {
    const id = one.getAttribute('data-shape-id')!
    if (!ids.has(id)) return []
    const styles = [one, ...one.children].map((part) => own.map((name) =>
      (part as HTMLElement).style?.getPropertyValue(name)).join(' ').trim())
    return [[id, styles.filter((one) => one !== '').join('|')] as const]
  }))
}

async function ended_as(
  it: Tried, prng: Prng, ending: Ending, own: string, frames: number,
): Promise<void> {
  const { world, hand, pen } = it
  if (ending === 'it never ends its work' || ending === 'it is stopped') {
    const stop = () => hand.document.querySelector('.scripts__marker[aria-pressed="true"]')
    // The stop of either: both are stopped in turn, so that it does not matter which is whose.
    await settled(world, 600)
    for (let left = 6; left > 0 && stop() !== null && hand.there; left -= 1) {
      await hand.act(() => (stop() as HTMLElement | null)?.click())
      await settled(world, 200)
    }
  }
  const record = pen.records().get(own)
  if (record !== undefined && ending === 'it is taken away') {
    await pen_draws(world, pen, 'a program is taken away', { put: [], remove: [own] })
  }
  if (record !== undefined && ending === 'it is changed') {
    const put = with_script([record], own, 'board.label(\'x\', \'other\')')
    await pen_draws(world, pen, 'a program is changed', { put, remove: [] })
  }
  await until(world, () => running(hand) < frames || !hand.there, came_ms_max)
  await settled(world, prng.between(500, 1500))
}

// Nothing goes on, and nothing stays: no words, no shape elsewhere or hidden, no drawing.
async function left_judged(it: Tried, shown: Map<string, string>, frames: number, both: boolean) {
  const { world, hand, pen, find } = it
  if (!hand.there) return
  if (running(hand) >= frames) {
    return find('a program goes on', 'A program on a shape was ended, and the page keeps it.',
      `${running(hand)} of ${frames}`)
  }
  const said = labels(hand).filter((one) => !/^beat \d+$/.test(one))
  if (said.length > 0) {
    find('words of a program stay', 'A program on a shape ended, and its words still stand there.',
      said.join('\n').slice(0, 600))
  }
  const now = painted(hand, new Set(shown.keys()))
  const there = board_shapes(pen)
  const other = [...shown].filter(([id, was]) => there.has(id) && now.get(id) !== was)
  if (other.length > 0) {
    find('a shape stays as a program showed it', 'A program on a shape ended, and shapes it ' +
      'moved, faded or hid on this screen are still so.', other.slice(0, 5).map(([id, was]) =>
      `${id}: was ${was}, is ${now.get(id) ?? 'not there'}`).join('\n'))
  }
  const [drawn, count] = [pen.records().size, beats(hand)]
  await settled(world, beat_ms * 4)
  await waited(world, () => pen.settled, came_ms_max)
  if (pen.records().size > drawn) {
    find('a program goes on drawing', 'A program on a shape ended, and more of it was drawn after.',
      `${drawn} records, then ${pen.records().size}`)
  }
  if (!both && hand.there && count > 0 && beats(hand) <= count) {
    find('a program ends with another', 'One program on a shape ended, and another stopped too.',
      `it said beat ${count}, and then beat ${beats(hand)}\n${labels(hand).join('\n')}`)
  }
}

async function put_down(world: World, prng: Prng, page: Page, pen: Pen): Promise<Put & {
  calls: Call[]; run: string; ending: Ending; source: string; beside: string } | null> {
  const hand = new Hand(world, page)
  const canvas = new Canvas(pen, prng, words_of(world, prng, pen), true)
  const { width, height } = page.device.size
  const { own, beside, beat, records } = surroundings(canvas, prng,
    hand.on_paper({ x: width * 0.3, y: height * 0.35 }))
  const others = [...board_shapes(pen).values()].filter(({ typeName }) => typeName === 'shape')
  const all = [...records.filter(({ typeName }) => typeName === 'shape'),
    ...mixed(prng, others).slice(0, 3)]
  const known = new Map(all.map((one) => [one.id, one]))
  const targets: Target[] = all.map((one) => ({ id: one.id, props: one.props as Target['props'],
    kept: one.id === own || one.id === beside || kept_from(known, one) !== null }))
  const run = String(prng.below(1e6))
  const ids = targets.map(({ id }) => id)
  const plain = calls_all({ prng, ids, own }).slice(0, calls_max)
  const edits = Array.from({ length: edits_max }, (_, at) =>
    edit_some(prng, targets, `edit ${run}-${at}`))
  const calls = mixed(prng, [...plain, ...edits])
  const ending = pick(prng, Object.keys(endings) as Ending[])
  const source = `const own = '${own}'\n${
    program_of(calls, run, pick(prng, begins_ways), `${goes_on}\n${endings[ending]}`)}`
  assert(source.length < script_source_bytes_max, 'a program is one the page takes')
  const put = with_script(with_script(records, own, source), beside, beat)
  await pen_draws(world, pen, 'a program on a shape', { put, remove: [] })
  return { pen, own, beside, records: put, calls, run, ending, source }
}

const does_all: Step = {
  name: 'a program on a shape does all it can', weight: 2.5, calm: 3,
  run: async (world, prng) => {
    if (!world.calm) return
    const page = await page_calm(world, prng, (one) => board_of(one) !== null,
      () => board_path(world, prng))
    if (page === null) return
    const board = board_of(page)!
    const pen = await pen_beside(world, prng, board)
    const hand = new Hand(world, page)
    if (pen === null || !hand.there || hand.canvas() === null) return
    const given = await put_down(world, prng, page, pen)
    if (given === null) return
    const { own, beside, calls, run, ending, source } = given
    await until(world, () => hand.document.querySelector(`[data-shape-id="${own}"]`) !== null,
      came_ms_max)
    const frames = running(hand)
    const mine = new Set(given.records.filter(({ typeName }) => typeName === 'shape')
      .map(({ id }) => id))
    const shown = painted(hand, mine)
    const before = board_shapes(pen)
    const started = await script_started(world, prng, hand, beside) &&
      await script_started(world, prng, hand, own)
    world.note(`${page.device.name}, page ${page.number}: a program with ${calls.length} calls ` +
      `begins: ${started}, and ends: ${ending}`)
    const find = (key: string, words: string, detail: string) =>
      world.finding('the rest keeps working', `a program on a shape: ${key}`, words,
        `${page.device.name}, page ${page.number}, board ${board}, ends: ${ending}\n${detail}`)
    const it: Tried = { world, page, hand, pen, calls, run, before, source, find }
    if (started) await judged(it, prng, ending, own, frames + 2, shown)
    await cleared(world, pen, before, mine)
  },
}

// An agent tries its program by a command first, and goes by what that tells it.
async function tried_too(it: Tried, made: ReadonlySet<number>, own: string): Promise<void> {
  const { world, page, before, run, calls } = it
  // Work without end cannot be done here.
  const source = it.source.replace('for (;;) {}', '')
  const told = await tried(world, { board: board_of(page)!, own, source, run,
    records: [...before.values()] })
  if (typeof told === 'string') {
    return it.find('a try of it does not come to its end', 'A program on a shape comes to its ' +
      'end on a page, and a try of it by a command does not.', told)
  }
  const apart = calls.flatMap((call, at) => made.has(at) === told.has(at) ? []
    : [`${made.has(at) ? 'made on the page' : 'made in the try'} only: ${
      call.code.slice(0, 600)}`])
  if (apart.length > 0) {
    it.find('a try of it tells other edits', 'A try of a program by a command does not make the ' +
      'edits that the page makes for it.', apart.slice(0, 4).join('\n'))
  }
}

async function judged(
  it: Tried, prng: Prng, ending: Ending, own: string, frames: number, shown: Map<string, string>,
): Promise<void> {
  const made = await made_told(it)
  if (!it.hand.there) return
  if (made === null) {
    const said = [...it.hand.document.querySelectorAll('.scripts__marker')]
      .map((one) => one.getAttribute('aria-label')).join('\n')
    return it.find('does not come to its end', 'A program on a shape that takes care of all it ' +
      'is told does not come to its end.', `${labels(it.hand).join('\n').slice(0, 300)}\n${said}`)
  }
  it.world.note(`the program made ${made.size} edits`)
  if (prng.chance(tried_share)) await tried_too(it, made, own)
  const left = untouched(it.before, await drawing_judged(it, made))
  await ended_as(it, prng, ending, own, frames)
  const both = ending === 'it never ends its work' || ending === 'it is stopped'
  await left_judged(it, new Map([...shown].filter(([id]) => left.has(id))), frames, both)
}

// What was put there for this goes again, with all that came of it.
async function cleared(world: World, pen: Pen, before: Shapes, mine: ReadonlySet<string>) {
  const now = pen.records()
  const more = [...now.values()].filter(({ id, typeName, fromId }) =>
    mine.has(id) || !before.has(id) && ['shape', 'binding'].includes(typeName) ||
    mine.has(String(fromId))).map(({ id }) => id)
  const ties = more.filter((id) => id.startsWith('binding:'))
  const shapes = more.filter((id) => !id.startsWith('binding:'))
  await pen_draws(world, pen, 'all of a program is taken away',
    { put: [], remove: [...ties, ...shapes] })
}

export const script_steps: readonly Step[] = [does_all]
