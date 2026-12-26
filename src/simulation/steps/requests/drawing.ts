// Drawing on boards, by the person on all their devices and by guests, several at once: pages are
// opened, drawn in, put away, closed and opened again, with and without a network.

import { pick, pick_weighted } from '../../outside/chance'
import {
  Canvas, deeds, not_for_guests, stroke, stroke_points, type Drawn, type Words,
} from '../../pen/drawing'
import { Ledger, type RecordLike, type Write, type Wrong } from '../../pen/ledger'
import { Pen } from '../../pen/pen'
import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import { settled, waited, type Check, type Kit } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { board_some } from '../agents/life'
import { boards_list, yours } from '../boards'
import { guests_in } from '../people'
import { dropped_words, was_gone } from './dropped'
import { pictures_made_by } from './pictures'

const pens_max = 6
const settle_ms_max = 90_000
const alike_ms_max = 60_000
const boards_checked_max = 3
// A page may first have to find out that its connection is dead, and make a new one.
const calm_ms_max = 30_000
// “A power cut can lose the last moments of drawing” (`architecture-storage.html`). The next copy
// of the drawing, at most five seconds later, brings them to the disk.
const power_lost_ms = 5_000 + 1_000

// How a page joined a board: its address, and what it said first.
export type Joined = { readonly board: string; readonly url: string; readonly message: string }
const joined_max = 20

// The pages that draw in a run, and what was drawn on each board.
export class Pens {
  readonly joined: Joined[] = []
  readonly all: Pen[] = []
  private readonly ledgers = new Map<string, Ledger>()
  // The boards' revisions by agents, as they were when their ledgers began.
  readonly revisions = new Map<string, number>()
  private count = 0

  constructor(private readonly world: World) {}

  ledger = (board: string): Ledger => {
    const known = this.ledgers.get(board) ?? new Ledger()
    this.ledgers.set(board, known)
    return known
  }

  boards(): string[] {
    return [...this.ledgers.keys()].filter((board) => !this.ledgers.get(board)!.empty)
  }

  forget(board: string): void {
    this.ledgers.delete(board)
    this.revisions.delete(board)
  }

  // Those open now. One whose browser was closed under it is no more.
  there(): Pen[] {
    for (const pen of this.all.filter((one) => !one.there)) this.close(pen, false)
    return [...this.all]
  }

  open(browser: Browser, board: string, tab?: Map<string, string>, guest?: Pen['guest']): Pen {
    const screen = browser.person.kind === 'guest' ? 'guest' : 'draw'
    const name = `${browser.person.name} ${++this.count}`
    const pen = new Pen(name, this.world, browser, screen, board, this.ledger, tab, guest)
    pen.on_join = (url, message) => {
      this.joined.push({ board: pen.board, url, message })
      if (this.joined.length > joined_max) this.joined.shift()
    }
    this.all.push(pen)
    pictures_made_by(this.world, pen)
    return pen
  }

  // What closed pages kept, until the same browser opens the board again.
  readonly kept: { browser: Browser; board: string; writes: readonly Write[] }[] = []
  // By page and record: what was new to the board in it, as far as the page that closed knew.
  readonly kept_new = new Set<string>()

  close(pen: Pen, told: boolean): void {
    pen.close(told)
    const { browser, board, kept: writes } = pen
    if (writes.length > 0) this.kept.push({ browser, board, writes })
    for (const id of pen.kept_new) this.kept_new.add(`${pen.name} ${id}`)
    const at = this.all.indexOf(pen)
    if (at >= 0) this.all.splice(at, 1)
  }
}

const pens_known = new WeakMap<World, Pens>()
export function pens_of(world: World): Pens {
  const known = pens_known.get(world) ?? new Pens(world)
  pens_known.set(world, known)
  return known
}

// Opens a board's page as its address does, and waits for nothing more than the page itself.
export async function pen_open(
  world: World, browser: Browser, board: string, tab?: Map<string, string>,
) {
  const opened = await browser.open(`/s/${board}`)
  if (!opened.ok || browser.program.gone) return null
  if (browser.person.kind !== 'guest') return pens_of(world).open(browser, board, tab)
  const { json } = await browser.ask('/api/multiplayer/me')
  const guest = json?.guest as { id: string; name: string } | undefined
  if (guest === undefined || browser.program.gone) return null
  return pens_of(world).open(browser, board, tab, guest)
}

