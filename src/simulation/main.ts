// A long simulation run from the command line: `bun run simulate [seed_first] [seeds_count]`.
// Set SIM_JOBS=2..8 to shard seeds across deterministic child processes.
// The test suite runs a short batch on every `bun test`; this is for hunting.

import { assert } from '../shared/assert'
import { simulate } from './simulator'

const seed_first = Number(process.argv[2] ?? 0)
const seeds_count = Number(process.argv[3] ?? 1000)
const steps_count = Number(process.env.STEPS ?? 500)
const sim_jobs = Number(process.env.SIM_JOBS ?? 1)
const seeds_count_max = 10_000_000
const sim_jobs_max = 8

assert(Number.isInteger(seed_first), 'seed_first is an integer')
assert(Number.isInteger(seeds_count), 'seeds_count is an integer')
assert(seeds_count > 0, 'seeds_count is positive')
assert(seeds_count <= seeds_count_max, 'seeds_count is bounded')
assert(Number.isInteger(sim_jobs) && sim_jobs >= 1 && sim_jobs <= sim_jobs_max, 'sim_jobs bounded')

function kill_procs(procs: readonly ReturnType<typeof Bun.spawn>[]): void {
  for (const proc of procs) {
    try {
      if (proc.exitCode === null) proc.kill('SIGKILL')
    } catch {
      // Child already exited.
    }
  }
}

async function run_parallel(first: number, count: number, jobs: number): Promise<void> {
  assert(jobs >= 2 && jobs <= sim_jobs_max, 'parallel worker count is bounded')
  assert(count >= jobs, 'each parallel worker gets at least one seed')
  const base = Math.floor(count / jobs)
  const extra = count % jobs
  const procs: ReturnType<typeof Bun.spawn>[] = []
  const on_sigint = () => {
    kill_procs(procs)
    process.exit(130)
  }
  const on_sigterm = () => {
    kill_procs(procs)
    process.exit(143)
  }
  process.once('SIGINT', on_sigint)
  process.once('SIGTERM', on_sigterm)
  let cursor = first
  try {
    for (let i = 0; i < jobs; i += 1) {
      const chunk = base + (i < extra ? 1 : 0)
      procs.push(
        Bun.spawn(
          [process.execPath, import.meta.path, String(cursor), String(chunk)],
          {
            env: { ...process.env, SIM_JOBS: '1' },
            stdout: 'inherit',
            stderr: 'inherit',
          },
        ),
      )
      cursor += chunk
    }
    assert(cursor === first + count, 'shards partition the exact seed range')
    let failed = 0
    await Promise.all(
      procs.map((proc) =>
        proc.exited.then((code) => {
          if (code !== 0 && failed === 0) {
            failed = code || 1
            kill_procs(procs)
          }
        }),
      ),
    )
    if (failed !== 0) process.exit(failed)
    console.log(`all ${count} seeds passed`)
    process.exit(0)
  } finally {
    process.off('SIGINT', on_sigint)
    process.off('SIGTERM', on_sigterm)
    kill_procs(procs)
  }
}

if (sim_jobs > 1 && seeds_count >= sim_jobs) {
  await run_parallel(seed_first, seeds_count, sim_jobs)
}

for (let seed = seed_first; seed < seed_first + seeds_count; seed += 1) {
  try {
    await simulate({ seed, steps_count })
  } catch (error) {
    console.error(`\nseed ${seed} failed. Replay it with:`)
    console.error(`  SEED=${seed} STEPS=${steps_count} bun test simulation\n`)
    console.error(error)
    process.exit(1)
  }
  if ((seed + 1 - seed_first) % 100 === 0) console.log(`${seed + 1 - seed_first} seeds passed`)
}
console.log(`all ${seeds_count} seeds passed`)
process.exit(0)
