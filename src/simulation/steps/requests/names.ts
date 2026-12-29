import { json_of, type World } from '../../world/world'

const depth_max = 3
const named = /(^|_)(id|key)$|^(take|draft)$/
const formed = /^[\w-]{6,}$/
const said = /"(?:\w+_)?(?:id|key|take|draft|event|member|session|board)":\s*"([\w:-]{6,})"/g

type Holder = Record<string, unknown>
export type NamePlace = { readonly holder: Holder; readonly name: string }

export function names_in(holder: Holder, depth = 0): NamePlace[] {
  if (depth > depth_max) return []
  return Object.entries(holder).flatMap(([name, value]) => {
    if (typeof value === 'object' && value !== null) return names_in(value as Holder, depth + 1)
    const own = named.test(name) && typeof value === 'string' && formed.test(value)
    return own ? [{ holder, name }] : []
  })
}

type Known = { readonly told: Map<string, number>; readonly made: Set<string>
  readonly added: Set<string> }
const known_of = new WeakMap<World, Known>()

export function names_begin(world: World): void {
  const known: Known = { told: new Map(), made: new Set(), added: new Set() }
  known_of.set(world, known)
  const { on_text } = world
  world.on_text = (text) => {
    on_text?.(text)
    for (const [, name] of text.matchAll(said)) {
      if (known.made.has(name!) || known.told.has(name!)) continue
      known.told.set(name!, world.clock.elapsed_ms())
    }
  }
}

export function names_look(world: World, body: Uint8Array | null): void {
  const { told, made } = known_of.get(world)!
  for (const { holder, name } of names_in(json_of(body) ?? {})) {
    const value = holder[name] as string
    if (!told.has(value)) made.add(value)
  }
}

export const is_own = (world: World, name: string): boolean =>
  known_of.get(world)!.made.has(name)

export const is_told = (world: World, name: string, before_ms = Infinity): boolean =>
  (known_of.get(world)!.told.get(name) ?? Infinity) < before_ms

const place_of = (name: string, value: unknown): string => `${name} ${String(value)}`
export const name_added = (world: World, name: string, value: unknown): void =>
  void known_of.get(world)!.added.add(place_of(name, value))

export const names_made = (world: World, body: Uint8Array | null): string[] =>
  names_in(json_of(body) ?? {})
    .filter(({ holder, name }) => !known_of.get(world)!.added.has(place_of(name, holder[name])))
    .map(({ holder, name }) => holder[name] as string)
    .filter((name) => is_own(world, name))

export const names_itself = (world: World, body: Uint8Array | null): boolean =>
  names_made(world, body).length > 0
