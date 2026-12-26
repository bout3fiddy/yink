// Live connections for drawing opened by hand, by everybody: they say what no page of Yink says, or
// say it for somebody else. The board must take from each only what they may do, and go on.

import { pick, prng_named } from '../../outside/chance'
import { id_make } from '../../pen/drawing'
import { change_of, forge, guest_may, type Forged, type Stamp } from '../../pen/forged'
import type { RecordLike } from '../../pen/ledger'
import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import type { Live } from '../../world/page_road'
import { settled, waited, type Kit } from '../../world/run'
import type { Step } from '../../world/step'
import { odd_value } from '../../world/words'
import type { World } from '../../world/world'
import { boards_list, yours } from '../boards'
import { guest_comes, guests_in } from '../people'
import { board_drawn, pens_of, type Joined } from './drawing'

const open_ms_max = 5_000
const forged_max = 12

type Json = Record<string, any>
export type Line = {
  readonly path: string
  readonly socket: Live
  readonly browser: Browser
  readonly board: string
  readonly stage: boolean
  // The drawing as the board sent it, or as others have it when it sent nothing.
  readonly known: Map<string, RecordLike>
  readonly own: Stamp | null
  clock: number
}

// Mostly guests who are let in: they have the most to gain by it. One is asked in if none is there.
async function who(world: World, prng: Prng): Promise<Browser> {
  if (prng.chance(0.15)) return yours(world, prng)
  if (prng.chance(0.75)) {
    if (guests_in(world).length === 0) await guest_comes.run(world, prng)
    const guests = guests_in(world)
    if (guests.length > 0) return pick(prng, guests)
  }
  const others = world.browsers.filter(({ person }) => person.kind !== 'you')
  return others.length > 0 ? pick(prng, others) : yours(world, prng)
}

// The address of a page's connection, for another board, person or part.
function address(prng: Prng, joined: Joined, board: string, stage: boolean): string {
  const url = new URL(joined.url)
  url.searchParams.set('session', board)
  url.searchParams.set('role', stage ? 'stage' : 'draw')
  url.searchParams.set('sessionId', id_make(prng, 'page').slice(5))
  url.searchParams.delete('render')
  if (prng.chance(0.15)) {
    const name = pick(prng, [...url.searchParams.keys()])
    if (prng.chance(0.3)) url.searchParams.delete(name)
    else url.searchParams.set(name, JSON.stringify(odd_value(prng)).slice(0, 300))
  }
  return url.pathname + url.search
}

async function line_open(world: World, prng: Prng, joined: Joined): Promise<Line | null> {
  const pens = pens_of(world)
  const browser = await who(world, prng)
  const own_board = browser.person.rights.at(-1)?.board
  const board = own_board !== undefined && own_board !== 'all' && prng.chance(0.75) ? own_board
    : pick(prng, [joined.board, ...pens.boards()])
  if (prng.chance(0.8)) await board_drawn(world, prng, board)
  const guest_id = world.guest_ids.get(browser)
  const { json } = guest_id === undefined ? { json: null }
    : await browser.ask('/api/multiplayer/me')
  if (browser.program.gone) return null
  const me = json?.guest as Stamp | undefined
  // One who was not told who they are may be let in all the same: nothing can be said of them.
  if (me === undefined && browser.person.kind === 'guest' &&
    browser.person.allowed(board, world.clock.elapsed_ms())) return null
  const own = me === undefined ? null : { id: me.id, name: me.name }
  const stage = prng.chance(0.12)
  const known = new Map(pens.there().find((pen) => pen.board === board)?.records() ?? [])
  const path = address(prng, joined, board, stage)
  const socket = browser.connect(path)
  const line = { path, socket, browser, board, stage, known, own, clock: 0 }
  socket.addEventListener('message', (event) => {
    const { data } = event as MessageEvent
    if (typeof data === 'string') line_heard(line, data)
  })
  return line
}

// The connection of one who is let in, opened by hand: from then on they may say anything on it.
// Null when it does not open.
export async function line_by(world: World, browser: Browser, board: string): Promise<Line | null> {
  const pens = pens_of(world)
  const joined = pens.joined.at(-1)
  if (joined === undefined) return null
  const { json } = await browser.ask('/api/multiplayer/me')
  const me = json?.guest as Stamp | undefined
  const url = new URL(joined.url)
  const prng = prng_named(world.seed, `by hand ${world.clock.elapsed_ms()}`)
  url.searchParams.set('session', board)
  url.searchParams.set('role', 'draw')
  url.searchParams.set('sessionId', id_make(prng, 'page').slice(5))
  url.searchParams.delete('render')
  const path = url.pathname + url.search
  const socket = browser.connect(path)
  const known = new Map(pens.there().find((pen) => pen.board === board)?.records() ?? [])
  const own = me === undefined ? null : { id: me.id, name: me.name }
  const line = { path, socket, browser, board, stage: false, known, own, clock: 0 }
  socket.addEventListener('message', (event) => {
    const { data } = event as MessageEvent
    if (typeof data === 'string') line_heard(line, data)
  })
  await waited(world, () => socket.readyState !== 0, open_ms_max)
  if (socket.readyState !== 1) return null
  const joins = JSON.parse(joined.message) as Json
  socket.send(JSON.stringify({ ...joins, connectRequestId: id_make(prng, 'page') }))
  await settled(world, 100)
  return line
}

