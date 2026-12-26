// Whoever hears no answer sends the same again: a page, a command, a device. It leaves what it
// leaves once, and is answered as the first was. The first may have been done, half done, or not.

import { pick, prng_fork } from '../../outside/chance'
import type { Program } from '../../outside/program'
import type { Prng } from '../../prng'
import { told } from '../../world/checks'
import { of_the_program, place_key } from '../../world/moves'
import { settled, waited } from '../../world/run'
import type { Step } from '../../world/step'
import { places_open } from '../../world/unfinished'
import { views_differ, type View } from '../../world/views'
import { json_of, type Recorded, type World } from '../../world/world'
import { anew, granted, repeatable } from './anew'
import { counts_differ, kept_counts, kept_places } from './kept_counts'
import { names_begin, names_in, names_itself, names_look, names_made } from './names'
import { address_of, asker, said, type Answered } from './other_ways'

const rest_ms = 2000
const rests_max = 40
const up_ms_max = 60_000
// After this the disk has all of what was written before.
export const on_disk_ms = 61_000

// Until all that was asked has come to its end. Null when it does not.
export async function at_rest(world: World): Promise<View | null> {
  for (let count = 0; count < rests_max; count += 1) {
    await settled(world, rest_ms * (1 + count / 4))
    if (!world.serving()) return null
    const view = await told(world)
    const at_work = world.work_goes_on.some((goes_on) => goes_on())
    if (!at_work && places_open(view).length === 0) return view
  }
  return null
}

// Everybody's answers are lost, one in some, for a while: what was asked is done all the same.
const answers_lost: Step = {
  name: 'answers are lost for a while', weight: 1,
  run: (world, prng) => {
    const { network } = world
    if (network.loses_answer !== null) return
    const one_in = pick(prng, [1, 2, 5])
    const for_ms = prng.between(10, 20_000)
    world.note(`one answer in ${one_in} is lost for ${for_ms} ms`)
    network.loses_answer = (_, { method }) =>
      !world.quiet && method !== 'GET' && prng.below(one_in) === 0
    world.clock.after(for_ms, null, () => network.loses_answer = null)
  },
}

// Whether anybody said something else of what a request names since it was sent first. That may
// have ended it: an agent that goes on, or is done, takes its question back.
type Between = { readonly body: string; readonly names: readonly string[]; others: boolean }
const between_of = new WeakMap<World, Set<Between>>()

function between_begins(world: World, bytes: Uint8Array | null): Between {
  const one: Between = { body: Buffer.from(bytes ?? '').toString(), others: false,
    names: names_in(json_of(bytes) ?? {}).map(({ holder, name }) => holder[name] as string) }
  between_of.set(world, (between_of.get(world) ?? new Set()).add(one))
  return one
}

function between_look(world: World, bytes: Uint8Array | null): void {
  const all = between_of.get(world)
  if (all === undefined || all.size === 0) return
  const body = Buffer.from(bytes ?? '').toString()
  for (const one of all) {
    if (body !== one.body && one.names.some((name) => body.includes(name))) one.others = true
  }
}

const between_ends = (world: World, one: Between): void =>
  void between_of.get(world)!.delete(one)

// Whether the thing was ended by somebody else before the second came.
const ended_between = ({ others }: Between, again: Answered): boolean =>
  again.status === 404 && others

type Sent = { readonly first: Answered; readonly again: Answered }
type Send = () => Promise<Answered>

// As whoever asked is there now: a program of theirs may have ended with the board.
const sender = (world: World, prng: Prng, bytes: Recorded): Send =>
  async () => {
    const one = asker(world, prng, bytes)
    if (one === null) return { status: 0, text: 'nobody is there to ask' }
    const answer = await one.asks(bytes)
    one.ends()
    return answer
  }

export async function started_again(
  world: World, how: 'SIGTERM' | 'SIGKILL' | 'power',
): Promise<void> {
  const { server } = world
  if (how === 'power') world.power_cut()
  else server?.signal(how)
  await waited(world, () => server === null || server.gone, 30_000)
  world.board_start_again()
  await waited(world, () => world.serving(), up_ms_max)
  await world.stage.open('/')
  await world.roads?.linked()
}

async function lost(world: World, send: Send): Promise<Answered> {
  world.network.loses_answer = (_, { method }) => method !== 'GET'
  const answer = await send()
  world.network.loses_answer = null
  return answer
}

