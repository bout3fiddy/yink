// How long, how many or how much is taken is found by trying: a request that is taken is made anew
// again and again with one thing in it longer or shorter, until the longest that is taken is known.
// One more is refused in words, and changes nothing. Between the two stands a number that Yink's
// own source calls a limit: that of the thing itself, or of all that it stands in. What is taken
// at the limit is kept whole.

import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import { json_of, type Recorded, type World } from '../../world/world'
import { nothing_changes } from '../agents/limits'
import { told } from '../../world/checks'
import { anew, granted, repeatable } from './anew'
import { kept_places } from './kept_counts'
import { address_of, said, type Answered } from './other_ways'
import { on_disk_ms } from './sent_again'
import { limits_named, nameless } from './source_limits'

const rule = 'a limit is where it is said to be'
// A list is seldom allowed as many things as a text has letters.
const most = { text: 1_500_000, list: 6000, number: Number.MAX_SAFE_INTEGER }
const of_time = /(^|_)ms(_|$)/
const places_tried_max = 5
// Below it nearly every number is a limit of something.
const beside_min = 20
const whole_min = 1000
const depth_max = 5
const coded = /^[\w+/]{40,}={0,2}$/

type Holder = Record<string, unknown>
type Way = readonly string[]
// Something in a request whose size may be another, and how the request looks with it.
export type Sized = {
  readonly way: Way
  readonly kind: keyof typeof most
  readonly size: number
  readonly step: number
  readonly made: (value: unknown, size: number) => unknown
}
export type Tried = 'taken' | 'refused' | 'other'

const inside = (value: unknown): value is Holder => typeof value === 'object' && value !== null

function ways_in(value: unknown, way: Way = []): Way[] {
  if (!inside(value) || way.length > depth_max) return []
  return Object.keys(value).flatMap((name) =>
    [[...way, name], ...ways_in(value[name], [...way, name])])
}

const at_way = (json: unknown, way: Way): unknown =>
  way.reduce((value, name) => inside(value) ? value[name] : undefined, json)

function changed(json: Holder, way: Way, value: unknown): Holder {
  const next = structuredClone(json)
  const holder = at_way(next, way.slice(0, -1)) as Holder
  holder[way.at(-1)!] = value
  return next
}

// Things of a list that are to differ do so by a number at the end of each of their words.
const another = (value: unknown, at: number): unknown =>
  typeof value === 'string' ? `${value}${at}`
    : Array.isArray(value) ? value
      : inside(value) ? Object.fromEntries(Object.entries(value).map(([name, one]) =>
        [name, typeof one === 'string' && /id|key|name/.test(name) ? another(one, at) : one]))
        : value

function longer(value: string, size: number, letter: string): string {
  return size <= value.length ? value.slice(0, size) : value.replace(/=+$/, '').padEnd(size, letter)
}

function sized(prng: Prng, json: Holder, way: Way): Sized | null {
  const value = at_way(json, way)
  if (typeof value === 'number' && Number.isInteger(value)) {
    // The least of a number is found as the most of what it takes away.
    const sign = prng.chance(0.5) ? 1 : -1
    return { way, kind: 'number', size: sign * value, step: 1, made: (_, size) => sign * size }
  }
  // Blanks around words are not counted by whoever takes them off.
  if (typeof value === 'string' && value.trim() !== '') {
    // Sound and pictures are coded four letters at a time.
    const step = coded.test(value) && value.length % 4 === 0 ? 4 : 1
    const letter = step === 4 ? 'A' : pick(prng, ['a', 'a', 'a', 'é', '漢'])
    return { way, kind: 'text', size: value.trim().length, step,
      made: (text, size) => longer((text as string).trim(), size, letter) }
  }
  if (Array.isArray(value) && value.length > 0) {
    const other = prng.chance(0.6)
    return { way, kind: 'list', size: value.length, step: 1,
      made: (list, size) => Array.from({ length: size }, (_, at) => {
        const one: unknown = (list as unknown[])[at % value.length]
        return at < value.length || !other ? one : another(one, at)
      }) }
  }
  return null
}

const parsed = (body: Uint8Array | null) => JSON.parse(Buffer.from(body!).toString()) as Holder

const refused_for_size = new Set([400, 413])

class Search {
  // The last answers on each side of the limit.
  refused: { readonly size: number; readonly answer: Answered } | null = null
  taken: { readonly size: number; readonly body: string } | null = null
  tries = 0

  constructor(
    private readonly world: World,
    private readonly prng: Prng,
    private readonly asked: Recorded,
    private readonly asks: (asked: Recorded) => Promise<Answered>,
    private readonly thing: Sized,
  ) {}

