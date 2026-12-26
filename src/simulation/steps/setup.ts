// What the person does with Yink by hand, in a terminal of the computer: they set it up, stop and
// start it, and pair a device from there.

import path from 'node:path'
import { ear_there } from '../agents/ears'
import { pick, prng_named } from '../outside/chance'
import type { Prng } from '../prng'
import type { Kit } from '../world/run'
import { settled } from '../world/run'
import type { Step } from '../world/step'
import type { World } from '../world/world'
import { port } from '../yink/install'
import { device_comes, device_opens } from './people'
import { port_used } from './port_used'

// How many computers have no agents set up when a run begins, and how many of those people set them
// up at once.
const bare_chance = 0.3
const at_once_chance = 0.75
// It waits so long for a way to the board from the internet.
const start_ms_max = 20_000

// What each answer to "How much may agents do without asking you first?" means, as it says itself.
const answers: Record<string, string> = { '': 'auto', 1: 'auto', 2: 'ask', 3: 'never-ask' }
const answers_other = ['4', '0', 'yes', 'maybe', '1 2', '-1', '２']
const asked_max = 3
const flags = ['auto', 'ask', 'never-ask'] as const

const agents_file = ({ mac }: World) => `${mac.home}/.config/tldraw-sync/agents.toml`

// Which way of asking is meant by what was typed: the first answer that is one, of the few that
// are asked for, and the way it suggests without one.
function typed_meant(typed: readonly string[] | undefined): string {
  const lines = (typed ?? []).slice(0, asked_max).map((line) => answers[line.trim()])
  return lines.find((meant) => meant !== undefined) ?? 'auto'
}

async function set_up(world: World, prng: Prng): Promise<void> {
  const { mac: { files } } = world
  const before = files.text(agents_file(world))
  const given = prng.chance(0.4) ? pick(prng, flags) : null
  const typed = prng.chance(0.15) ? undefined : Array.from({ length: prng.below(4) }, () =>
    `${pick(prng, prng.chance(0.7) ? Object.keys(answers) : answers_other)}\n`)
  const wanted = given ?? typed_meant(typed)
  const asked_ms = world.clock.elapsed_ms()
  const voice = prng.chance(0.4) ? voice_chosen(world, prng) : null
  const heard = files.text(voice_file(world))
  const args = ['install', ...(given === null ? [] : ['--permissions', given]),
    ...(voice === null ? [] : ['--voice', voice.hear])]
  const { code, out, err } = await world.command(args, null, typed, voice?.env)
  world.note(`${args.join(' ')}, ${typed === undefined ? 'no terminal' : `typed ${
    JSON.stringify(typed)}`}: ${code}`)
  world.works('set Yink up by hand', { ok: code === 0, status: code ?? 0, text: err || out })
  if (world.calm && code === 0) set_up_judged(world, before, files.text(agents_file(world)), wanted)
  // Any setting that was not there yet is made with it.
  world.much_went_on = true
  if (world.calm && code === 0) voice_judged(world, heard, voice?.hear ?? 'here')
  if (code === 0 && prng.chance(0.5)) await device_from(world, prng, out, asked_ms)
}

const voice_file = ({ mac }: World) => `${mac.home}/.config/tldraw-sync/voice.toml`

// Where recordings are to be heard, as the line that installs Yink hands on what it asked.
function voice_chosen(world: World, prng: Prng): { hear: string; env: Record<string, string> } {
  const hear = pick(prng, ['here', 'here', 'openai', 'groq'])
  if (hear === 'here') return { hear, env: {} }
  const key = `sk-${Array.from({ length: 4 }, () =>
    prng.below(2 ** 32).toString(36).padStart(7, '0')).join('')}`
  world.secret(key, 'key of a voice service', world.you)
  return { hear, env: { YINK_VOICE_KEY: key } }
}

// Asked only where a program here can hear, and once: what was chosen before stays.
function voice_judged(world: World, before: string | null, wanted: string): void {
  if (!ear_there(world)) return
  const after = world.mac.files.text(voice_file(world))
  const well = before === null ? after?.includes(`\nhear = "${wanted}"\n`) : after === before
  if (well) return
  world.finding('what was asked for is done', 'setting up hears otherwise than chosen',
    `Recordings were to be heard by “${wanted}”, or as was chosen before, and are not.`,
    `was ${before}\nis ${after}`)
}

