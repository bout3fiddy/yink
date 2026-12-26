// One run from its seed: which steps, when, and what is looked at in between. The same seed and
// the same steps give the same run to the last byte sent.

import { assert } from '../../shared/assert'
import { pick, prng_named } from '../outside/chance'
import { Gone, Program } from '../outside/program'
import { zone_enter, zone_leave } from '../outside/zone'
import type { Prng } from '../prng'
import type { Packs } from '../yink/install'
import { damage_check, quiet, type Looked } from './checks'
import type { Comparison } from './comparisons'
import type { Effect } from './effects'
import type { Finding } from './findings'
import type { Step, StepDone } from './step'
import { leftover_check } from './leftover'
import { times_ms } from './times'
import { when } from './when'
import { World } from './world'

// Something that must hold in a quiet time: when all trouble is over, the board runs, and nothing
// asked is still under way. It is looked at before and after the program is started again.
export type Check = (world: World, prng: Prng) => Promise<void> | void

// One part of what a run is made of, such as all that has to do with guests.
export type Kit = {
  // In how many of the runs it has a part, for one that takes long. All of them by default. What
  // its changes leave behind is looked at in every run.
  readonly share?: number
  // Puts on the computer what the part needs, before anything runs.
  readonly setup?: (world: World) => void
  // What it does first, once the board runs.
  readonly begin?: (world: World, looked: Looked) => Promise<void>
  readonly steps?: readonly Step[]
  // An optional choice for the last quiet step, when looking for histories still untested.
  readonly explore?: Step
  // What each change is to leave behind.
  readonly effects?: readonly Effect[]
  readonly checks?: readonly Check[]
}

const steps_of = (kits: readonly Kit[]) => kits.flatMap(({ steps }) => steps ?? [])

export type RunResult = {
  readonly seed: number
  readonly plan: readonly StepDone[]
  readonly findings: readonly Finding[]
  readonly compared: readonly Comparison[]
  readonly log: readonly string[]
  readonly not_simulated: readonly string[]
  readonly answers: World['answers']
  readonly jobs: number
  readonly elapsed_ms: number
}

const quiet_name = 'quiet'
const settle_ms = 2000
// Longer than any time in which nobody is there.
const driven_ms_max = 400 * 24 * 3600_000
// How many runs end with a file being damaged.
const damage_chance = 0.4
// How many go on for days, to see what is left of what is gone: it takes several seconds.
const leftover_chance = 0.03
const gap_ms_max = 2 * 3600_000
const named_chance = 0.06
const gaps_named = times_ms.filter((ms) => ms <= gap_ms_max)
let world_running: World | null = null
let watching = false

// What watches a program runs within its work, and an error there is not the program's.
const own_file = /\/src\/simulation\/(\w+)\//
const watches = ['steps', 'world', 'agents']
function of_the_watching(error: unknown): boolean {
  const stack = error instanceof Error ? error.stack ?? '' : ''
  const first = stack.split('\n').find((line) => /\.[jt]sx?:\d+/.test(line)) ?? ''
  return watches.includes(own_file.exec(first)?.[1] ?? '')
}

// What nobody caught belongs to the program that ran then. Without one, the run itself is wrong.
function failures_watch(): void {
  if (watching) return
  watching = true
  const uncaught = (kind: 'unhandledRejection' | 'uncaughtException') => (error: unknown) => {
    if (error instanceof Gone) return
    if (world_running !== null && of_the_watching(error)) {
      return fault(world_running, 'what looks on', error)
    }
    const running = world_running?.clock.running ??
      (error instanceof Error ? world_running?.mac.met_by.get(error) : null)
    if (running instanceof Program) return running.failed(error, kind)
    if (world_running === null) throw error
    return fault(world_running, 'outside of every program', error)
  }
  process.on('unhandledRejection', uncaught('unhandledRejection'))
  process.on('uncaughtException', uncaught('uncaughtException'))
}

function fault(world: World, step: string, error: unknown): void {
  const words = error instanceof Error ? error.stack ?? error.message : String(error)
  world.finding('the simulation itself', `the simulation itself: ${step}`,
    `The simulation failed in “${step}”: ${String(error).slice(0, 200)}`, words)
}

// The parts that a run has, by its seed alone, so that a plan cut short keeps them.
function kits_taken(seed: number, kits: readonly Kit[]): readonly Kit[] {
  const prng = prng_named(seed, 'parts')
  return kits.filter(({ share = 1 }) => prng.chance(share))
}

