// A failure names its seed. Replay exactly that run
// with `SEED=<seed> bun test simulation`.

import { expect, test } from 'bun:test'
import { simulate, type Stats } from './simulator'
import { VirtualTime } from './virtual_time'

const seed_fixed = process.env.SEED === undefined ? null : Number(process.env.SEED)
// Every seed runs at random, as before. The crash at each write is replayed on eight of them:
// those with the rare refusals (10, 14, 35) and heard phrases (18, 23, 25).
const seeds_all = seed_fixed !== null ? [seed_fixed]
  : Array.from({ length: Number(process.env.SEEDS ?? 40) }, (_, seed) => seed)
const seeds = seed_fixed !== null ? [seed_fixed]
  : process.env.SEEDS === undefined ? [0, 1, 10, 14, 18, 23, 25, 35] : seeds_all
const steps_count = Number(process.env.STEPS ?? 300)

async function simulate_seed(seed: number) {
  try {
    return await simulate({ seed, steps_count })
  } catch (error) {
    throw new Error(`seed ${seed}: ${(error as Error).message}`, { cause: error })
  }
}

test('the same seed replays the same run', async () => {
  const seed = seed_fixed ?? 7
  const first = await simulate_seed(seed)
  const second = await simulate_seed(seed)
  expect(second.trace_hash).toBe(first.trace_hash)
  expect(second.stats).toEqual(first.stats)
})

test('different seeds explore different runs', async () => {
  const first = await simulate_seed(1)
  const second = await simulate_seed(2)
  expect(second.trace_hash).not.toBe(first.trace_hash)
})

test('every seed keeps fidelity, durability, convergence and liveness', async () => {
  const total: Record<string, number> = {}
  for (const seed of seeds_all) {
    const { stats } = await simulate_seed(seed)
    for (const [name, count] of Object.entries(stats)) total[name] = (total[name] ?? 0) + count
  }
  console.log('simulation totals', total)

  // The invariants mean nothing if the faults never happened. Check the runs were not idle.
  if (seed_fixed === null) {
    for (const name of Object.keys(total) as Array<keyof Stats>) {
      expect(total[name], `${name} happened at least once`).toBeGreaterThan(0)
    }
  }
}, 120_000)

test('a crash at each durable write of a recorded run keeps every check', async () => {
  const steps = [
    'draw', 'send', 'edit', 'talk', 'undo', 'restart', 'resend', 'retry', 'talk',
  ] as const
  let crashes = 0
  for (const seed of seeds) {
    const { writes, replies } = await simulate({ seed, steps })
    expect(writes).toContain('board.snapshot')
    expect(writes).toContain('native.journal')
    expect(writes).toContain('events.state')
    expect(writes).toContain('takes.state')
    expect(writes).toContain('drawing.image')
    expect(replies).toContain('push')
    expect(replies).toContain('revert')
    for (const [index, name] of writes.entries()) {
      for (const when of ['before', 'after'] as const) {
        const where = `seed ${seed}, ${when} write ${index} (${name})`
        try {
          const run = await simulate({ seed, steps, crash: { index, when } })
          expect(run.stats.crashes_during_write).toBe(1)
          expect(run.at_crash).toEqual(writes.slice(0, index + Number(when === 'after')))
          crashes += 1
        } catch (error) {
          throw new Error(where, { cause: error })
        }
      }
    }
  }
  expect(crashes).toBeGreaterThan(0)
  console.log(`checked ${crashes} crashes across ${seeds.length} seeds`)
}, 120_000)

test('a reply lost after its commit is retried and lands once', async () => {
  const seed = seed_fixed ?? 7
  const steps = [
    'draw', 'send', 'edit', 'talk', 'restart', 'resend', 'retry', 'talk', 'undo',
  ] as const
  const { replies } = await simulate({ seed, steps })
  for (const kind of ['push', 'receipt', 'edit', 'revert', 'piece', 'upload'] as const) {
    const lose_reply = replies.indexOf(kind)
    expect(lose_reply).toBeGreaterThanOrEqual(0)
    const run = await simulate({ seed, steps, lose_reply })
    expect(run.lost).toBe(kind)
    expect(run.writes.filter((name) => name === 'events.state')).toHaveLength(1)
    expect(run.writes.filter((name) => name === 'takes.state')).toHaveLength(1)
    expect(run.stats.pieces_kept).toBe(kind === 'piece' ? 1 : 2)
    expect(run.receipts).toBe(kind === 'receipt' ? 1 : 2)
    expect(run.stats.agent_written).toBe(kind === 'edit' ? 0 : 1)
    expect(run.stats.agent_replayed).toBe(1)
    expect(run.stats.reverts_written).toBe(kind === 'revert' ? 0 : 1)
  }
})

// Canvas.tla Fail. Every answer is checked against the disk (AckedKept), and the draw step
// checks the pen and the board agree on its stroke; a page shown an error fails the run.
test('a push whose commit fails is not acked; the page reconnects and the stroke lands once',
  async () => {
    const seed = seed_fixed ?? 7
    const steps = ['draw', 'restart', 'send'] as const
    const run = await simulate({ seed, steps })
    // The stroke is committed while it is drawn, not once the pen has rested.
    const commit = run.step_writes[0]!
    expect(commit).toBeLessThan(run.step_writes[1]!)
    expect(run.writes[commit]).toBe('board.snapshot')
    expect(run.drops).toBe(0)
    const failed = await simulate({ seed, steps, fail: commit })
    expect(failed.drops).toBe(1)
    expect(failed.writes.slice(0, commit + 1)).toEqual(run.writes.slice(0, commit + 1))
    expect(failed.receipts).toBe(1)
  })

test('the clock set back or jumped keeps every check', async () => {
  const seed = seed_fixed ?? 7
  const day_ms = 24 * 60 * 60 * 1000
  for (const jump_ms of [365 * day_ms, -day_ms]) {
    const time = new VirtualTime()
    const start = time.now_ms()
    let fired = 0
    time.timeout_set(() => { fired = time.now_ms() }, 50)
    time.wall_step(jump_ms)
    expect(time.now_ms()).toBe(start + jump_ms)
    expect(time.run_next_elapsed(time.elapsed_ms() + 49)).toBe(false)
    expect(time.run_next_elapsed(time.elapsed_ms() + 1)).toBe(true)
    expect(fired).toBe(start + jump_ms + 50)

    const steps = ['send', 'draw', { jump_ms }, 'edit', 'restart', 'resend', 'retry'] as const
    const run = await simulate({ seed, steps })
    expect(run.receipts).toBe(2)
    expect(run.stats.agent_replayed).toBe(1)
    expect(run.replies).toContain('push')
  }
})
