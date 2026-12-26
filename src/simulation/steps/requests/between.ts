// Another request comes in the middle of one. Two things asked at the same time end as they would
// have, had one come after the other: what is left, what is told, and both answers.

import { assert } from '../../../shared/assert'
import { pick, shuffled } from '../../outside/chance'
import type { Prng } from '../../prng'
import { told } from '../../world/checks'
import { of_the_program, place_key } from '../../world/moves'
import { settled, waited } from '../../world/run'
import type { Step } from '../../world/step'
import { places_open } from '../../world/unfinished'
import { said_of, views_differ, type View } from '../../world/views'
import type { Recorded, World } from '../../world/world'
import { granted } from './anew'
import { left_of, seen_now, type Seen } from './left'
import type { Answered } from './other_ways'
import { started_again } from './sent_again'
import { made_count, pairs_of, put_away, ready, who_asked, type Pair, type Ready } from './things'

const rule = 'two things at once end as one after the other'
const pairs_max = 12
const own_chance = 0.8
// So many things are made anew one after the other, each about the last.
export const deep_max = 2
const moments_max = 4
const moments_apart_max = 2
const jobs_max = 60
// So many moments after its answer are tried as well: some work goes on behind it.
const after_answer = 3
const door_ms_max = 5000
const between_ms = 300
// No longer than two at once are apart: some things are refused while another has just begun.
const next_ms = 1
const rest_ms = 2000
const rests_max = 20
// So many times in a row the same is told.
const same_times = 3

const nobody: Answered = { status: 0, text: 'nobody is there to ask' }

export async function asks(world: World, prng: Prng, bytes: Recorded): Promise<Answered> {
  const one = who_asked(world, prng, bytes)
  if (one === null) return nobody
  const answer = await one.asks(bytes)
  one.ends()
  return answer
}

// A request that waits at the door until it is let in.
type Held = { readonly answer: Promise<Answered>; readonly lets_in: () => void
  readonly path: string }

export async function held(world: World, prng: Prng, bytes: Recorded, gap_ms: number | null) {
  const { network } = world
  let found: (() => void) | null = null
  let over = false
  assert(network.at_door === null, 'one is waited for at a time')
  network.at_door = (request, lets_in) => {
    const { pathname, search } = new URL(request.url)
    if (request.method !== bytes.method || pathname + search !== bytes.path) return false
    network.at_door = null
    found = lets_in
    // Its body comes in two parts, as over a slow line: much is looked at before the second.
    if (gap_ms !== null) {
      network.body_ways.set(request, { pieces: 2, gap_ms, sized: true, stops: null })
    }
    return true
  }
  const answer = asks(world, prng, bytes).then((one) => {
    over = true
    return one
  })
  await waited(world, () => found !== null || over, door_ms_max)
  network.at_door = null
  return found === null ? null : { answer, lets_in: found, path: bytes.path } as Held
}

// Lets one in, and does something else when the server has done so many jobs since. How many it
// had done when it had answered.
export async function in_the_middle(
  world: World, one: Held, at: number, does: () => void,
): Promise<{ answer: Answered; jobs: number; sent: number }> {
  const { clock, network, server } = world
  const { on_sent } = network
  // The job in which the server answered.
  let sent = Infinity
  network.on_sent = (to, about, bytes) => {
    if (about.method !== 'GET' && about.url.endsWith(one.path)) sent = Math.min(sent, jobs + 1)
    on_sent?.(to, about, bytes)
  }
  let [jobs, done, answered] = [0, false, null as number | null]
  clock.on_job = (owner) => {
    if (owner !== server) return
    jobs += 1
    if (jobs < at || done) return
    done = true
    does()
  }
  one.lets_in()
  const answer = await one.answer
  answered = jobs
  await waited(world, () => done, between_ms)
  clock.on_job = null
  network.on_sent = on_sent
  if (!done) does()
  return { answer, jobs: answered, sent }
}

// Two requests, and how far back all that they are about is made anew for each try.
type Test = { readonly world: World; readonly prng: Prng; readonly pair: Pair
  readonly deep: number
  // Whether what bears a plain name is called otherwise, as there may be one only of each.
  readonly renamed: boolean
  // Whether what is left is read after each try, as the next one takes its place.
  readonly apart: boolean
  // Between the two parts of the first one's body, the same each time.
  readonly gap_ms: number
  // How many things had been made before it.
  readonly made_from: number
  // Where something of them is told, once that is known: the rest is not read any more.
  readonly about: readonly string[] | null }