// How many kinds of steps a run leaves out.
const left_out_share = 0.2
// How many runs do only a few kinds of steps, over and over, most of them of one part. What needs
// several things of one kind, one after another, hardly ever comes when all kinds take turns.
const narrow_share = 0.3
const narrow_kinds = { least: 4, most: 14 } as const
const narrow_own_chance = 0.6

type Liked = readonly (readonly [string, number])[]

// What a kind of step is given goes by its name. So one more kind takes only the places in a plan
// that it wins, and the seeds that the gate has chosen (gate.ts) stay worth as much.
const by_name = (seed: number, what: string, name: string): Prng =>
  prng_named(seed, `${what} ${name}`)

function liked_few(seed: number, prng: Prng, taken: readonly Kit[]): Liked {
  const drawn = <T>(list: readonly T[], name: (one: T) => string): T[] =>
    list.map((one) => ({ one, at: by_name(seed, 'few', name(one)).fraction() }))
      .sort((one, other) => one.at - other.at).map(({ one }) => one)
  const parts = taken.filter(({ steps }) => (steps?.length ?? 0) > 3).map(({ steps }) => steps!)
  const own = drawn(drawn(parts, ([first]) => first!.name)[0]!, ({ name }) => name)
  const all = drawn(steps_of(taken), ({ name }) => name)
  const few = new Set<string>()
  const count = Math.min(all.length, prng.between(narrow_kinds.least, narrow_kinds.most))
  while (few.size < count) {
    const from = own.length > 0 && prng.chance(narrow_own_chance) ? own : all
    few.add(from.shift()!.name)
  }
  return [...few].map((name) => [name, 0.3 + by_name(seed, 'likes', name).fraction()] as const)
}

const liked_all = (seed: number, taken: readonly Kit[]): Liked =>
  steps_of(taken).map(({ name, weight }) => {
    const prng = by_name(seed, 'likes', name)
    const factor = prng.chance(left_out_share) ? 0
      : 0.2 + prng.fraction() * (prng.chance(0.2) ? 6 : 1.8)
    return [name, weight * factor] as const
  })

// Each waits for its turn, the shorter the more it is liked. The first one has the place.
function first_of(seed: number, liked: Liked): string {
  let first: { name: string; at: number } | null = null
  for (const [name, weight] of liked) {
    if (weight === 0) continue
    const at = -Math.log(1 - by_name(seed, 'turn', name).fraction()) / weight
    if (first === null || at < first.at) first = { name, at }
  }
  assert(first !== null, 'a run likes some kind of step')
  return first.name
}

// Which steps a run takes. Each run likes other ones, and leaves some out, so that what only shows
// when one thing is done over and over has its chance too.
export function plan_make(seed: number, kits: readonly Kit[], count: number): StepDone[] {
  const taken = kits_taken(seed, kits)
  const prng = prng_named(seed, 'plan')
  const liked = prng.chance(narrow_share)
    ? liked_few(seed, prng_named(seed, 'narrow'), taken) : liked_all(seed, taken)
  const quiet_every = prng.between(15, 60)
  const slow = prng.chance(0.2)
  return Array.from({ length: count }, (_, before) => {
    const place = prng_named(seed, `place ${before}`)
    const own_seed = place.below(2 ** 32)
    const name = (before + 1) % quiet_every === 0 ? quiet_name : first_of(own_seed, liked)
    return { name, seed: own_seed, gap_ms: gap(place, slow) }
  })
}

function gap(prng: Prng, slow: boolean): number {
  // Just when something that Yink waits for, or lets last, is over.
  if (prng.chance(named_chance)) return pick(prng, gaps_named) + prng.between(-1, 1)
  const at = prng.fraction()
  if (at < (slow ? 0.1 : 0.4)) return prng.below(6)
  if (at < 0.8) return prng.between(5, 500)
  if (at < 0.96) return prng.between(500, 30_000)
  return prng.between(30_000, gap_ms_max)
}