// The disk fails at one of the changes made for it, and at all after that until it is put right.
async function half_done(world: World, prng: Prng, send: Send): Promise<Answered> {
  let left = prng.below(pick(prng, [2, 6, 20]))
  world.trouble.disk_full = true
  world.mac.trouble = { changing: () => left-- > 0 ? 'go on' : 'broken' }
  const answer = await send()
  await settled(world, prng.below(500))
  world.mac.trouble = null
  world.trouble.disk_full = false
  await settled(world, 1000)
  world.board_start_again()
  await waited(world, () => world.serving(), up_ms_max)
  return answer
}

const ways: Readonly<Record<string, (w: World, p: Prng, send: Send) => Promise<Sent>>> = {
  'at the same time': async (_, __, send) => {
    const [first, again] = await Promise.all([send(), send()])
    return { first: first!, again: again! }
  },
  'after its answer was lost': async (world, prng, send) => {
    const first = await lost(world, send)
    await settled(world, prng.below(3000))
    return { first, again: await send() }
  },
  'some seconds later': async (world, prng, send) => {
    const first = await send()
    await settled(world, prng.between(1, 20_000))
    return { first, again: await send() }
  },
  'after the board was started again': async (world, prng, send) => {
    const how = pick(prng, ['SIGTERM', 'SIGKILL', 'power'] as const)
    const first = await (prng.chance(0.5) ? lost(world, send) : send())
    await settled(world, prng.below(200))
    world.note(`the board is started again: ${how}`)
    await started_again(world, how)
    return { first, again: await send() }
  },
  'after the disk failed': async (world, prng, send) => {
    const first = await half_done(world, prng, send)
    return { first, again: await send() }
  },
}

function words_own(world: World, { body }: Recorded): string[] {
  const text = Buffer.from(body ?? '').toString('latin1')
  return [...world.marks.in(text).map(({ word }) => word), ...names_made(world, body)]
}

// In how many things of each list the marks of a request stand.
function marks_places(world: World, view: View, { path, body }: Recorded): Map<string, number> {
  const words = new Set(world.marks.in(`${path} ${Buffer.from(body ?? '').toString('latin1')}`)
    .map(({ word }) => word))
  const found = new Map<string, number>()
  const walk = (at: string, value: unknown): void => {
    if (typeof value === 'string') {
      if (!world.marks.in(value).some(({ word }) => words.has(word))) return
      const key = place_key(at)
      found.set(key, (found.get(key) ?? 0) + 1)
    } else if (typeof value === 'object' && value !== null) {
      for (const [name, one] of Object.entries(value)) walk(`${at} ${name}`, one)
    }
  }
  for (const [address, value] of view) walk(address, value)
  return found
}

// Where the second answer names another thing than the first. What was asked for may have got on
// since, and so may the lists it stands in.
function answers_differ(first: string, again: string): string[] {
  const [one, other] = [first, again].map((text) => json_of(Buffer.from(text)))
  if (one == null || other == null) return []
  return [...views_differ(new Map([['', one]]), new Map([['', other]]))]
    .filter(([at, both]) => !/ \d+( |$)/.test(at) && both.every(names_one))
    .map(([at, [was, is]]) => `${place_key(at)}: ${JSON.stringify(was)}, then ${
      JSON.stringify(is)}`)
}
const names_one = (value: unknown) =>
  typeof value === 'string' && /^[\w:-]{8,}$/.test(value) && /\d/.test(value)

// Sound sent as it is recorded, which nothing depends on: a page sends each piece once, and no more
// of them after one that failed (`voice_early` in src/client/voice_record.ts).
export const sent_once = /\/voice\/early\b/

const rule = 'what is sent again is done once'
type Judged = Sent & { readonly what: string; readonly how: string; readonly detail: string }
function answers_judged(world: World, { what, how, first, again, detail }: Judged): void {
  const both = `${first.text.slice(0, 600)}\n${again.text.slice(0, 600)}\n${detail}`
  if (!granted(again)) {
    world.finding(rule, `sent again, refused ${how}: ${what} ${said(again)}`,
      `${what} was done, sent again ${how}, and refused: ${said(again)}.`, both)
    return
  }
  for (const words of answers_differ(first.text, again.text)) {
    world.finding(rule, `sent again, another answer: ${what} ${words.replace(/: .*/, '')}`,
      `${what} was sent again ${how}, and answered otherwise.`, `${words}\n${both}`)
  }
}

