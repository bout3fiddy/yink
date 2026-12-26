// What a page tells the board by itself, without a tap for it: where the person is and what they
// have read, so that their other devices follow; what they tapped; what a microphone did.

// The commands of agents name each other: the list of all of them is read first.
import '../../agents/commands'
import { command_judged, command_start } from '../../agents/command_checks'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import type { Json } from '../../world/effects'
import { settled } from '../../world/run'
import { unsure, type SlotRead } from '../../world/slots'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { boards_list, clean, yours } from '../boards'
import { device_given_away } from '../people'
import { read_once, type Asked, type Left, type Rule } from './watch'

const path_follow = '/api/follow'
const path_device_name = '/api/devices/name'
// A board keeps the drafts typed last, so many of them.
const drafts_max = 8

type Reads = { all: number; lanes: Record<string, number> }
type Follow = {
  place: { board: string | null; chat_open: boolean }
  reads: Record<string, Reads>; drafts: Record<string, { text: string }>
}
const followed = async (world: World) => await read_once(world, path_follow) as Follow | null

const at_board: SlotRead = async (world) => {
  const place = (await followed(world))?.place
  // None is also what stays of a board that was deleted.
  return place === undefined || place.board === null ? unsure : place.board
}
const chat_open: SlotRead = async (world) => (await followed(world))?.place?.chat_open ?? unsure

const draft_place = 'a draft of '
const draft: SlotRead = async (world, name) => {
  const drafts = (await followed(world))?.drafts
  if (drafts === undefined) return unsure
  const held = drafts[name.slice(draft_place.length)]
  if (held === undefined && Object.keys(drafts).length >= drafts_max) return unsure
  return held?.text ?? ''
}

// The furthest that was read in each chat, by what the board took. It never goes back.
const read_furthest = new WeakMap<World, Map<string, number>>()
const furthest_of = (world: World): Map<string, number> => {
  const all = read_furthest.get(world) ?? new Map<string, number>()
  read_furthest.set(world, all)
  return all
}

function sets(_: World, { json }: Asked): Left[] {
  const { kind, board, chat, text } = json
  if (kind === 'draft' && typeof board === 'string') {
    const name = `${draft_place}${board}${typeof chat === 'string' && chat ? `:${chat}` : ''}`
    return [{ name, value: text, read: draft, board }]
  }
  if (kind !== 'place') return []
  return [
    { name: 'where the person is', value: board, read: at_board },
    ...(json.chat_open === undefined ? [] : [
      { name: 'whether the chat is open', value: json.chat_open, read: chat_open }]),
  ]
}

function makes(world: World, { json }: Asked): Left[] {
  if (json.kind !== 'read') return []
  const { board, chat, all, seq, lanes } = json
  const furthest = furthest_of(world)
  const further = (lane: unknown, to: unknown) => {
    if (typeof to !== 'number') return
    const place = `${board} ${lane ?? ''}`
    furthest.set(place, Math.max(furthest.get(place) ?? 0, to))
  }
  further(null, all)
  further(chat, seq)
  for (const [lane, to] of Object.entries((lanes ?? {}) as Json)) further(lane, to)
  return []
}

export async function reads_check(world: World): Promise<void> {
  const reads = (await followed(world))?.reads
  const { sessions } = await boards_list(world.stage)
  if (reads === undefined) return
  for (const [place, to] of furthest_of(world)) {
    const [board = '', lane = ''] = place.split(' ')
    if (!sessions.some(({ id }) => id === board)) furthest_of(world).delete(place)
    else if (Math.max(reads[board]?.all ?? 0, reads[board]?.lanes[lane] ?? 0) < to) {
      world.finding('what was saved stays saved', 'follow: what was read is unread again',
        'Messages that were read on one device count as unread again.',
        `${place} was read up to ${to}: ${JSON.stringify(reads[board])}`)
    }
  }
}

