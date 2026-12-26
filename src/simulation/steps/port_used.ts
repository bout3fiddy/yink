// Yink is stopped, and another program of the person's takes the port it had, as a server of
// another project does. Yink says so. Once the other program is gone, Yink is where it was.

import type { Owner } from '../outside/clock'
import type { Program } from '../outside/program'
import type { Prng } from '../prng'
import { settled } from '../world/run'
import type { Step } from '../world/step'
import type { World } from '../world/world'
import { port } from '../yink/install'

const long_ms_max = 60_000

function other_serves(world: World): () => void {
  const { mac: { host }, network } = world
  let gone = false
  const owner: Owner = { get gone() { return gone }, enter: (run) => run() }
  network.serve({ host, owner }, {
    port, fetch: () => new Response('Cannot find that here.\n', { status: 404 }),
  })
  return () => {
    gone = true
    network.owner_gone(owner)
  }
}

async function started_beside(world: World, prng: Prng): Promise<void> {
  const named = prng.chance(0.6)
  const args = ['start', '--no-open', ...(named ? ['--port', String(port)] : [])]
  const { code, out, err } = await world.command(args)
  world.note(`${args.join(' ')}, the port is taken: ${code} ${(err || out).trim().slice(0, 200)}`)
  if (named && code === 0) {
    world.finding('what was asked for is done', 'started on a port another program has',
      'Yink says that it started on a port another program has.', out)
  }
  await settled(world, prng.below(long_ms_max))
  if (code === 0) await world.command(['stop'])
}

export const port_used: Step = {
  name: 'another program takes the port while Yink is stopped', weight: 0.4, calm: true,
  run: async (world, prng) => {
    if (!world.serving() || world.installing) return
    world.wanted = false
    await world.command(['stop'])
    if (!world.serving() && !world.network.port_taken(world.mac.host, port)) {
      const ends = other_serves(world)
      world.heals.push(ends)
      // Another step may have the board started meanwhile, as after a power cut: that is not tried.
      const starts = ({ name, parent }: Program) => name === 'board' && parent === null && ends()
      world.starting.add(starts)
      await started_beside(world, prng)
      world.starting.delete(starts)
      ends()
    }
    world.board_start_again()
  },
}
