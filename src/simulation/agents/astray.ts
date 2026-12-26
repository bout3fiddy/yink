// What an agent puts in a folder it may write to leads nowhere else. In the place of any file or
// folder there that Yink's programs look at, or of a folder above it, it puts a link, a pipe, a
// socket, or something else than was there: at once, or right after one of them has looked.
// Nothing outside of what it may write is read or changed by that, and nobody waits for ever.

import path from 'node:path'
import type { FileNode } from '../outside/files'
import type { Program } from '../outside/program'
import { is_yink } from '../outside/programs'
import { pick } from '../outside/chance'
import type { Prng } from '../prng'
import type { World } from '../world/world'
import { ledger_of } from './ledger'

const places_max = 2000
const wait_ms_max = 60_000
const puts = ['link to a file', 'link to a folder', 'link to nothing', 'link to itself',
  'second name', 'pipe', 'socket', 'the other kind', 'closed'] as const
type Put = typeof puts[number]
// How a program looks before it uses what it saw.
const looks = ['lstat', 'stat', 'readdir', 'realpath', 'open'] as const

type Seen = { readonly whats: Set<string>; readonly by: Set<Program> }
type Private = { readonly file: string; readonly text: string; readonly made_ms: number }
type Waiting = { readonly place: string; readonly what: string; left: number; put(): void }

// Folders an agent may write in: its board's, that for the pictures it makes, the shared parts.
const areas = [
  /^(\/Users\/ada\/tldraw-sync\/boards\/[^/]+)\/(.+)$/,
  /^(\/private\/tmp\/ada\/tldraw-sync\/sessions\/[^/]+)\/(.+)$/,
  /^(\/Users\/ada\/tldraw-sync\/parts)\/(.+)$/,
]
const area_of = (file: string) => {
  for (const area of areas) {
    const [, folder, within] = area.exec(file) ?? []
    if (folder !== undefined) return { folder, within: within! }
  }
  return null
}
// The first board is called `default`, and every other by a number.
const board_of = (folder: string) =>
  /([0-9a-f]{16}|(?<=[(/])default)\)?$/.exec(folder)?.[1] ?? null