// Puts one new record in the drawing, as whoever is on the line, and notes that it may be there.
export function line_puts(world: World, line: Line, record: RecordLike): void {
  const { id } = record
  const clock = line.clock++
  const diff = { [id]: ['put', record] }
  line.socket.send(JSON.stringify(
    { type: 'push', clientClock: clock, diff, firstPendingClock: clock }))
  note(world, line, { id, op: ['put', record], before: null, after: record }, true)
}

export function line_takes(world: World, line: Line, ids: readonly string[]): void {
  const clock = line.clock++
  const diff = Object.fromEntries(ids.map((id) => [id, ['remove']]))
  line.socket.send(JSON.stringify(
    { type: 'push', clientClock: clock, diff, firstPendingClock: clock }))
  const ledger = pens_of(world).ledger(line.board)
  for (const id of ids) {
    const before = { id, typeName: 'shape' } as RecordLike
    ledger.note(change_of({ id, op: ['remove'], before, after: null }),
      `${line.browser.person.name}, by hand`, world.clock.elapsed_ms(), 'unknown')
  }
}

function line_heard({ known }: Line, text: string): void {
  let told: Json
  try {
    told = JSON.parse(text) as Json
  } catch {
    return
  }
  if (told.type !== 'connect') return
  for (const [id, op] of Object.entries(told.diff ?? {})) {
    if (Array.isArray(op) && op[0] === 'put') known.set(id, op[1] as RecordLike)
  }
}

// By the run's own rule: whether the board may take it from them.
function may(world: World, line: Line, forged: Forged): boolean {
  const { person } = line.browser
  if (line.stage) return false
  if (person.kind === 'you') return true
  return person.kind === 'guest' && line.own !== null &&
    person.allowed(line.board, world.clock.elapsed_ms()) && guest_may(forged, line.own, line.known)
}

// The same with its marks made anew, by whoever sends it. Names stay: they say whose a shape is.
function renewed(world: World, line: Line, forged: Forged, allowed: boolean): Forged {
  const { id, op, after } = forged
  let text = JSON.stringify({ id, op, after })
  const tried = allowed ? null : 'GET /sync'
  for (const was of world.marks.in(text)) {
    if (was.kind === 'person name') continue
    text = world.marks.renamed(text, was,
      world.mark(was.kind, line.browser.person, line.board, tried))
  }
  return { ...forged, ...JSON.parse(text) as Omit<Forged, 'before'> }
}

function forged_send(world: World, prng: Prng, line: Line): string {
  const { known, browser, own, board, socket } = line
  if (known.size === 0) return 'nothing is known'
  const diff: Json = {}
  const count = prng.chance(0.7) ? 1 : prng.between(2, 5)
  const said: string[] = []
  for (let left = count; left > 0; left -= 1) {
    const raw = forge(prng, known, own)
    if (Object.hasOwn(diff, raw.id)) continue
    const allowed = may(world, line, raw)
    if (allowed && takes_all(raw, known)) continue
    if (!allowed && pens_of(world).ledger(board).unsure(raw.id)) continue
    const forged = renewed(world, line, raw, allowed)
    diff[forged.id] = forged.op
    const { after } = note(world, line, forged, allowed)
    if (allowed) after === null ? known.delete(raw.id) : known.set(raw.id, after)
    const [kind] = forged.id.split(':')
    said.push(`${forged.op[0]} ${kind}${allowed ? '' : ', forbidden'}`)
  }
  const clock = prng.chance(0.9) ? line.clock++ : pick(prng, [0, -1, 1e9, line.clock])
  socket.send(JSON.stringify({ type: 'push', clientClock: clock, diff, firstPendingClock: clock }))
  return `${browser.person.kind} on ${board}: ${said.join('; ')}`
}

// The last page, or the record of the drawing itself. No screen lets the person remove those, and
// nobody else may.
function takes_all({ after, before }: Forged, known: Line['known']): boolean {
  if (after !== null || before === null) return false
  const pages = [...known.values()].filter(({ typeName }) => typeName === 'page')
  return before.typeName === 'document' || (before.typeName === 'page' && pages.length < 2)
}