  made(size: number): Recorded {
    const { thing: { way, made } } = this
    const next = anew(this.world, this.prng, this.asked)
    const json = parsed(next.body)
    return { ...next,
      body: Buffer.from(JSON.stringify(changed(json, way, made(at_way(json, way), size)))) }
  }

  async fits(size: number): Promise<Tried> {
    const next = this.made(size)
    this.tries += 1
    const answer = await this.asks(next)
    if (granted(answer)) {
      this.taken = { size, body: Buffer.from(next.body!).toString() }
      return 'taken'
    }
    if (!refused_for_size.has(answer.status)) return 'other'
    this.refused = { size, answer }
    return 'refused'
  }
}

// The largest that is taken, by steps of its own. Null when none is found: it is refused for
// another reason, or taken at any size that is tried.
export async function largest(
  { size: start, step }: Pick<Sized, 'size' | 'step'>, most: number,
  fits: (size: number) => Promise<Tried>,
): Promise<number | null> {
  let low = start
  let high = start
  for (let more = step * 8; ; more *= 4) {
    high = Math.min(start + more, most)
    const tried = await fits(high)
    if (tried === 'other') return null
    if (tried === 'refused') break
    low = high
    if (high === most) return null
  }
  while (high - low > step) {
    const middle = low + Math.floor((high - low) / step / 2) * step
    const tried = await fits(middle)
    if (tried === 'other') return null
    if (tried === 'taken') low = middle
    else high = middle
  }
  return low
}

const bytes_of = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

// All that a limit may be meant for: the thing itself, what it stands for, and all that holds it.
function measures(json: Holder, { way, kind }: Pick<Sized, 'way' | 'kind'>): number[] {
  const value = at_way(json, way)
  const holders = way.map((_, at) => at_way(json, way.slice(0, at)))
  const bytes = holders.flatMap((holder) => [bytes_of(holder), JSON.stringify(holder).length])
  if (kind === 'number') return [Math.abs(value as number), ...bytes]
  const own = typeof value === 'string'
    ? [value.length, [...value].length, Buffer.byteLength(value),
      // What stands after its kind, as in `page:…`.
      value.length - value.indexOf(':') - 1, Buffer.from(value, 'base64').length]
    : [(value as unknown[]).length]
  // Texts that stand beside it, or in the other things of a list, may be counted together.
  const sums = holders.flatMap((holder) => {
    const texts = Object.values(holder as Holder).flatMap((one) => typeof one === 'string' ? [one]
      : inside(one) && typeof one[way.at(-1)!] === 'string' ? [one[way.at(-1)!] as string] : [])
    return [texts.reduce((all, one) => all + one.length, 0),
      texts.reduce((all, one) => all + Buffer.byteLength(one), 0)]
  })
  return [...own, ...bytes, bytes_of(value), ...sums]
}

// Whether it is one more or one less than a limit that has a name of its own, and so no other one.
function beside(low: readonly number[], high: readonly number[], kind: Sized['kind']): boolean {
  const proper = (value: number) => [...limits_named().get(value) ?? []].some((name) =>
    !nameless.has(name) && (kind === 'number' || !of_time.test(name)))
  // A text by its letters, its signs and its bytes, of which one letter may have several.
  const count = kind === 'text' ? 3 : 1
  const own = low.slice(0, count).some((one, at) =>
    Array.from({ length: Math.max(1, high[at]! - one) }, (_, more) => one + more).some(proper))
  // It ends where all that holds it is as long as may be.
  const whole = kind !== 'number' && low.some((one) => one > whole_min && proper(one))
  return low[0]! > beside_min && !own && !whole &&
    low.slice(0, Math.min(count, 2)).some((one) => proper(one + 1) || proper(one - 1))
}

// The name of a limit that stands between the two.
export function limit_between(
  taken: Holder, refused: Holder, thing: Pick<Sized, 'way' | 'kind'>,
): string | null {
  const [low, high] = [measures(taken, thing), measures(refused, thing)]
  if (thing.kind === 'number' && low[0]! <= 1) return `${low[0]}`
  const limits = [...limits_named()].flatMap(([value, names]) => {
    const name = [...names].find((one) => thing.kind === 'number' || !of_time.test(one))
    return name === undefined ? [] : [{ value, name }]
  })
  if (beside(low, high, thing.kind)) return null
  // That of the thing itself first, then those of what holds it.
  for (const [at, one] of low.entries()) {
    const found = limits.find(({ value }) => one === value ||
      ((thing.kind !== 'number' || at > 0) && one < value && value < high[at]!))
    if (found !== undefined) return `${found.name} (${found.value})`
  }
  return null
}

