// Every field of every kind of request that was seen in the run, with a value of every class, one
// after another while nothing else goes on. What is taken is looked at once, after all of them:
// everybody can read it, and what is said in it is told as it was written. What is refused is
// refused in words, and changes nothing.

import { pick, shuffled } from '../../outside/chance'
import type { Prng } from '../../prng'
import { told } from '../../world/checks'
import { is_unseen, names_of_all, texts_around, texts_empty, values_odd } from '../../world/classes'
import type { Mark } from '../../world/marks'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import { views_differ } from '../../world/views'
import { json_of, type Recorded, type World } from '../../world/world'
import { nothing_changes } from '../agents/limits'
import { gone, places, twice, type Holder, type Place } from './altered'
import { anew, granted } from './anew'
import { address_of, clears, page_asks, said, type Answered, type Asker } from './other_ways'
import { about_new, granted_lately, who_asked } from './things'

const rule = 'a field takes what it can keep'
const kind_tries_max = 2
const kinds_max = 24
// Alone, about things made anew, and about those with all that was done with them.
const deeps = [null, 0, 1] as const
const forms_max = 4
const tries_max = 480
// While others go on, each change is told to all of them.
const busy_tries_max = 120
// How many others are done just before, so that there are requests of many kinds.
const others_first = 10
// Lists are not to be filled: others put something there after this.
const taken_max = 12
const refused_max = 120
const after_ms = 1000
const pause_ms = 250
const rests_max = 5

export type Kind = Asker & { readonly address: string
  // Makes it anew, as often as one likes: each is taken.
  readonly anew: () => Promise<Recorded> }

// Who may ask it, and from how far back it has to be made anew, so that it is taken.
async function kind_taken(world: World, prng: Prng, asked: Recorded): Promise<Kind | null> {
  // Not each of the person's devices may ask for all that the computer itself may.
  const own = asked.by.kind === 'you' && asked.headers.authorization === undefined
  for (const by of [who_asked(world, prng, asked), own ? page_asks(world.stage) : null]) {
    if (by === null) continue
    for (const deep of deeps) {
      const next = () => deep === null ? Promise.resolve(anew(world, prng, asked))
        : about_new(world, prng, asked, deep)
      if (granted(await by.asks(await next()))) {
        return { address: address_of(asked), anew: next, ...by }
      }
    }
    by.ends()
  }
  return null
}

// Of each kind one that is taken when it comes anew.
export async function kinds_taken(
  world: World, prng: Prng, fits: (asked: Recorded) => boolean = () => true,
): Promise<Kind[]> {
  const kinds: Kind[] = []
  const forms = new Map<string, number>()
  for (const some of shuffled(prng, granted_lately(world))) {
    const all = some.filter((one) => json_of(one.body) !== null && !clears.test(one.path) &&
      fits(one))
    if (all.length === 0 || kinds.length >= kinds_max) continue
    const who = `${address_of(all[0]!)} by ${all[0]!.by.kind}`
    const count = forms.get(who) ?? 0
    if (count >= forms_max) continue
    for (let left = Math.min(kind_tries_max, all.length); left > 0; left -= 1) {
      const kind = await kind_taken(world, prng, pick(prng, all))
      if (kind === null) continue
      kinds.push(kind)
      forms.set(who, count + 1)
      break
    }
  }
  return kinds
}

const written = (asked: Recorded, json: Holder): Recorded =>
  ({ ...asked, body: Buffer.from(JSON.stringify(json)) })
const place_name = ({ name }: Place) => /^\d+$/.test(name) ? '#' : name

const each_max = ({ calm }: World, kinds: readonly Kind[]): number =>
  Math.ceil((calm ? tries_max : busy_tries_max) / Math.max(1, kinds.length))

type Asked = { readonly kind: Kind; readonly what: string; readonly next: Recorded }

// The board says that something is wrong with itself, and takes the same request as soon as it is
// as it should be: then it was the request, and whoever made it is to be told.
async function blamed_check(
  world: World, { kind, what, next }: Asked, answer: Answered,
): Promise<void> {
  if (!granted(await kind.asks(await kind.anew()))) return
  if (said(await kind.asks(next)) !== said(answer)) return
  // While the disk fails now and then, one is taken and another is not, whatever it says.
  if (world.trouble.disk_full || world.trouble.damaged !== null) return
  world.finding(rule, `blames itself: ${kind.address} ${said(answer)}`,
    `Asked wrongly, ${kind.address} says that the board is not well (${said(answer)}).`,
    `${what}\n${answer.text.slice(0, 500)}\n${Buffer.from(next.body!).toString().slice(0, 900)}`)
}

