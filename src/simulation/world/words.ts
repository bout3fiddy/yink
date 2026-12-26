// What people write, and what they should not be able to break anything with.

import { pick } from '../outside/chance'
import type { Prng } from '../prng'
import { meaning_some, sign_some, value_some } from './classes'

// What a program writes when it had nothing to write, or could not. Nobody in a run writes it.
export const by_program =
  /\bundefined\b|\bNaN\b|\[object [A-Z]\w*\]|\bInvalid Date\b|\bInfinity\b/

const plain = ['plan', 'groceries', 'the boat', 'ideas', 'Tuesday', 'budget 2027', 'kitchen', 'a']
const odd = (prng: Prng) => prng.chance(0.5) ? sign_some(prng) : meaning_some(prng)

// Words with a mark in them, sometimes with odd characters around it, within a length. With an
// `oddly` of zero they are words nobody could object to.
export function words(prng: Prng, mark: string, length_max: number, oddly = 0.3): string {
  const parts = [mark]
  const count = prng.below(3)
  for (let at = 0; at < count; at += 1) {
    const one = prng.chance(oddly) ? odd(prng) : pick(prng, plain)
    const next = prng.chance(0.5) ? [...parts, one] : [one, ...parts]
    if (next.join(' ').length > length_max) break
    parts.splice(0, parts.length, ...next)
  }
  if (oddly === 0) return parts.join(' ')
  const text = parts.join(prng.chance(0.9) ? ' ' : '')
  // Now and then as long as it may be, or one more than that.
  if (!prng.chance(0.06)) return text
  return text.padEnd(length_max + prng.below(2), 'long ')
}

// What means something to Yink itself, or a value of any class.
export const odd_value = (prng: Prng): unknown =>
  prng.chance(0.07) ? pick(prng, ['default', 'shape:x', 'page:page']) : value_some(prng)