type Order = 'A, then B' | 'B, then A' | number
type Tried = Ready & { readonly order: Order; readonly answers: readonly Answered[]
  readonly jobs: number; seen: Seen | null
  // Whether one had been answered when the other came: this is one after the other as well.
  readonly after: boolean
  // Where something of it is told.
  at: readonly string[] }

async function tried(
  { world, prng, pair, deep, renamed, gap_ms }: Test, order: Order,
): Promise<Tried | string> {
  const both = await ready(world, prng, pair, deep, renamed)
  if (typeof both === 'string') return both
  const { a, b } = both
  const result = (answers: Answered[], jobs = 0): Tried =>
    ({ ...both, order, answers, jobs, seen: null, at: [],
      after: typeof order !== 'number' })
  if (order === 'B, then A') {
    const second = await asks(world, prng, b)
    await settled(world, next_ms)
    return result([await asks(world, prng, a), second])
  }
  const one = await held(world, prng, a, gap_ms)
  if (one === null) return 'A does not come'
  if (order === 'A, then B') {
    const { answer, jobs } = await in_the_middle(world, one, Infinity, () => {})
    await settled(world, next_ms)
    return result([answer, await asks(world, prng, b)], jobs)
  }
  const other = await held(world, prng, b, null)
  if (other === null) {
    one.lets_in()
    await one.answer
    return 'B does not come'
  }
  const { answer, jobs, sent } = await in_the_middle(world, one, order, other.lets_in)
  return { ...result([answer, await other.answer], jobs), after: order >= sent }
}

// A code may be one for a guest, which is another each time.
const plain_code = ({ status, text }: Answered): string =>
  `${status} ${/"code":"([a-z]+(?:_[a-z]+)*)"/.exec(text)?.[1] ?? ''}`
// Of two that are the same in all, nobody can say which of them was answered how.
const twins = ({ a, b }: Ready): boolean => a.by === b.by && a.method === b.method &&
  a.path === b.path && Buffer.from(a.body ?? '').equals(Buffer.from(b.body ?? ''))
function ended(one: Tried): string[] {
  const { answers: [a, b], seen, words } = one
  const [first, second] = twins(one) ? ['one', 'one'] : ['A', 'B']
  return [`${first} is answered ${plain_code(a!)}`, `${second} is answered ${plain_code(b!)}`,
    ...left_of(seen!, words)]
}

// What stands in one and not in the other, as often as it does.
export function differ(one: readonly string[], other: readonly string[]): string[] {
  const left = [...other]
  return one.filter((line) => {
    const at = left.indexOf(line)
    if (at >= 0) left.splice(at, 1)
    return at < 0
  })
}
export const alike = (one: readonly string[], other: readonly string[]) =>
  one.length === other.length && differ(one, other).length === 0

// How much a step may do in all, in jobs of the clock: looked at between two tries.
const jobs_most = 10_000
const jobs_until = new WeakMap<World, number>()
export const work_begins = (world: World): void =>
  void jobs_until.set(world, world.clock.jobs_count + jobs_most)
export const work_over = (world: World): boolean =>
  !world.serving() || world.clock.jobs_count > jobs_until.get(world)!

async function read_at(world: World, addresses: readonly string[]): Promise<View> {
  const view = new Map<string, unknown>()
  for (const address of addresses) {
    const answer = await world.stage.ask(address)
    if (answer.ok && answer.json !== null) view.set(address, said_of(answer))
  }
  return view
}

// Where it is told what is under way, as was seen when all was read last.
const busy_at = new WeakMap<World, readonly string[]>()
async function all_told(world: World): Promise<View> {
  const view = await told(world)
  busy_at.set(world, [...view].filter(([, one]) => ['items', 'runs', 'asks'].some((name) =>
    Array.isArray((one as Record<string, unknown> | null)?.[name]))).map(([address]) => address))
  return view
}

// How much is under way.
export async function open_count(world: World): Promise<number> {
  if (!busy_at.has(world)) await all_told(world)
  return places_open(await read_at(world, busy_at.get(world)!)).length
}

