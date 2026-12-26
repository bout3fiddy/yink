// A guest writes in every field of a shape there is, one after another: words where a text may
// stand, and a value of every class anywhere. What of it the board takes, everybody can still see
// and read. When it goes along with something the guest suggests, the person is shown all of the
// guest's words in it before an agent is.

import { board_default_id } from '../../../shared/board_session'
import { shape_as_guest } from '../../../shared/multiplayer'
import { pick, shuffled } from '../../outside/chance'
import { Canvas, deeds, id_make } from '../../pen/drawing'
import type { RecordLike } from '../../pen/ledger'
import type { Pen } from '../../pen/pen'
import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import { values_odd } from '../../world/classes'
import { settled, waited } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { agent_start, chat_read, free, staffed } from '../agents/life'
import { yours } from '../boards'
import { guest_comes, guests_in } from '../people'
import { board_of, page_calm } from '../screens/pages'
import { places, type Holder, type Place } from './altered'
import { board_drawn, pens_of } from './drawing'
import { line_by, line_puts, line_takes, type Line } from './forged'
import { agreed, unseen_check } from './talk'

const kinds_looks = 60
const sent_max = 70
const gap_ms = 15
const taken_ms = 800
const handed_ms = 6000
const lines_max = 8
const guests_tries = 3
const open_ms_max = 5000
// A board has room for so many shapes of guests.
const left_max = 5
// As many as go along with one suggestion, so that they are not too large together.
const along_max = 6
const suggestions_max = 4

// Which field of which kind of shape was tried in the run, and how.
type Trial = { readonly what: string; readonly record: RecordLike }
const tried_of = new WeakMap<World, Set<string>>()

// One shape of each type a hand can draw, as a guest's page would send it.
function shapes_plain(world: World, prng: Prng, pen: Pen, line: Line): RecordLike[] {
  const words = () => world.words(prng, world.mark('shape', line.browser.person, line.board), 40, 0)
  const canvas = new Canvas(pen, prng, words, true)
  const by_type = new Map<unknown, RecordLike>()
  for (let count = 0; count < kinds_looks; count += 1) {
    const deed = deeds[count % 10 === 0 ? 'an arrow' : 'a shape']![1]
    const { put } = deed(canvas)
    if (put.length === 1) by_type.set(put[0]!.type, put[0]!)
  }
  return [...by_type.values()].map((shape) =>
    shape_as_guest(shape as Parameters<typeof shape_as_guest>[0], line.own!) as RecordLike)
}

// What tldraw itself takes no more of is not sent: a board refuses all of that alike.
function valid(pen: Pen, record: RecordLike): boolean {
  const { schema } = pen.store as unknown as
    { schema: { types: Record<string, { validate(record: unknown): unknown }> } }
  try {
    schema.types[record.typeName]!.validate(record)
    return true
  } catch {
    return false
  }
}

const place_name = ({ name }: Place) => /^\d+$/.test(name) ? '#' : name

// Words where a text stands, in each form that a field may want: as an id, an address, a place in
// an order, or after what stood there.
const forms: readonly (readonly [string, (word: string, was: string) => string])[] = [
  ['the word', (word) => word], ['after it', (word, was) => `${was}${word}`],
  ['as an id', (word, was) => `${/^\w+:/.exec(was)?.[0] ?? 'shape:'}${word}`],
  ['as an address', (word) => `https://a.example/${word}`],
  ['as a place', (word, was) => `${/^[a-zA-Z]\w*$/.test(was) ? was : 'a1'}${word}V`],
]

// The shape once more, with one thing in it changed, and an id of its own.
function copied(prng: Prng, shape: RecordLike, change: (copy: Holder) => void): RecordLike {
  const copy = structuredClone(shape) as Holder
  change(copy)
  if (copy.id === shape.id) copy.id = id_make(prng, 'shape')
  return copy as unknown as RecordLike
}

