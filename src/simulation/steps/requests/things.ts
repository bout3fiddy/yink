// Which request made each thing that has a name, so that another of the same kind can be made and
// asked about: what can be done once with a thing needs a new one each time it is tried.

import { Program } from '../../outside/program'
import type { Sent } from '../../outside/network'
import type { Prng } from '../../prng'
import { json_of, type Recorded, type World } from '../../world/world'
import { places } from './altered'
import { anew, granted } from './anew'
import { is_told, names_in } from './names'
import { address_of, asker, clears, page_asks, said, type Asker } from './other_ways'

// Under which name in the answer the thing stood, null when whoever asked had named it.
type Made = { readonly asked: Recorded; readonly name: string | null }
type Known = { readonly made: Map<string, Made>
  readonly asked: WeakMap<Sent, { readonly whole: Recorded; readonly at_ms: number }>
  readonly answers: WeakMap<Recorded, string>
  // All that was granted about each thing, in this order, and what is a board.
  readonly about: Map<string, Recorded[]>; readonly boards: Set<string>
  // The latest requests of each kind that were granted.
  readonly latest: Map<string, Recorded[]> }
const known_of = new WeakMap<World, Known>()

const answered_max = 200_000
const latest_max = 8
// So many requests about a thing are made anew, to bring it to where it was.
const about_max = 12
const told_as = /"(\w+)":\s*"([\w:-]{8,64})"/g
const named = /[\w:-]{8,64}/g
// Whatever ends the program itself.
const ends_all = /\/api\/(quit|stop|update|restart|uninstall)\b/

export function things_begin(world: World): void {
  const known: Known = { made: new Map(), asked: new WeakMap(), answers: new WeakMap(),
    about: new Map(), boards: new Set(), latest: new Map() }
  known_of.set(world, known)
  const { network } = world
  const { on_request, on_sent } = network
  network.on_request = (from, request, about) => {
    on_request?.(from, request, about)
    if (request.method === 'GET' || !(from.owner instanceof Program)) return
    const { pathname, search } = new URL(request.url)
    const at_ms = world.clock.elapsed_ms()
    const asked = { by: world.person_of(from.owner), method: request.method,
      path: pathname + search, headers: Object.fromEntries(request.headers), body: null,
      pid: from.owner.pid }
    void request.clone().arrayBuffer().then((bytes) => {
      const whole = { ...asked, body: bytes.byteLength === 0 ? null : new Uint8Array(bytes) }
      known.asked.set(about, { whole, at_ms })
      for (const { holder, name } of names_in(json_of(whole.body) ?? {})) {
        const value = holder[name] as string
        if (known.made.has(value) || is_told(world, value)) continue
        known.made.set(value, { asked: whole, name: null })
      }
    }, () => {})
  }
  // A name that nobody had said when it was asked is that of what was made by it.
  network.on_sent = (to, about, bytes) => {
    const { whole: asked, at_ms } = known.asked.get(about) ?? { whole: undefined, at_ms: 0 }
    if (asked !== undefined && about.status! < 300 && bytes.length < answered_max) {
      if (bytes.length === 0) keep(known, asked)
      const answer = Buffer.from(bytes).toString()
      if (bytes.length > 0 && !known.answers.has(asked)) known.answers.set(asked, answer)
      for (const [, name, value] of answer.matchAll(told_as)) {
        if (known.made.has(value!) || is_told(world, value!, at_ms) || !/\d/.test(value!)) continue
        known.made.set(value!, { asked, name: name! })
      }
    }
    on_sent?.(to, about, bytes)
  }
}

// The very page that asked, while it is there: another device of theirs may have no right.
export function who_asked(world: World, prng: Prng, one: Recorded): Asker | null {
  const same_one = world.browsers.find(({ program }) => program.pid === one.pid && !program.gone)
  return one.headers.authorization === undefined && same_one !== undefined
    ? page_asks(same_one) : asker(world, prng, one)
}

// Those that were granted: what is refused by itself says nothing of two.
function keep({ latest, about, boards, made }: Known, asked: Recorded): void {
  if (ends_all.test(asked.path)) return
  const board = /[?&]session=([\w-]+)/.exec(asked.path)?.[1]
  if (board !== undefined) boards.add(board)
  for (const name of new Set([...text_of(asked).matchAll(named)].map(([one]) => one))) {
    if (!made.has(name) || boards.has(name)) continue
    const all = about.get(name) ?? []
    about.set(name, all)
    if (all.length < about_max) all.push(asked)
  }
  const kind = `${kind_of(asked)} by ${asked.by.kind} ${form_of(asked)}`
  const all = latest.get(kind) ?? []
  latest.set(kind, all)
  // The first of them are as people and agents ask. Later ones were tried with odd things in them.
  if (all.length >= latest_max) all.splice(latest_max >> 1, 1)
  all.push(asked)
}

