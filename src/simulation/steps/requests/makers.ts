// Who made a thing is said rightly. The run knows who sent each word and each name of a thing: a
// thing in a list whose words came from agents alone, or from guests alone, is theirs. Where its
// place names such makers at all, it must not hold there what the person’s own things hold. Which
// field names the maker is learnt from what stands in it, in each kind of place on its own.

import { Program } from '../../outside/program'
import { place_key } from '../../world/moves'
import type { Person } from '../../world/person'
import type { World } from '../../world/world'
import { rows_kept } from './kept_counts'
import { is_told } from './names'

type Maker = 'you' | 'agent' | 'guest' | 'nobody known'
type Scalar = string | number | boolean | null
type Fields = ReadonlyMap<string, Scalar>
export type Thing = { readonly at: string; readonly fields: Fields }
// What the person’s own things hold in a field, and which others’ things it named the maker of.
type Field = { readonly own: Set<Scalar>; readonly names: Set<Maker> }
// Of one kind of place: how many things of the person’s own were seen, and what fields there are.
type Kind = { own: number; readonly fields: Map<string, Field> }

class Known {
  // Who sent each marked word, and each name of a thing.
  readonly senders = new Map<string, Set<Maker>>()
  // The members of boards that sent it, as whom agents work there.
  readonly members = new Map<string, Set<string>>()
  // What each member is called.
  readonly labels = new Map<string, string>()
  // Names that somebody gave to a thing. The board gives names as well, which others then repeat.
  readonly given = new Set<string>()
  // The names and ids of agents and guests.
  readonly others = new Map<string, Maker>()
  readonly places = new Map<string, Kind>()
  // The fields in which such makers were named, wherever that was: what is empty under the same
  // name in another place names nobody.
  readonly words = new Set<string>()
}
const known_of = new WeakMap<World, Known>()
const depth_max = 8
// These say by themselves that it is the person.
const the_person = new Set<Scalar>(['person', 'owner', 'you', 'user'])
const called = { you: 'the person', agent: 'an agent', guest: 'a guest', 'nobody known': '' }
const rule = 'who made a thing is said rightly'

// A board has such a name too. Everybody names it, so it says nothing of who made a thing there.
const is_board = /^[0-9a-f]{16}$/
const id_named = /(^|[ _])(id|key|take|event)$/
const quoted = /"([\w:-]{8,64})"/g

const known_get = (world: World): Known => {
  const known = known_of.get(world) ?? new Known()
  known_of.set(world, known)
  return known
}

function sent(known: Known, word: string, maker: Maker, member: string | null): void {
  known.senders.set(word, (known.senders.get(word) ?? new Set()).add(maker))
  if (member === null) return
  known.members.set(word, (known.members.get(word) ?? new Set()).add(member))
}

// An agent’s program that says no member may be the person’s: the board cannot know better.
function maker_of(by: Person, member: string | null): Maker {
  if (by.kind === 'you' || by.kind === 'guest') return by.kind
  return by.kind === 'agent' && member !== null ? 'agent' : 'nobody known'
}

export function makers_told(world: World, by: Person, member: string | null, text: string): void {
  const known = known_get(world)
  const maker = maker_of(by, member)
  for (const { word } of world.marks.in(text)) sent(known, word, maker, member)
  for (const [, name = ''] of text.matchAll(quoted)) {
    if (is_board.test(name)) continue
    if (!known.senders.has(name) && !is_told(world, name)) known.given.add(name)
    sent(known, name, maker, member)
  }
}

const inner = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null
// A list by the names of what is in it.
const is_map = (value: Record<string, unknown>) => {
  const names = Object.keys(value)
  return names.length > 0 && names.every((name) => /\d|:/.test(name))
}