function texts_in(value: unknown, word: string): string[] {
  if (typeof value === 'string') return value.includes(word) ? [value] : []
  return inside(value) ? Object.values(value).flatMap((one) => texts_in(one, word)) : []
}

const plain = (text: string) => text.replace(/\s+/g, ' ').trim()

// Wherever the person is told of it, one place at least tells the whole.
async function kept_check(
  world: World, about: string, { path }: Recorded, { way, kind }: Sized, body: string,
): Promise<void> {
  const text = at_way(JSON.parse(body), way)
  const [mark] = kind === 'text' ? world.marks.in(text as string) : []
  if (mark === undefined) return
  const views = await told(world)
  // Of many boards only some are read.
  const board = /session=[^&]+/.exec(path)?.[0]
  if (board !== undefined && ![...views.keys()].some((view) => view.endsWith(board))) return
  const there = [...views.values()].flatMap((view) => texts_in(view, mark.word))
  if (there.length === 0 || there.some((one) => plain(one).includes(plain(text as string)))) return
  const longest = there.reduce((all, one) => one.length > all.length ? one : all)
  // What a program says of what it does just now is kept nowhere: that it is cut is shown then.
  if (longest.trimEnd().endsWith('…')) {
    await settled(world, on_disk_ms)
    if (kept_places(world, [mark.word]).size === 0) return
  }
  world.finding('what was saved stays saved', `cut at the limit: ${about}`,
    'The longest text that is taken is not told whole anywhere.',
    `${(text as string).length} letters given, ${longest.length} told: ${longest.slice(0, 200)}`)
}

function said_well(world: World, about: string, { status, text }: Answered): void {
  const message = json_of(Buffer.from(text))?.message as unknown
  if (typeof message === 'string' && / /.test(message)) return
  world.finding(rule, `refused without a word: ${about}`,
    'What is over a limit is refused, and nobody is told why.', `${status} ${text.slice(0, 500)}`)
}

const limit_found: Step = {
  name: 'how much is taken is found by trying', weight: 2.5, calm: 3, much: true,
  run: async (world, prng) => {
    if (!world.serving() || world.mac.asleep_until_ms > world.clock.elapsed_ms()) return
    const one = await repeatable(world, prng, ({ body }) => json_of(body) !== null)
    if (one === null) return
    const json = json_of(one.asked.body) as Holder
    const ways = ways_in(json)
    for (let left = places_tried_max; left > 0 && ways.length > 0; left -= 1) {
      const [way] = ways.splice(prng.below(ways.length), 1)
      const thing = sized(prng, json, way!)
      if (thing !== null && await looked_for(world, prng, one.asked, one.asks, thing)) break
    }
    one.ends()
  },
}

// Whether it was found.
async function looked_for(
  world: World, prng: Prng, asked: Recorded, asks: (asked: Recorded) => Promise<Answered>,
  thing: Sized,
): Promise<boolean> {
  const search = new Search(world, prng, asked, asks, thing)
  for (const size of [thing.size + thing.step, thing.size - thing.step]) {
    if ((size > 0 || thing.kind === 'number') && await search.fits(size) !== 'taken') return false
  }
  const about = `${address_of(asked)} ${thing.way.map((name) =>
    /^\d+$/.test(name) ? '#' : name).join('.')}`
  const size = await largest(thing, most[thing.kind], (one) => search.fits(one))
  const { refused } = search
  if (size === null || refused === null) {
    world.note(`no limit is found: ${about}, after ${search.tries} tries`)
    return false
  }
  // The last of each is made once more: others may have been refused for how many there were.
  const kept = await search.fits(size) === 'taken' ? search.taken!.body : null
  if (kept === null) return false
  const next = search.made(size + thing.step)
  let answer: Answered | null = null
  const act = async () => {
    answer = await asks(next)
    return !granted(answer)
  }
  if (world.calm) await nothing_changes(world, 'over a limit', about, act)
  else await act()
  if (answer === null || !refused_for_size.has((answer as Answered).status)) return false
  said_well(world, about, answer)
  const named = limit_between(JSON.parse(kept) as Holder, parsed(next.body), thing)
  world.note(`${about}: ${size} is the most, ${named ?? 'which has no name'}; ${said(answer)}`)
  if (named === null) {
    world.finding(rule, `no limit is called so: ${about}`,
      `The most that ${about} takes is ${size}, and nothing in Yink’s source is a limit of that.`,
      `${thing.kind}: ${JSON.stringify(measures(JSON.parse(kept) as Holder, thing))}\n${
        (answer as Answered).text.slice(0, 300)}`)
  }
  if (world.calm) {
    await settled(world, 500)
    await kept_check(world, about, asked, thing, kept)
  }
  return true
}

export const limit_steps: readonly Step[] = [limit_found]