const board_opened: Step = {
  name: 'a board is opened to draw', weight: 6, calm: true,
  run: async (world, prng) => {
    const there = pens_of(world).there()
    if (there.length >= pens_max) return
    // Now and then one whose time is over tries again.
    const guests = world.calm || prng.chance(0.85) ? guests_in(world)
      : world.browsers.filter(({ person, program }) => person.kind === 'guest' &&
        person.rights.length > 0 && !program.gone)
    const browser = guests.length > 0 && prng.chance(0.4) ? pick(prng, guests) : yours(world, prng)
    const own = browser.person.rights.at(-1)?.board
    const { sessions } = await boards_list(world.stage)
    if (sessions.length === 0 && own === undefined) return
    const drawn = there.map(({ board }) => board).filter((id) => !world.calm ||
      sessions.some((session) => session.id === id))
    // Mostly where others draw already, or where agents work.
    const board = own ?? (drawn.length > 0 && prng.chance(0.5) ? pick(prng, drawn)
      : prng.chance(0.5) ? await board_some(world, prng, world.stage) ?? pick(prng, sessions).id
      : pick(prng, sessions).id)
    const pen = await pen_open(world, browser, board)
    const how = browser.origin.startsWith('https:') ? ' over the internet' : ''
    world.note(`${browser.person.name} opens ${board} to draw on ${browser.kind}${how}: ${
      pen !== null}`)
    if (!world.calm) return
    await waited(world, () => pen?.settled ?? true, calm_ms_max)
    const why = pen?.why() ?? 'The page did not open.'
    done(world, 'open a board to draw', pen?.settled ?? false, why)
  },
}

// What was rightly done in a page, for a calm moment.
const done = (world: World, what: string, ok: boolean, text: string) =>
  world.works(what, { ok, status: 0, text })

// In a calm moment one that is in step with its board, in the hands of somebody who may draw.
export function pen_ready(world: World, prng: Prng): Pen | null {
  const now_ms = world.clock.elapsed_ms()
  const pens = pens_of(world).there().filter((pen) => pen.store !== null &&
    (!world.calm || (pen.settled && !pen.clock_back && (pen.guest === null ||
      pen.browser.person.allowed(pen.board, now_ms)))))
  if (pens.length === 0) return null
  const pen = pick(prng, pens)
  pen.touch()
  return pen
}

export const words_of = (world: World, prng: Prng, pen: Pen): Words => (kind, length_max) =>
  world.words(prng, world.mark(kind, pen.browser.person, pen.board), length_max)

// Draws, and in a calm moment waits until the board has taken it, all of it as it was drawn.
export async function pen_draws(
  world: World, pen: Pen, what: string, { put, remove }: Drawn,
): Promise<void> {
  // The board may just have started again: whoever draws comes back to it first.
  const back = !world.calm || await waited(world, () => pen.settled, settle_ms_max)
  pen.draw(put, remove)
  if (!world.calm || !back) return
  await waited(world, () => pen.settled, calm_ms_max)
  const now = pen.records()
  const wrong: (RecordLike | string)[] = remove.filter((id) => now.has(id))
  for (const record of put) {
    if (Bun.deepEquals(now.get(record.id), record)) continue
    // A picture whose file the board dropped cannot be changed: the check of drawings says so.
    const { assetId: asset } = (record.props ?? {}) as { assetId?: unknown }
    if (typeof asset === 'string' && await file_gone(world, pen.board, asset)) continue
    wrong.push(record)
  }
  done(world, `draw, by ${pen.browser.person.kind}: ${what}`, pen.settled && wrong.length === 0,
    `${pen.settled ? 'in step' : 'not in step'}\n${pen.why()}\n${wrong.slice(0, 3).map((one) =>
      `${JSON.stringify(one)}\n  is ${JSON.stringify(now.get(typeof one === 'string' ? one
        : one.id))}`).join('\n')}`)
}

