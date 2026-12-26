// Yink is updated, goes back to an earlier release and returns. As its own pages say, boards and
// settings stay as they were, whichever release runs.

import { pick, prng_named } from '../outside/chance'
import type { Browser } from '../world/browser'
import type { Prng } from '../prng'
import { calm, differences, told, type Looked } from '../world/checks'
import { gone_with_program } from '../world/moves'
import { key_of } from '../world/findings'
import { settled, waited, type Check, type Kit } from '../world/run'
import type { Step } from '../world/step'
import { places_open } from '../world/unfinished'
import { view_of, type View } from '../world/views'
import type { World } from '../world/world'
import { older, version, version_after } from '../yink/version'
import { own_asks } from './asks_own'
import { boards_kit } from './boards'
import { people_kit } from './people'
import { drawing_kit } from './requests/drawing'

// How many runs begin on an earlier release, and how often a quiet time goes back to one.
const older_chance = 0.25
const back_chance = 0.08
// Whether one that begins on an earlier release goes over another one on its way to this.
const over_another_chance = 0.4
const rests_max = 8
const rest_ms = 60_000
// The one Yink says people can go back to.
const kept_back = '1.13.0'
// Fetching, stopping, starting and putting back, each with its own patience.
const update_ms_max = 5 * 60_000
// An update that was stopped is taken to go on for as long.
const stuck_ms = 11 * 60_000
// The copy an earlier release reads follows a change so long after.
const copied_ms = 6000