const devices_name: SlotRead = async (world, name) => {
  const browser = world.browsers.find(({ computer }) => name.endsWith(` ${computer.host.name}`))
  if (browser === undefined || !world.paired.has(browser)) return unsure
  const { json } = await browser.ask('/api/devices')
  const own = (json?.devices as { this: boolean; name: string }[] | undefined)
    ?.find((device) => device.this)
  return own?.name ?? unsure
}

function named(world: World, { program, json }: Asked): Left[] {
  const browser = world.browsers.find((one) => one.program === program)
  if (browser === undefined) return []
  const name = `name of the device ${browser.computer.host.name}`
  const kept = clean(json.name)
  // Half of a character is not kept.
  const value = typeof kept === 'string' ? Buffer.from(kept).toString() : kept
  return [{ name, value, read: devices_name }]
}

// Whoever asks for it, and in whatever way: the devices are strangers' from then on.
function removed(world: World, { json }: Asked, all: boolean): Left[] {
  for (const device of [...world.paired]) {
    if (all || device.device_id === json.id) device_given_away(world, device, true)
  }
  return []
}

export const signal_rules: readonly Rule[] = [
  { path: path_follow, sets, makes }, { path: path_device_name, sets: named },
  { path: '/api/devices/forget', makes: (world, asked) => removed(world, asked, true) },
  { path: '/api/devices/forget-one', makes: (world, asked) => removed(world, asked, false) },
]

// Each browser has a name of its own for this, made as its first page opens.
function writer_of({ storage }: Browser, prng: Prng): string {
  const known = storage.get('writer') ?? `w${prng.below(2 ** 32).toString(36).padStart(8, '0')}`
  storage.set('writer', known)
  return known
}

async function chat_of(browser: Browser, board: string): Promise<Json> {
  return (await browser.ask(`/api/whiteboard/chat?session=${board}`)).json ?? {}
}

const followed_on: Step = {
  name: 'a page says where the person is', weight: 5, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const { sessions, projects } = await boards_list(browser)
    const writer = writer_of(browser, prng)
    const board = sessions.length === 0 ? null : pick(prng, sessions).id
    const how = board === null ? 'home' : pick(prng, ['home', 'board', 'draft', 'draft', 'read'])
    let json: Json = { kind: 'place', board: null, writer, place: projects.length > 0 &&
      prng.chance(0.4) ? `project-${pick(prng, projects).id}` : pick(prng, ['home', 'settings']) }
    if (how === 'board') {
      json = { kind: 'place', board, writer, chat_open: prng.chance(0.5),
        ...(prng.chance(0.5) && { page: 'page:page' }) }
    }
    if (how === 'draft') {
      const mark = world.mark('draft', world.you, board)
      const text = prng.chance(0.25) ? '' : world.words(prng, mark, 4000)
      json = { kind: 'draft', board, text, writer }
    }
    if (how === 'read') {
      const { changes_count = 0 } = await chat_of(browser, board!)
      json = { kind: 'read', board, seq: Number(changes_count), writer }
    }
    const answer = await browser.ask(path_follow, { json })
    world.note(`${browser.computer.host.name} says ${how} ${board ?? ''}: ${answer.status}`)
    world.works(`follow the person (${how})`, answer)
  },
}

// Pages wait to be told of changes, each on a connection it holds. Nobody waits for them.
const page_waits: Step = {
  name: 'a page waits to be told of a change', weight: 2,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const path = pick(prng, [path_follow, '/api/todos', '/api/workflows', '/api/sessions'])
    const { json } = await browser.ask(path)
    if (json === null) return
    let { version, epoch } = json as { version: number; epoch?: string }
    for (let left = prng.between(1, 4); left > 0; left -= 1) {
      const known = epoch === undefined ? '' : `&epoch=${epoch}`
      const answer = await browser.ask(`${path}?since=${version}${known}`)
      if (!answer.ok || answer.json === null) return
      const next = answer.json as { version: number; epoch?: string; unchanged?: boolean }
      const same = next.version === version && next.epoch === epoch
      if (next.unchanged === true && !same) {
        world.finding('the rest keeps working', `told of no change that was one: ${path}`,
          `${path} says that nothing changed, and tells of another version.`,
          JSON.stringify([version, epoch, next]))
      }
      ;({ version, epoch } = next)
    }
  },
}