// Until nothing more is done. What was asked as somebody who is not there any more stays in hand
// for good: it is enough that the same is told for a while. Then all that is told, or a part.
export async function rests(world: World, about: readonly string[] | null = null) {
  let [before, times]: [View | null, number] = [null, 0]
  if (!busy_at.has(world)) await all_told(world)
  for (let count = 0; count < rests_max; count += 1) {
    await settled(world, rest_ms)
    if (!world.serving()) return null
    const view = await read_at(world, busy_at.get(world)!)
    const at_work = world.work_goes_on.some((goes_on) => goes_on())
    const moves = before === null || [...views_differ(before, view).keys()].some((at) =>
      !of_the_program.some((pattern) => pattern.test(place_key(at))))
    times = moves ? 1 : times + 1
    before = view
    if ((!at_work && places_open(view).length === 0) || times >= same_times) {
      return about === null ? all_told(world) : read_at(world, about)
    }
  }
  return null
}

// Refused as there are as many as there may be.
const at_limit = /^429|\b\w*(full|limit|too_many)\b/
const limited = (all: readonly Tried[] | string): boolean => typeof all === 'string'
  ? at_limit.test(all.replace(/^not made: \S+ \S+ /, ''))
  : all.some(({ answers }) => answers.some((one) => at_limit.test(plain_code(one))))

const full = new WeakSet<World>()

// The same, and once more with room for it when a limit is met: what is only in memory goes as
// the board starts again, and the rest is taken away.
async function all_tried(test: Test, orders: readonly Order[]): Promise<Tried[] | string> {
  const { world, prng, made_from } = test
  const all = await each_tried(test, orders)
  // Where a limit was met before and nothing could be done about it, it is met again.
  if (!limited(all) || full.has(world)) return all
  const count = await put_away(world, prng, made_from)
  await started_again(world, 'SIGTERM')
  world.note(`in the middle: a limit is met: ${count} taken away, and tried again`)
  if (await rests(world) === null) return 'no rest'
  const again = await each_tried(test, orders)
  if (limited(again)) full.add(world)
  return again
}

// Each on a thing of its own, all at once; or one after the other, where there is no such thing.
async function each_tried(
  test: Test, orders: readonly Order[],
): Promise<Tried[] | string> {
  const { world, apart, about, pair } = test
  const all: Tried[] = []
  for (const order of orders) {
    if (work_over(world)) return 'enough was done'
    const one = await tried(test, order)
    if (typeof one === 'string') return one
    all.push(one)
    if (!apart && order !== orders.at(-1)) continue
    if (orders === orders_both && !apart && !worth_it(all, pair)) return refusals(all)
    const view = await rests(world, about)
    if (view === null) return 'no rest'
    const seen = seen_now(world, view)
    if (about === null) for (const each of all) each.at = addresses_of(view, each)
    for (const each of all) each.seen ??= seen
  }
  return all
}

const orders_both = ['A, then B', 'B, then A'] as const

function moments(prng: Prng, jobs: number, most: number): number[] {
  const last = Math.min(jobs + after_answer, jobs_max)
  const every = Array.from({ length: last }, (_, at) => at + 1)
  // The first are those at which most has been looked at and nothing done.
  return [...every.slice(0, 2), ...shuffled(prng, every.slice(2))].slice(0, most)
}

// Of one of its own, one of the two may be refused in either order: at once it must be as well.
const worth_it = (all: readonly Tried[], { thing }: Pair): boolean => {
  const taken = [0, 1].filter((which) => all.some(({ answers }) => granted(answers[which]!)))
  return taken.length > (thing === null ? 1 : 0)
}

// Why nothing can be learnt of two requests. Null where something can.
function not_worth(all: readonly Tried[] | string, pair: Pair): string | null {
  if (typeof all === 'string') return all
  return worth_it(all, pair) ? null
    : refusals(all)
}
const refusals = (all: readonly Tried[]): string =>
  all.map(({ answers }) => answers.map(plain_code).join(' and ')).join(', other way ')
const addresses_of = (view: View, { words }: Tried): string[] => [...view].filter(([, one]) => {
  const text = JSON.stringify(one)
  return [...words.keys()].some((word) => text.includes(word))
}).map(([address]) => address)

