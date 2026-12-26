// Where a setting comes from. The person runs a second board of their own, with settings kept in a
// file, others in the environment under one of their names or both, and one in the command. A
// command's option wins over the environment, and that over what is kept. It is the same for the
// board and for the commands given with it, and the first board is left alone.

import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { awake } from './terminal'

const tries_max = 4
const up_ms = 5000
// The names of a setting, the one that wins first.
const port_names = ['YINK_PORT', 'TLDRAW_SYNC_PORT'] as const
const data_name = 'BOARD_DATA_DIR'
const counts = new WeakMap<World, number>()

type Wanted = {
  readonly file: string
  readonly env: Record<string, string>
  readonly option: string[]
  readonly port: number
  readonly data: string
  // Those set in a place that does not count.
  readonly others: { readonly ports: readonly number[]; readonly datas: readonly string[] }
}

// Each place of a setting that has a value, the one that counts first.
function places_some<T>(prng: Prng, value: () => T, count: number): (T | null)[] {
  const all = Array.from({ length: count }, () => prng.chance(0.5) ? value() : null)
  if (all.every((one) => one === null)) all[prng.below(count)] = value()
  return all
}

function wanted_some(world: World, prng: Prng): Wanted {
  const { mac: { files, home, host }, network } = world
  const count = (counts.get(world) ?? 0) + 1
  counts.set(world, count)
  const folder = `${home}/notes/own board ${count}`
  files.make_folder(folder)
  const used = new Set<number>()
  const port_new = () => {
    let port = 0
    do port = prng.between(20_000, 60_000)
    while (used.has(port) || network.port_taken(host, port))
    used.add(port)
    return port
  }
  const [option, first, second, kept] = places_some(prng, port_new, 4)
  const [data_env, data_kept] = places_some(prng, () => `${folder}/data ${prng.below(1e6)}`, 2)
  const kept_name = port_names[prng.below(2)]!
  const file = `${folder}/settings.json`
  files.make_file(file, `${JSON.stringify({
    ...(kept != null && { [kept_name]: String(kept) }),
    ...(data_kept != null && { [data_name]: data_kept }),
  })}\n`, 0o600)
  const env = {
    YINK_SETTINGS: file,
    ...(first != null && { [port_names[0]]: String(first) }),
    ...(second != null && { [port_names[1]]: String(second) }),
    ...(data_env != null && { [data_name]: data_env }),
  }
  const ports = [option, first, second, kept].filter((one) => one != null)
  const datas = [data_env, data_kept].filter((one) => one != null)
  return {
    file, env, option: option == null ? [] : ['--port', String(option)],
    port: ports[0]!, data: datas[0]!, others: { ports: ports.slice(1), datas: datas.slice(1) },
  }
}

async function setting_tried(world: World, prng: Prng): Promise<void> {
  const { mac, network } = world
  const wanted = wanted_some(world, prng)
  const { env, option, port, data, others } = wanted
  const first = world.server
  const how = prng.chance(0.5) ? ['start', '--no-open'] : ['serve']
  const about = `${[...how, ...option].join(' ')}\n${JSON.stringify(env)}\nkept ${
    mac.files.text(wanted.file)}`
  const wrong = (key: string, words: string, detail: string) => {
    world.finding('what was asked for is done', `another setting counts: ${key}`, words,
      `${about}\n${detail}`)
  }
  const command = (args: string[]) => world.command(args, null, undefined, env)
  const runs = command([...how, ...option])
  await settled(world, up_ms)
  const there = (one: number) => network.port_taken(mac.host, one)
  if (!there(port)) {
    wrong('port of the board', 'A board does not run at the port it was told to.',
      `wanted ${port}, others ${others.ports.map((one) => `${one} ${there(one)}`).join(', ')}`)
  }
  const is_there = (folder: string) =>
    mac.files.find_quietly(folder, 0, 'look', true)?.node?.kind === 'folder'
  const elsewhere = others.datas.find(is_there)
  if (!is_there(data) || elsewhere !== undefined) {
    wrong('folder of the board', 'A board does not keep its data where it was told to.',
      `wanted ${data}, there ${elsewhere ?? 'none'}`)
  }
  const status = await command(['status', '--json'])
  if (status.json?.port !== port) {
    wrong('commands', 'A command does not find the board that has the same settings.',
      `wanted ${port}, told ${status.code} ${(status.out || status.err).slice(0, 600)}`)
  }
  const stop = await command(['stop'])
  await settled(world, up_ms)
  if (there(port)) {
    wrong('stop', 'A command does not stop the board that has the same settings.',
      `${stop.code} ${(stop.out || stop.err).slice(0, 600)}`)
    for (const program of mac.programs.values()) {
      if (program.options.env?.YINK_SETTINGS === wanted.file) program.signal('SIGKILL')
    }
  }
  if (first !== null && (first.gone || world.server !== first)) {
    wrong('the first board', 'A second board with settings of its own ended the first.', '')
  }
  await runs
}

async function settings_tried(world: World, prng: Prng): Promise<void> {
  if (!world.calm || !world.serving() || world.installing || world.release_older()) return
  await awake(world)
  for (let count = 0; count < tries_max && world.serving(); count += 1) {
    await setting_tried(world, prng)
  }
  world.note(`${tries_max} boards with settings from several places`)
}

export const settings_from_steps: readonly Step[] = [
  { name: 'settings come from several places', weight: 1.5, calm: true, run: settings_tried },
]