// Sees to it that there is something on a board, drawn by the person whose it is.
export async function board_drawn(world: World, prng: Prng, board: string): Promise<void> {
  const pens = pens_of(world)
  const there = pens.there().find((one) => one.board === board && one.guest === null)
  if (there === undefined && pens.there().length >= pens_max) return
  const pen = there ?? await pen_open(world, yours(world, prng), board)
  await waited(world, () => pen?.ready ?? true, calm_ms_max)
  if (pen === null || pen.store === null || !pen.there) return
  const canvas = new Canvas(pen, prng, words_of(world, prng, pen))
  if (canvas.pages().length === 0 || canvas.shapes().length > 1) return
  pen.draw(deeds['many at once']![1](canvas).put)
  await waited(world, () => pen.settled, calm_ms_max)
}

const drawn: Step = {
  name: 'something is drawn', weight: 16, calm: true,
  run: async (world, prng) => {
    const pen = pen_ready(world, prng)
    if (pen === null) return
    const count = !world.calm && prng.chance(0.3) ? prng.between(2, 6) : 1
    const kinds = Object.entries(deeds)
      .filter(([name]) => !world.calm || pen.guest === null || !not_for_guests.has(name))
      .map(([name, [weight]]) => [name, weight] as const)
    for (let left = count; left > 0; left -= 1) {
      if (pen.store === null || !pen.there) return
      const name = pick_weighted(prng, kinds)
      const canvas = new Canvas(pen, prng, words_of(world, prng, pen), world.calm)
      if (canvas.pages().length === 0) return
      const change = deeds[name]![1](canvas)
      world.note(`${pen.name} draws on ${pen.board}: ${name} (${change.put.length}, ${
        change.remove.length})`)
      await pen_draws(world, pen, name, change)
      if (left > 1) await settled(world, prng.between(0, 400))
    }
  },
}

// A stroke as it is made: a shape that grows with every frame until the hand is lifted.
const stroke_drawn: Step = {
  name: 'a stroke is drawn', weight: 6,
  run: (world, prng) => {
    const pen = pen_ready(world, prng)
    if (pen === null) return
    const canvas = new Canvas(pen, prng, words_of(world, prng, pen))
    const points = stroke_points(prng, prng.between(3, 80))
    const shape = stroke(canvas, 1)
    pen.draw([shape])
    const { store } = pen
    const frames = prng.between(1, 8)
    const grow = (frame: number) => {
      const now = pen.records().get(shape.id) as typeof shape | undefined
      if (now === undefined || !pen.there || pen.store !== store) return
      const upto = Math.ceil((points.length * frame) / frames)
      const path = pen.tools.points_pack(points.slice(0, upto))
      const props = { ...now.props, segments: [{ type: 'free', path }],
        isComplete: frame === frames }
      pen.draw([{ ...now, props }])
      if (frame < frames) world.clock.after(16, pen.browser.program, () => grow(frame + 1))
    }
    world.clock.after(16, pen.browser.program, () => grow(1))
  },
}

// Undone and done again, as with the two arrows of the canvas.
const undone: Step = {
  name: 'a change is undone', weight: 2,
  run: (world, prng) => {
    const pen = pen_ready(world, prng)
    if (pen === null) return
    const canvas = new Canvas(pen, prng, words_of(world, prng, pen))
    const taken = canvas.some(3)
    if (taken.length === 0) return
    const all = canvas.with_all_in(taken.map(({ id }) => id))
    const records = all.map((id) => canvas.records.get(id)!)
    pen.draw([], all)
    const { store } = pen
    world.clock.after(prng.between(1, 3000), pen.browser.program, () => {
      const now = pen.records()
      const back = records.filter((record) => record_fits(record, now, records))
      // Another board in the same page has nothing to undo.
      if (pen.there && pen.store === store) pen.draw(back)
    })
  },
}

// What a record hangs on is there, or comes back with it.
function record_fits(
  record: RecordLike,
  now: ReadonlyMap<string, RecordLike>,
  back: readonly RecordLike[],
): boolean {
  const needs = record.typeName === 'binding' ? [record.fromId, record.toId] : [record.parentId]
  return needs.every((id) => now.has(id as string) || back.some((one) => one.id === id))
}