// Whether it was taken. What is refused says why, in words.
async function tried(world: World, { kind, what, next }: Asked): Promise<boolean> {
  const answer = await kind.asks(next)
  // A program that asks more often than this has something wrong with it.
  await settled(world, pause_ms)
  if (granted(answer)) return true
  if (answer.status >= 500) await blamed_check(world, { kind, what, next }, answer)
  if (answer.status >= 400 && answer.status < 500) {
    const json = json_of(Buffer.from(answer.text))
    const message: unknown = json === null ? answer.text : json.message
    if (typeof message !== 'string' || !/\w \w/.test(message)) {
      world.finding(rule, `refused without a word: ${kind.address} ${said(answer)}`,
        `What ${kind.address} does not take is refused, and nobody is told why.`,
        `${what}\n${answer.text.slice(0, 500)}`)
    }
  }
  return false
}

// Words.

type Written = { readonly mark: Mark; readonly given: string; readonly what: string }
const word_kept = 'WORDS'

// The request with something in the places of all words in it, or of one of them.
async function worded(world: World, prng: Prng, kind: Kind, odd: string, one: boolean) {
  const next = await kind.anew()
  const json = json_of(next.body) as Holder
  // What an altered request says under a name that nobody knows is told nowhere.
  const all = places(json).filter(({ holder, name }) => !name.endsWith('_') &&
    typeof holder[name] === 'string' && world.marks.in(holder[name]).length > 0)
  const some = one && all.length > 1 ? [pick(prng, all)] : all
  const given = some.map((place) => {
    const { holder, name } = place
    const [mark] = world.marks.in(holder[name] as string)
    holder[name] = odd.replaceAll(word_kept, mark!.word)
    return { mark: mark!, given: holder[name] as string, name: place_name(place) }
  })
  return { next: written(next, json), given, more: all.length > 1 }
}

async function words_tried(world: World, prng: Prng, kinds: readonly Kind[]): Promise<Written[]> {
  const taken: Written[] = []
  const each = each_max(world, kinds)
  for (const kind of kinds) {
    let [left, room] = [each, taken_max]
    for (const odd of shuffled(prng, [...texts_around(prng, word_kept), ...texts_empty(prng)])) {
      if (left <= 0 || room <= 0) break
      for (const one of [false, true]) {
        const { next, given, more } = await worded(world, prng, kind, odd.value, one)
        if (given.length === 0) {
          left = 0
          break
        }
        left -= 1
        const what = `${given.map(({ name }) => name).join(', ')}: ${odd.class}, ${
          JSON.stringify(odd.value).slice(0, 200)}`
        if (await tried(world, { kind, what, next })) {
          room -= 1
          taken.push(...given.map((words) => ({ ...words, what: `${kind.address} ${words.name}` })))
          break
        }
        // Another of its words may be what is not taken.
        if (!more) break
      }
    }
  }
  return taken
}

function strings_in(value: unknown, found: string[] = []): string[] {
  if (typeof value === 'string') found.push(value)
  else if (typeof value === 'object' && value !== null) {
    for (const one of Object.values(value)) strings_in(one, found)
  }
  return found
}

// Without what nobody sees, as whoever cleans a text leaves it.
const seen_of = (text: string): string =>
  [...text].filter((one) => !is_unseen(one)).join('').replace(/\p{Cs}|\ufffd/gu, '')

const cut = /…$/

// What was taken is told whole somewhere, if it is told at all: whoever only shortens it for a
// title leaves the whole elsewhere. It may be told line by line.
function whole_check(world: World, taken: readonly Written[], strings: readonly string[]): void {
  const by_word = new Map<string, string[]>()
  let told_all = ''
  for (const text of strings) for (const { word } of world.marks.in(text)) {
    by_word.set(word, [...by_word.get(word) ?? [], text])
  }
  for (const { mark: { word }, given, what } of taken) {
    const all = by_word.get(word) ?? []
    const whole = seen_of(given)
    if (all.length === 0 || all.some((one) => seen_of(one).includes(whole))) continue
    // A list that holds only the newest may have let go of the whole. This says that it is cut.
    if (all.every((one) => cut.test(one) && whole.startsWith(seen_of(one.replace(cut, ''))))) {
      continue
    }
    told_all ||= strings.map(seen_of).join('\n')
    const lines = given.split(/\p{Zl}|\p{Zp}|\p{Cc}/u).map(seen_of)
    if (lines.every((line) => told_all.includes(line))) continue
    world.finding(rule, `told otherwise than it was written: ${what}`,
      `Words that were taken are nowhere told as they were written (${what}).`,
      `written ${JSON.stringify(given)}\ntold ${all.slice(0, 5).map((one) =>
        JSON.stringify(one).slice(0, 300)).join('\n')}`)
  }
}

