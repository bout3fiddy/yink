// Yink's real page on every device of a run, the hands of the people who use it, and what must hold
// of what they see.

import { screens_of } from '../../screen/screens'
import { pick, pick_weighted, prng_named } from '../../outside/chance'
import type { Kit } from '../../world/run'
import type { Step } from '../../world/step'
import { accounts_keep } from './accounts'
import { alike_steps } from './alike'
import { broken_steps } from './broken'
import { errors_watch, screens_check } from './checks'
import { counted_check, counted_steps } from './counted'
import { deep_steps } from './deep'
import { failing_steps } from './failing'
import { finger_steps } from './fingers'
import { gone_steps } from './gone'
import { hand_steps } from './hands'
import { life_steps } from './life'
import { meanwhile_steps } from './meanwhile'
import { place_steps } from './places'
import { devices } from './pages'
import { fast_steps, press_missed } from './fast'
import { recorder_steps } from './recorders'
import { script_steps } from './scripts'
import { left_quiet, speech_steps } from './speech'
import { long_speech_steps } from './speech_long'
import { thing_steps, things_first } from './things'
import { visit_noted } from './visited'

// Pages take most of the time of a run that has them, so that most have none.
const share = 0.35
// To open a page costs as much as many steps at it, so a run with pages uses them well.
const often = 1

const steps: readonly Step[] = [
  ...life_steps, ...hand_steps, ...fast_steps, ...speech_steps, ...long_speech_steps,
  ...place_steps, ...thing_steps, ...script_steps, ...failing_steps, ...gone_steps,
  ...finger_steps, ...alike_steps, ...deep_steps, ...counted_steps,
  ...recorder_steps, ...broken_steps, ...meanwhile_steps,
]

// People stay with a few things. Half of what is done at the pages of a run is of two or three
// kinds, so that these are done often enough to meet themselves and each other.
const goes_on: Step = {
  name: 'somebody goes on with what they like',
  weight: steps.reduce((sum, { weight }) => sum + weight, 0),
  run: async (world, prng) => {
    const first = prng_named(world.seed, 'what they like at a page')
    const some = Array.from({ length: first.between(2, 3) }, () =>
      pick_weighted(first, steps.map((step) => [step, step.weight] as const)))
    const { name, run } = pick(prng, some)
    world.note(`goes on: ${name}`)
    await run(world, prng)
  },
}

export const screens_kit: Kit = {
  share,
  setup: (world) => {
    errors_watch(world)
    accounts_keep(screens_of(world))
    screens_of(world).on_left = left_quiet
    screens_of(world).on_miss = press_missed
    screens_of(world).on_kept = visit_noted
    world.leaves.push(async (dark) => {
      for (const device of devices(world)) {
        await left_quiet(device)
        if (dark) device.awake_set(false)
      }
    })
  },
  begin: things_first,
  steps: [...steps, goes_on].map((step) => ({ ...step, weight: step.weight * often })),
  checks: [screens_check, counted_check],
}
