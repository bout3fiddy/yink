// A step is one thing somebody does, or that happens to a computer. It chooses everything by the
// chance it is given and by what there is at that moment, so the same steps give the same run, and
// a run cut down to fewer steps still makes sense.

import type { Prng } from '../prng'
import type { World } from './world'

export type Step = {
  readonly name: string
  // How often, against the others. Each run changes the weights, and leaves some steps out.
  readonly weight: number
  // Whether it may be done in a calm moment, alone and with nothing wrong. It then asks for what
  // anybody would grant, says so with `world.works`, and ends when all of it is done. What tries
  // very much at once has a number: how often it is chosen against the others, which count one.
  readonly calm?: boolean | number
  // How many others are done just before it in a calm moment, of those the run has not done yet:
  // for one that goes over all that was asked until then.
  readonly after?: number
  // Whether it makes what many others need, who do nothing without it.
  readonly makes?: true
  // Whether it asks so much that the pages are mostly put out of sight for it: each that is seen
  // asks for all that changed, every time.
  readonly much?: true
  readonly run: (world: World, prng: Prng) => Promise<unknown> | unknown
}

export type StepDone = { readonly name: string; readonly seed: number; readonly gap_ms: number }