// A file that was there is the person's own. A new one asks as they chose.
function set_up_judged(
  world: World, before: string | null, after: string | null, wanted: string,
): void {
  if (before !== null) {
    if (after === before) return
    world.finding('what was saved stays saved', 'setting up changes agents.toml',
      'Setting Yink up again changed what the person had chosen for their agents.',
      `was ${before}\nis ${after}`)
    return
  }
  const ways = [...(after ?? '').matchAll(/^permissions = "([^"]*)"/gm)].map(([, way]) => way)
  if (ways.length > 0 && ways.every((way) => way === wanted)) return
  world.finding('what was asked for is done', 'setting up asks otherwise than chosen',
    `Agents were to be set up as “${wanted}”, and are not.`, String(after))
}

// The address it printed is opened on a new device.
async function device_from(
  world: World, prng: Prng, printed: string, asked_ms: number,
): Promise<void> {
  const url = /https?:\/\/\S*[?&]device=\S+/.exec(printed)?.[0]
  if (url !== undefined) {
    await device_comes(world, prng, (browser) => device_opens(world, browser, url, asked_ms))
  } else if (world.calm) {
    world.finding('what was asked for is done', 'no address to pair with',
      'A command that pairs a device printed no address to open on it.', printed)
  }
}

const set_up_again: Step = { name: 'Yink is set up by hand', weight: 0.4, calm: true, run: set_up }

const paired_from_terminal: Step = {
  name: 'a device is paired from a terminal', weight: 0.4, calm: true,
  run: async (world, prng) => {
    if (!world.serving()) return
    const asked_ms = world.clock.elapsed_ms()
    const { code, out, err } = await world.command(['pair'])
    world.works('pair from a terminal', { ok: code === 0, status: code ?? 0, text: err || out })
    if (code === 0) await device_from(world, prng, out, asked_ms)
  },
}

// Whoever stops it starts it again when they want it back, and may start it when it runs.
const stopped_and_started: Step = {
  name: 'Yink is stopped and started by hand', weight: 0.6, calm: true,
  run: async (world, prng) => {
    if (!world.serving() || world.installing) return
    if (prng.chance(0.7)) {
      world.wanted = false
      const { code, out, err } = await world.command(['stop'])
      world.works('stop Yink', { ok: code === 0, status: code ?? 0, text: err || out })
      if (world.calm && code === 0 && world.serving()) {
        world.finding('what was asked for is done', 'stopped, and it runs',
          '`yink stop` says that Yink is stopped, and it still runs.', out)
      }
      await settled(world, prng.below(start_ms_max))
    }
    await started(world, prng)
  },
}

async function started(world: World, prng: Prng): Promise<void> {
  const other = prng.chance(0.1)
  const args = ['start', ...(prng.chance(0.5) ? ['--no-open'] : []),
    ...(other ? ['--port', String(port + 1)] : prng.chance(0.3) ? ['--port', String(port)] : []),
    ...(prng.chance(0.3) ? ['--json'] : [])]
  // On another port it would be another board for every device.
  if (other && !world.serving()) args.splice(args.indexOf('--port'), 2)
  const ran = world.serving()
  const { code, out, err } = await world.command(args, null, prng.chance(0.5) ? [] : undefined)
  world.note(`${args.join(' ')}: ${code}`)
  if (code !== 0) world.board_start_again()
  if (!world.calm || (other && ran)) return
  world.works('start Yink', { ok: code === 0 && world.serving(), status: code ?? 0,
    text: `${err || out}\nruns: ${world.serving()}` })
}

export const setup_kit: Kit = {
  // Without the file that names them, as after Yink was put there by hand, there are no agents.
  setup: (world) => {
    const prng = prng_named(world.seed, 'set up')
    const { mac: { files } } = world
    if (!prng.chance(bare_chance)) return
    const file = agents_file(world)
    files.find(path.dirname(file), 0, 'set up').node?.entries?.delete(path.basename(file))
  },
  begin: async (world) => {
    const prng = prng_named(world.seed, 'set up at first')
    if (world.mac.files.text(agents_file(world)) !== null || !prng.chance(at_once_chance)) return
    await set_up(world, prng)
  },
  steps: [set_up_again, paired_from_terminal, stopped_and_started, port_used],
}