const page_left: Step = {
  name: 'a drawing page is put away or closed', weight: 3,
  run: async (world, prng) => {
    const pens = pens_of(world)
    const there = pens.there()
    if (there.length === 0) return
    const pen = pick(prng, there)
    const how = pick(prng, ['away', 'away', 'closed', 'killed', 'again', 'again', 'other'] as const)
    world.note(`${pen.name}: the page of ${pen.board} is ${how}`)
    if (how === 'away') {
      pen.window.hide()
      world.clock.after(prng.between(100, 60_000), pen.browser.program, () => pen.touch())
      return
    }
    if (how === 'other') {
      if (pen.screen === 'guest') return
      const { sessions } = await boards_list(pen.browser)
      if (sessions.length > 0 && pen.there) pen.go(pick(prng, sessions).id)
      return
    }
    if (pen.store !== null && prng.chance(0.4)) {
      // The last thing drawn, and the page is closed at once.
      const canvas = new Canvas(pen, prng, words_of(world, prng, pen))
      const { put, remove } = deeds[pick(prng, ['a shape', 'moved', 'reworded'])]![1](canvas)
      pen.draw(put, remove)
      await settled(world, prng.between(17, 40))
    }
    if (!pen.there) return
    pens.close(pen, how !== 'killed')
    if (how === 'again') await pen_open(world, pen.browser, pen.board, pen.tab)
  },
}

// A page is told of a network lost or found by its browser, not always, and not at once.
const network_told: Step = {
  name: 'a page is told of its network', weight: 1,
  run: (world, prng) => {
    const there = pens_of(world).there()
    if (there.length === 0) return
    const pen = pick(prng, there)
    pen.window.network(pen.browser.computer.host.reach === 'up' ? 'online' : 'offline')
  },
}

// Waits, with every page in sight, until each is in step with its board. One that says the board
// cannot be opened is loaded again, as a person does.
async function in_step(world: World, pens: readonly Pen[]): Promise<void> {
  const waits = 3
  for (let count = 0; count < waits; count += 1) {
    for (const pen of pens) {
      if (pen.there && pen.status === 'error') pen.go(pen.board)
      pen.touch()
    }
    const held = () => pens.every((pen) => pen.settled || !pen.there)
    if (await waited(world, held, settle_ms_max / waits)) return
  }
}

// “Nothing drawn meanwhile is lost” (`reconnect_watch.ts`): what a page kept as it closed is there
// again once the same browser has opened the board.
async function kept_come_back(world: World, pens: Pens, listed: Set<string>): Promise<void> {
  const all = pens.kept.splice(0)
  const opened: { pen: Pen; writes: readonly Write[] }[] = []
  for (const { browser, board, writes } of all) {
    if (!listed.has(board) || browser.program.gone ||
      !browser.person.allowed(board, world.clock.elapsed_ms())) continue
    const known = opened.find(({ pen }) => pen.browser === browser && pen.board === board)
    const pen = known?.pen ?? await pen_open(world, browser, board)
    if (pen !== null) opened.push({ pen, writes })
  }
  await in_step(world, opened.map(({ pen }) => pen))
  for (const { pen, writes } of opened) {
    if (pen.there && pen.settled) {
      for (const write of writes) {
        write.outcome = 'done'
        write.until_ms = world.clock.elapsed_ms()
      }
    }
    if (pen.there) pens.close(pen, true)
  }
}

async function revision_of(world: World, board: string): Promise<number | null> {
  const { json } = await world.stage.ask(`/api/status?session=${board}`)
  return (json?.agent_revision as number | undefined) ?? null
}