const is_id = /[0-9a-f-]{12,}|^\w+:.*/g
// One address takes requests of many forms: each has other names in it, or things of another type.
function form_of({ body }: Recorded): string {
  const names = places(json_of(body) ?? {}).map(({ holder, name }) => {
    const value = holder[name]
    if (Array.isArray(holder)) return ''
    return /^type/.test(name) && typeof value === 'string' ? `${name} ${value}`
      : name.replace(is_id, '…')
  })
  return [...new Set(names)].sort().join()
}

// Those that were granted, by address, by the sort of asker and by form.
export const granted_lately = (world: World): readonly (readonly Recorded[])[] =>
  [...known_of.get(world)!.latest.values()]

const same = (one: Recorded, other: Recorded): boolean => one.path === other.path &&
  Buffer.from(one.body ?? '').equals(Buffer.from(other.body ?? ''))
const text_of = ({ path, body }: Recorded): string =>
  `${path} ${Buffer.from(body ?? '').toString('latin1')}`

// What a request does: one address may do several things.
export function kind_of(one: Recorded): string {
  const { action, kind } = json_of(one.body) ?? {}
  const word = [action, kind].find((value) => typeof value === 'string')
  return `${address_of(one)}${word === undefined ? '' : ` ${word}`}`
}

export type Pair = {
  readonly a: Recorded; readonly b: Recorded
  // What both are about, and what made it. Null when that is only the board, or nothing.
  readonly thing: string | null; readonly maker: Made | null
}

// Two kinds of request about one thing, one pair for each two kinds there are.
export function pairs_of(world: World): Map<string, Pair[]> {
  const { made, latest, boards } = known_of.get(world)!
  const about = new Map<string, Map<string, Recorded>>()
  for (const one of [...latest.values()].flat()) {
    if (one.by.kind === 'agent' && one.headers.authorization === undefined) continue
    for (const [name] of text_of(one).matchAll(named)) {
      if (!made.has(name) && !boards.has(name)) continue
      const kinds = about.get(name) ?? new Map<string, Recorded>()
      about.set(name, kinds.set(kind_of(one), one))
    }
  }
  const found = new Map<string, Pair[]>()
  for (const [thing, kinds] of about) {
    const maker = made.get(thing) ?? null
    for (const [kind, a] of kinds) for (const [other, b] of kinds) {
      const last = clears.test(kind) || clears.test(other)
      const own = maker !== null && (!boards.has(thing) || last)
      // Nothing that others still need is taken away.
      if (!own && (last || kind === other)) continue
      if (kind === other && same(a, maker!.asked)) continue
      // Whoever does not know its name yet cannot ask about it.
      if (own && maker.name !== null && (same(a, maker.asked) || same(b, maker.asked))) continue
      const add = (name: string, one: Pair) => {
        const all = found.get(name) ?? []
        found.set(name, all)
        if (all.length < latest_max) all.push(one)
      }
      add(`${kind} | ${other}${own ? '' : ' of a board'}`,
        own ? { a, b, thing, maker } : { a, b, thing: null, maker: null })
      if (!own || kind !== other) continue
      for (const said_of_it of others_say(known_of.get(world)!, a, thing)) {
        add(`${kind} | the same, another change`, { a, b: said_of_it, thing, maker })
      }
    }
  }
  return found
}

// The same kind of request about a thing, saying what others of the kind said of theirs.
function others_say({ latest, made }: Known, a: Recorded, thing: string): Recorded[] {
  const [kind, form, maker] = [kind_of(a), form_of(a), made.get(thing)!]
  return [...latest.values()].flat().flatMap((one) => {
    if (kind_of(one) !== kind || (form_of(one) === form && one.path !== a.path)) return []
    const theirs = [...text_of(one).matchAll(named)].map(([name]) => name).find((name) => {
      const other = made.get(name)
      return other !== undefined && other.name === maker.name && !same(other.asked, one) &&
        kind_of(other.asked) === kind_of(maker.asked)
    })
    if (theirs === undefined || theirs === thing) return []
    const text = Buffer.from(one.body ?? '').toString('latin1').replaceAll(theirs, thing)
    return [{ ...one, path: one.path.replaceAll(theirs, thing), by: a.by, headers: a.headers,
      pid: a.pid!, body: Buffer.from(text, 'latin1') }]
  })
}

