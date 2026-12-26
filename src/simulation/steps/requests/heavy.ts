// What takes long: bodies without an end, or that claim to be longer than anything, lists of
// millions and lists in lists, and devices that take nothing they are sent while much is said.
// Each of them is let go in the end, and meanwhile everybody else is answered as always.

import { pick } from '../../outside/chance'
import type { BodyWay } from '../../outside/exchange'
import { tail_name } from '../../outside/tailnet'
import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import { json_of, type Recorded, type World } from '../../world/world'
import { Canvas } from '../../pen/drawing'
import { yours } from '../boards'
import { limits, place_some } from './altered'
import { anew, repeatable } from './anew'
import { pages_compared, pen_draws, pen_ready, pens_of, words_of } from './drawing'
import { address_of, said } from './other_ways'

// Far more than the longest video anybody may send.
const endless_bytes = 200_000_000
const piece_bytes = 1_000_000
// When the disk is slow, everybody waits for that.
const soon_ms_max = 500
const others_ms_max = 5000
// While one request keeps the computer at work for so long, nobody else is served.
const work_ms_max = 2500
// Far more than one page has in hand of what it is told.
const held_bytes_max = 48_000_000
const rule = 'nobody waits for what is long'

// What a list, a text or a number may be made of, over and over.
const units: readonly (readonly [string, string, string])[] = [
  ['[', '1,', '1]'], ['[', '[],', '[]]'], ['[', '{"a":1},', '{}]'], ['[', '"",', '""]'],
  ['{', '"a":1,', '"b":1}'], ['"', '\\u0061', '"'], ['"', '\\n', '"'], ['"', 'é', '"'],
  ['"', ' ', '"'], ['', '[', '1'], ['', '{"a":', '1'], ['', '9', '9'], ['', ' ', '1'],
]

// The request with one thing in it that is very long.
function lengthened(prng: Prng, asked: Recorded, bytes: number): Uint8Array | null {
  const json = json_of(asked.body)
  if (json === null) return null
  const place = place_some(json, prng)
  if (place === null) return null
  const here = 'here it stands'
  place.holder[place.name] = here
  const [open, unit, close] = pick(prng, units)
  const long = open + unit.repeat(Math.ceil(bytes / Buffer.byteLength(unit))) + close
  const ends = unit === '[' ? ']' : unit === '{"a":' ? '}' : ''
  const closed = ends === '' || prng.chance(0.3) ? long
    : long + ends.repeat(Math.ceil(bytes / unit.length))
  return Buffer.from(JSON.stringify(json).replace(JSON.stringify(here), () => closed))
}

const anybody = (world: World, prng: Prng): Browser =>
  prng.chance(0.6) ? yours(world, prng) : pick(prng, world.browsers)

function ways_to_be_long(prng: Prng): BodyWay {
  const gap_ms = prng.below(20)
  const way = { pieces: 1, gap_ms, sized: false, stops: null }
  return pick<BodyWay>(prng, [
    { ...way, endless_bytes },
    { ...way, endless_bytes, sized: true, claims: 50_000_000_000 },
    { ...way, sized: true, claims: 50_000_000_000, stops: { after_pieces: 1, cut_ms: 3600_000 } },
  ])
}

// How long somebody else waits for something small.
async function others_ms(world: World): Promise<number> {
  const from_ms = world.clock.elapsed_ms()
  const { ok } = await world.stage.ask('/api/sessions')
  return ok ? world.clock.elapsed_ms() - from_ms : Infinity
}

const without_end: Step = {
  name: 'something without an end is sent', weight: 0.4, calm: true,
  run: async (world, prng) => {
    const all = world.asked.filter(({ method }) => method !== 'GET' && method !== 'HEAD')
    if (all.length === 0 || !world.serving()) return
    const address = pick(prng, [...new Set(all.map(address_of))])
    const asked = pick(prng, all.filter((one) => address_of(one) === address))
    const browser = anybody(world, prng)
    // What stands before the board in a private network is simulated to take a body whole.
    if (new URL(browser.origin).hostname === tail_name) return
    if (await others_ms(world) > soon_ms_max) return
    const { server } = world
    let all_taken = false
    const way = { ...ways_to_be_long(prng), on_all_taken: () => void (all_taken = true) }
    const start = Buffer.from(asked.body ?? '{"a":"')
    const body = Buffer.alloc(piece_bytes, 'a')
    // It begins as one that is right.
    start.subarray(0, start.length - 1).copy(body)
    const type = asked.headers['content-type']
    const answered = browser.ask(asked.path, { method: asked.method, body, way,
      ...(type !== undefined && { headers: { 'content-type': type } }) })
    await settled(world, 200)
    const ms = await others_ms(world)
    if (world.calm && server === world.server && ms > others_ms_max) {
      world.finding(rule, `others wait for: ${address}`,
        `While ${address} went on, somebody else’s request took ${ms} ms.`, JSON.stringify(way))
    }
    const { status, error } = await answered
    world.note(`without an end: ${browser.person.name} ${address} ${JSON.stringify(way)}: ${
      status} ${error ?? ''}`)
    if (!all_taken) return
    world.finding(rule, `read without an end: ${address}`,
      `${address} took ${endless_bytes / 1e6} MB, and nobody looked at how much it is.`,
      JSON.stringify(way))
  },
}

