// Cuts a failing run down to the few steps it needs. Every try is a whole run from the start, and
// is as good when it ends in a finding of the same key.

import type { Packs } from '../yink/install'
import { run, type Kit, type RunResult } from './run'
import type { StepDone } from './step'

const tries_max = 400

export async function cut_down(
  packs: Packs,
  kits: readonly Kit[],
  failed: RunResult,
  key: string,
  ms_max: number,
): Promise<RunResult> {
  const until = performance.now() + ms_max
  let best = failed
  let tries = 0
  const fails = async (plan: readonly StepDone[]): Promise<boolean> => {
    tries += 1
    const result = await run(packs, kits, failed.seed, plan)
    if (!result.findings.some((one) => one.key === key)) return false
    best = result
    return true
  }
  const time_left = () => tries < tries_max && performance.now() < until

  // First what came after it, then halves, quarters and so on of what is left.
  const at_step = failed.findings.find((one) => one.key === key)?.step ?? failed.plan.length
  if (at_step < best.plan.length) await fails(best.plan.slice(0, at_step))
  for (let size = Math.ceil(best.plan.length / 2); size >= 1 && time_left();) {
    let removed = false
    for (let from = 0; from < best.plan.length && time_left();) {
      const plan = [...best.plan.slice(0, from), ...best.plan.slice(from + size)]
      if (await fails(plan)) removed = true
      else from += size
    }
    if (size === 1 && !removed) break
    if (size > 1) size = Math.ceil(size / 2)
  }

  // Then the times between them, so what is left has only the waits it needs.
  for (let at = 0; at < best.plan.length && time_left(); at += 1) {
    for (const gap_ms of [0, 1, 100, 5000]) {
      if (gap_ms >= best.plan[at]!.gap_ms) break
      if (await fails(best.plan.map((one, index) => index === at ? { ...one, gap_ms } : one))) break
    }
  }
  return best
}
