// Questions that are given up before their answer is there. A page asks very many as it opens, some
// of which wait until something changes, and gives most of them up as the person goes on. None of
// them stands in the way of the next one, however the device reaches the computer.

import { pick } from '../../outside/chance'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { yours } from '../boards'
import { guests_in } from '../people'

const counts = [3, 12, 40, 90, 150] as const
const given_up_ms_max = 4000
const answered_ms_max = 15_000
const line_ms = 1000

// What they asked before in this run and changes nothing.
function questions(world: World, by: unknown): string[] {
  const plain = world.asked.filter((one) => one.by === by && one.method === 'GET' &&
    one.path.startsWith('/api/') && one.headers.authorization === undefined &&
    one.headers.upgrade === undefined)
  return [...new Set(plain.map(({ path }) => path))]
}

const given_up: Step = {
  name: 'very many questions are given up', weight: 1, calm: true,
  run: async (world, prng) => {
    const { clock, calm } = world
    const guests = calm ? [] : guests_in(world)
    const browser = guests.length > 0 && prng.chance(0.4) ? pick(prng, guests) : yours(world, prng)
    const paths = questions(world, browser.person)
    if (paths.length === 0 || browser.program.gone) return
    const count = pick(prng, counts)
    for (let left = count; left > 0; left -= 1) {
      const over = new AbortController()
      const reads = prng.chance(0.5)
      void browser.stream(pick(prng, paths), { signal: over.signal })
        .then((answer) => reads ? answer.arrayBuffer() : null).catch(() => {})
      const ms = prng.chance(0.3) ? 0 : prng.between(1, given_up_ms_max)
      clock.after(ms, browser.program, () => over.abort())
      if (prng.chance(0.2)) await settled(world, prng.below(50))
    }
    await settled(world, prng.below(given_up_ms_max))
    const { server } = world
    const asked_ms = clock.elapsed_ms()
    let answer = await browser.ask('/api/sessions')
    // Without a line to the computer a page makes one first, and asks then.
    while (answer.unmet === true && clock.elapsed_ms() - asked_ms <= answered_ms_max) {
      await settled(world, line_ms)
      answer = await browser.ask('/api/sessions')
    }
    const { status, error } = answer
    const ms = clock.elapsed_ms() - asked_ms
    world.note(`${browser.computer.host.name} gives up ${count} questions, and the next: ${
      status} after ${ms} ms`)
    if (!calm || server !== world.server || (status !== 0 && ms <= answered_ms_max)) return
    world.finding('nobody waits for what is long', 'a question waits for those given up',
      `After ${count} questions were given up, the next one of the same device was ${
        status === 0 ? 'not answered' : `answered after ${ms} ms`}.`,
      `${browser.computer.host.name} at ${browser.origin}: ${status} ${error ?? ''}`)
  },
}

export const given_up_steps: readonly Step[] = [given_up]
