// How often the programs of a run do the same thing. What is done hundreds of times in a minute,
// with nobody asking for it, goes round without a pause: it keeps the computer busy, and costs
// battery and disk.

import type { Program } from '../outside/program'
import type { World } from './world'

const minute_ms = 60_000
// A page that asks whether a voice has finished gives a tenth of a second of its sound at a time,
// which is 600 times a minute, more than any other.
const times_max = 700
// What is asked of a program may make it write or ask so often: it is then no doing of its own.
const each_max = { writes: 4, asks: 1, starts: 0 } as const
// What was found out goes on, but waits for each answer twice as long as for the last, up to this:
// programs wait a minute for one. Else a run would do nothing else any more.
const wait_ms_first = 500
const wait_ms_max = 50_000

const words = {
  asks: 'asks the same', writes: 'writes the same', starts: 'starts the same',
} as const
// While nobody does anything, for each minute of it. Several times what Yink does then: it asks the
// router for a way in each time a device that is away tries to come.
const idle_max = { asks: 40, writes: 5, starts: 8 } as const
// Workflows that are due at one moment are done at once: only what goes on is in several minutes.
const idle_minutes_min = 3

type Done = {
  readonly what: keyof typeof words, readonly name: string, readonly place: string, count: number
  readonly minutes: Set<number>
}

// Without the ids in it, as many of one kind are as bad as one.
const place_of = (where: string): string =>
  where.replace(/\?.*/, '').replace(/[0-9a-f-]{12,}/g, '…')

export class Rates {
  private minute = 0
  private readonly counts = new Map<string, number>()
  // How often each program was asked for something in this minute, by its number.
  private readonly asked = new Map<number, number>()
  // What was found to ask without a pause, and how long it waited for its last answer.
  private readonly waits = new Map<string, number>()
  // What was done since nobody does anything, while that is so.
  private idle: Map<string, Done> | null = null

  constructor(private readonly world: World) {}

  private minute_look(): void {
    const minute = Math.floor(this.world.clock.elapsed_ms() / minute_ms)
    if (minute === this.minute) return
    this.minute = minute
    this.counts.clear()
    this.asked.clear()
  }

  asked_of({ pid }: Program): void {
    this.minute_look()
    this.asked.set(pid, (this.asked.get(pid) ?? 0) + 1)
  }

  // What an agent's program writes may come of what the board was asked for its agent.
  private asked_for(program: Program, what: keyof typeof words): number {
    const { server } = this.world
    const through = what === 'writes' && server !== null && server !== program
      ? this.asked.get(server.pid) ?? 0 : 0
    return through + (this.asked.get(program.pid) ?? 0)
  }

  // How much longer than the network takes a program waits for this answer.
  wait_ms(program: Program, where: string): number {
    const key = `${program.pid} asks ${place_of(where)}`
    const last_ms = this.waits.get(key)
    if (last_ms === undefined) return 0
    this.waits.set(key, Math.min(2 * last_ms, wait_ms_max))
    return last_ms
  }

  did(program: Program, what: keyof typeof words, where: string): void {
    const { world, counts } = this
    this.minute_look()
    const place = place_of(where)
    const key = `${program.pid} ${what} ${place}`
    if (this.idle !== null) {
      const done = this.idle.get(key) ?? {
        what, name: program.name, place, count: 0, minutes: new Set(),
      }
      done.count += 1
      done.minutes.add(this.minute)
      this.idle.set(key, done)
    }
    const count = (counts.get(key) ?? 0) + 1
    counts.set(key, count)
    if (count < times_max || count % 100 !== 0) return
    if (count <= each_max[what] * this.asked_for(program, what)) return
    if (what === 'asks' && !this.waits.has(key)) this.waits.set(key, wait_ms_first)
    world.finding('nothing goes round without a pause',
      `without a pause: ${program.name} ${what} ${place}`,
      `The ${program.name} ${words[what]} ${count} times within a minute: ${place}`,
      `${program.options.argv.join(' ').slice(0, 500)}\nlast ${where}`)
  }

  idle_begin(): void {
    this.idle = new Map()
  }

  idle_end(minutes: number): void {
    for (const { what, name, place, count, minutes: seen } of this.idle?.values() ?? []) {
      if (seen.size < idle_minutes_min || count <= idle_max[what] * minutes) continue
      this.world.finding('nobody asked for it, so little is done', `idle: ${name} ${what} ${place}`,
        `In ${minutes} minutes in which nobody did anything, the ${name} ${words[what]} ` +
          `${count} times: ${place}`)
    }
    this.idle = null
  }
}
