// What each request to change something leaves behind, said once for each address. Every request
// that comes by is judged, whoever sent it: a page, a command, or one sent again in another way.
// Where `world/effects.ts` knows a place from the request alone, this also reads the answer, which
// gives a new thing its id, and may name several places at once.

import type { Place, Sent } from '../../outside/network'
import { Program } from '../../outside/program'
import type { Json } from '../../world/effects'
import type { Mark } from '../../world/marks'
import type { Person, PersonKind } from '../../world/person'
import { unsure, type SlotRead } from '../../world/slots'
import { json_of, type World } from '../../world/world'
import { makers_told } from './makers'
import { ReceiptBody, receipt_bytes_max } from './receipts'

// A place, and what it is to hold. It goes with its board when it names one.
export type Left = {
  readonly name: string
  readonly value: unknown
  readonly read: SlotRead
  readonly board?: string
}

export type Asked = {
  readonly by: Person
  // Even the person's program can issue a command bound to an agent's board.
  readonly bound: boolean
  readonly server: Program
  readonly program: Program
  readonly json: Json
  readonly url: URL
  readonly asked_ms: number
}

export type Rule = {
  readonly path: string
  // Known as it is asked.
  readonly sets?: (world: World, asked: Asked) => readonly Left[]
  // Known once it is granted.
  readonly makes?: (world: World, asked: Asked, answer: Json) => readonly Left[]
  // The actual reply, while there are still two sides to compare.
  readonly receipt?: (world: World, asked: Asked, answer: Json) => void
}

// Things in a row, each of which is there once, in the order they were accepted in.
export type Row = {
  readonly kind: string
  readonly order: 'newest first' | 'oldest first'
  // All there are now. Those of one `place`, such as a board, stand in one row.
  readonly read: (world: World) => Promise<readonly Standing[]>
}
type Standing = { readonly id: string; readonly place: string; readonly text: string }
type Made = { readonly id: string; readonly from_ms: number; readonly until_ms: number }

// A request under way. Its body and its answer are read here in any order.
type Pending = {
  readonly path: string
  readonly ended: ((answer: { status: number }) => void)[]
  asked: (Asked & { readonly marks: readonly Mark[] }) | null
  status: number | null
  // Undefined while waiting, null when the response could not be read.
  answer?: Json | null
  readonly body?: ReceiptBody
}

// These come by more ways than requests that are words: over a page's live connection, as sound.
const by_other_ways = new Set(['shape', 'spoken'])
// A device that may have been removed may still be let in: what it changed is then not known.
const by_kinds: readonly PersonKind[] = ['you', 'guest', 'agent', 'removed']
const path_board_delete = '/api/sessions/delete'

class Watch {
  readonly pending = new Map<Sent, Pending>()
  // The board each place goes with. Undefined when it goes with one that is not known.
  readonly places = new Map<string, string | null>()
  readonly made = new Map<Row, Made[]>()
  // How often each mark was sent, and how often that was refused.
  readonly sent = new Map<Mark, { asked: number; refused: number }>()
}

const watches = new WeakMap<World, Watch>()
const watch_of = (world: World): Watch => {
  let watch = watches.get(world)
  if (watch === undefined) watches.set(world, watch = new Watch())
  return watch
}

export function row_made(world: World, row: Row, id: unknown, { asked_ms }: Asked): void {
  if (typeof id !== 'string') return
  const { made } = watch_of(world)
  const all = made.get(row) ?? []
  made.set(row, all)
  if (all.some((one) => one.id === id)) return
  all.push({ id, from_ms: asked_ms, until_ms: world.clock.elapsed_ms() })
}

