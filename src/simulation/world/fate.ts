import { pick } from '../outside/chance'
import type { Program } from '../outside/program'
import { is_yink } from '../outside/programs'
import type { Prng } from '../prng'
import { settled, waited } from './run'
import type { World } from './world'

const fates = ['is refused', 'ends at once', 'ends half way', 'stands still'] as const
type Kind = typeof fates[number]
const half_way_ms_max = 20_000
const patience_ms = 20 * 60_000

export function of_yink(program: Program): boolean {
  for (let at: Program | null = program; at !== null; at = at.options.parent) {
    if (is_yink(at)) return true
  }
  return false
}

export class Fate {
  readonly kind: Kind
  program: Program | null = null
  met = false
  private left: number
  private readonly after_ms: number
  private readonly given_away: boolean

  constructor(private readonly world: World, private readonly prng: Prng) {
    this.kind = pick(prng, fates)
    this.left = pick(prng, [0, 0, 1, 2])
    this.after_ms = this.kind === 'ends half way' ? prng.between(20, half_way_ms_max)
      : prng.below(4)
    this.given_away = prng.chance(0.4)
    const { mac } = world
    if (this.kind !== 'is refused') {
      world.starting.add(this.started)
      return
    }
    mac.start_refusal = (name) => {
      if (this.left-- > 0) return false
      this.met = true
      mac.start_refusal = null
      world.note(`${name} cannot be started`)
      return true
    }
  }

  private readonly ends = (): void => {
    if (this.program?.stands_still) this.program.signal('SIGKILL')
  }

  private readonly started = (program: Program): void => {
    if (program.options.parent === null || !is_yink(program.options.parent)) return
    if (this.met || this.left-- > 0) return
    this.met = true
    this.program = program
    const { world } = this
    world.note(`${program.name} ${program.pid} ${this.kind}`)
    world.clock.after(this.after_ms, null, () => {
      if (this.kind === 'stands still') {
        program.stands_still = true
        world.heals.push(this.ends)
      }
      if (this.kind === 'stands still') return
      program.signal('SIGKILL')
      if (this.given_away) this.give_away(program.pid)
    })
  }

  private give_away(pid: number): void {
    const { mac } = this.world
    mac.pid_wanted = pid
    const other = mac.start('/bin/sleep', [String(this.prng.between(60, 7200))],
      { name: 'a program of the person’s', cwd: mac.home })
    this.world.note(`${other.name} has the number ${other.pid} now`)
  }

  async over(): Promise<boolean> {
    const { world, program } = this
    world.starting.delete(this.started)
    if (this.kind === 'is refused') world.mac.start_refusal = null
    if (program === null) return this.met
    await waited(world, () => program.gone, patience_ms)
    if (!program.gone) program.signal('SIGKILL')
    await settled(world, 1000)
    return true
  }
}

export function signals_watch(world: World): void {
  world.mac.on_signal = (by, to, signal) => {
    if (signal === '0' || !is_yink(by) || of_yink(to)) return
    world.finding('nobody changes what is not theirs', `ends another’s program: ${by.name}`,
      `${by.name} sent ${signal} to a program that Yink did not start.`,
      `${by.name} ${by.pid} to ${to.name} ${to.pid}, started at ${to.started_ms} ms`)
  }
}