// Every page on a board shows one drawing, the one the board keeps, and it is what was drawn.
const drawings_check: Check = async (world, prng) => {
  const pens = pens_of(world)
  const { sessions } = await boards_list(world.stage)
  const listed = new Set(sessions.map(({ id }) => id))
  for (const board of pens.boards()) if (!listed.has(board)) pens.forget(board)
  const open = pens.there().filter(({ board }) => listed.has(board))
  await in_step(world, open)
  for (const pen of open) {
    if (!pen.there || pen.settled) continue
    const { person } = pen.browser
    if (person.kind !== 'you') {
      const { json } = await pen.browser.ask('/api/multiplayer/me')
      if (json?.guest === undefined) {
        pens.close(pen, true)
        continue
      }
    }
    world.finding('every page comes back', `a page that draws does not come back: ${person.kind}, ${
      pen.clock_back ? 'its clock was put back' : pen.waits() || pen.status}`,
      `A page open on a board is not in step with it ${settle_ms_max / 1000} s after all trouble ` +
      'ended.', `${pen.name} on ${pen.board}: ${pen.status}, ${pen.window.state}\n${pen.why()}`)
    pens.close(pen, false)
  }
  for (const cut_ms of world.mac.power_cuts_ms) {
    for (const board of pens.boards()) pens.ledger(board).lost(cut_ms - power_lost_ms, cut_ms)
  }
  await kept_come_back(world, pens, listed)
  const boards = pens.boards()
  for (let left = boards_checked_max; left > 0 && boards.length > 0; left -= 1) {
    const [board] = boards.splice(prng.below(boards.length), 1)
    await drawing_check(world, pens, board!)
  }
}

// Every page in step with the board shows what a page opened now shows. That page is given back.
async function pages_same(world: World, pens: Pens, board: string): Promise<Pen | null> {
  const fresh = await pen_open(world, world.stage, board)
  if (fresh === null) return null
  await in_step(world, [fresh])
  await settled(world, 200)
  const others = pens.there().filter((pen) => pen !== fresh && pen.board === board && pen.settled)
  // A page learns only by a ping without an answer that its connection is dead. One that nobody
  // touches goes dark and leaves the board, so all are touched and the wait is shorter than that.
  for (const pen of [fresh, ...others]) pen.touch()
  await waited(world, () => others.every((pen) => !pen.there || (pen.settled &&
    pen.hash() === fresh.hash())), alike_ms_max)
  const hash = fresh.hash()
  const { json } = await world.stage.ask(`/api/status?session=${board}`)
  const told = [...others.map((pen) => [pen.name, pen.hash()]), ['the board', json?.document_hash]]
  for (const [name, one] of told) {
    const pen = others.find((other) => other.name === name)
    // One that lost its connection meanwhile, or its right, is looked at apart.
    if (one === undefined || (pen !== undefined && !pen.settled)) continue
    world.comparison('drawing')
    if (one === hash) continue
    world.finding('every page shows one drawing',
      `drawings differ: ${pen === undefined ? 'the board' : pen.screen}`,
      'Two pages open on one board show different drawings, with nothing under way.',
      `${board}: ${name} against a page just opened\n${pen === undefined ? ''
        : `${pen.window.dropped} messages to it were dropped\n${
          records_differ(pen.records(), fresh.records())}`}`)
  }
  return fresh
}

export async function pages_compared(world: World, board: string): Promise<void> {
  const fresh = await pages_same(world, pens_of(world), board)
  if (fresh !== null) pens_of(world).close(fresh, true)
}

async function drawing_check(world: World, pens: Pens, board: string): Promise<void> {
  const fresh = await pages_same(world, pens, board)
  if (fresh === null) return
  // An agent's revision, or taking one back, changes the drawing too, and so does a hand at Yink's
  // own page (steps/screens). The ledger begins anew.
  const revision = await revision_of(world, board)
  const before = pens.revisions.get(board) ?? 0
  if (revision !== before || world.boards_paged.has(board)) {
    pens.forget(board)
    if (revision !== null) pens.revisions.set(board, revision)
  } else await ledger_check(world, pens, fresh)
  pens.close(fresh, true)
}

// The board takes a shape that shows a picture only while it has the picture's file: now, or when
// the last change to it was made.
async function picture_gone(world: World, ledger: Ledger, board: string, { id, writes }: Wrong) {
  const asset = ledger.last(id, 'props.assetId')
  if (typeof asset !== 'string' || !id.startsWith('shape:')) return false
  const last = writes.filter(({ outcome }) => outcome !== 'refused').at(-1)
  return (last !== undefined && was_gone(world, hash_shown(ledger, id), last.from_ms)) ||
    file_gone(world, board, asset)
}