export async function run(
  packs: Packs,
  kits: readonly Kit[],
  seed: number,
  plan: readonly StepDone[],
  watch?: (world: World) => void,
): Promise<RunResult> {
  failures_watch()
  assert(world_running === null, 'one run is made at a time')
  const { zone, date_ms } = when(seed)
  zone_enter(zone)
  const effects = kits.flatMap((kit) => kit.effects ?? [])
  const taken = kits_taken(seed, kits)
  const world = world_running = new World(seed, date_ms, packs, effects)
  world.note(`it is ${new Date(date_ms).toString()}`)
  watch?.(world)
  const steps_named = new Map(steps_of(kits).map((step) => [step.name, step]))
  assert(steps_named.size === steps_of(kits).length, 'a step has a name of its own')
  const looked_at: Looked = {
    checks: taken.flatMap((kit) => kit.checks ?? []),
    calm_steps: steps_of(taken).filter(({ calm }) => calm),
    explore: taken.find((kit) => kit.explore)?.explore,
  }
  try {
    for (const { setup } of taken) setup?.(world)
    await driven(world, async () => {
      world.board_start()
      await waited(world, () => world.serving(), 30_000)
      await world.stage.open('/')
      for (const { begin } of taken) await begin?.(world, looked_at)
    })
    for (const { name, seed: chance, gap_ms } of plan) {
      if (world.clock.jobs_count > world.jobs_most) {
        world.note('the rest of the steps is left out')
        break
      }
      world.step += 1
      world.on_step?.()
      if (name === quiet_name) {
        await driven(world, () => quiet(world, prng_named(chance, name), looked_at))
      }
      else {
        const step = steps_named.get(name)
        assert(step !== undefined, `there is a step "${name}"`)
        step_begin(world, step, prng_named(chance, name))
      }
      await world.clock.run_for(gap_ms + world.skip_ms)
      world.skip_ms = 0
    }
    await ending(world, seed, looked_at)
  } catch (error) {
    fault(world, 'the run', error)
  } finally {
    world.end()
    await world.clock.settle()
    world_running = null
    zone_leave()
  }
  const { findings, log, not_simulated, clock, answers } = world
  return {
    seed, plan, findings: findings.list, log, not_simulated: [...not_simulated], answers,
    jobs: clock.jobs_count, elapsed_ms: clock.elapsed_ms(), compared: [...world.compared],
  }
}

// All trouble is over, and all is looked at once more. Some runs go on for days then, and some find
// a file damaged.
async function ending(world: World, seed: number, looked_at: Looked): Promise<void> {
  world.step += 1
  world.on_step?.()
  await driven(world, () => quiet(world, prng_named(seed, 'last'), looked_at))
  const tired = world.clock.jobs_count > 2 * world.jobs_most
  if (!tired && prng_named(seed, 'leftover').chance(leftover_chance)) {
    await driven(world, () => leftover_check(world))
  }
  const damage = prng_named(seed, 'damage')
  if (damage.chance(damage_chance)) await driven(world, () => damage_check(world, damage))
}

// A step goes on by itself, while others begin.
function step_begin(world: World, { name, run: work }: Step, prng: Prng): void {
  world.steps_waiting += 1
  world.steps_done.add(name)
  world.clock.after(0, null, () => void (async () => work(world, prng))()
    .catch((error: unknown) => error instanceof Gone
      ? world.note(`“${name}” ends with the program it used`) : fault(world, name, error))
    .finally(() => world.steps_waiting -= 1))
}

// Runs something that waits for answers, while the time goes on.
async function driven(world: World, work: () => Promise<unknown>): Promise<void> {
  let state: 'waiting' | 'done' = 'waiting'
  let failed: { error: unknown } | null = null
  world.clock.after(0, null, () => void work().then(() => {}, (error: unknown) => {
    failed = { error }
  }).finally(() => state = 'done'))
  const ended = await world.clock.run_until(() => state === 'done', driven_ms_max)
  if (failed !== null) throw (failed as { error: unknown }).error
  assert(ended, 'what is waited for ends')
}

// For use inside `driven`: a moment at which something holds, or the end of the patience.
export function waited(world: World, held: () => boolean, most_ms: number): Promise<boolean> {
  const from_ms = world.clock.elapsed_ms()
  return new Promise((done) => {
    const look = () => {
      if (held()) return done(true)
      const waited_ms = world.clock.elapsed_ms() - from_ms
      if (waited_ms >= most_ms) return done(false)
      // Less often once it takes long: each look costs.
      return void world.clock.after(waited_ms < 1000 ? 5 : 50, null, look)
    }
    look()
  })
}

export const settled = (world: World, ms = settle_ms): Promise<void> =>
  new Promise((done) => void world.clock.after(ms, null, done))