const words_step: Step = {
  name: 'every text is written with signs of every class', weight: 1, calm: 4,
  after: others_first, much: true,
  run: async (world, prng) => {
    if (!world.serving()) return
    const kinds = await kinds_taken(world, prng, ({ body }) =>
      world.marks.in(Buffer.from(body!).toString()).length > 0)
    const taken = await words_tried(world, prng, kinds)
    for (const kind of kinds) kind.ends()
    world.much_went_on = true
    await settled(world, after_ms)
    // All that is told is looked at by itself as it is read.
    whole_check(world, taken, strings_in([...(await told(world)).values()]))
    world.note(`signs of every class in ${kinds.length} kinds of request: ${taken.length} taken`)
  },
}

// Values.

type Turn = { readonly class: string; readonly turn: (place: Place) => void }

function turns_of(prng: Prng): Turn[] {
  const set = (value: (was: unknown) => unknown) => ({ holder, name }: Place) => {
    holder[name] = value(holder[name])
  }
  return [
    { class: 'missing', turn: gone }, { class: 'twice', turn: twice },
    { class: 'a list of it', turn: set((was) => [was]) },
    { class: 'one of a list', turn: set((was) => Array.isArray(was) ? was[0] : { 0: was }) },
    { class: 'a text of it', turn: set((was) => JSON.stringify(was)) },
    ...['one more name', 'one more name that some object has'].map((name, at) => ({ class: name,
      turn: ({ holder }: Place) => {
        if (Array.isArray(holder)) return void holder.push('x')
        const key = at === 0 ? 'more' : pick(prng, names_of_all)
        Object.defineProperty(holder, key,
          { value: 'x', enumerable: true, configurable: true, writable: true })
      } })),
    ...values_odd(prng).map((odd) => ({ class: odd.class, turn: set(() => odd.value) })),
  ]
}

async function values_tried(world: World, prng: Prng, kinds: readonly Kind[]): Promise<Asked[]> {
  const refused: Asked[] = []
  const each = each_max(world, kinds)
  for (const kind of kinds) {
    let room = taken_max
    const turns = shuffled(prng, turns_of(prng))
    for (let at = 0; at < each && room > 0; at += 1) {
      const { class: name, turn } = turns[at % turns.length]!
      const next = await kind.anew()
      const json = json_of(next.body) as Holder
      const all = places(json)
      if (all.length === 0) break
      const place = pick(prng, all)
      turn(place)
      const what = `${place_name(place)}: ${name}`
      const one = { kind, what, next: written(next, json) }
      if (await tried(world, one)) room -= 1
      else refused.push(one)
    }
  }
  return refused
}

// Pages and agents go on from what was taken before. Whether nothing is another any more.
async function at_rest(world: World): Promise<boolean> {
  let before = await told(world)
  for (let count = 0; count < rests_max; count += 1) {
    await settled(world, after_ms)
    const now = await told(world)
    if (views_differ(before, now).size === 0) return true
    before = now
  }
  return false
}

// All that was refused once more, in one go: nothing at all is another after it. What is taken now,
// as things are not as they were, is left out.
async function refusals_check(world: World, all: readonly Asked[]): Promise<void> {
  let left = [...all]
  for (let count = 0; count < 2; count += 1) {
    const some: Asked[] = []
    for (const one of left) if (!granted(await one.kind.asks(one.next))) some.push(one)
    left = some
  }
  if (left.length === 0 || !(await at_rest(world))) return
  const about = [...new Set(left.map(({ kind }) => kind.address))].join(', ')
  await nothing_changes(world, 'values of every class', about, async () => {
    let same = true
    for (const { kind, next } of left) if (granted(await kind.asks(next))) same = false
    return same
  })
}

const values_step: Step = {
  name: 'every field is given values of every class', weight: 1, calm: 4,
  after: others_first, much: true,
  run: async (world, prng) => {
    if (!world.serving()) return
    const kinds = await kinds_taken(world, prng)
    const refused = await values_tried(world, prng, kinds)
    world.much_went_on = true
    // Otherwise others change things at the same time.
    if (world.calm) await refusals_check(world, shuffled(prng, refused).slice(0, refused_max))
    for (const kind of kinds) kind.ends()
    world.note(`values of every class in ${kinds.length} kinds of request: ${
      refused.length} refused`)
  },
}

export const every_field_steps: readonly Step[] = [words_step, values_step]
