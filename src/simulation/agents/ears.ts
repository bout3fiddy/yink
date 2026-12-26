// The programs for voice that come with Yink (tools/*.py), which `uv` runs: the ear, by which
// every agent hears recordings, and the one that says when a sentence is over. The line that
// installs Yink fetches `uv` as well, and few people do without it. And the two services that
// hear instead, with the person's own key.

import path from 'node:path'
import { pick_weighted, prng_named } from '../outside/chance'
import { site_add } from '../outside/internet'
import type { Program } from '../outside/program'
import type { Prng } from '../prng'
import type { World } from '../world/world'
import { hears_live } from './hearing'

const uv_chance = 0.8
export const uv_file = (world: World) => `${world.mac.home}/.local/bin/uv`
export const ear_name = 'hear.py'
const sentence_name = 'auto_send.py'
const sentence_port = 7791
// How long without a page before it goes, as it says itself.
const idle_ms_max = 30 * 60_000

export const ear_there = (world: World): boolean =>
  world.mac.files.text(uv_file(world)) !== null

// The place of the ear, as `yink install` writes it to agents.toml: that of the release it is of.
export const ear_file = (world: World): string =>
  path.join(path.dirname(world.mac.real_path(world.place.entry)), '..', 'tools', ear_name)

// Says of each page how long it is quiet, and what it heard. It answers while it still loads.
function sentence_live(world: World, program: Program): void {
  const { random } = program
  const end = () => program.finish({ code: 0, signal: null, error: null })
  if (world.network.port_taken(world.mac.host, sentence_port)) return end()
  const ready_ms = world.clock.elapsed_ms() + random.between(2000, 60_000)
  let asked_ms = world.clock.elapsed_ms()
  world.network.serve(program.place, {
    port: sentence_port, hostname: '127.0.0.1',
    fetch: async (request) => {
      asked_ms = world.clock.elapsed_ms()
      const { page } = await request.json() as { page?: unknown }
      // It throws, and the connection is closed without an answer.
      if (page === undefined) throw new Error('KeyError: page')
      const speaking = random.chance(0.5)
      return Response.json({
        ready: asked_ms >= ready_ms, quiet: speaking ? 0 : random.below(300) / 100, speaking,
        done: speaking ? null : random.below(1000) / 1000,
        words: random.chance(0.5) ? '…' : 'and then',
      })
    },
  })
  const look = () => {
    if (world.clock.elapsed_ms() - asked_ms >= idle_ms_max) end()
    else world.clock.after(30_000, program, look)
  }
  look()
}

function uv_live(world: World, program: Program): void {
  const { argv } = program.options
  const script = argv.at(-1) ?? ''
  if (argv[1] === 'run' && path.basename(script) === sentence_name) {
    return sentence_live(world, program)
  }
  throw program.not_simulated(`uv ${argv.slice(1).join(' ')}`)
}

// A key is taken or not, and now and then the service is not well.
function service_answers(world: World, prng: Prng): Response {
  const status = world.calm ? 200
    : pick_weighted(prng, [[200, 80], [401, 10], [403, 3], [429, 3], [500, 4]] as const)
  return Response.json(status === 200 ? { object: 'list', data: [] } : { error: {} }, { status })
}

export function ears_install(world: World): void {
  const { mac, network } = world
  const prng = prng_named(world.seed, 'voice services')
  site_add(network, 'api.openai.com', 41, () => service_answers(world, prng))
  site_add(network, 'api.groq.com', 42, () => service_answers(world, prng))
  if (!prng_named(world.seed, 'uv').chance(uv_chance)) return
  mac.install(uv_file(world), { live: (program) => uv_live(world, program) })
  mac.install_named(ear_name, { live: (program) => hears_live(world, program) })
}