// What takes one thing away and leaves the rest, in Yink's words for it.
const takes_away = /delete|forget|remove|kick|deny|revoke|cancel/
const put_away_max = 40

export const made_count = (world: World): number => known_of.get(world)!.made.size

// What was made since a moment is taken away, as somebody took away another of its kind before.
export async function put_away(world: World, prng: Prng, from: number): Promise<number> {
  const { made, latest } = known_of.get(world)!
  const ways = [...latest.values()].flat().filter((one) => takes_away.test(kind_of(one)))
    .flatMap((one) => [...text_of(one).matchAll(named)].flatMap(([name]) => {
      const maker = made.get(name)
      return maker === undefined || same(maker.asked, one) ? []
        : [{ one, name, sort: `${kind_of(maker.asked)} ${maker.name}` }]
    }))
  let count = 0
  for (const [name, { asked, name: called }] of [...made].slice(from).reverse()) {
    const way = ways.find(({ sort }) => sort === `${kind_of(asked)} ${called}`)
    if (way === undefined || count >= put_away_max) continue
    const making = new Making(world, prng)
    making.learn_of(made.get(way.name)!.asked, asked)
    making.call(way.name, name)
    const now = making.next(way.one, 'P')
    const by = who_asked(world, prng, now)
    if (by !== null && granted(await by.asks(now))) count += 1
    by?.ends()
  }
  return count
}

export type Ready = { readonly a: Recorded; readonly b: Recorded
  // Each word and name of its own, and what it is called in every try.
  readonly words: ReadonlyMap<string, string> }

// Every text in what was sent or answered, by where it stands.
function texts_in(value: unknown, at = '', found = new Map<string, string>()): Map<string, string> {
  if (typeof value === 'string') found.set(at, value)
  else if (typeof value === 'object' && value !== null) {
    for (const [name, one] of Object.entries(value)) texts_in(one, `${at} ${name}`, found)
  }
  return found
}

// Making things anew for one try: what each is called now that was called otherwise before.
class Making {
  readonly words = new Map<string, string>()
  // How what makes a thing was refused, in a few words.
  refused = ''
  private readonly now = new Map<string, string>()
  private readonly known: Known

  constructor(private readonly world: World, private readonly prng: Prng) {
    this.known = known_of.get(world)!
  }

  // The same request about the new things, with new words and a name of its own.
  next(one: Recorded, called: string): Recorded {
    const { world, prng, known: { made }, words } = this
    const fresh = anew(world, prng, one, (name) => {
      const maker = made.get(name)
      return maker !== undefined && !same(maker.asked, one)
    })
    const was = names_in(json_of(one.body) ?? {})
    names_in(json_of(fresh.body) ?? {}).forEach(({ holder, name }, at) => {
      const value = holder[name] as string
      if (value !== was[at]?.holder[was[at]!.name]) words.set(value, `${called} ${name}`)
    })
    world.marks.in(text_of(fresh)).forEach(({ word }, at) => words.set(word, `${called}${at}`))
    return this.swapped(fresh)
  }

  private swapped(one: Recorded): Recorded {
    let { path } = one
    let body = one.body === null ? null : Buffer.from(one.body).toString('latin1')
    let headers = JSON.stringify(one.headers)
    for (const [was, is] of this.now) {
      const [old, text] = [was, is].map((each) =>
        Buffer.from(JSON.stringify(each)).toString('latin1'))
      body = body?.replaceAll(old!, text!) ?? null
      if (was.length < 8) continue
      path = path.replaceAll(was, is)
      headers = headers.replaceAll(was, is)
    }
    return { ...one, path, headers: JSON.parse(headers) as Record<string, string>,
      body: body === null ? null : Buffer.from(body, 'latin1') }
  }

  // The same of all that was said as one thing was made, and another of its kind.
  learn_of(first: Recorded, second: Recorded): void {
    const { answers } = this.known
    this.learn(...[first, second].map(({ body }) =>
      Buffer.from(body ?? '').toString()) as [string, string])
    this.learn(answers.get(first) ?? '', answers.get(second) ?? '')
  }

  call(was: string, is: string): void {
    this.now.set(was, is)
  }

  // What was called one way in the first of two is called another way in the second.
  learn(first: string, second: string): void {
    const [was, is] = [first, second].map((text) => texts_in(json_of(Buffer.from(text))))
    for (const [at, value] of was!) {
      const now = is!.get(at)
      if (now !== undefined && now !== value && value.length > 2) this.now.set(value, now)
    }
  }