export function watch_begin(world: World, all: readonly Rule[]): void {
  const watch = watch_of(world)
  const rules = new Map<string, Rule[]>()
  for (const rule of all) rules.set(rule.path, [...rules.get(rule.path) ?? [], rule])
  const { network, mac } = world
  const { on_request, on_sent, on_sent_end } = network
  const { on_program_end } = mac
  network.on_request = (from, request, about) => {
    noted(world, watch, rules, from, request, about)
    on_request?.(from, request, about)
  }
  network.on_sent = (to, about, bytes) => {
    on_sent?.(to, about, bytes)
    const one = watch.pending.get(about)
    if (one === undefined) return
    one.status ??= about.status
    if (bytes.length > 0 && typeof bytes !== 'string' && one.body) one.body.add(bytes)
    else if (bytes.length > 0) one.answer ??= typeof bytes === 'string' ? null : json_of(bytes)
    judged(world, watch, rules, about, one)
  }
  network.on_sent_end = (about) => {
    on_sent_end?.(about)
    const one = watch.pending.get(about)
    if (!one?.body || one.status === null) return
    one.answer = one.status >= 200 && one.status < 300 ? one.body.read(world, one.path) : null
    judged(world, watch, rules, about, one)
  }
  mac.on_program_end = (program, ending) => {
    on_program_end?.(program, ending)
    // What it was asked and did not answer may be done or not.
    for (const [about, one] of watch.pending) if (about.to === program) {
      for (const end of one.ended) end({ status: 0 })
      if (one.path === path_board_delete) board_gone(world, watch, one.asked?.json.session)
      watch.pending.delete(about)
    }
  }
}

type Rules = ReadonlyMap<string, readonly Rule[]>

function noted(
  world: World, watch: Watch, rules: Rules, from: Place, request: Request, about: Sent,
): void {
  if (request.method === 'GET' || !(about.to instanceof Program)) return
  const server = about.to
  const program = from.owner as Program
  const by = world.person_of(program)
  if (!by_kinds.includes(by.kind)) return
  const url = new URL(request.url)
  const asked_ms = world.clock.elapsed_ms()
  const observe = request.method === 'POST' && rules.get(url.pathname)?.some((rule) => rule.receipt)
  const one: Pending = { path: url.pathname, ended: [], asked: null, status: null,
    ...(observe && { body: new ReceiptBody() }) }
  watch.pending.set(about, one)
  void request.clone().arrayBuffer().then((buffer) => {
    const body = new Uint8Array(buffer)
    const text = `${url} ${Buffer.from(body).toString('latin1')}`
    const marks = world.marks.in(text)
    makers_told(world, by, request.headers.get('x-board-owner'), text)
    const bound = request.headers.has('x-board-owner')
    const asked = one.asked = {
      by, bound, server, program, url, asked_ms, marks,
      json: json_of(body, observe ? receipt_bytes_max : undefined) ?? {},
    }
    for (const mark of marks) {
      const times = watch.sent.get(mark) ?? { asked: 0, refused: 0 }
      watch.sent.set(mark, { ...times, asked: times.asked + 1 })
      delete mark.refused
    }
    if (by.kind === 'you') names_told(world, asked)
    for (const { sets } of rules.get(one.path) ?? []) {
      for (const left of sets?.(world, asked) ?? []) {
        const told = by.kind === 'removed' ? { ...left, value: unsure } : left
        one.ended.push(write(world, watch, told, asked_ms))
      }
    }
    judged(world, watch, rules, about, one)
  }, () => {})
}

// Whoever writes to the agents of one board while they look at another tells them its name, and
// that of the page.
function names_told(world: World, { json: { viewing_board }, url }: Asked): void {
  const board = url.searchParams.get('session')
  if (typeof viewing_board !== 'string' || board === null) return
  for (const mark of world.marks.of(viewing_board)) {
    if (/^(board|page) name$/.test(mark.kind)) (mark.told_on ??= new Set()).add(board)
  }
}

function write(world: World, watch: Watch, left: Left, from_ms: number) {
  if (left.board !== undefined || !watch.places.has(left.name)) {
    watch.places.set(left.name, left.board ?? null)
  }
  return world.slots.write(left.name, left.read, left.value, from_ms)
}

function judged(world: World, watch: Watch, rules: Rules, about: Sent, one: Pending): void {
  const { asked, status, answer, path } = one
  if (asked === null || status === null) return
  for (const end of one.ended.splice(0)) end({ status })
  // One that failed may have deleted the board all the same, or a part of what was on it.
  const deleted = path === path_board_delete && (status < 400 || status >= 500)
  if (deleted) board_gone(world, watch, asked.json.session)
  if (status >= 400) {
    if (status < 500) refused(watch, path, asked.marks)
    return void watch.pending.delete(about)
  }
  if (answer === undefined) return
  watch.pending.delete(about)
  for (const { makes, receipt } of rules.get(path) ?? []) {
    if (one.body && answer !== null) receipt?.(world, asked, answer)
    for (const left of makes?.(world, asked, answer ?? {}) ?? []) {
      write(world, watch, left, asked.asked_ms)({ status })
    }
  }
}