const very_long: Step = {
  name: 'something very long is sent', weight: 0.7, calm: true,
  run: async (world, prng) => {
    if (!world.serving()) return
    const one = await repeatable(world, prng)
    if (one === null) return
    const { asked } = one
    const address = address_of(asked)
    const bytes = pick(prng, limits.filter((some) => some > 1000 && some < 3_000_000))
    // Some of it is taken: it is a request of its own then.
    const next = anew(world, prng, asked)
    const body = lengthened(prng, next, prng.chance(0.5) ? bytes - 200 : bytes)
    if (body === null) return one.ends()
    const { clock, server } = world
    let most_ms = 0
    clock.on_ran = (owner, cpu_ms) => {
      if (owner === server) most_ms = Math.max(most_ms, cpu_ms)
    }
    const answer = await one.asks({ ...asked, body })
    await settled(world, 500)
    clock.on_ran = null
    one.ends()
    world.note(`very long: ${address}, ${body.length} bytes: ${said(answer)}`)
    if (most_ms < work_ms_max) return
    world.finding(rule, `one request keeps the board at work: ${address}`,
      `The board worked for seconds at one request of ${body.length} bytes to ${address}.`,
      `${Math.round(most_ms)} ms; ${Buffer.from(body).toString('utf8', 0, 600)}`)
  },
}

type Held = NonNullable<ReturnType<World['network']['bytes_held']>>
function held_too_much(world: World, { bytes, url, to }: Held, what: string): boolean {
  if (bytes < held_bytes_max) return false
  const address = url.replace(/^\w+:\/\/[^/]*|\?.*/g, '')
  world.finding('nothing piles up', `held for one who takes nothing: ${address}`,
    'The board goes on keeping what it tells somebody who takes nothing of it.',
    `${bytes} bytes for ${to.host.name}, ${what}`)
  return true
}

const said_max = 120
const asks_ms_max = 500
const takes_nothing: Step = {
  name: 'a device takes nothing it is sent', weight: 0.5, calm: true,
  run: async (world, prng) => {
    const away = world.browsers.filter(({ computer, program }) =>
      computer !== world.mac && !program.gone)
    if (away.length === 0 || !world.serving()) return
    const { host } = pick(prng, away).computer
    if (host.reach !== 'up') return
    const one = await repeatable(world, prng)
    if (one === null) return
    world.network.reach_set(host, 'hung')
    let most = 0
    for (let left = prng.between(20, said_max); left > 0; left -= 1) {
      // Whoever asks may sit at that very device, and is not waited for then.
      await Promise.race([one.asks(anew(world, prng, one.asked)), settled(world, asks_ms_max)])
      const held = world.network.bytes_held()
      if (held !== null && held.bytes > most) most = held.bytes
      if (held !== null && held_too_much(world, held, address_of(one.asked))) break
      await settled(world, prng.below(300))
    }
    one.ends()
    world.note(`${host.name} took nothing while ${address_of(one.asked)} went on: ${most} bytes`)
    world.network.reach_set(host, 'up')
    await settled(world, 3000)
  },
}

// One draws on and on in a long text, while another who is on the same board takes nothing of it.
const drawn_bytes = 400_000
const drawn_times_max = 200
const much_drawn: Step = {
  name: 'much is drawn while a device takes nothing', weight: 0.2, calm: true,
  run: async (world, prng) => {
    const hand = pen_ready(world, prng)
    if (hand === null || hand.guest !== null) return
    const others = pens_of(world).there().filter(({ board, browser: { computer } }) =>
      board === hand.board && computer !== hand.browser.computer && computer !== world.mac &&
      computer.host.reach === 'up')
    if (others.length === 0) return
    const { host } = pick(prng, others).browser.computer
    const canvas = new Canvas(hand, prng, words_of(world, prng, hand), true)
    const shape = canvas.shape('frame', { w: 320, h: 180, name: '', color: 'black' })
    const name = canvas.words('shape', 60)
    world.network.reach_set(host, 'hung')
    let most = 0
    const gap_ms = prng.between(20, 150)
    for (let left = prng.between(1, drawn_times_max); left > 0 && hand.there; left -= 1) {
      const long = name + `${left % 10}`.repeat(drawn_bytes)
      hand.draw([{ ...shape, props: { ...shape.props, name: long } }])
      await settled(world, gap_ms)
      const held = world.network.bytes_held()
      most = Math.max(most, held?.bytes ?? 0)
      if (held === null || held.bytes < most || held_too_much(world, held, 'drawing')) break
    }
    world.note(`${host.name} took nothing of what ${hand.name} drew: ${most} bytes`)
    const goes = { put: [], remove: [shape.id] }
    if (hand.there) await pen_draws(world, hand, 'a long text goes', goes)
    world.network.reach_set(host, 'up')
    await settled(world, 3000)
    await pages_compared(world, hand.board)
  },
}

export const heavy_steps: readonly Step[] = [without_end, very_long, takes_nothing, much_drawn]