  // Asks the same about the new things, and learns from the answer what these are called.
  private async again(one: Recorded): Promise<boolean> {
    const { world, prng, known } = this
    let making = this.next(one, 'M')
    const by = who_asked(world, prng, making)
    if (by === null) {
      this.refused = `nobody is there for ${kind_of(one)}`
      return false
    }
    let answer = await by.asks(making)
    // There may be one thing only of each name.
    if (answer.status === 409) {
      making = named_otherwise(prng, making)
      answer = await by.asks(making)
    }
    by.ends()
    if (!granted(answer)) {
      this.refused = `${kind_of(one)} ${said(answer)}`
      return false
    }
    this.learn(Buffer.from(one.body ?? '').toString(), Buffer.from(making.body ?? '').toString())
    this.learn(known.answers.get(one) ?? '', answer.text)
    return true
  }

  // Another thing of the same kind, by what made this one, brought to where it was before the two
  // came. Where what made it was itself about something that can be used once, `deep` says how far
  // back all of it is made anew.
  async thing(name: string, deep: number, before: readonly Recorded[]): Promise<string | null> {
    const { known: { made, about }, now } = this
    const maker = made.get(name)
    if (maker === undefined || now.has(name)) return now.get(name) ?? null
    if (deep > 0) await this.all_in(maker.asked, deep - 1, before)
    if (!(await this.again(maker.asked)) || !now.has(name)) return null
    if (deep > 0) for (const one of about.get(name) ?? []) {
      if (before.some((other) => same(one, other))) break
      if (!same(one, maker.asked)) await this.again(one)
    }
    return now.get(name)!
  }

  // All that a request is about, and the right it is asked with, unless that stays as it is.
  async all_in(
    one: Recorded, deep: number, before: readonly Recorded[], right_stays = false,
  ): Promise<void> {
    const { made, boards } = this.known
    const text = `${text_of(one)} ${right_stays ? '' : Object.values(one.headers).join(' ')}`
    for (const [name] of text.matchAll(named)) {
      const maker = made.get(name)
      if (maker !== undefined && !boards.has(name) && !same(maker.asked, one)) {
        await this.thing(name, deep, before)
      }
    }
  }
}

const plain_word = /^[A-Z][\w ]{0,30}$/
const is_name = /(^|_)(name|label)$/
function named_otherwise(prng: Prng, one: Recorded): Recorded {
  const json = json_of(one.body)
  if (json === null) return one
  const body = JSON.stringify(json, (key, value: unknown) => typeof value === 'string' &&
    (plain_word.test(value) || is_name.test(key)) ? `${value.slice(0, 30)}${prng.below(1000)}`
    : value)
  return { ...one, body: Buffer.from(body) }
}

// The two requests, made anew about a thing that nobody else asks about.
export async function ready(
  world: World, prng: Prng, { a, b, thing, maker }: Pair, deep: number, renamed = false,
): Promise<Ready | string> {
  const making = new Making(world, prng)
  const { words } = making
  const next = (one: Recorded, called: string) => renamed
    ? named_otherwise(prng, making.next(one, called)) : making.next(one, called)
  const both = (): Ready => ({ a: next(a, 'A'), b: next(b, 'B'), words })
  if (thing === null || maker === null) {
    // The right of somebody who is gone, and what they had in hand.
    if (deep > 0) for (const one of [a, b]) await making.all_in(one, deep - 1, [a, b])
    return both()
  }
  // One of the two may make it.
  for (const [one, other, called] of [[a, b, 'AB'], [b, a, 'BA']] as const) {
    if (!same(one, maker.asked)) continue
    if (deep > 0) await making.all_in(one, deep - 1, [a, b])
    const first = next(one, called[0]!)
    making.learn(...[one, first].map(({ body }) =>
      Buffer.from(body ?? '').toString()) as [string, string])
    const second = next(other, called[1]!)
    return { words, ...(called === 'AB' ? { a: first, b: second } : { a: second, b: first }) }
  }
  if (deep > 0) for (const one of [a, b]) await making.all_in(one, deep - 1, [a, b])
  const name = await making.thing(thing, deep, [a, b])
  if (name === null) return `not made: ${making.refused}`
  words.set(name, 'THING')
  return both()
}

// One request made anew about things that nobody else asks about: some can be granted once only
// for each thing. `deep` says how far back all of it is made anew.
export async function about_new(
  world: World, prng: Prng, asked: Recorded, deep: number,
): Promise<Recorded> {
  const making = new Making(world, prng)
  await making.all_in(asked, deep, [asked], true)
  return making.next(asked, 'A')
}