const again_way: Step = {
  name: 'the same is sent again', weight: 1.5, calm: 3, much: true,
  run: async (world, prng) => {
    if (!world.serving()) return
    const one = await repeatable(world, prng, ({ body, path }) =>
      names_itself(world, body) && !sent_once.test(path))
    if (one === null) return world.note('nothing is taken again')
    one.ends()
    const what = address_of(one.asked)
    const how = pick(prng, Object.keys(ways))
    if (!world.calm && /started|disk/.test(how)) return
    const next = () => anew(world, prng, one.asked)
    // One that is sent once, to see what one leaves.
    const single = next()
    const well = granted(await sender(world, prng, single)())
    if (world.calm && !well) return world.note(`${what} is not taken again`)
    if (world.calm && how.includes('started')) await settled(world, on_disk_ms)
    if (world.calm && await at_rest(world) === null) return world.note(`${what}: no rest`)
    const bytes = next()
    const send = sender(world, prng, bytes)
    const between = between_begins(world, bytes.body)
    const { first, again } = await ways[how]!(world, prng, send)
    world.note(`${what} is sent again ${how}: ${said(first)}, then ${said(again)}`)
    between_ends(world, between)
    if (ended_between(between, again) || !world.calm) return
    // Another device may ask the second time: what the first could not ask is not sent again.
    if (first.status >= 400 && first.status < 500) return
    // Whoever may no longer ask, as a guest after the board has ended, is not one who asks again.
    if ([401, 403, 404, 0].includes(again.status) && how.includes('started')) return
    const detail = `${Buffer.from(bytes.body ?? '').toString('utf8', 0, 600)}\n${
      first.status} ${first.text.slice(0, 600)}\n${again.status} ${again.text.slice(0, 600)}`
    if (granted(first)) answers_judged(world, { what, how, first, again, detail })
    if (!granted(again)) return
    await left_once(world, { what, how, detail, single, bytes, send })
  },
}

type Test = {
  readonly what: string; readonly how: string; readonly detail: string
  readonly single: Recorded; readonly bytes: Recorded; readonly send: Send
}

async function left_once(world: World, test: Test): Promise<void> {
  const { what, how, detail, single, bytes, send } = test
  const view = await at_rest(world)
  if (view === null) return world.note(`${what}: no rest after it`)
  const [alone, both] = [marks_places(world, view, single), marks_places(world, view, bytes)]
  for (const [place, count] of alone) {
    const now = both.get(place) ?? 0
    if (now === count) continue
    world.finding(rule, `sent again, there ${now > count ? 'more than once' : 'less'}: ${place}`,
      `${what} was sent again ${how}. ${place} has it ${now} times, and one that was sent once ${
        count} times.`, detail)
  }
  const [one, two] = [single, bytes].map((asked) => kept_places(world, words_own(world, asked)))
  for (const place of new Set([...one!.keys(), ...two!.keys()])) {
    const [count, now] = [one!.get(place) ?? 0, two!.get(place) ?? 0]
    if (count === now) continue
    world.finding(rule, `sent again, kept ${now > count ? 'more often' : 'less'}: ${place}`,
      `${what} was sent again ${how}. ${place} has it ${now} times, and one that was sent once ${
        count} times.`, detail)
  }
  await changes_nothing(world, view, [{ what, detail, bytes, send }])
}

// What a request that comes once more adds, it adds each time it comes. What else goes on, as a
// phone that looks for the board by itself, adds to what is kept as well: at some other time, or
// also while nothing comes.
async function grows_by_it(world: World, all: readonly Again[]): Promise<ReadonlySet<string>> {
  const none = kept_counts(world)
  if (await at_rest(world) === null) return new Set()
  const before = kept_counts(world)
  const alone = new Set(counts_differ(none, before).map(({ key }) => key))
  for (const { send } of all) await send()
  if (await at_rest(world) === null) return new Set()
  return new Set(counts_differ(before, kept_counts(world)).map(({ key }) => key)
    .filter((key) => !alone.has(key)))
}

