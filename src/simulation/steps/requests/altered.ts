// A request with one or two things in it changed, at any depth: another value, one of another
// request, one that is a little over what is allowed, nothing at all, or the same thing twice.
// The limits are all those Yink's own source names, whatever each is for.

import { pick, pick_weighted } from '../../outside/chance'
import type { Prng } from '../../prng'
import { odd_value } from '../../world/words'
import { json_of, type Recorded, type World } from '../../world/world'
import { limits_named } from './source_limits'

export type Holder = Record<string, unknown>
// Something in a request: what holds it, and under which name.
export type Place = { readonly holder: Holder; readonly name: string }

const places_max = 5000
const text_max = 70_000
const list_max = 3000

const inside = (value: unknown): value is Holder =>
  typeof value === 'object' && value !== null

// Whole ones only: a request says how long, how many or how much.
export const limits: readonly number[] = [...limits_named().keys()]
  .filter((one) => Number.isInteger(one) && one > 0).sort((a, b) => a - b)

export function places(json: Holder): Place[] {
  const found: Place[] = []
  const left = [json]
  while (left.length > 0 && found.length < places_max) {
    const holder = left.pop()!
    for (const name of Object.keys(holder)) {
      found.push({ holder, name })
      const value = holder[name]
      if (inside(value)) left.push(value)
    }
  }
  return found
}

// At the edge of what some limit allows, or just over it.
function at_limit(prng: Prng, value: unknown): unknown {
  const under = (most: number) => pick(prng, limits.filter((one) => one <= most))
  if (typeof value === 'number') return pick(prng, limits) * pick(prng, [1, -1]) + prng.below(2)
  if (Array.isArray(value)) {
    const count = under(list_max) + prng.below(2)
    return value.length === 0 ? value : Array.from({ length: count }, (_, at) =>
      structuredClone(value[at % value.length]))
  }
  if (inside(value)) {
    const count = under(list_max) + prng.below(2)
    const [first = null] = Object.values(value)
    return Object.fromEntries([...Object.entries(value),
      ...Array.from({ length: count }, (_, at) => [`more-${at}`, structuredClone(first)])])
  }
  const words = typeof value === 'string' && value !== '' ? value : 'x'
  const length = under(text_max) + prng.below(2)
  return words.repeat(Math.ceil(length / words.length)).slice(0, length)
}

// What another request says under the same name, at any depth.
function of_another(world: World, prng: Prng, name: string): unknown {
  const json = json_of(pick(prng, world.asked).body)
  const there = json === null ? [] : places(json).filter((one) => one.name === name)
  if (there.length === 0) return undefined
  const { holder } = pick(prng, there)
  return structuredClone(holder[name])
}

export function twice({ holder, name }: Place): void {
  const value = structuredClone(holder[name])
  if (Array.isArray(holder)) holder.splice(Number(name), 0, value)
  else if (Array.isArray(value) && value.length > 0) holder[name] = [...value, value.at(-1)]
  else holder[`${name}_`] = value
}

export function gone({ holder, name }: Place): void {
  if (Array.isArray(holder)) holder.splice(Number(name), 1)
  else delete holder[name]
}

// A small step from a value that was right: one more or less, the other of two, one letter.
function beside(prng: Prng, value: unknown): unknown {
  if (typeof value === 'number') return value + pick(prng, [1, -1, 0.5, value, -2 * value])
  if (typeof value === 'boolean') return !value
  if (typeof value === 'string') {
    const at = prng.below(value.length + 1)
    return value.slice(0, at) + pick(prng, ['', ' ', '\n', 'a', '0', '\u0000']) +
      value.slice(at + prng.below(2))
  }
  return Array.isArray(value) ? [...value].reverse() : { ...(value as object | null) }
}

type Turn = (world: World, prng: Prng, place: Place) => void
const turns: readonly (readonly [Turn, number])[] = [
  [(_, prng, { holder, name }) => { holder[name] = odd_value(prng) }, 3],
  [(_, __, place) => gone(place), 2],
  [(_, __, place) => twice(place), 1.5],
  [(_, prng, { holder, name }) => { holder[name] = at_limit(prng, holder[name]) }, 2],
  [(_, prng, { holder, name }) => { holder[name] = beside(prng, holder[name]) }, 2],
  [(world, prng, { holder, name }) => {
    holder[name] = of_another(world, prng, name) ?? holder[name]
  }, 2.5],
]

// Every level of depth has its chance, and so has every single thing.
export function place_some(json: Holder, prng: Prng): Place | null {
  const all = places(json)
  if (all.length === 0) return null
  if (prng.chance(0.6)) return pick(prng, all)
  return pick(prng, Object.keys(json).map((name) => ({ holder: json, name })))
}

// Null when there is nothing in it to change.
export function body_altered(world: World, prng: Prng, asked: Recorded): Recorded | null {
  const json = json_of(asked.body)
  if (json === null || Object.keys(json).length === 0) return null
  const next = structuredClone(json) as Holder
  for (let left = prng.chance(0.75) ? 1 : 2; left > 0; left -= 1) {
    const place = place_some(next, prng)
    if (place !== null) pick_weighted(prng, turns)(world, prng, place)
  }
  return { ...asked, body: new TextEncoder().encode(JSON.stringify(next)) }
}
