import type { Prng } from '../prng'
import type { World } from './world'

export type Step = {
  readonly name: string
  readonly weight: number
  readonly calm?: boolean | number
  readonly after?: number
  readonly makes?: true
  readonly much?: true
  readonly run: (world: World, prng: Prng) => Promise<unknown> | unknown
}

export type StepDone = { readonly name: string; readonly seed: number; readonly gap_ms: number }
