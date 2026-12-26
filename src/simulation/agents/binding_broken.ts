// A command given a private file that is no good: it is not there any more, or what it holds was
// damaged, cut off or is something else. Such a file gives no right to anything.

import { pick } from '../outside/chance'
import type { Prng } from '../prng'
import { odd_value } from '../world/words'
import type { Given, Made } from './commands'
import { file_put } from './file_put'

const breaks = ['gone', 'empty', 'cut short', 'a letter changed', 'something else'] as const

function contents_broken(prng: Prng, held: string, how: typeof breaks[number]): string {
  if (how === 'empty' || held === '') return ''
  const at = prng.below(held.length)
  if (how === 'cut short') return held.slice(0, at)
  if (how === 'a letter changed') {
    return held.slice(0, at) + pick(prng, [...'0af"{ ,é']) + held.slice(at + 1)
  }
  return JSON.stringify(odd_value(prng)) ?? 'undefined'
}

// The command as it was made, with such a file in the place of the good one.
export function binding_break(given: Given, made: Made): Made {
  const { prng, binding, world } = given
  const at = made.args.indexOf('--binding') + 1
  if (binding === null || at === 0) return made
  const how = pick(prng, breaks)
  const held = world.mac.files.text(binding) ?? ''
  const file = how === 'gone' ? `${given.cwd}/gone.binding`
    : file_put(given, 'broken.binding', contents_broken(prng, held, how))
  const args = made.args.map((one, place) => place === at ? file : one)
  // Of a letter that changed, nothing says that it mattered.
  return { ...made, args, works: false, fails: how !== 'a letter changed' }
}
