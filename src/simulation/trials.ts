// A sample for comparing two sets of checks on the same product. Neither the speed of a run
// nor the order in which the workers finished it should change the experiment.

import { prng_named, shuffled } from './outside/chance'
import type { Break } from './yink/instrument'

type Places = ReadonlyMap<number, readonly number[]>
type Sample = { readonly at: number; readonly seeds: readonly number[] }

// Reachable places are in source order. Draw without replacement, then sample each place's
// seeds independently so that a change in one set of eligible seeds cannot perturb the rest.
export function paired(
  reachable: readonly number[], met: Places, from: number, count: number, tries: number,
): Sample[] {
  if (count > reachable.length) throw new Error(`Only ${reachable.length} distinct places to try.`)
  const left = [...reachable]
  const places = prng_named(from, 'places')
  return Array.from({ length: count }, (_, n) => {
    const index = places.below(left.length)
    const at = left[index]!
    left[index] = left[left.length - 1]!
    left.pop()
    const all = [...new Set(met.get(at) ?? [])].sort((a, b) => a - b)
    const seeds = shuffled(prng_named(from + n, 'runs'), all).slice(0, tries)
    return { at, seeds }
  })
}

// The packer numbers files in the order it reads them. Use the source position to tell apart
// two identical expressions on the same line, even when the file numbers change.
export function sample_id(
  breaks: readonly Break[], order: readonly number[], samples: readonly Sample[], steps: number,
): string {
  const position = new Map(order.map((at, index) => [at, index]))
  const chosen = samples.map(({ at, seeds }) => {
    const { file, line, kind, text } = breaks[at]!
    return [position.get(at), file, line, kind, text, seeds]
  })
  return Bun.hash(JSON.stringify([steps, chosen])).toString(36)
}

// A worker lost or a run that did not finish needs investigation. Neither says that a check
// correctly diagnosed the change. Trials not started before the deadline also stay in the total.
export const outcomes = ['noticed', 'missed', 'idle', 'unmet', 'unfinished'] as const
export type Outcome = typeof outcomes[number]
export const empty_tally = () => ({ noticed: 0, missed: 0, idle: 0, unmet: 0, unfinished: 0 })

export function total_of(kinds: Iterable<Record<Outcome, number>>, requested: number) {
  const all = empty_tally()
  for (const one of kinds) for (const outcome of outcomes) all[outcome] += one[outcome]
  const done = outcomes.reduce((sum, outcome) => sum + all[outcome], 0)
  if (done > requested) throw new Error('More trial results than requested.')
  return { ...all, unstarted: requested - done }
}
