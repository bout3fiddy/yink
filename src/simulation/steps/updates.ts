// Updates that do not go straight on: one that is asked for though there is none, by a name that
// is no release, by several at once, or stopped half way, and places on the internet that answer
// otherwise than Yink expects.

import { pick, prng_named } from '../outside/chance'
import type { Prng } from '../prng'
import type { Kit } from '../world/run'
import type { Step } from '../world/step'
import { odd_value } from '../world/words'
import type { World } from '../world/world'
import { version_after } from '../yink/version'
import { nothing_changes } from './agents/limits'

const stopped_ms_max = 40_000
const script_bytes = 2 ** 20 * 3

function odd_words(prng: Prng): string[] {
  const one = odd_value(prng)
  const text = (typeof one === 'string' ? one : JSON.stringify(one) ?? '').replaceAll('\0', '')
  return pick<string[]>(prng, [[text.slice(0, 2000)], ['latest'], ['v2.0'], ['1.13.0', 'now'],
    ['--force'], ['../1.13.0'], ['']])
}

// There is nothing to do, or nothing that can be done: all stays as it is, and it says why.
const nothing_to_update: Step = {
  name: 'an update is asked for where there is none', weight: 0.4, calm: true,
  run: async (world, prng) => {
    if (world.installing || !world.serving() || world.release_older()) return
    const release = world.release()
    const newest = release === world.newest
    const kind = pick(prng, newest ? ['the newest', 'this one', 'a wrong name']
      : ['this one', 'a wrong name'])
    const words = kind === 'the newest' ? [] : kind === 'this one' ? [release] : odd_words(prng)
    const about = `yink update ${words.join(' ')}`.slice(0, 300)
    const asks = async () => {
      const { code, out, err } = await world.command(['update', ...words])
      world.note(`${about}: ${code} ${out.trim().slice(0, 200)}`)
      // One that was stopped half way is taken for one that goes on, for some minutes.
      if (world.calm && !/already running/.test(out + err)) {
        const ok = (code === 0) === (kind !== 'a wrong name') && out.trim() + err.trim() !== ''
        world.works(`say that there is no update, for ${kind}`, { ok, status: code ?? 0,
          text: `${about}\n${out}\n${err}` })
      }
      return true
    }
    if (!world.calm) return void await asks()
    await nothing_changes(world, 'update', about, asks)
    if (world.release() === release) return
    world.finding('the rest keeps working', 'updated though there was nothing to update',
      `Yink is another release after ${kind} was asked for.`, about)
  },
}

// Somebody in a terminal, somebody in another, and one at a page. Some are stopped on the way.
const several: Step = {
  name: 'several ask for an update at once', weight: 0.3,
  run: async (world, prng) => {
    if (world.installing || world.release_older()) return
    if (prng.chance(0.7)) world.newest = version_after(world.newest)
    for (let left = prng.between(2, 4); left > 0; left -= 1) {
      const from_ms = prng.chance(0.6) ? prng.below(50) : prng.below(stopped_ms_max)
      world.clock.after(from_ms, null, () => void asked_once(world, prng))
    }
  },
}

async function asked_once(world: World, prng: Prng): Promise<void> {
  if (prng.chance(0.3)) {
    const browser = pick(prng, world.browsers)
    const { status } = await browser.ask('/api/update', { json: {} })
    return world.note(`an update is pressed: ${status}`)
  }
  const before = new Set(world.mac.programs.keys())
  const done = world.command(['update'])
  const program = [...world.mac.programs].find(([pid]) => !before.has(pid))?.[1]
  if (prng.chance(0.3)) {
    world.clock.after(prng.between(1, stopped_ms_max), null, () =>
      program?.signal(pick(prng, ['SIGINT', 'SIGTERM', 'SIGKILL'])))
  }
  const { code, out } = await done
  world.note(`one of several updates: ${code} ${out.trim().slice(0, 200)}`)
}

// Too many ask them, they are being mended, or a wall before them answers with a page of its own.
const places_answer_otherwise: Step = {
  name: 'the places of the releases answer otherwise for a while', weight: 0.4,
  run: (world, prng) => {
    const status = pick(prng, [200, 200, 403, 404, 429, 500, 503])
    const body = pick(prng, ['', '<!doctype html><title>Sign in</title>', 'x'.repeat(script_bytes)])
    const for_ms = prng.between(1000, 10 * 60_000)
    world.note(`the places of releases answer ${status}, ${body.length} bytes, for ${for_ms} ms`)
    world.sites_say = () => new Response(body, { status })
    world.clock.after(for_ms, null, () => world.sites_say = null)
  },
}

// The place where the releases lie may have another name since, as such places allow: the old one
// sends whoever asks to the new one.
function setup(world: World): void {
  world.releases_moved = prng_named(world.seed, 'where the releases lie').chance(0.15)
  world.heals.push(() => world.sites_say = null)
}

export const updates_kit: Kit = {
  setup, steps: [nothing_to_update, several, places_answer_otherwise],
}