// Words that were only ever refused are kept nowhere: `world/remains.ts` looks for them.
function refused(watch: Watch, path: string, marks: readonly Mark[]): void {
  for (const mark of marks) {
    const times = watch.sent.get(mark)!
    times.refused += 1
    // What is drawn comes another way.
    if (times.refused === times.asked && mark.tried === null && !by_other_ways.has(mark.kind)) {
      mark.refused = path
    }
  }
}

// With a board go the things on it, and any of which it is not known where they were.
function board_gone(world: World, watch: Watch, gone: unknown): void {
  if (typeof gone === 'string') world.board_ending(gone)
  for (const [name, board] of watch.places) {
    if (board !== gone && (board !== null || !name.startsWith('workflow '))) continue
    world.slots.end(name)
    watch.places.delete(name)
  }
}

// Places kept only for as long as the program runs.
export function places_end(world: World, kind: string): void {
  const { places } = watch_of(world)
  for (const name of [...places.keys()].filter((one) => one.startsWith(kind))) {
    world.slots.end(name)
    places.delete(name)
  }
}

// Many places are read from one answer. It is asked for once, for all that are looked at together.
const together_ms = 200
type Read = { at_ms: number; json: Promise<Json | null> }
const read_last = new WeakMap<World, Map<string, Read>>()
// A write may have finished while a shared read was in flight. Its promise starts with the
// next fresh read, never with a cached one.
export const read_began_ms = (world: World, path: string): number =>
  read_last.get(world)?.get(path)?.at_ms ?? -1

export function read_once(world: World, path: string): Promise<Json | null> {
  const all = read_last.get(world) ?? new Map<string, Read>()
  read_last.set(world, all)
  const now_ms = world.clock.elapsed_ms()
  const last = all.get(path)
  if (last !== undefined && now_ms - last.at_ms < together_ms) return last.json
  const json = world.stage.ask(path).then((answer) => answer.json)
  all.set(path, { at_ms: now_ms, json })
  return json
}

export async function row_check(world: World, row: Row): Promise<void> {
  const all = await row.read(world)
  const { kind, order } = row
  const wrong = (what: string, words: string, detail: string) =>
    world.finding('done once, in order', `${kind}: ${what}`, words, detail)
  const ids = all.map(({ id }) => id)
  const twice = ids.find((id, at) => ids.indexOf(id) !== at)
  if (twice !== undefined) {
    wrong('one twice', `One ${kind} is there twice.`, JSON.stringify(all.filter((one) =>
      one.id === twice)))
  }
  const seen = new Map<Mark, Standing>()
  for (const one of all) for (const mark of world.marks.in(one.text)) {
    const other = seen.get(mark)
    if (other !== undefined && other.id !== one.id && mark.shared !== true) {
      wrong('made twice', `What was asked for once made two ${kind}s.`,
        `${mark.word}: ${JSON.stringify([other, one])}`)
    }
    if (mark.refused !== undefined) {
      wrong('refused and there', `A ${kind} is there though ${mark.refused} refused it.`,
        JSON.stringify(one))
    }
    seen.set(mark, one)
  }
  order_check(world, row, all, order === 'newest first' ? -1 : 1, wrong)
}

function order_check(
  world: World, row: Row, all: readonly Standing[], sign: number,
  wrong: (what: string, words: string, detail: string) => void,
): void {
  const made = watch_of(world).made.get(row) ?? []
  const at = new Map(all.map((one, index) => [one.id, { ...one, index }]))
  const there = made.filter(({ id }) => at.has(id))
  for (const first of there) for (const next of there) {
    if (first.until_ms >= next.from_ms) continue
    const [a, b] = [at.get(first.id)!, at.get(next.id)!]
    if (a.place !== b.place || (b.index - a.index) * sign > 0) continue
    wrong('out of order', `Two ${row.kind}s do not stand in the order they were made in.`,
      JSON.stringify([{ ...first, ...a }, { ...next, ...b }]))
    return
  }
}