const screens = ['home/overview', 'home/todo', 'home/workflows', 'board', 'settings', 'packs']
const taps_told: Step = {
  name: 'a page tells what was tapped', weight: 1.5, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const page = prng.below(2 ** 32).toString(16).padStart(8, '0')
    const records = Array.from({ length: prng.between(1, 8) }, () => ({
      t: browser.computer.date_ms() - prng.below(60_000), page, scr: pick(prng, screens),
      dev: browser.kind, ...pick(prng, [
        { ev: 'tap', name: 'Send', kind: 'button', comp: 'ChatSend' },
        { ev: 'screen', from: pick(prng, screens), ms: prng.below(1e6) },
        { ev: 'load', ms: prng.below(5000) }, { ev: 'dropped', n: prng.below(50) },
      ]),
    }))
    world.works('tell what was tapped', await browser.ask('/api/telemetry', { json: { records } }))
    await browser.ask('/api/features')
  },
}

const microphone_silent: Step = {
  name: 'a page tells of a silent microphone', weight: 0.5, calm: true,
  run: async (world, prng) => {
    const json = { dev: 'phone', since_load_ms: prng.below(1e7), tracks: ['live', 'muted'] }
    const told = await yours(world, prng).ask('/api/voice/report', { json })
    world.works('tell of a silent microphone', told)
  },
}

const sound_asked: Step = {
  name: 'a page asks whether a sentence is over', weight: 0.7,
  run: async (world, prng) => {
    const page = `page-${prng.below(1000)}`
    const browser = yours(world, prng)
    const ask = () => browser.ask('/api/autosend', { json: {
      page, taken: prng.chance(0.1),
      sound: Buffer.alloc(2 * prng.between(50, 10_000), 1).toString('base64'),
    } })
    // Off until somebody wants it.
    if ((await ask()).status === 404) {
      await world.command(['feature-on', '--name', 'auto_send'])
    }
    // The page asks again and again for as long as the person talks. Away for a moment, it waits.
    for (let count = prng.between(1, 12); count > 0; count -= 1) {
      const { status } = await ask()
      await settled(world, status === 200 ? 100 : 2000)
    }
  },
}

const device_named: Step = {
  name: 'a device is given a name', weight: 0.7, calm: true,
  run: async (world, prng) => {
    const own = [...world.paired].filter(({ program }) => !program.gone)
    if (own.length === 0) return
    const browser = pick(prng, own)
    const name = world.words(prng, world.mark('device name', world.you, null), 24, 0.1)
    const answer = await browser.ask(path_device_name, { json: { name } })
    world.works('give a device a name', answer)
  },
}

// `yink unpair`: every device of the person's is a stranger's from then on, until it is paired
// again.
const all_removed: Step = {
  name: 'every device is removed', weight: 0.25,
  run: async (world) => {
    const there = new Set(world.paired)
    if (there.size === 0 || !world.serving()) return
    const args = ['unpair']
    const who = { world, by: world.you, cwd: world.mac.home, env: world.mac.env }
    const child = command_start(who, { args })
    await command_judged(world, { name: 'unpair', args, works: false }, child)
    const code = child.ending?.code ?? null
    world.note(`every device is removed: ${code}`)
    // One that says no may have been asked and not heard the answer. One that was paired meanwhile
    // may be gone as well.
    for (const gone of [...world.paired]) {
      device_given_away(world, gone, code === 0 && there.has(gone))
    }
  },
}

export const signal_steps: readonly Step[] = [
  followed_on, page_waits, taps_told, microphone_silent, sound_asked, device_named,
  all_removed,
]