// How far the person has read is told by each page that is open, as it comes to show something.
const told_by_pages = /^\/api\/follow (version|reads)\b/
type Again = Pick<Test, 'what' | 'detail' | 'bytes' | 'send'>
async function changes_nothing(world: World, before: View, all: readonly Again[]): Promise<void> {
  const kept = kept_counts(world)
  for (const { what, send } of all) {
    const answer = await send()
    world.note(`${what} comes once more: ${said(answer)}`)
  }
  const after = await at_rest(world)
  if (after === null) return
  const what = all.map((one) => one.what).join(', ')
  const detail = all.map((one) => `${one.detail}\n${
    Buffer.from(one.bytes.body ?? '').toString('utf8', 0, 600)}`).join('\n')
  const seen = new Set<string>()
  for (const [at, [was, is]] of views_differ(before, after)) {
    const place = place_key(at)
    if ([...of_the_program, told_by_pages].some((pattern) => pattern.test(place))) continue
    // More in one list moves all that is in it: said once.
    const [part] = /^\S+( \S+)?/.exec(place)!
    if (seen.has(part)) continue
    seen.add(part)
    world.finding(rule, `sent again, changes: ${part}`,
      `${what} came once more, and ${place} is not as it was.`,
      `${at}\nwas ${JSON.stringify(was)?.slice(0, 400)}\nis ${
        JSON.stringify(is)?.slice(0, 400)}\n${detail}`)
  }
  const more = counts_differ(kept, kept_counts(world))
  const theirs = more.length > 0 ? await grows_by_it(world, all) : new Set<string>()
  for (const { key, words } of more) {
    if (!theirs.has(key)) continue
    world.finding(rule, `sent again, keeps more: ${key}`,
      `${what} came once more, and more is kept on the disk.`, `${words}\n${detail}`)
  }
}

// The names of its own: every request is looked at as it is asked. While somebody sends all they
// ask twice, each that bears one is.
type Twice = { readonly prng: Prng; readonly doubled: boolean; readonly sent: Recorded[] }
const twice_of = new WeakMap<World, Twice>()

export function again_setup(world: World): void {
  names_begin(world)
  world.network.asks_again = ({ from, request, body }, send) => {
    if (request.method === 'GET') return null
    names_look(world, body)
    between_look(world, body)
    const twice = twice_of.get(world)
    if (twice === undefined || from.owner === world.server) return null
    if (!names_itself(world, body) || sent_once.test(request.url)) return null
    const { pathname, search } = new URL(request.url)
    const asked = { by: world.person_of(from.owner as Program), method: request.method,
      path: pathname + search, headers: Object.fromEntries(request.headers), body }
    twice.sent.push(asked)
    return twice.doubled ? sent_twice(world, twice.prng, asked, send) : null
  }
}

// Whoever asks hears nothing of the first, and goes by the second.
async function sent_twice(
  world: World, prng: Prng, asked: Recorded, send: () => Promise<Response>,
): Promise<Response> {
  const what = address_of(asked)
  const at_once = prng.chance(0.4)
  const between = between_begins(world, asked.body)
  const one = send()
  if (!at_once) {
    await one.catch(() => null)
    await settled(world, prng.below(2000))
  }
  const other = send()
  const first = await one.then(async (answer) => ({ status: answer.status,
    text: await answer.clone().text() }), () => null)
  const again = await other.finally(() => between_ends(world, between))
  const now = { status: again.status, text: await again.clone().text() }
  // Whoever asks may have lost their right to it in between.
  const ended = ended_between(between, now) ||
    !world.calm && (again.status === 401 || again.status === 403)
  if (first !== null && granted(first) && !ended) {
    const how = at_once ? 'at the same time' : 'after its answer was lost'
    answers_judged(world, { what, how, first, again: now, detail: '' })
  }
  return again
}

const sent_max = 5
// Something is done, and each request it took is sent twice; later all of them come once more.
const step_again = (calm_steps: () => readonly Step[]): Step => ({
  name: 'all that somebody asks comes again', weight: 1.5, calm: 3, much: true,
  run: async (world, prng) => {
    const others = calm_steps().filter(({ name }) => !/again/.test(name))
    if (!world.serving() || others.length === 0) return
    const { name, run } = pick(prng, others)
    const twice: Twice = { prng, doubled: prng.chance(0.6), sent: [] }
    world.note(`comes again: ${name}`)
    twice_of.set(world, twice)
    await run(world, prng_fork(prng, name))
    twice_of.delete(world)
    const sent = twice.sent.slice(0, sent_max)
    if (!world.calm || sent.length === 0) return
    const how = pick(prng, [null, null, 'SIGTERM', 'SIGKILL'] as const)
    // What was still under way when the board ended may be made good by asking again.
    if (how !== null && await at_rest(world) === null) return
    if (how !== null) await started_again(world, how)
    const view = await at_rest(world)
    if (view === null) return
    await changes_nothing(world, view, sent.map((asked) => ({ what: address_of(asked),
      detail: `in “${name}”${how ?? ''}`, bytes: asked, send: sender(world, prng, asked) })))
  },
})

export const again_steps = (calm_steps: () => readonly Step[]): readonly Step[] =>
  [answers_lost, again_way, step_again(calm_steps)]
