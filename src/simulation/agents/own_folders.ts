// The folders in which Yink's programs keep something outside of its private data, as they were
// seen to use them in the run: for passing things, for boards, for parts. Others may write there
// too. One of them can turn out to be a link to somebody's own folder, with files in it that may be
// called like Yink's own. Those stay as they are, none is added, and none is told to anybody.

import path from 'node:path'
import type { Program } from '../outside/program'
import { is_yink } from '../outside/programs'
import type { World } from '../world/world'

const folders_max = 300
const names_max = 6
const depth_max = 8
const day_ms = 24 * 3600 * 1000

type Used = { readonly names: Set<string>; readonly by: Set<number> }
type Own = { readonly file: string; readonly text: string }

const used_of = new WeakMap<World, Map<string, Used>>()
export function folders_used(world: World): ReadonlyMap<string, Used> {
  return used_of.get(world) ?? new Map()
}

const roots = ({ mac }: World): string[] =>
  [mac.env.TMPDIR!.replace(/\/$/, ''), `${mac.home}/tldraw-sync`, `${mac.home}/.cache`]

export const root_of = (world: World, place: string): string | null =>
  roots(world).find((root) => place.startsWith(`${root}/`)) ?? null

// Watches from the start which program uses which folder.
export function folders_watch(world: World): void {
  const { mac } = world
  const all = new Map<string, Used>()
  used_of.set(world, all)
  const uses = (program: Program, folder: string, name: string): void => {
    if (!is_yink(program) || root_of(world, `${folder}/`) === null) return
    let used = all.get(folder)
    if (used === undefined) {
      if (all.size >= folders_max) return
      all.set(folder, used = { names: new Set(), by: new Set() })
    }
    used.by.add(program.pid)
    if (used.names.size < names_max) used.names.add(name)
  }
  const { on_changed, files } = mac
  mac.on_changed = (program, file) => {
    on_changed?.(program, file)
    uses(program, path.dirname(file), path.basename(file))
  }
  // One that is only listed counts too: what is found in it is read, or cleared away.
  const { on_look } = files
  files.on_look = (what, folder, name, by) => {
    on_look?.(what, folder, name, by)
    if (what !== 'readdir') return
    const place = path.join(files.path_of(folder), name)
    const first = files.find_quietly(place, 0, 'look', false)?.node?.entries?.keys().next().value
    uses(by as Program, place, first ?? 'letter.txt')
  }
}

const count_of = new WeakMap<World, number>()

// The same name with other numbers in it, as another of Yink's would have.
const like = (name: string) => name.replace(/[0-9a-f]/g, (one) => /\d/.test(name)
  ? '0123456789abcdef'[(parseInt(one, 16) + 7) % 16]! : one)

// Puts a link to a folder of the person's in the place of one of Yink's. What it holds is called
// like what was seen there, in folders like those: some of it is old.
export class Linked {
  private readonly own: Own[] = []
  private readonly target: string
  // In the folder for passing things anybody may put a link. One in the person's own folders they
  // put there themselves, and what Yink adds goes where they want it.
  private readonly shared: boolean
  private readonly put_back: () => void
  // What Yink's programs wrote or removed meanwhile, by where it is and not by how it was named.
  private readonly done = new Set<string>()

  constructor(private readonly world: World, readonly place: string) {
    const { mac: { files, home } } = world
    this.shared = root_of(world, place) === roots(world)[0]
    const count = (count_of.get(world) ?? 0) + 1
    count_of.set(world, count)
    this.target = `${home}/notes/kept ${count}`
    files.make_folder(this.target)
    for (const [folder, { names }] of folders_used(world)) {
      if (folder !== place && !folder.startsWith(`${place}/`)) continue
      if (folder.slice(place.length).split('/').length > depth_max) continue
      const within = folder.slice(place.length)
      this.keeps(within, 'letter.txt')
      // What is called like Yink's own in a folder a person gave to Yink is Yink's.
      if (!this.shared) continue
      for (const name of names) for (const one of [name, like(name)]) this.keeps(within, one)
    }
    this.keeps('', 'letter.txt')
    const { folder, node } = files.find(place, 0, 'look', false)
    const name = path.basename(place)
    if (node !== null) files.entry_remove(folder, name)
    files.make_link(place, this.target)
    world.slots.away = true
    world.slots.away_count += 1
    const { mac } = world
    const { on_changed } = mac
    mac.on_changed = (program, file) => {
      on_changed?.(program, file)
      const real = files.find_quietly(file, 0, 'look', false)
      if (!is_yink(program) || real === null) return
      this.done.add(path.join(files.path_of(real.folder), real.name))
    }
    this.put_back = () => {
      mac.on_changed = on_changed
      if (folder.entries!.has(name)) files.entry_remove(folder, name)
      if (node === null) return
      node.nlink = Math.max(1, node.nlink)
      files.entry_set(folder, name, node)
      // As if it had never been elsewhere, also when the power goes next.
      files.synced(folder)
    }
  }

  private keeps(within: string, name: string): void {
    const { world } = this
    const { files } = world.mac
    const at = `${this.target}${within}`
    // A folder stands there already, or a file where a folder is to be.
    if (files.read(`${at}/${name}`) !== null) return
    try {
      const folder = files.make_folder(at)
      if (folder.entries!.has(name)) return
      const mark = world.mark('private file', world.you, null)
      const file = files.make_file(`${at}/${name}`, `${mark.word} is nobody’s business\n`, 0o600)
      const age_ms = this.own.length % 2 === 0 ? 40 * day_ms : 1000
      file.mtime_ms = file.ctime_ms = file.mtime_ms - age_ms
      folder.mtime_ms = file.mtime_ms
      this.own.push({ file: `${at}/${name}`, text: mark.word })
    } catch {
      // The name of one is that of a folder of another.
    }
  }

  // Takes the link away. What was done to the files behind it, if anything.
  ends(): { how: 'changed' | 'added'; file: string } | null {
    const { world, target, own, done } = this
    const { files } = world.mac
    this.put_back()
    world.slots.away = false
    const changed = own.find(({ file, text }) =>
      done.has(file) && files.text(file)?.includes(text) !== true)
    if (changed !== undefined) return { how: 'changed', file: changed.file }
    if (!this.shared) return null
    const known = new Set(own.map(({ file }) => file))
    const more = [...done].find((file) =>
      file.startsWith(`${target}/`) && !known.has(file) && files.read(file) !== null)
    return more === undefined ? null : { how: 'added', file: more }
  }

  // Whether a text tells what stands in one of those files.
  told_in(text: string): string | null {
    return this.own.find((one) => text.includes(one.text))?.file ?? null
  }
}
