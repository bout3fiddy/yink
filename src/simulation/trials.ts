// A sample for comparing two sets of checks on the same product. Neither the speed of a run
// nor the order in which the workers finished it should change the experiment.

import { prng_named, shuffled } from './outside/chance'
import type { Break } from './yink/instrument'

type Places = ReadonlyMap<number, readonly number[]>
type Sample = { readonly at: number; readonly seeds: readonly number[] }

type Choice = { readonly position: number; readonly seeds: readonly number[] }
type Plan = {
  readonly format: 1
  readonly source: string
  readonly id: string
  readonly from: number
  readonly steps: number
  readonly pool: number
  readonly choices: readonly Choice[]
}

// Reachable places are in source order. Draw without replacement, then sample each place's
// seeds independently so that a change in one set of eligible seeds cannot perturb the rest.
export function paired(
  reachable: readonly number[], met: Places, from: number, count: number, tries: number,
): Sample[] {
  if (count > reachable.length) throw new Error(`Only ${reachable.length} distinct places to try.`)
  const left = [...reachable]
  const places = prng_named(from, 'places')
  const sites = Array.from({ length: count }, () => {
    const index = places.below(left.length)
    const at = left[index]!
    left[index] = left[left.length - 1]!
    left.pop()
    return at
  })
  return seeds_for(sites, met, from, tries)
}

// Hold the ordered sites fixed when comparing generators. Each may reach a different set of
// cases. Sample both from their own unbroken runs, with the same cap and independent draw.
export function seeds_for(
  sites: readonly number[], met: Places, from: number, tries: number,
): Sample[] {
  return sites.map((at, n) => {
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

// Keep the first harness's choices, even if a different set of places is reached on replay.
// Each harness must collect its own unbroken traces and findings for the same pool of seeds.
export function freeze(
  breaks: readonly Break[], order: readonly number[], samples: readonly Sample[],
  source: string, from: number, steps: number, pool: number,
): Plan {
  const position = new Map(order.map((at, index) => [at, index]))
  const choices = samples.map(({ at, seeds }) => ({ position: position.get(at)!, seeds }))
  const id = sample_id(breaks, order, samples, steps)
  return { format: 1, source, id, from, steps, pool, choices }
}

export function read_plan(text: string, pool: number): Plan {
  const plan: Plan = JSON.parse(text)
  const whole = (n: number) => Number.isSafeInteger(n) && n >= 0
  if (plan?.format !== 1 || typeof plan.source !== 'string' || typeof plan.id !== 'string' ||
      !whole(plan.from) || !whole(plan.steps) || plan.pool !== pool || !whole(plan.from + pool) ||
      !Array.isArray(plan.choices) || plan.choices.length === 0) {
    throw new Error('Invalid mutation plan.')
  }
  const positions = new Set<number>()
  for (const choice of plan.choices) {
    if (!whole(choice?.position) || positions.has(choice.position) ||
        !Array.isArray(choice.seeds) || new Set(choice.seeds).size !== choice.seeds.length ||
        !choice.seeds.every((seed: number) =>
          whole(seed) && seed >= plan.from && seed < plan.from + pool)) {
      throw new Error('Invalid or repeated mutation choice.')
    }
    positions.add(choice.position)
  }
  return plan
}

export function replayed(
  plan: Plan, breaks: readonly Break[], order: readonly number[], source: string,
): Sample[] {
  if (plan.source !== source) throw new Error('The plan was made for different product code.')
  const samples = plan.choices.map(({ position, seeds }) => {
    if (position >= order.length) throw new Error('Missing mutation position.')
    return { at: order[position]!, seeds }
  })
  if (sample_id(breaks, order, samples, plan.steps) !== plan.id) {
    throw new Error('The mutation sites, steps or seeds differ from the saved sample.')
  }
  return samples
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