function word_trials(world: World, prng: Prng, line: Line, shape: RecordLike): Trial[] {
  const word = () => world.mark('shape', line.browser.person, line.board).word
  const trials: Trial[] = []
  const add = (what: string, change: (copy: Holder, word: string) => void) => trials.push({
    what: `${String(shape.type)} ${what}`,
    record: copied(prng, shape, (copy) => change(copy, word())),
  })
  const count = places(shape as Holder).length
  for (let at = 0; at < count; at += 1) {
    const { holder, name } = places(shape as Holder)[at]!
    const was = holder[name]
    if (typeof was === 'string') {
      for (const [form, make] of forms) {
        add(`${name} ${form}`, (copy, one) => {
          const place = places(copy)[at]!
          place.holder[place.name] = make(one, was)
        })
      }
    } else if (typeof was === 'object' && was !== null && !Array.isArray(was)) {
      add(`${name}, one more`, (copy, one) => {
        const place = places(copy)[at]!
        Object.assign(place.holder[place.name] as object, { more: one })
      })
      add(`${name}, one more name`, (copy, one) => {
        const place = places(copy)[at]!
        Object.assign(place.holder[place.name] as object, { [one]: 1 })
      })
    }
  }
  return trials
}

function value_trials(prng: Prng, shape: RecordLike): Trial[] {
  const odd = values_odd(prng)
  const count = places(shape as Holder).length
  const names = places(shape as Holder).map(place_name)
  return Array.from({ length: count }, (_, at) => at).flatMap((at) => odd.map((one) => ({
    what: `${String(shape.type)} ${names[at]}: ${one.class}`,
    record: copied(prng, shape, (copy) => {
      const place = places(copy)[at]!
      place.holder[place.name] = structuredClone(one.value)
    }),
  })))
}

// Sends them one by one: the board may close the line to whoever says something wrong.
async function all_sent(
  world: World, prng: Prng, first: Line, trials: readonly Trial[],
): Promise<Line | null> {
  let line: Line | null = first
  let lines = 1
  for (const { record } of trials) {
    if (line !== null && line.socket.readyState !== 1) {
      line = lines < lines_max ? await line_by(world, first.browser, first.board) : null
      lines += 1
    }
    if (line === null || line.own === null) return null
    line_puts(world, line, record)
    await settled(world, prng.between(1, gap_ms))
  }
  await settled(world, taken_ms)
  return line?.socket.readyState === 1 ? line : line_by(world, first.browser, first.board)
}

// Those of a shape's own fields first that were not tried in this run.
function some_new(world: World, prng: Prng, pen: Pen, all: readonly Trial[]): Trial[] {
  const tried = tried_of.get(world) ?? new Set<string>()
  tried_of.set(world, tried)
  const some: Trial[] = []
  const mixed = shuffled(prng, all)
  for (const trial of [...mixed.filter(({ what }) => !tried.has(what)), ...mixed]) {
    if (some.length >= sent_max) break
    if (some.includes(trial) || !valid(pen, trial.record)) continue
    tried.add(trial.what)
    some.push(trial)
  }
  return some
}

type There = { readonly guest: Browser; readonly board: string; readonly line: Line
  readonly pen: Pen; readonly shapes: readonly RecordLike[] }

async function guest_there(world: World, prng: Prng): Promise<There | null> {
  const board_of_guest = ({ person }: Browser) => person.rights.at(-1)?.board ?? 'all'
  const there = () => guests_in(world).filter((one) => world.guest_ids.has(one))
  // On the Scratch pad there are no agents to suggest anything to.
  for (let left = guests_tries; left > 0; left -= 1) {
    if (there().some((one) => board_of_guest(one) !== board_default_id)) break
    await guest_comes.run(world, prng)
  }
  if (there().length === 0) return null
  const others = there().filter((one) => board_of_guest(one) !== board_default_id)
  const guest = pick(prng, others.length > 0 ? others : there())
  const board = board_of_guest(guest)
  if (board === 'all') return null
  await board_drawn(world, prng, board)
  const pen = pens_of(world).there().find((one) => one.board === board && one.guest === null)
  pen?.touch()
  await waited(world, () => pen?.settled ?? true, open_ms_max)
  if (pen === undefined || pen.store === null || !pen.settled) return null
  const line = await line_by(world, guest, board)
  if (line === null || line.own === null) return null
  return { guest, board, line, pen, shapes: shapes_plain(world, prng, pen, line) }
}

