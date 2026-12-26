// Connections that stay open, very many of one kind at once: pages on a board, guests, streams,
// questions that wait for a change, listeners of agents. Yink keeps so many of each and no more.
// Whoever comes after that is told so, those inside stay, the person on their own computer always
// gets in, and where one leaves there is room for one again, as after a restart. How many there
// are is learned from what the board answers.

import { pick } from '../../outside/chance'
import type { Owner } from '../../outside/clock'
import type { ClientSocket } from '../../outside/network'
import type { Program } from '../../outside/program'
import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import type { Live } from '../../world/page_road'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { Recorded, World } from '../../world/world'
import { yours } from '../boards'
import { guests_in } from '../people'
import { limits } from './altered'
import { address_of } from './other_ways'
import { started_again } from './sent_again'

const many_min = 8
const many_max = 80
const most_max = 300
// One for which there is no room is let go within a moment of its opening.
const let_go_ms = 1000
const opened_ms = 3000
const together_max = 10
// Under the rate at which a program that goes on by itself is noticed (`world/rates.ts`).
const each_ms = 250
// A device needs a while to find its way to a board that was started again.
const back_ms_max = 60_000

// A question that waits may be answered at any time: that is no refusal, and leaves its place.
type State = 'opening' | 'open' | 'answered' | 'full' | 'over'
// One of them, and in what words it was refused.
class Waiting {
  state: State = 'opening'
  why = ''
  leave: () => void = () => {}
  private open_ms = Infinity

  constructor(private readonly world: World) {}

  opened(): void {
    this.state = 'open'
    this.open_ms = this.world.clock.elapsed_ms()
  }

  ended(why: string): void {
    this.why = why
    const was_in = this.world.clock.elapsed_ms() - this.open_ms > let_go_ms
    this.state = was_in ? 'over' : 'full'
  }
}

function live_open(world: World, live: Live): Waiting {
  const one = new Waiting(world)
  live.onopen = () => one.opened()
  live.onclose = (event) => one.ended(`${event.code} ${event.reason}`.trim())
  one.leave = () => live.close()
  return one
}

function asked_open(world: World, browser: Browser, path: string): Waiting {
  const one = new Waiting(world)
  const over = new AbortController()
  one.leave = () => over.abort()
  void browser.stream(path, { signal: over.signal }).then(async (answer) => {
    const stream = answer.headers.get('content-type')?.startsWith('text/event-stream') ?? false
    if (stream && answer.ok) {
      one.opened()
      const reader = answer.body!.getReader()
      while (!(await reader.read()).done);
      return one.ended('the stream ended')
    }
    const text = await answer.text()
    if (answer.ok) one.state = 'answered'
    else one.ended(`${answer.status} ${text.slice(0, 200)}`)
  }).catch((error: unknown) => one.ended(String(error)))
  return one
}

type Room = {
  readonly what: string
  // Where a new page of a browser would ask.
  readonly path: string
  readonly live: boolean
}

const place_of = ({ path }: Room): string => path.split('?')[0]!

// Each page has names of its own for what it opens.
function path_anew(prng: Prng, path: string): string {
  return path.replace(/((?:sessionId|storeId)=[^&]*)[^&]{8}(?=&|$)/g, (_, start: string) =>
    start + prng.below(36 ** 8).toString(36).padStart(8, '0'))
}

const open_one = (world: World, prng: Prng, browser: Browser, { path, live }: Room): Waiting =>
  live ? live_open(world, browser.connect(path_anew(prng, path)) as ClientSocket)
    : asked_open(world, browser, path)

// Of what somebody of that kind has opened in this run, one kind as good as another.
async function room_some(world: World, prng: Prng, browser: Browser): Promise<Room | null> {
  const waits = ({ headers, path }: Recorded) => headers.upgrade === 'websocket' ||
    /[?&]since=|\/stream$/.test(path)
  // A browser has few connections to an address without encryption: there it would wait for itself.
  const lines = browser.origin.startsWith('https:')
  const all = world.asked.filter((one) => one.by === browser.person && waits(one) &&
    (lines || one.headers.upgrade === 'websocket') &&
    one.headers.authorization === undefined)
  if (all.length === 0) return null
  const what = pick(prng, [...new Set(all.map(address_of))])
  const { path, headers } = pick(prng, all.filter((one) => address_of(one) === what))
  if (headers.upgrade === 'websocket') return { what, path, live: true }
  if (!path.includes('since=')) return { what, path, live: false }
  const plain = path.replace(/([?&])(since|epoch|wait)=[^&]*/g, '$1').replace(/[?&]+$/, '')
  const { json } = await browser.ask(plain)
  const now = (json?.version ?? json?.changes_count) as string | number | undefined
  if (now === undefined) return null
  const epoch = typeof json?.epoch === 'string' ? `&epoch=${json.epoch}` : ''
  const mark = plain.includes('?') ? '&' : '?'
  return { what, path: `${plain}${mark}since=${now}${epoch}`, live: false }
}

async function filled(
  world: World, prng: Prng, browser: Browser, room: Room, count: number,
): Promise<Waiting[]> {
  const all: Waiting[] = []
  while (all.length < count) {
    const some = Math.min(count - all.length, prng.between(1, together_max))
    for (let left = some; left > 0; left -= 1) all.push(open_one(world, prng, browser, room))
    await settled(world, prng.below(50) + (room.live ? 0 : some * each_ms))
  }
  await settled(world, opened_ms)
  return all
}

