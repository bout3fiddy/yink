// Several agent hosts asking one another on one board, across many seeds. A failure names its
// seed; replay exactly that run with `SEED=<seed> bun test agent_hosts`.

import { expect, test } from 'bun:test'
import { hosts_stats_zero, simulate_hosts, type HostsOptions, type HostsStats } from './agent_hosts'

const seed_fixed = process.env.SEED === undefined ? null : Number(process.env.SEED)
const seeds_count = Number(process.env.SEEDS ?? 40)
const seeds = seed_fixed === null ? Array.from({ length: seeds_count }, (_, n) => n) : [seed_fixed]
const options = (seed: number): HostsOptions => ({
  seed,
  agents_count: 2 + (seed % 3),
  minutes: 20,
})

test('the same seed replays the same run', () => {
  const first = simulate_hosts(options(seed_fixed ?? 7))
  const second = simulate_hosts(options(seed_fixed ?? 7))
  expect(second.trace_hash).toBe(first.trace_hash)
  expect(second.stats).toEqual(first.stats)
  expect(simulate_hosts(options(8)).trace_hash).not.toBe(first.trace_hash)
})

test('every request ends in time, under its own request, with the person first and no ring', () => {
  const total: HostsStats = { ...hosts_stats_zero }

  for (const seed of seeds) {
    const run = simulate_hosts(options(seed))
    expect(run.violations, `seed ${seed}`).toEqual([])

    for (const name of Object.keys(total) as (keyof HostsStats)[]) total[name] += run.stats[name]
  }

  console.log('agent hosts totals', total)

  // The properties mean nothing if what they guard never happened.
  if (seed_fixed === null) {
    for (const name of Object.keys(total) as (keyof HostsStats)[]) {
      expect(total[name], `${name} happened`).toBeGreaterThan(0)
    }
  }
}, 120_000)

test('without the check that refuses them, two agents wait on each other round a ring', () => {
  const never = () => false
  const rings = seeds.filter((seed) =>
    simulate_hosts({ ...options(seed), agents_count: 2, waits: never }).violations.some((why) =>
      why.startsWith('a ring'),
    ),
  )
  expect(rings.length).toBeGreaterThan(0)
}, 120_000)