// What the guest wrote goes along with what they suggest, and the person agrees to it.
async function sent_along(world: World, prng: Prng, there: There, ids: string[]): Promise<number> {
  const { guest, board } = there
  const by = yours(world, prng)
  if (free(world, await chat_read(by, board)).length === 0) {
    await agent_start(world, prng, by, board)
    await staffed(world, by, board)
  }
  let agreed_count = 0
  for (let left = suggestions_max; left > 0 && ids.length > 0; left -= 1) {
    const some = ids.splice(0, along_max)
    const mark = world.mark('guest suggestion', guest.person, board)
    const { json } = await guest.ask(`/api/multiplayer/draft?session=${board}`,
      { json: { text: world.words(prng, mark, 200, 0), shape_ids: some } })
    const id = (json?.draft as { id: string } | undefined)?.id
    if (id !== undefined && await agreed(world, by, board, id)) agreed_count += 1
  }
  await settled(world, handed_ms)
  return agreed_count
}

const words_step: Step = {
  name: 'a guest writes in every field of a shape', weight: 1, calm: 3, much: true,
  run: async (world, prng) => {
    if (!world.serving() || world.release_older()) return
    const there = await guest_there(world, prng)
    if (there === null) return
    const { line, pen, shapes, board } = there
    const some = some_new(world, prng, pen,
      shapes.flatMap((shape) => word_trials(world, prng, line, shape)))
    const last = await all_sent(world, prng, line, some)
    const now = pen.records()
    const taken = some.filter(({ record }) => now.has(record.id))
    const agreed_count = await sent_along(world, prng, there,
      shuffled(prng, taken).map(({ record }) => record.id))
    world.note(`words in ${some.length} fields of shapes on ${board}: ${
      taken.length} taken, ${agreed_count} suggestions went to an agent`)
    unseen_check(world)
    if (last !== null) line_takes(world, last, taken.map(({ record }) => record.id))
    await settled(world, taken_ms)
  },
}

const values_step: Step = {
  name: 'a guest gives every field of a shape a value of every class', weight: 1, calm: 3,
  much: true,
  run: async (world, prng) => {
    if (!world.serving() || world.release_older()) return
    const there = await guest_there(world, prng)
    if (there === null) return
    const { line, pen, shapes, board } = there
    const some = some_new(world, prng, pen,
      shapes.flatMap((shape) => value_trials(prng, shape)))
    const last = await all_sent(world, prng, line, some)
    const now = pen.records()
    const taken = some.filter(({ record }) => now.has(record.id)).map(({ record }) => record.id)
    // Everybody who looks at the board has them before them.
    await page_calm(world, prng, (page) => board_of(page) === board,
      () => Promise.resolve(`/s/${board}`))
    for (const path of ['whiteboard/native/scene', 'drawing.json', 'drawing.png']) {
      await world.stage.ask(`/api/${path}?session=${board}`)
    }
    await settled(world, taken_ms)
    world.note(`values of every class in ${some.length} fields of shapes on ${board}: ${
      taken.length} taken`)
    // Some are left as they are, for all that is done later.
    const left = prng.chance(0.3) ? left_max : 0
    if (last !== null) line_takes(world, last, shuffled(prng, taken).slice(left))
    await settled(world, taken_ms)
  },
}

export const shape_field_steps: readonly Step[] = [words_step, values_step]
