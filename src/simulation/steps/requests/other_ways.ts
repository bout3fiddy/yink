// Requests by those who may make them, as another program of theirs would write them: with a field
// more or less, another value, one of another request, or the very same again. Agents write such
// programs by what `yink --help` says, and pages and commands of other versions ask in other ways.
// What `steps/probes.ts` does with a page's requests mostly ends where an agent's right is asked
// for. Here each address has the same chance, and whoever asked asks again.

import { ledger_of } from '../../agents/ledger'
import { woken_told } from '../../agents/receiver'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import { anywhere, type Person } from '../../world/person'
import type { Step } from '../../world/step'
import { json_of, type Recorded, type World } from '../../world/world'
import { changed } from '../probes'

const program_file = '/usr/local/bin/asks'
const in_a_row_max = 6
// A program with a loop in it asks a great many, some at once, and clears nothing away.
const in_a_loop = { chance: 1 / 7, least: 40, most: 150, at_once_max: 8 }
export const clears = /delete|forget|remove|reset|clear|quit|stop|update/
// Made anew by whatever sends it, and `fetch` asks for no live connection.
const headers_own = /^(host|content-length|connection|accept-encoding|upgrade|sec-websocket-.*)$/

export const address_of = ({ method, path }: Recorded) => `${method} ${path.replace(/\?.*/, '')}`

// One of an address that is picked among all that were asked, however often each was. What a
// command asks without the agent's right, any program of the person's may ask.
function asked_some(
  world: World, prng: Prng, by: Person | null, fits: (asked: Recorded) => boolean = () => true,
): Recorded | null {
  const all = world.asked.filter((one) => (by === null || one.by === by) && fits(one) &&
    (one.by.kind !== 'agent' || one.headers.authorization !== undefined) &&
    (one.method !== 'GET' || prng.chance(0.15)))
  if (all.length === 0) return null
  const address = pick(prng, [...new Set(all.map(address_of))])
  return pick(prng, all.filter((one) => address_of(one) === address))
}

// Whether it bears a name of its own, by which it is known again when it comes twice.
const once = ({ body }: Recorded) =>
  /"(request_id|key|idempotency_key)":"/.test(Buffer.from(body ?? '').toString('latin1'))

// The marks in it are made anew, so that what comes of them is known to come of this one.
// Words that may stand on every board, as the name of a board or an agent does, still may.
export function renewed(world: World, asked: Recorded): Recorded {
  if (asked.body === null) return asked
  const board = new URL(`http://a${asked.path}`).searchParams.get('session') ?? anywhere
  const text = Buffer.from(asked.body).toString('latin1')
  const next = world.marks.in(text).reduce((now, mark) => world.marks.renamed(now, mark,
    world.mark(mark.kind, asked.by, mark.board === anywhere ? anywhere : board)), text)
  return { ...asked, body: Buffer.from(next, 'latin1') }
}

// Zero when no answer came: its text then says why.
export type Answered = { readonly status: number; readonly text: string }
export type Asks = (asked: Recorded) => Promise<Answered>
export type Asker = { readonly asks: Asks; readonly ends: () => void }

const code_of = (text: string) => /"code":"(\w+)"/.exec(text)?.[1] ?? ''
// What it was answered, in a word or two.
export const said = ({ status, text }: Answered): string =>
  status === 0 ? text.slice(0, 100) : `${status} ${code_of(text)}`

const joins = /"action":"join"/
// The board each right is for that was given to whoever joined there anew.
const joined_of = new WeakMap<World, Map<string, string>>()

// What it tells of a request to the agent stands there from now on, whatever the agent says.
function told_by_others(world: World, body: Uint8Array | null): void {
  const text = Buffer.from(body ?? '').toString('latin1')
  for (const [id] of text.matchAll(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/g)) {
    ledger_of(world).told_by_others.add(id)
  }
}