function opened(value: unknown): unknown {
  if (typeof value !== 'string' || !/^\s*[[{]/.test(value)) return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

// Every thing that stands in a list, with all that is said of it, but not of what it holds in lists
// of its own: these are things as well.
export function things_in(at: string, value: unknown): Thing[] {
  const found: Thing[] = []
  const list = (place: string, all: readonly unknown[], depth: number) => {
    for (const one of all) {
      const whole = opened(one)
      if (!inner(whole)) continue
      const fields = new Map<string, Scalar>()
      if (Array.isArray(whole)) list(place, whole, depth + 1)
      else walk(place, whole, '', fields, depth + 1)
      if (fields.size > 0) found.push({ at: place, fields })
    }
  }
  const walk = (
    place: string, holder: Record<string, unknown>, under: string,
    fields: Map<string, Scalar>, depth: number,
  ) => {
    if (depth > depth_max) return
    for (const [name, given] of Object.entries(holder)) {
      const one = opened(given)
      const path = under + name
      if (!inner(one)) fields.set(path, one as Scalar)
      else if (Array.isArray(one)) list(`${place} ${path}`, one, depth + 1)
      else if (is_map(one)) list(`${place} ${path}`, Object.values(one), depth + 1)
      else walk(place, one, `${path} `, fields, depth + 1)
    }
  }
  if (Array.isArray(value)) list(at, value, 0)
  else if (inner(value)) walk(at, value, '', new Map(), 0)
  return found
}

// Whoever alone sent its words and its own names. Null when that is nobody, or more than one.
function made_by(world: World, known: Known, { fields }: Thing): Maker | null {
  const makers = new Set<Maker>()
  let theirs = false
  for (const [name, value] of fields) {
    if (typeof value !== 'string') continue
    theirs ||= id_named.test(name) && known.given.has(value)
    for (const { word } of world.marks.in(value)) {
      theirs = true
      for (const one of known.senders.get(word) ?? ['nobody known' as const]) makers.add(one)
    }
    if (id_named.test(name)) for (const one of known.senders.get(value) ?? []) makers.add(one)
    // A name somebody gave may stand behind a word of Yink's, such as in `play:<name>`.
    const [, behind] = /^[a-z_]+:(.+)$/.exec(value) ?? []
    for (const one of known.senders.get(behind ?? '') ?? []) makers.add(one)
  }
  const [only] = makers
  return theirs && makers.size === 1 && only !== 'nobody known' ? only! : null
}

const here = (value: Scalar | undefined): Scalar =>
  value === undefined || value === '' ? null : value

// Those who are there besides the person, as Yink itself lists them.
function others_learn(known: Known, { at, fields }: Thing): void {
  const [, list] = / (members|guests)$/.exec(at) ?? []
  if (list === undefined) return
  for (const name of ['id', 'label', 'name']) {
    const value = fields.get(name)
    if (typeof value !== 'string' || value === '') continue
    known.others.set(value, list === 'guests' ? 'guest' : 'agent')
    if (name === 'label') known.labels.set(String(fields.get('id')), value)
  }
}

function learn(known: Known, { at, fields }: Thing, maker: Maker): void {
  const kind = known.places.get(at) ?? { own: 0, fields: new Map<string, Field>() }
  known.places.set(at, kind)
  for (const name of fields.keys()) {
    if (kind.fields.has(name)) continue
    // None of those before had it.
    kind.fields.set(name, { own: new Set(kind.own > 0 ? [null] : []), names: new Set() })
  }
  if (maker === 'you') kind.own += 1
  const called_so = maker === 'agent' ? names_of(known, fields) : null
  for (const [name, { own, names }] of kind.fields) {
    const value = here(fields.get(name))
    if (maker === 'you') own.add(value)
    else if (value === maker ||
      (called_so?.has(value) ?? known.others.get(value as string) === maker)) {
      names.add(maker)
      known.words.add(`${maker} ${name}`)
    }
  }
}

// As whom the agents that sent a thing work: the names of these very members.
function names_of(known: Known, fields: Fields): Set<Scalar> {
  const members = [...fields.values()].flatMap((value) => typeof value !== 'string' ? []
    : [value, ...value.match(/zq[0-9a-z]{8}/g) ?? []]
      .flatMap((word) => [...known.members.get(word) ?? []]))
  return new Set(members.flatMap((id) => [id, known.labels.get(id) ?? id]))
}

// Whether a value says that it is the person: nobody else is named, or they are.
const is_person = (value: Scalar): boolean => value === null || the_person.has(value) ||
  (typeof value === 'string' && /\bada\b/i.test(value))

// Names who is to answer, and nobody until one takes it.
const names_answerer = /^\/api\/latest\S* asks\b/

// What the person’s things hold in each field is learnt first, then all others’ are held to it.
export function makers_look(world: World, at: string, value: unknown): void {
  const known = known_get(world)
  const all = things_in(at, value)
  for (const thing of all) others_learn(known, thing)
  const made = all.map((thing) => ({ ...thing, maker: made_by(world, known, thing) }))
    .filter(({ maker }) => maker !== null)
  for (const thing of made) learn(known, thing, thing.maker!)
  for (const thing of made) if (thing.maker !== 'you') held_to(world, known, thing, thing.maker!)
}

function held_to(world: World, known: Known, { at, fields }: Thing, maker: Maker): void {
  const place = known.places.get(at)!
  if (place.own === 0 || names_answerer.test(at)) return
  // Its maker is named in another field.
  const called_so = maker === 'agent' ? names_of(known, fields) : new Set<Scalar>([maker])
  if ([...fields.values()].some((value) => called_so.has(value))) return
  // Or it is marked as an agent’s or a guest’s, without saying whose.
  if ([...fields].some(([name, value]) => value === true && name.includes(maker))) return
  for (const [name, { own, names }] of place.fields) {
    const value = here(fields.get(name))
    const nobody = value === null && known.words.has(`${maker} ${name}`)
    if (!names.has(maker) && !the_person.has(value) && !nobody) continue
    if (!is_person(value) || !own.has(value) || known.others.has(value as string)) continue
    // The person is always called the same, or not named at all.
    if ([...own].some((one) => one !== value && !known.others.has(one as string))) continue
    if (value === null && own.size > 1) continue
    world.finding(rule, `made by ${called[maker]}, and said to be the person’s: ${at} ${name}`,
      `What ${called[maker]} made is said to be by ${value} in ${at}, as the person’s own are.`,
      JSON.stringify([...fields]))
  }
}

// Under which names a maker is said anywhere, and what stands there for the person or for others.
export function maker_fields(world: World): { name: string; values: Scalar[] }[] {
  const { places, others } = known_get(world)
  const found = new Map<string, Set<Scalar>>()
  for (const { fields } of places.values()) for (const [path, { own, names }] of fields) {
    if (names.size === 0) continue
    // A maker may be said by one word or by a few that stand together.
    for (const name of path.split(' ')) {
      found.set(name, new Set([...found.get(name) ?? [], ...own, ...others.keys()]))
    }
  }
  return [...found].map(([name, values]) => ({ name, values: [...values] }))
}

export function makers_check(world: World): void {
  const { mac: { files }, place } = world
  for (const { file, node } of files.all()) {
    if (node.kind !== 'file' || !file.startsWith(`${place.data}/`)) continue
    const name = place_key(file.slice(place.data.length + 1))
    if (node.database === null && !name.endsWith('.sqlite')) continue
    for (const [table, rows] of Object.entries(rows_kept(node, file))) {
      makers_look(world, `${name} ${table}`, rows)
    }
  }
}

export function makers_begin(world: World): void {
  const { on_view, network } = world
  const { on_told } = network
  world.on_view = (address, json) => {
    on_view?.(address, json)
    makers_look(world, address, json)
  }
  network.on_told = (from, to, bytes, url) => {
    on_told?.(from, to, bytes, url)
    if (!(from.owner instanceof Program) || typeof bytes !== 'string' || bytes.length < 9) return
    makers_told(world, world.person_of(from.owner), null, bytes)
  }
}