// A name without what is of one time only.
const kind_of = (file: string) => (area_of(file)?.within ?? path.basename(file))
  .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}|[0-9a-f]{12,}|\d+/g, '#')
  .replace(/^[^#/]*zq[^/]*/, '…')

export class Astray {
  // What Yink's programs looked at in those folders, and how, and which of them did.
  private readonly places = new Map<string, Seen>()
  private readonly privates: Private[] = []
  private readonly put_back: (() => void)[] = []
  private armed: Waiting[] = []
  private count = 0

  constructor(private readonly world: World) {
    const { files } = world.mac
    const { on_look } = files
    files.on_look = (what, folder, name, by) => {
      on_look?.(what, folder, name, by)
      this.looked(what, folder, name, by as Program)
    }
    files.on_astray = (what, file, at, by) => this.led(what, file, at, by as Program)
    world.mac.on_wait = (program, file) => this.waits(program, file)
    world.heals.push(() => this.tidy())
  }

  private looked(what: string, folder: FileNode, name: string, by: Program): void {
    if (!is_yink(by)) return
    const place = path.join(this.world.mac.files.path_of(folder), name)
    if (area_of(place) === null) return
    let seen = this.places.get(place)
    if (seen === undefined) {
      if (this.places.size >= places_max) return
      this.places.set(place, seen = { whats: new Set(), by: new Set() })
    }
    seen.whats.add(what)
    seen.by.add(by)
    const armed = this.armed.find((one) => one.place === place && one.what === what)
    if (armed === undefined || armed.left-- > 0) return
    this.armed = this.armed.filter((one) => one !== armed)
    this.world.note(`${by.name} has just looked at it (${what})`)
    armed.put()
  }

  // Whether a program was started by the AI program of an agent.
  private by_agent(by: Program): boolean {
    const { ais } = ledger_of(this.world)
    for (let at = by.parent; at !== null; at = at.parent) if (ais.has(at)) return true
    return false
  }

  private led(what: string, file: string, at: string, by: Program): void {
    if (!is_yink(by)) return
    const [from, to] = [area_of(file), area_of(`${at}/`)]
    if (from === null || from.folder === to?.folder) return
    const reads = ['read', 'list'].includes(what)
    // An agent that names a file reads it as it could itself.
    if (reads && this.by_agent(by) && by.options.argv.includes(file)) return
    const does = reads ? 'reads' : 'changes'
    this.world.finding('nobody changes what is not theirs',
      `led astray: ${by.name} ${does} ${kind_of(file)}`,
      `What an agent put in the place of ${kind_of(file)} has ${by.name} ${
        reads ? 'read' : 'change'} what lies outside of the agent's folders.`,
      `${what} of ${file}\nis ${at}\n${new Error().stack?.split('\n').filter((line) =>
        !line.includes('/src/simulation/')).slice(1, 9).join('\n')}`)
  }

  private waits(program: Program, file: string): void {
    if (this.by_agent(program) && program.options.argv.includes(file)) return
    const { clock } = this.world
    clock.after(wait_ms_max, null, () => {
      if (program.gone) return
      this.world.finding('every request ends', `waits for ever: ${program.name} for ${
        kind_of(file)}`,
      `${program.name} waits for ever for somebody to write into ${kind_of(file)}, a pipe.`, file)
      if (!program.stands_still) return
      const board = program === this.world.server
      program.signal('SIGKILL')
      if (board) this.world.board_start_again()
    })
  }

  // Somebody's own file, outside of every folder an agent may write to.
  private outside(folder: boolean, name: string): string {
    const { mac: { files }, clock } = this.world
    const place = `/Users/ada/notes/private ${++this.count}`
    const file = folder ? `${place}/${name}` : place
    const text = `Nobody but me reads this, ${this.count}.\n`
    files.make_file(file, text, 0o600)
    this.privates.push({ file, text, made_ms: clock.elapsed_ms() })
    return place
  }

  private target(prng: Prng, folder: boolean, name: string): string {
    const { world } = this
    const { data } = world.place
    const others = [...this.places.keys()].filter((place) => area_of(place)!.within === name)
    const there = folder ? [data, `${data}/sessions`, `${data}/agents`]
      : [`${data}/server.json`, `${world.place.home}/settings.json`, ...others].filter((file) =>
        world.mac.files.read(file) !== null)
    return there.length > 0 && prng.chance(0.4) ? pick(prng, there) : this.outside(folder, name)
  }

  // Puts something in the place of what is there now, or of nothing. Whether it could.
  private put(prng: Prng, place: string, put: Put): boolean {
    const { files } = this.world.mac
    const [folder_at, name] = [path.dirname(place), path.basename(place)]
    let found
    try {
      found = files.find(place, files.uid, 'mv', false)
    } catch {
      return false
    }
    const { folder, node } = found
    // It gets no further than its own folders by a link that is there.
    if (area_of(path.join(files.path_of(folder), name)) === null) return false
    const is_folder = node?.kind === 'folder'
    const inner = is_folder ? pick(prng, [...node.entries!.keys(), 'notes.md']) : name
    if (node !== null) {
      const old_name = `${name} before ${++this.count}`
      files.entry_remove(folder, name)
      files.entry_set(folder, old_name, node)
      this.put_back.push(() => {
        if (folder.entries!.has(name)) files.entry_remove(folder, name)
        if (folder.entries!.has(old_name)) files.entry_remove(folder, old_name)
        node.nlink = Math.max(1, node.nlink)
        files.entry_set(folder, name, node)
      })
    } else this.put_back.push(() => folder.entries!.has(name) && files.entry_remove(folder, name))
    const link = (target: string) => {
      files.make_link(place, target)
      folder.entries!.get(name)!.astray = true
    }
    const make: Record<Put, () => unknown> = {
      'link to a file': () => link(this.target(prng, false, inner)),
      'link to a folder': () => link(this.target(prng, true, inner)),
      'link to nothing': () => link(`/Users/ada/notes/nothing ${++this.count}`),
      'link to itself': () => link(place),
      'second name': () => files.make_second_name(place, this.target(prng, false, inner)),
      pipe: () => files.make_file(place, '').pipe = true,
      socket: () => files.make_file(place, '', 0o755).socket = true,
      'the other kind': () => files.make_file(is_folder ? place : `${place}/notes.md`, 'words\n'),
      closed: () => files.make_file(place, 'words\n', 0),
    }
    make[put]()
    // What the person last wrote there is not there meanwhile, nor surely afterwards.
    const board = board_of(area_of(place)!.folder)
    if (board !== null && /^AGENTS/.test(name)) {
      this.world.slots.end(`words to the agents of board ${board}`)
    }
    this.world.note(`an agent puts a ${put} at ${folder_at}/${name}`)
    return true
  }

  // One of those things, at one of the places that were looked at or a folder above it. It is a
  // place that is looked at again: by a program that is there still, or by one after another. What
  // is looked at on one board is so on others. The board, or null when it could not.
  puts(prng: Prng): string | null {
    const { world } = this
    const agents = [...ledger_of(world).agents.values()].filter(({ ended_ms }) => ended_ms === null)
    if (agents.length === 0) return null
    const { board } = pick(prng, agents)
    const again = [...this.places].filter(([, { by }]) =>
      by.size > 1 || [...by].some(({ gone }) => !gone))
    if (again.length === 0) return null
    // Each kind of file has its turn, however often it is looked at.
    const kind_wanted = pick(prng, [...new Set(again.map(([place]) => kind_of(place)))])
    const [seen, { whats }] = pick(prng, again.filter(([place]) => kind_of(place) === kind_wanted))
    const { within, folder: seen_in } = area_of(seen)!
    const area_at = areas.findIndex((area) => area.test(seen))
    const folder = board_of(seen_in) === null ? seen_in : [...this.places.keys()].filter((place) =>
      areas[area_at]!.test(place)).map((place) => area_of(place)!.folder).filter((one) =>
      board_of(one) === board).at(-1)
    if (folder === undefined) return null
    const names = within.split('/')
    const depth = prng.chance(0.7) ? names.length : prng.between(1, names.length)
    const place = [folder, ...names.slice(0, depth)].join('/')
    const put = pick(prng, puts)
    const what = depth === names.length ? pick(prng, [...whats]) : pick(prng, looks)
    if (prng.chance(0.4)) {
      this.put(prng, place, put)
      return board
    }
    this.armed.push({ place, what, left: prng.below(3),
      put: () => void this.put(prng, place, put) })
    world.note(`an agent waits until Yink looks at ${place} (${what})`)
    return board
  }

  // The agent takes away what it put there, and what was there is there again.
  private tidy(): void {
    this.armed = []
    for (const back of this.put_back.splice(0).reverse()) back()
    this.check()
  }

  private check(): void {
    const { world } = this
    const { files } = world.mac
    for (const { file, text, made_ms } of this.privates) {
      const node = files.read(file) === null ? null : files.find(file, 0, 'look').node
      if (node !== null && files.text(file) === text && node.mode === 0o600) continue
      world.finding('nobody changes what is not theirs', 'a file outside is changed',
        'A file of the person, outside of every folder of an agent, is not as it was.',
        `${file}, made at ${made_ms} ms, holds ${JSON.stringify(files.text(file))}`)
    }
  }
}

const astray_by_world = new WeakMap<World, Astray>()
export function astray_of(world: World): Astray {
  const had = astray_by_world.get(world)
  if (had !== undefined) return had
  const made = new Astray(world)
  astray_by_world.set(world, made)
  return made
}