// The picture a shape or a record is about, by the name of its file.
function hash_shown(ledger: Ledger, id: string): string {
  const asset = id.startsWith('asset:') ? id : ledger.last(id, 'props.assetId')
  return typeof asset === 'string' ? asset.slice('asset:'.length) : ''
}

async function file_gone(world: World, board: string, asset: string): Promise<boolean> {
  const hash = asset.slice('asset:'.length)
  return (await world.stage.ask(`/api/picture?session=${board}&hash=${hash}`)).status === 404
}

// Whether a page drew a record, changed it before the board had answered for it, and closed, and
// the board holds what the page had sent of it first.
function early_state(pens: Pens, { id, held, writes }: Wrong): boolean {
  const last = writes.filter(({ outcome }) => outcome !== 'refused').at(-1)
  return last !== undefined && pens.kept_new.has(`${last.by} ${id}`) &&
    writes.some((write) => write !== last && write.by === last.by &&
      Bun.deepEquals(write.value, held))
}

async function ledger_check(world: World, pens: Pens, pen: Pen): Promise<void> {
  const ledger = pens.ledger(pen.board)
  const there = pen.records()
  const shown = new Set([...there.values()].map(({ props }) =>
    (props as { assetId?: unknown } | undefined)?.assetId))
  // The file of a picture no shape shows any more goes when the board opens.
  const wrong = ledger.wrong(there).filter(({ id }) =>
    !id.startsWith('asset:') || there.has(id) || shown.has(id))
  for (const one of wrong.slice(0, 5)) {
    const { id, place, held, may, writes } = one
    const refused = writes.filter(({ outcome, value }) => outcome === 'refused' &&
      Bun.deepEquals(value, held))
    if (refused.length === 0 && await picture_gone(world, ledger, pen.board, one)) {
      world.finding('what was drawn stays as drawn', 'a picture is not taken, its file is gone',
        'A picture somebody put on a board, changed, or put back by undoing is not there or not ' +
          'changed: the board had dropped its file.',
        `${id} on ${pen.board}\n${dropped_words(world, hash_shown(ledger, id))}\nchanges: ${
          JSON.stringify(writes.slice(-12)).slice(0, 2500)}`)
      continue
    }
    const by = refused.length > 0 ? 'changed by one who may not' : 'not as last drawn'
    const kind = `${id.split(':')[0]} ${place.replace(/^meta\..*/, 'meta')}`
    const how = refused.length === 0 && early_state(pens, one)
      ? ', changed before the board had answered for it, and its page closed' : ''
    world.finding('what was drawn stays as drawn', `drawing ${by}: ${kind}${how}`,
      refused.length > 0 ? `A ${kind} was changed by somebody who may not change it.`
        : `A ${kind} is not as it was last drawn, though the board had taken it.`,
      `${id} on ${pen.board} holds ${JSON.stringify(held)?.slice(0, 300)}, may hold ${
        JSON.stringify(may).slice(0, 600)}\n${id.startsWith('asset:')
        ? `${dropped_words(world, hash_shown(ledger, id))}\n` : ''}${
        wrong.length} wrong in all\nchanges: ${
        JSON.stringify(writes.slice(-12)).slice(0, 2500)}`)
  }
}

function records_differ(a: Map<string, RecordLike>, b: Map<string, RecordLike>): string {
  const ids = [...new Set([...a.keys(), ...b.keys()])].filter((id) =>
    !Bun.deepEquals(a.get(id), b.get(id)))
  return ids.slice(0, 4).map((id) => `${id}\n  ${JSON.stringify(a.get(id))?.slice(0, 500)}\n  ${
    JSON.stringify(b.get(id))?.slice(0, 500)}`).join('\n')
}

const steps: Step[] = [
  board_opened, drawn, stroke_drawn, undone, page_left, network_told,
]

export const drawing_kit: Kit = { steps, checks: [drawings_check] }
