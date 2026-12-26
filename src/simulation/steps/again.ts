// After a failure the same can be done again, two at once are done once, and nothing stays under
// way with no program behind it: anything that has Yink start a program is done while something
// becomes of that program (world/fate.ts), by one or by two at the same moment, and then again.

import { pick, prng_named } from '../outside/chance'
import type { Prng } from '../prng'
import { told } from '../world/checks'
import { Fate, of_yink, signals_watch } from '../world/fate'
import { place_key } from '../world/moves'
import { settled, waited, type Kit } from '../world/run'
import type { Step } from '../world/step'
import type { World } from '../world/world'
import { carried_steps } from './agents/carried'
import { flow_steps } from './agents/flows'
import { life_steps } from './agents/life'
import { receiver_steps } from './agents/receivers'
import { spoken_steps } from './requests/spoken'
import { versions_kit } from './versions'

// These have none started.
const starts_none = /ticked|thinks is chosen|is ended|looks how/
// All that has Yink start programs.
const all: readonly Step[] = [
  ...life_steps, ...flow_steps, ...receiver_steps, ...carried_steps, ...spoken_steps,
].filter(({ calm, name }) => calm && !starts_none.test(name))
// What becomes of an update from an earlier release is that one's own.
const with_updates = [...all, ...(versions_kit.steps ?? []).filter(({ calm }) => calm)]
const asked_ms_max = 15 * 60_000
// The programs are gone for so long, and what they did is known to be over.
const known_ms = 4 * 60_000
// As long as the slowest of them, an update, may take.
const slowest_ms = 10 * 60_000
const states = ['starting', 'updating', 'installing', 'waking', 'downloading']

// Where it is said that something goes on.
function under_way(value: unknown, at = ''): string[] {
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([name, inner]) => {
    const place = `${at} ${name}`
    if (states.includes(name) && typeof inner === 'string') return [place]
    if (/^(state|phase|status)$/.test(name) && states.includes(String(inner))) return [place]
    return under_way(inner, place)
  })
}

async function under_way_check(world: World, step: Step, since_ms: number): Promise<void> {
  const works = () => !world.serving() || [...world.mac.programs.values()].some((program) =>
    program.started_ms >= since_ms && program !== world.server && of_yink(program))
  if (works()) return
  const read = async () => {
    const view = new Map(await told(world))
    view.set('/api/update', (await world.stage.ask('/api/update')).json)
    return { view, places: [...view].flatMap(([address, said]) => under_way(said, address)) }
  }
  if ((await read()).places.length === 0) return
  await settled(world, slowest_ms)
  if (works()) return
  const { view, places } = await read()
  for (const place of places) {
    world.finding('every request ends', `stays under way: ${place_key(place)}`,
      `${place_key(place)} goes on, and no program is there that does it.`,
      `after “${step.name}”\n${JSON.stringify(view.get(place.split(' ')[0]!)).slice(0, 1500)}`)
  }
}

const again: Step = {
  name: 'something becomes of a program as it is started', weight: 3, calm: true,
  run: async (world: World, prng: Prng) => {
    const step = pick(prng, world.release_older() ? all : with_updates)
    const seed = prng.below(2 ** 32)
    const once = async () => step.run(world, prng_named(seed, step.name))
    const { calm } = world
    world.much_went_on = true
    world.note(`${step.name}, while something becomes of its program`)
    world.calm = false
    const since_ms = world.clock.elapsed_ms()
    const fate = new Fate(world, prng)
    let state: 'waiting' | 'done' = 'waiting'
    const twice = prng.chance(0.3)
    const asked = Promise.all(twice ? [once(), once()] : [once()]).then(() => state = 'done')
    if (!calm) return void asked.then(() => fate.over())
    await waited(world, () => state === 'done', asked_ms_max)
    const met = await fate.over()
    await settled(world, known_ms)
    await waited(world, () => world.serving(), asked_ms_max)
    world.calm = calm
    if (!met || !world.serving()) return
    await under_way_check(world, step, since_ms)
    world.note(`again: ${step.name}`)
    await once()
  },
}

export const again_kit: Kit = { setup: signals_watch, steps: [again] }
