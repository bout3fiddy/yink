// Somebody's right ends in the middle of what they do with it: the rest of a body is still to come,
// a connection is about to open, an answer is awaited. From then on nothing of theirs is taken, and
// nothing goes on with them.

import { pick, pick_weighted } from '../outside/chance'
import type { Prng } from '../prng'
import type { Browser } from '../world/browser'
import type { Mark } from '../world/marks'
import { anywhere, Person } from '../world/person'
import { settled, type Kit } from '../world/run'
import type { Step } from '../world/step'
import type { Recorded, World } from '../world/world'
import { yours } from './boards'
import { device_given_away } from './people'
import { address_of } from './requests/other_ways'

const acts_max = 6
// How soon it ends, and how much later the last of a body comes than that.
const ends_ms_max = 4000
const later_ms = [2500, 9000] as const
// Whatever was open is closed soon.
const closed_ms_max = 20_000

type Holder = {
  readonly browser: Browser
  // What of theirs the right is for.
  readonly theirs: (asked: Recorded) => boolean
  // Takes it from them. False when nobody knows whether it did.
  readonly takes: () => Promise<boolean>
}
// How often it is a guest whose time runs out by itself, and how often a clock is set until then.
const time_over_chance = 0.2
const clock_set_chance = 0.4
const date_off_ms_max = 24 * 3600_000

// Their page's own way to the computer hands over a body at once.
const plain = ({ road_make, origin, program }: Browser) =>
  !program.gone && (road_make === null || !origin.startsWith('https:'))

// The board a guest is let in to now, and until when.
function guest_on(world: World, { person }: Browser): { board: string; until_ms: number } | null {
  const { board, until_ms } = person.rights.at(-1) ?? { board: 'none', until_ms: 0 }
  return person.allowed(board, world.clock.elapsed_ms()) ? { board, until_ms } : null
}

function guest_some(world: World, prng: Prng): Holder | null {
  const [browser, guest_id] = pick(prng, [...world.guest_ids].filter(([one]) => plain(one)))
  const { person } = browser
  const on = guest_on(world, browser)
  if (on === null) return null
  const { board } = on
  return {
    browser, theirs: ({ by, path }) => by === person && path.includes(board),
    takes: async () => {
      const { ok } = await yours(world, prng)
        .ask(`/api/multiplayer/kick?session=${board}`, { json: { guest_id } })
      if (ok) person.end(world.clock.elapsed_ms(), board)
      return ok
    },
  }
}

// The same guest, just before their time is over: hours pass until then, in which somebody may set
// the computer's clock. Nobody takes the right away.
async function guest_until_over(
  world: World, prng: Prng, before_ms: number,
): Promise<Holder | null> {
  const { clock, mac } = world
  const holder = guest_some(world, prng)
  const on = holder === null ? null : guest_on(world, holder.browser)
  if (holder === null || on === null || !Number.isFinite(on.until_ms)) return null
  const left_ms = Math.max(0, on.until_ms - before_ms - clock.elapsed_ms())
  world.skip_ms = Math.max(world.skip_ms, left_ms + before_ms + closed_ms_max + later_ms[1])
  const name = holder.browser.computer.host.name
  world.note(`${(left_ms / 3600_000).toFixed(1)} hours pass until the time of ${name} is over`)
  const first_ms = prng.between(0, left_ms)
  await settled(world, first_ms)
  if (prng.chance(clock_set_chance)) {
    mac.date_skew_ms += prng.between(-date_off_ms_max, date_off_ms_max)
    world.note(`the computer’s clock is ${mac.date_skew_ms} ms off now`)
  }
  await settled(world, left_ms - first_ms)
  // They were sent away before that, or let in anew.
  if (guest_on(world, holder.browser)?.until_ms !== on.until_ms) return null
  return {
    ...holder,
    takes: async () => {
      await settled(world, Math.max(0, on.until_ms - clock.elapsed_ms()))
      return true
    },
  }
}

async function holder_some(world: World, prng: Prng, before_ms: number): Promise<Holder | null> {
  const guests = [...world.guest_ids].filter(([browser]) => plain(browser))
  const devices = [...world.paired].filter((one) => one.device_id !== null && plain(one))
  if (guests.length > 0 && (devices.length < 2 || prng.chance(0.6))) {
    return prng.chance(time_over_chance) ? guest_until_over(world, prng, before_ms)
      : guest_some(world, prng)
  }
  if (devices.length < 2) return null
  const browser = pick(prng, devices)
  // The page on the computer’s own screen cannot do it: a paired device does.
  const by = pick(prng, devices)
  return {
    browser, theirs: ({ by, headers }) => by === world.you && headers.authorization === undefined,
    takes: async () => {
      const { ok, status } = await by
        .ask('/api/devices/forget-one', { json: { id: browser.device_id } })
      if (ok || status === 0) device_given_away(world, browser, ok)
      return ok
    },
  }
}

// What goes on as the right ends, and what must have become of it a while after that. Null when
// nobody knows whether it ended.
type Act = { readonly check: (ended_ms: number | null) => void }