// Notes what may come of it, and gives the record as it is then.
function note(world: World, line: Line, forged: Forged, allowed: boolean): Forged {
  const ledger = pens_of(world).ledger(line.board)
  const now_ms = world.clock.elapsed_ms()
  const name = `${line.browser.person.name}, by hand`
  if (allowed && forged.before === null && line.own !== null) {
    // The board itself writes on a new shape whose it is.
    const { meta: given } = forged.after!
    const plain = typeof given === 'object' ? given : {}
    const kept = { ...forged,
      after: { ...forged.after!, meta: { ...plain, guest: line.own } } }
    const change = change_of(kept)
    ledger.note(change, name, now_ms, 'unknown')
    const other = change_of({ ...forged, before: change.added[forged.id]! })
    ledger.note(other, name, now_ms, 'refused')
    return kept
  }
  ledger.note(change_of(forged), name, now_ms, allowed ? 'unknown' : 'refused',
    forged.op[0] === 'put')
  // Somebody may have erased the one that was there just before. Then a new one is made.
  const anew = { ...forged, before: null }
  if (!allowed && forged.op[0] === 'put' && may(world, line, anew)) {
    const meta = { ...(forged.after!.meta as object), guest: line.own }
    const change = change_of({ ...anew, after: { ...forged.after!, meta } as RecordLike })
    for (const write of ledger.note(change, name, now_ms, 'unknown')) write.if_gone = true
  }
  return forged
}

// What is no message at all, or one of another kind, or one sent before with a thing changed.
function odd_send(world: World, prng: Prng, line: Line, joined: Joined): string {
  const { socket } = line
  const pens = pens_of(world).there().filter(({ sent }) => sent.length > 0)
  const real = pens.length > 0 ? pick(prng, pick(prng, pens).sent) : joined.message
  // Another's drawing is not sent as one's own here: what may come of that is said by `forge`.
  const text = real.includes('"diff"') ? joined.message : real
  const how = pick(prng, ['cut', 'bytes', 'odd', 'altered', 'altered', 'large', 'ping', 'deep'])
  if (how === 'cut') socket.send(text.slice(0, prng.below(text.length)))
  if (how === 'bytes') socket.send(Uint8Array.from({ length: 200 }, () => prng.below(256)))
  if (how === 'odd') socket.send(JSON.stringify(odd_value(prng)))
  if (how === 'large') socket.send(`"${'x'.repeat(prng.between(1, 3) * 1_000_000)}"`)
  if (how === 'deep') socket.send('['.repeat(20_000) + ']'.repeat(20_000))
  if (how === 'ping') for (let left = 50; left > 0; left -= 1) socket.send('{"type":"ping"}')
  if (how === 'altered') {
    const message = JSON.parse(text) as Json
    message[pick(prng, Object.keys(message))] = odd_value(prng)
    socket.send(JSON.stringify(message))
  }
  return `${line.browser.person.kind}, a message that is ${how}`
}

const forged_messages: Step = {
  name: 'a live connection says what no page says', weight: 5,
  run: async (world, prng) => {
    if (pens_of(world).joined.length === 0) {
      const { sessions } = await boards_list(world.stage)
      if (sessions.length > 0) await board_drawn(world, prng, pick(prng, sessions).id)
    }
    const joined = pens_of(world).joined.at(-1)
    if (joined === undefined) return
    const line = await line_open(world, prng, joined)
    if (line === null) return
    const { socket } = line
    await waited(world, () => socket.readyState !== 0, open_ms_max)
    if (socket.readyState !== 1) {
      const { person } = line.browser
      const let_in = person.allowed(line.board, world.clock.elapsed_ms())
      const right = let_in ? 'let in' : 'without right'
      world.note(`${person.name}, ${right}, may not draw at ${line.path.slice(0, 200)}`)
      return
    }
    const joins = JSON.parse(joined.message) as Json
    if (prng.chance(0.93)) {
      socket.send(JSON.stringify({ ...joins, connectRequestId: id_make(prng, 'page') }))
      await settled(world, prng.between(5, 300))
    }
    for (let left = prng.between(1, forged_max); left > 0; left -= 1) {
      if (socket.readyState !== 1) break
      const said = prng.chance(0.85) ? forged_send(world, prng, line)
        : odd_send(world, prng, line, joined)
      world.note(`forged by ${said}`)
      await settled(world, prng.between(0, 200))
    }
    // Some stay, and hear what others draw for as long as they are let.
    world.clock.after(prng.chance(0.5) ? 0 : prng.between(1, 120_000), line.browser.program,
      () => socket.close())
  },
}

export const forged_kit: Kit = { steps: [forged_messages] }
