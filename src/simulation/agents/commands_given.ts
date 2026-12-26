// The commands that were given in a run, as they were given: what is tried with one of them can be
// tried with each.

import type { Program } from '../outside/program'
import type { Person } from '../world/person'
import type { Recorded, World } from '../world/world'
import type { Made } from './commands'

export type Named = Made & { readonly name: string }
export type Gave = {
  readonly made: Named
  readonly by: Person
  readonly cwd: string
  readonly env: Record<string, string | undefined>
  // The number of its program: what the board was asked by it is known by that.
  readonly pid: number
  // How it ended, null while it runs and for one that was ended, and what it asked to change.
  code: number | null
  changes: readonly Recorded[]
}

const kept_max = 400
const all_of = new WeakMap<World, Gave[]>()

export function given_before(world: World): Gave[] {
  const all = all_of.get(world) ?? []
  all_of.set(world, all)
  return all
}

export function gave_noted(world: World, made: Named, child: Program): Gave {
  const all = given_before(world)
  if (all.length >= kept_max) all.splice(0, kept_max / 4)
  const gave: Gave = { made, by: world.person_of(child), cwd: child.cwd,
    env: child.options.env, pid: child.pid, code: null, changes: [] }
  all.push(gave)
  return gave
}

// What the board was asked by a command to change, as long as it is kept.
export const changes_asked = (world: World, { pid }: Gave) =>
  world.asked.filter((one) => one.pid === pid && one.method !== 'GET')

// The options a command was given, by their names.
export const options_of = (args: readonly string[]): string[] =>
  args.filter((one) => /^--\w/.test(one)).map((one) => one.replace(/=[^]*/, ''))

// One of each command and each set of options it was given, the last of each.
export function given_kinds(world: World, fits: (gave: Gave) => boolean): Gave[] {
  const kinds = new Map<string, Gave>()
  for (const gave of given_before(world)) {
    const { made: { name, args } } = gave
    if (fits(gave)) kinds.set(`${name} ${options_of(args).sort().join(' ')}`, gave)
  }
  return [...kinds.values()]
}