// Said of the release itself, or where its page is.
const of_the_release = [...gone_with_program, /^\/api\/update /,
  /^\/api\/(settings|status) version$/, /^\/api\/pairing (url|modules)\b/,
  /^\/api\/status draw_url$/,
  // Which answers still wait for the person each release works out by a rule of its own
  // (`gone_on_from` in `src/shared/board_asks.ts`).
  /^\/api\/latest asks # (state|yes)$/]

// What any release knows how to do.
const plain_steps = [boards_kit, people_kit, drawing_kit].flatMap(({ steps }) => steps ?? [])
  .filter((step) => step.calm && !/second time/.test(step.name))

// As the person types it. What it says when it did not do so is a finding of its own.
async function updated(world: World, to: string, ...named: string[]): Promise<boolean> {
  const from = world.release()
  let { code, out, err } = await world.command(['update', ...named])
  if (/already running/.test(out)) {
    await settled(world, stuck_ms)
    ;({ code, out, err } = await world.command(['update', ...named]))
  }
  await waited(world, () => world.serving(), update_ms_max)
  world.note(`from ${from} to ${to}: ${code}, now ${world.release()}`)
  if (code === 0 && world.release() === to && world.serving()) return true
  // An update that somebody holds up holds up the next.
  if ([...world.mac.programs.values()].some(({ stands_still }) => stands_still)) return false
  const ways = [from, to].map((one) => older(one, version) ? one : 'this').join(' to ')
  const why = out.split('\n').find((line) => line !== '' && !line.startsWith('Updating '))
  world.finding('the rest keeps working', `update from ${ways}: ${key_of(why ?? err)}`,
    `Yink could not be brought from ${from} to ${to}, with nothing wrong.`,
    `ended with ${code}, the release is ${world.release()}\n${out}\n${err}\n${
      world.server?.printed.err.slice(-2000)}`, !older(to, version))
  return false
}

const names_in = (value: unknown, names = new Set<string>()): Set<string> => {
  if (typeof value !== 'object' || value === null) return names
  for (const [name, inner] of Object.entries(value)) names_in(inner, names.add(name))
  return names
}

// What two releases both speak of. A field only one of them has is a change of how it is said, and
// so is how much of a text is shown. Numbers by which Yink knows a thing are told to nobody.
function in_common(world: World, was: View, now: View): View {
  const kept = (value: unknown, names: Set<string>): unknown => {
    if (typeof value === 'string') {
      const words = world.marks.in(value).map(({ word }) => word)
      return words.length > 0 ? words.join(' ') : value
    }
    if (typeof value !== 'object' || value === null) return value
    if (Array.isArray(value)) return value.map((one) => kept(one, names))
    return Object.fromEntries(Object.entries(value)
      .filter(([name]) => names.has(name) || /[0-9a-f]{8}|^default$/.test(name))
      .filter(([name]) => !name.endsWith('_id'))
      .map(([name, inner]) => [name, kept(inner, names)]))
  }
  return view_of(was, [...was].flatMap(([at, value]) =>
    now.has(at) ? [[at, kept(value, names_in(now.get(at)))]] : []))
}

function same_said(world: World, was: View, now: View, words: string, key: string): void {
  const [before, after] = own_asks(world, was, now)
  differences(world, in_common(world, before, after), in_common(world, after, before),
    { words, key, exempt: of_the_release, others: true })
}

// The person's own page is loaded anew, the board has its address on the internet again, and every
// device has a line to the board that runs now: the one it had goes with the board of before.
async function page_again(world: World): Promise<void> {
  await world.stage.open('/')
  await world.roads?.reached()
}

// What everybody is told once the agents are done with what they were asked, or do not end it.
async function told_at_rest(world: World): Promise<View> {
  await settled(world, copied_ms)
  let said = await told(world)
  for (let count = 0; count < rests_max && places_open(said).length > 0; count += 1) {
    await settled(world, rest_ms)
    said = await told(world)
  }
  return said
}

// What people do on an earlier release: first what any knows how to do, so that there are boards,
// devices and guests, and then all this run has. What an earlier one does not know yet it refuses.
async function used(world: World, prng: Prng, { calm_steps }: Looked): Promise<void> {
  const own = versions_kit.steps ?? []
  const all = calm_steps.filter((step) => !own.includes(step))
  // What tries very much at once takes long, and leaves all kinds of things behind.
  const [much, single] = [true, false].map((wanted) =>
    all.filter(({ calm: often }) => (typeof often === 'number') === wanted)) as [Step[], Step[]]
  await calm(world, prng, plain_steps, prng.between(2, 15))
  if (prng.chance(0.8)) await calm(world, prng, single, prng.between(2, 30))
  if (prng.chance(0.5)) await calm(world, prng, much, prng.between(1, 3))
}

// An update of its time: the newest release was the one after. Those up to 1.13.0 were put over
// the one before by an install line of their own, which is not simulated.
async function updated_then(world: World, to: string): Promise<void> {
  const { newest } = world
  world.newest = to
  if (to.startsWith('1.')) {
    world.note(`the install line of its time puts ${to} over ${world.release()}`)
    const { server } = world
    server?.signal('SIGTERM')
    await waited(world, () => server?.gone !== false, update_ms_max)
    world.release_set(to)
    world.board_start_again()
    await waited(world, () => world.serving(), update_ms_max)
  } else await updated(world, to)
  world.newest = newest
}

// Some runs begin on a release of before, and are brought to this one with something on it, at once
// or over one in between.
async function begin(world: World, looked: Looked): Promise<void> {
  if (!older(world.release(), version)) return
  const prng = prng_named(world.seed, 'an older release')
  await used(world, prng, looked)
  const between = world.packs.releases.old.filter((one) => older(world.release(), one))
  if (between.length > 0 && prng.chance(over_another_chance)) {
    const next = pick(prng, between)
    await told_at_rest(world)
    await updated_then(world, next)
    if (!world.serving()) return
    await page_again(world)
    await used(world, prng, looked)
  }
  const from = world.release()
  if (!older(from, version)) return
  await settled(world, copied_ms)
  // What the earlier one did wrong until now is its own.
  await world.slots.check()
  world.sightings_check()
  await world.roads?.linked()
  const was = await told_at_rest(world)
  if (!(await updated(world, version))) return
  await page_again(world)
  const now = await told(world)
  same_said(world, was, now, `Yink was updated from ${from}`, `update from ${from}`)
}

function setup(world: World): void {
  const prng = prng_named(world.seed, 'which release')
  const { old } = world.packs.releases
  if (old.length > 0 && prng.chance(older_chance)) world.release_set(pick(prng, old))
}

const yink_updated: Step = {
  name: 'Yink is updated', weight: 0.4, calm: true,
  run: async (world, prng) => {
    const { calm: nothing_wrong } = world
    if (world.installing) return
    const from = world.release()
    const to = world.newest = version_after(world.newest)
    const was = nothing_wrong ? await told(world) : null
    const device = [...world.paired].find(({ program }) => !program.gone)
    if (device !== undefined && prng.chance(0.5)) await pressed(world, device, to)
    else if (nothing_wrong) await updated(world, to)
    else await world.command(['update'])
    if (was === null || world.release() !== to) return
    await waited(world, () => world.serving(), update_ms_max)
    await page_again(world)
    const now = await told(world)
    if (older(from, version)) same_said(world, was, now, 'Yink was updated', 'an update changes')
    else {
      differences(world, was, now,
        { words: 'Yink was updated', key: 'an update changes', exempt: of_the_release,
          others: true })
    }
  },
}

// The computer reaches its own network and nothing beyond, or gets no answer from there.
const internet_gone: Step = {
  name: 'the internet is gone for a while', weight: 0.3,
  run: (world, prng) => {
    const reach = pick(prng, ['down', 'hung'] as const)
    const for_ms = prng.between(100, prng.chance(0.7) ? 60_000 : 5 * 3600_000)
    world.note(`the internet is ${reach} for ${for_ms} ms`)
    for (const site of world.sites) world.network.reach_set(site, reach)
    world.clock.after(for_ms, null, () => {
      for (const site of world.sites) world.network.reach_set(site, 'up')
    })
  },
}

// From Settings, on a paired device: no other page may.
async function pressed(world: World, device: Browser, to: string): Promise<void> {
  const there = () => world.release() === to && world.serving()
  for (let count = 0; count < 2 && !there(); count += 1) {
    if (count > 0) await settled(world, stuck_ms)
    const answer = await device.ask('/api/update', { json: {} })
    world.note(`update to ${to} is pressed: ${answer.status} ${
      answer.json?.state ?? answer.error ?? answer.text.slice(0, 200)}`)
    if (!world.calm) return
    await waited(world, there, update_ms_max)
  }
  if (there()) return
  const said = await world.stage.ask('/api/update')
  world.finding('the rest keeps working', 'update from Settings',
    `Yink was not updated to ${to} from Settings, with nothing wrong.`,
    `${said.text.slice(0, 1000)}\n${world.server?.printed.err.slice(-2000)}`)
}

const way_back: Check = async (world, prng) => {
  if (!world.packs.releases.old.includes(kept_back) || !prng.chance(back_chance)) return
  if (world.wrong !== null || !world.serving()) return
  const was = await told_at_rest(world)
  const { agents_did } = world
  const back = await updated(world, kept_back, kept_back)
  if (!back && !world.release_older()) return
  await page_again(world)
  const there = await told(world)
  const works = prng.chance(0.5)
  if (works) {
    await calm(world, prng, plain_steps, prng.between(1, 4))
    await settled(world, copied_ms)
    await world.slots.check()
  }
  if (!(await updated(world, world.newest))) return
  await page_again(world)
  same_said(world, was, there, `Yink went back to ${kept_back}`, `back to ${kept_back}`)
  if (works) return
  const again = await told(world)
  if (world.agents_did > agents_did) return
  differences(world, was, again, {
    words: `Yink went back to ${kept_back} and returned`, key: 'back and again',
    exempt: of_the_release, others: true,
  })
}

export const versions_kit: Kit = {
  setup, begin, steps: [yink_updated, internet_gone], checks: [way_back],
}
