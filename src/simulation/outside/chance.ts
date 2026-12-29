import { assert } from '../../shared/assert'
import { Prng } from '../prng'

export function prng_named(seed: number, name: string): Prng {
  assert(Number.isInteger(seed) && seed >= 0, 'a stream comes of a seed')
  let hash = (0x811c9dc5 ^ seed) >>> 0
  for (let at = 0; at < name.length; at += 1) {
    hash = Math.imul(hash ^ name.charCodeAt(at), 0x01000193) >>> 0
  }
  return new Prng(hash)
}

export function prng_fork(from: Prng, name: string): Prng {
  return prng_named(from.below(2 ** 32), name)
}

export function pick<T>(from: Prng, list: readonly T[]): T {
  assert(list.length > 0, 'one is chosen of some')
  return list[from.below(list.length)]!
}

export function pick_weighted<T>(from: Prng, list: readonly (readonly [T, number])[]): T {
  const total = list.reduce((sum, [, weight]) => sum + weight, 0)
  assert(total > 0, 'something may be chosen')
  let at = from.fraction() * total
  for (const [what, weight] of list) {
    at -= weight
    if (at < 0 && weight > 0) return what
  }
  return list.filter(([, weight]) => weight > 0).at(-1)![0]
}

export function shuffled<T>(from: Prng, list: readonly T[]): T[] {
  const left = [...list]
  return list.map(() => left.splice(from.below(left.length), 1)[0]!)
}