// A program of theirs on the computer.
export function program_asks(world: World, by: Person): Asker {
  const { mac } = world
  if (mac.stand_at(program_file) === undefined) mac.install(program_file, { live: () => {} })
  const program = mac.start(program_file, [], { name: 'a program that asks' })
  world.person_is(program, by)
  const { fetch: ask } = program.globals() as { fetch: typeof fetch }
  const asks: Asks = async ({ method, path, headers, body }) => {
    const kept = Object.entries(headers).filter(([name]) => !headers_own.test(name))
    if (headers.authorization !== undefined) told_by_others(world, body)
    const asked_ms = world.clock.elapsed_ms()
    const joined = joined_of.get(world) ?? new Map<string, string>()
    joined_of.set(world, joined)
    const board = joined.get(headers.authorization?.replace(/^Bearer /, '') ?? '')
    if (board !== undefined && !by.allowed(board, asked_ms)) by.allow(board, asked_ms)
    try {
      const answer = await ask(world.stage.origin + path, {
        method, headers: kept, redirect: 'error',
        ...(body !== null && method !== 'GET' && method !== 'HEAD' && { body: Buffer.from(body) }),
      })
      const text = await answer.text()
      // Whoever joins a board anew has a right there from then on.
      if (answer.ok && joins.test(Buffer.from(body ?? '').toString('latin1'))) {
        const { session, token } = json_of(Buffer.from(text)) ?? {}
        by.allow(String(session), asked_ms)
        joined.set(String(token), String(session))
      }
      if (answer.ok && path.startsWith('/api/whiteboard/wake') && board === undefined) {
        woken_told(world, by, json_of(Buffer.from(text)))
      }
      return { status: answer.status, text }
    } catch (error) {
      return { status: 0, text: String(error) }
    }
  }
  return { asks, ends: () => program.finish({ code: 0, signal: null, error: null }) }
}

// A page of theirs, whose browser adds by itself what says who asks.
export function page_asks(browser: Browser): Asker {
  const asks: Asks = async ({ method, path, headers, body }) => {
    const type = headers['content-type']
    const { status, text, error } = await browser.ask(path, {
      method, ...(type !== undefined && { headers: { 'content-type': type } }),
      ...(body !== null && { body: Buffer.from(body) }),
    })
    return { status, text: error ?? text }
  }
  return { asks, ends: () => {} }
}

// Whoever asked it asks again, in the way they did. Null when nothing of theirs is there.
export function asker(world: World, prng: Prng, { by, headers }: Recorded): Asker | null {
  if (headers.authorization !== undefined) return program_asks(world, by)
  const own = world.browsers.filter(({ person, program }) => person === by && !program.gone)
  return own.length === 0 ? null : page_asks(pick(prng, own))
}

// Many in a row, without a pause.
async function in_loop(world: World, prng: Prng, first: Recorded, asks: Asks): Promise<void> {
  // One that waits for news is answered at once, over and over, when it names what is long past.
  const fits = ({ method, path }: Recorded) =>
    method !== 'DELETE' && !clears.test(path) && !/[?&]wait=/.test(path)
  const answers = new Map<string, number>()
  // Often it does one thing over and over.
  const one = prng.chance(0.5) ? address_of(first) : null
  const wanted = (asked: Recorded) => fits(asked) && (one === null || address_of(asked) === one)
  for (let left = prng.between(in_a_loop.least, in_a_loop.most); left > 0;) {
    const some = Array.from({ length: Math.min(left, prng.between(1, in_a_loop.at_once_max)) },
      () => asked_some(world, prng, first.by, wanted))
    left -= some.length
    await Promise.all(some.map(async (asked) => {
      if (asked === null) return
      const next = prng.chance(0.3) ? changed(world, prng, asked) : asked
      const answer = `${address_of(asked)} ${said(await asks(renewed(world, next)))}`
      answers.set(answer, (answers.get(answer) ?? 0) + 1)
    }))
  }
  world.note(`in a loop: ${first.by.name}: ${
    [...answers].map(([answer, count]) => `${count} x ${answer}`).join(', ')}`)
}

const another_way: Step = {
  name: 'somebody asks for theirs in another way', weight: 6,
  run: async (world, prng) => {
    if (!world.serving() || world.mac.asleep_until_ms > world.clock.elapsed_ms()) return
    const first = asked_some(world, prng, null)
    const one = first === null ? null : asker(world, prng, first)
    if (first === null || one === null) return
    if (prng.chance(in_a_loop.chance)) {
      await in_loop(world, prng, first, one.asks)
      return one.ends()
    }
    let asked = first
    for (let left = prng.between(1, in_a_row_max); left > 0; left -= 1) {
      const again = prng.chance(0.15) && once(asked)
      const next: Recorded = again ? asked : renewed(world, changed(world, prng, asked))
      const answer = said(await one.asks(next))
      world.note(`in another way: ${first.by.name} ${next.method} ${next.path} ${
        Buffer.from(next.body ?? '').toString('utf8', 0, 160)}: ${answer}`)
      if (prng.chance(0.3)) asked = asked_some(world, prng, first.by) ?? first
    }
    one.ends()
  },
}

export const other_way_steps: readonly Step[] = [another_way]