// One that is not answered waits, as it asked to.
const inside = (all: readonly Waiting[]) =>
  all.filter(({ state }) => state === 'open' || state === 'opening')

async function emptied(world: World, all: readonly Waiting[]): Promise<void> {
  for (const one of inside(all)) one.leave()
  await settled(world, 1000)
}

const rule = 'a limit is said, and holds for nobody else'

async function owner_gets_in(world: World, prng: Prng, room: Room, said: string): Promise<void> {
  const { stage } = world
  const page = await stage.open('/')
  const boards = await stage.ask('/api/sessions')
  if (!page.ok || !boards.ok) {
    world.finding(rule, `full, and the person does not get in: ${room.what}`,
      `With very many of ${room.what} open, the person’s own page is answered ${page.status}, ${
        boards.status}.`, said)
  }
  // They may have pages of their own there, for which there is so much room as well.
  const own = (from: Owner, url: string) =>
    world.person_of(from as Program).kind === 'you' && url.includes(place_of(room))
  if (world.network.sockets_count(own) > 0) return
  const one = open_one(world, prng, stage, room)
  await settled(world, opened_ms)
  if (inside([one]).length === 0) {
    world.finding(rule, `full, and the person’s own is refused: ${room.what}`,
      `With very many of ${room.what} open by a guest, the person’s first is refused.`,
      `${one.why}\n${said}`)
  }
  one.leave()
}

const very_many: Step = {
  name: 'very many connections are open at once', weight: 0.6, calm: true,
  run: async (world, prng) => {
    if (!world.serving()) return
    const guests = guests_in(world)
    const browser = guests.length > 0 && prng.chance(0.5) ? pick(prng, guests) : yours(world, prng)
    const room = await room_some(world, prng, browser)
    if (room === null) return
    // A live connection on which nothing is said is let go after ten seconds: they come at once.
    const most = !room.live && prng.chance(0.2) ? most_max : many_max
    const count = pick(prng, limits.filter((one) => one >= many_min && one <= most)) +
      prng.between(1, 4)
    const { server } = world
    const all = await filled(world, prng, browser, room, count)
    const there = inside(all)
    const reasons = new Set(all.map(({ why }) => why))
    const said = `${browser.person.name} opened ${count} of ${room.what}: ${there.length} are open${
      [...reasons].map((why) => `\n${why}`).join('')}`
    world.note(said)
    if (!world.calm || server !== world.server || there.length === 0) return emptied(world, all)
    judged(world, room, all, said)
    if (browser.person.kind === 'guest') await owner_gets_in(world, prng, room, said)
    await room_again(world, prng, browser, room, all)
  },
}

function judged(world: World, room: Room, all: readonly Waiting[], said: string): void {
  const pushed = all.find(({ state }) => state === 'over')
  if (pushed !== undefined) {
    world.finding(rule, `full, and one inside is let go: ${room.what} ${pushed.why}`,
      `One of ${room.what} that was open was ended as others came.`, said)
  }
  const unsaid = all.find(({ state, why }) => state === 'full' && /^(1006|\D|$)/.test(why))
  if (unsaid === undefined) return
  world.finding(rule, `full, and nobody is told: ${room.what} ${unsaid.why}`,
    `One more of ${room.what} than there is room for is not told why it is refused.`, said)
}

async function back(world: World, browser: Browser): Promise<boolean> {
  for (let left_ms = back_ms_max; left_ms > 0; left_ms -= 1000) {
    if ((await browser.ask('/api/status')).ok) return true
    await settled(world, 1000)
  }
  return false
}

// Where one leaves another comes in; and once all have left, as many as before, also when the
// board was started again in between.
async function room_again(
  world: World, prng: Prng, browser: Browser, room: Room, all: readonly Waiting[],
): Promise<void> {
  const there = inside(all)
  const full = there.length < all.length
  const words = `${there.length} of ${all.length} were open`
  const count = () => world.network.sockets_count((_, url) => url.includes(place_of(room)))
  const before = count()
  if (full) {
    pick(prng, there).leave()
    await settled(world, 1000)
    const next = open_one(world, prng, browser, room)
    await settled(world, opened_ms)
    // Another page may have waited for that place, and have it now.
    if (inside([next]).length === 0 && count() < before) {
      world.finding(rule, `one left, and there is no room: ${room.what}`,
        `One of ${room.what} was closed, and still no other is let in.`, `${next.why}\n${words}`)
    }
    next.leave()
  }
  await emptied(world, all)
  const restart = browser.person.kind === 'you' && prng.chance(0.4)
  if (restart) await started_again(world, pick(prng, ['SIGTERM', 'SIGKILL'] as const))
  if (restart && !(await back(world, browser))) return
  const same = restart && !room.live ? await room_some(world, prng, browser) : room
  if (same === null || same.what !== room.what) return
  const again = await filled(world, prng, browser, same, all.length)
  const now = inside(again).length
  const refused = again.filter(({ state }) => state === 'full').length
  // Pages that waited may have come in before, and hold those places now.
  const others = before > 0 && count() >= before
  await emptied(world, again)
  if (now >= there.length || refused === 0 || others) return
  world.finding(rule, `less room than before${restart ? ', after a restart' : ''}: ${room.what}`,
    `All of ${room.what} were closed, and then fewer are let in than before.`,
    `${words}, and then ${now}: ${[...new Set(again.map(({ why }) => why))].join(', ')}`)
}

export const room_steps: readonly Step[] = [very_many]
