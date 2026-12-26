// Makes the runs that simulation.test.ts asks for, in processes of their own: bun's tests take
// every error that nobody caught for their own, and in a run those belong to the programs in it.

import { assert } from '../shared/assert'
import { given, pieces_do, share_out } from './processes'
import { kits_all } from './steps/all'
import { cut_down } from './world/cut_down'
import { plan_make, run } from './world/run'
import { traced, type Trace } from './world/trace'
import { packs_of, type Packs, type Texts } from './yink/install'

export type Asked = {
  // Which of the packs it is given.
  readonly yink: string
  readonly seed: number
  // What the run found before, when it is to be cut down to the steps that needs.
  readonly cut: string | null
}
export type Came = {
  readonly trace: Trace
  readonly log: readonly string[]
  readonly keys: readonly string[]
  readonly steps_count: number
}

export const steps_count = 25
// Cutting down goes on as long as it may. The test needs to see it remove something, so it gets
// little time first, and twice as much each time it was too little for a slow computer.
const cut_ms_first = 2000
const cut_ms_max = 32_000
const work_ms_max = 90_000

// Asks for one run after another, two at a time, and tells what came of each.
export async function runs_try(
  yinks: Readonly<Record<string, Texts>>, asked: Iterable<Asked>,
  heard: (one: Asked, came: Came) => void,
): Promise<void> {
  await share_out<Asked, Came>({
    file: import.meta.path, args: [], pieces: asked, count: 2, given: yinks, work_ms_max,
    told: (one, came, printed) => {
      assert(came !== null, `run ${one.seed} did not end: ${printed}`)
      heard(one, came)
    },
  })
}

async function tried(packs: Packs, { seed, cut }: Asked): Promise<Came> {
  let plan = plan_make(seed, kits_all, steps_count)
  if (cut !== null) {
    const failed = await run(packs, kits_all, seed, plan)
    for (let ms = cut_ms_first; ms <= cut_ms_max && plan.length === steps_count; ms *= 2) {
      plan = [...(await cut_down(packs, kits_all, failed, cut, ms)).plan]
    }
  }
  let trace: (() => Trace) | null = null
  const { log, findings } = await run(packs, kits_all, seed, plan, (world) => {
    trace = traced(world)
  })
  const keys = findings.map(({ key }) => key)
  return { trace: trace!() as Trace, log, keys, steps_count: plan.length }
}

if (import.meta.main) {
  const texts = given<Record<string, Texts>>()
  const packs = new Map<string, Packs>()
  await pieces_do(async (asked: Asked) => {
    const made = packs.get(asked.yink) ?? await packs_of(texts[asked.yink]!)
    packs.set(asked.yink, made)
    return tried(made, asked)
  })
}