// Null when they were tried, or why they were not.
async function pair_tried(
  world: World, prng: Prng, name: string, pair: Pair,
): Promise<string | null> {
  let test: Test = { world, prng, pair, deep: 0, renamed: false, apart: pair.thing === null,
    gap_ms: pick(prng, [0, 1, 20]), made_from: made_count(world), about: null }
  let first = await all_tried(test, orders_both)
  let why = not_worth(first, pair)
  if (why !== null) {
    test = { ...test, deep: deep_max }
    first = await all_tried(test, orders_both)
    why = not_worth(first, pair)
  }
  if (why?.includes('409')) {
    test = { ...test, renamed: true }
    first = await all_tried(test, orders_both)
    why = not_worth(first, pair)
  }
  if (why !== null || typeof first === 'string') return why
  const about = [...new Set(first.flatMap(({ at }) => at))]
  if (await moments_tried({ ...test, about }, name, first) || test.apart) return null
  test = { ...test, apart: true }
  first = await all_tried(test, orders_both)
  if (typeof first !== 'string') await moments_tried({ ...test, about }, name, first)
  return null
}

// Told to come again, as another is looked after just then: whoever asked does.
const told_busy = ({ answers }: Tried): boolean =>
  answers.some((one) => plain_code(one).startsWith('429'))

// Whether something can be said of it: not when it ends otherwise each time.
async function moments_tried(
  test: Test, name: string, first: readonly Tried[],
): Promise<boolean> {
  const { world, prng, apart } = test
  const most = apart ? moments_apart_max : moments_max
  const all = await all_tried(test, moments(prng, first[0]!.jobs, most))
  if (typeof all === 'string') return true
  const right = first.map(ended)
  const ways = [...right, ...all.filter(({ after }) => after).map(ended)]
  const wrong = all.filter((one) => !told_busy(one) &&
    !ways.some((other) => alike(ended(one), other)))
  world.note(`in the middle: ${name}: ${all.length} moments of ${first[0]!.jobs}, ${
    wrong.length} otherwise`)
  if (wrong.length === 0) return true
  // Once more, in another order, as one try may leave something for the next: what is not the same
  // each time says nothing.
  const { order } = wrong[0]!
  const again = await all_tried(test, [order, 'B, then A', 'A, then B', order])
  if (typeof again === 'string') return true
  const was = ended(wrong[0]!)
  const expected = [was, right[1]!, right[0]!, was]
  if (!again.every((one, at) => alike(ended(one), expected[at]!))) {
    world.note(`in the middle: ${name}: not the same each time`)
    return false
  }
  told_wrong(world, name, wrong[0]!, right)
  return true
}

function told_wrong(world: World, name: string, one: Tried, right: readonly string[][]): void {
  const now = ended(one)
  const [ab, ba] = right.map((other) =>
    ({ more: differ(now, other), less: differ(other, now) }))
  const nearest = ab!.more.length + ab!.less.length <= ba!.more.length + ba!.less.length ? ab! : ba!
  const place = [...nearest.more, ...nearest.less][0]!.replace(/: .*| answered .*/s, '')
  world.finding(rule, `at once: ${name}: ${place}`,
    `Two things were asked at once, and it did not end as when one comes after the other: ${name}`,
    [`B came after ${one.order} jobs of A.`, `now: ${nearest.more.join('\n  ')}`,
      `and not: ${nearest.less.join('\n  ')}`, ...[one.a, one.b].map(({ path, body }) =>
        `${path} ${Buffer.from(body ?? '').toString('utf8', 0, 400)}`),
      `A, then B:\n  ${right[0]!.join('\n  ')}`, `B, then A:\n  ${right[1]!.join('\n  ')}`,
      `at once:\n  ${now.join('\n  ')}`].join('\n').slice(0, 9000))
}

// Which pairs a run has tried: the others come first.
const done_of = new WeakMap<World, Set<string>>()

const has_own = ([, [one]]: [string, Pair[]]): boolean => one!.thing !== null

const pair_step: Step = {
  name: 'another request comes in the middle of one', weight: 1, calm: 3, much: true,
  run: async (world, prng) => {
    if (!world.serving() || !world.calm) return
    const done = done_of.get(world) ?? new Set<string>()
    done_of.set(world, done)
    const own = prng.chance(own_chance)
    const some = shuffled(prng, [...pairs_of(world)].filter(([name]) => !done.has(name)))
    const pairs = own ? [...some.filter(has_own), ...some.filter((one) => !has_own(one))] : some
    work_begins(world)
    for (const [name, all] of pairs.slice(0, pairs_max)) {
      if (work_over(world)) return
      done.add(name)
      const from = made_count(world)
      const why = await pair_tried(world, prng, name, pick(prng, all))
      await put_away(world, prng, from)
      if (why !== null) world.note(`in the middle: ${name}: not taken: ${why}`)
    }
  },
}

export const between_steps: readonly Step[] = [pair_step]