function connects(world: World, { browser }: Holder, asked: Recorded): Act {
  const socket = browser.connect(asked.path)
  return {
    check: (ended_ms) => {
      if (socket.readyState === 3) return
      if (ended_ms === null) return socket.close()
      const { person: { kind } } = browser
      world.finding('nobody gets in where nobody should',
        `open after a right ended: ${address_of(asked)}, ${kind}`,
        `A live connection stays open though the right to it ended (${address_of(asked)}).`,
        `${asked.path}, ${closed_ms_max} ms after ${browser.computer.host.name} lost it`)
      socket.close()
    },
  }
}

// A body whose last piece comes only after the right ended, and with it the words in it.
function sends_late(
  world: World, prng: Prng, { browser }: Holder, asked: Recorded, ends_ms: number,
): Act {
  const { clock, marks } = world
  const late = new Person(`${browser.computer.host.name}, too late`, 'removed')
  const tried = `${address_of(asked)}, after the right ended`
  const made: Mark[] = []
  const text = Buffer.from(asked.body!).toString('latin1')
  // Without an answer it is not known whether it was still in time, nor which board it makes.
  const body = marks.in(text).reduce((now, was) => {
    const mark = marks.make(was.kind, late, anywhere, clock.elapsed_ms() + ends_ms)
    mark.readers.add(browser.person)
    made.push(mark)
    return marks.renamed(now, was, mark)
  }, text)
  const pieces = prng.between(2, 6)
  const gap_ms = Math.ceil((ends_ms + prng.between(...later_ms)) / (pieces - 1))
  const whole_ms = clock.elapsed_ms() + gap_ms * (pieces - 1)
  const type = asked.headers['content-type']
  let answered: { ok: boolean; status: number; at_ms: number } | null = null
  void browser.ask(asked.path, {
    method: asked.method, body: Buffer.from(body, 'latin1'),
    ...(type !== undefined && { headers: { 'content-type': type } }),
    way: { pieces, gap_ms, sized: prng.chance(0.7), stops: null },
  }).then(({ ok, status }) => (answered = { ok, status, at_ms: clock.elapsed_ms() }))
  return {
    check: (ended_ms) => {
      // All of it had come before that.
      if (ended_ms === null || whole_ms <= ended_ms) return
      for (const mark of made) mark.tried = tried
      if (answered === null || !answered.ok || answered.at_ms < whole_ms) return
      world.finding('nobody changes what is not theirs', `taken after a right ended: ${tried}`,
        `A request is taken whose last part came after the right to it ended (${
          address_of(asked)}).`,
        `${browser.computer.host.name} lost it at ${ended_ms} ms, the body was whole at ${
          whole_ms} ms and was answered ${answered.status}\n${asked.path}\n${body.slice(0, 500)}`)
    },
  }
}

// One that asks for something is awaited: what comes of it is looked at wherever words are told.
function asks(_world: World, { browser }: Holder, asked: Recorded): Act {
  void browser.ask(asked.path)
  return { check: () => {} }
}

const is_socket = ({ headers }: Recorded) => headers.upgrade === 'websocket'
const gives_up = /\/(forget|forget-one|kick|leave|delete|install|update)$/

function act_some(world: World, prng: Prng, holder: Holder, ends_ms: number): Act | null {
  const all = world.asked.filter((one) => holder.theirs(one) &&
    !gives_up.test(new URL(`http://a${one.path}`).pathname))
  const kinds = {
    socket: all.filter(is_socket), body: all.filter(({ body }) => body !== null),
    ask: all.filter((one) => one.body === null && !is_socket(one)),
  }
  const kind = pick_weighted(prng, [['socket', 3], ['body', 6], ['ask', 1]] as const)
  const some = kinds[kind]
  if (some.length === 0) return null
  const address = pick(prng, [...new Set(some.map(address_of))])
  const asked = pick(prng, some.filter((one) => address_of(one) === address))
  return kind === 'socket' ? connects(world, holder, asked)
    : kind === 'body' ? sends_late(world, prng, holder, asked, ends_ms) : asks(world, holder, asked)
}

const ends: Step = {
  name: 'a right ends in the middle of something', weight: 1.5,
  run: async (world, prng) => {
    const ends_ms = prng.between(1, pick(prng, [50, 600, ends_ms_max]))
    const { server } = world
    const holder = await holder_some(world, prng, ends_ms)
    if (holder === null || !world.serving()) return
    const acts: Act[] = []
    for (let left = prng.between(1, acts_max); left > 0; left -= 1) {
      const act = act_some(world, prng, holder, ends_ms)
      if (act !== null) acts.push(act)
      if (prng.chance(0.5)) await settled(world, prng.between(0, Math.ceil(ends_ms / acts_max)))
    }
    await settled(world, ends_ms)
    const name = holder.browser.computer.host.name
    const known = await holder.takes()
    const ended_ms = world.clock.elapsed_ms()
    world.note(`${name} loses its right in the middle of ${acts.length} things: ${known}`)
    await settled(world, closed_ms_max)
    // Without an answer nobody knows, and one that was started anew knows nothing of those before.
    for (const act of acts) act.check(known && world.server === server ? ended_ms : null)
  },
}

export const rights_kit: Kit = { steps: [ends] }
