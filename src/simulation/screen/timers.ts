// A page's timers, which stop when the system stops the page and go on when it does.

import type { Clock, Job } from '../outside/clock'
import type { Program } from '../outside/program'

type Timer = {
  readonly run: (...args: unknown[]) => void
  readonly args: unknown[]
  readonly every_ms: number | null
  due_ms: number
  job: Job | null
}

const ms_max = 2 ** 31 - 1
// How often timers run in a page that has long been out of sight.
export const slow_ms = 60_000
const lasting_ms = 10 * 60_000

export class Timers {
  readonly all = new Map<number, Timer>()
  private count = 0
  private stopped = false
  slowed = false

  constructor(private readonly clock: Clock, private readonly program: Program) {}

  set(run: Timer['run'], wait: unknown, repeats: boolean, args: unknown[]): number {
    this.program.check()
    const asked = Number(wait)
    // A wait longer than a browser can count is over at once.
    const ms = asked >= 1 && asked <= ms_max ? Math.trunc(asked) : 1
    const id = ++this.count
    const due_ms = this.clock.elapsed_ms() + ms
    const timer: Timer = { run, args, every_ms: repeats ? ms : null, due_ms, job: null }
    this.all.set(id, timer)
    if (!this.stopped) this.arm(id, timer)
    return id
  }

  private arm(id: number, timer: Timer): void {
    const now_ms = this.clock.elapsed_ms()
    const due_ms = this.slowed ? Math.ceil(timer.due_ms / slow_ms) * slow_ms : timer.due_ms
    const wait_ms = Math.max(0, due_ms - now_ms)
    timer.job = this.clock.after(wait_ms, this.program, () => {
      timer.job = null
      if (this.all.get(id) !== timer) return
      if (timer.every_ms === null) this.all.delete(id)
      else {
        timer.due_ms = this.clock.elapsed_ms() + timer.every_ms
        if (!this.stopped) this.arm(id, timer)
      }
      timer.run(...timer.args)
    })
  }

  clear(id: unknown): void {
    const timer = this.all.get(Number(id))
    if (timer === undefined) return
    this.clock.cancel(timer.job)
    this.all.delete(Number(id))
  }

  // How many stay: those that repeat, or run once but much later. The others are gone by themselves
  // soon, such as the end of the time given to each request.
  lasting(): number {
    const late_ms = this.clock.elapsed_ms() + lasting_ms
    return [...this.all.values()]
      .filter(({ every_ms, due_ms }) => every_ms !== null || due_ms > late_ms).length
  }

  // How many run again and again.
  repeating(): number {
    return [...this.all.values()].filter(({ every_ms }) => every_ms !== null).length
  }

  // The timers that wait now, most frequent first, by the text of what they run.
  told(): string {
    const counts = new Map<string, number>()
    for (const { run, every_ms } of this.all.values()) {
      const words = String(run).replace(/\s+/g, ' ').slice(0, 160)
      const name = `${every_ms === null ? 'once' : `every ${every_ms} ms`}: ${words}`
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([name, count]) => `${count} × ${name}`).join('\n')
  }

  slow(slowed: boolean): void {
    if (this.slowed === slowed) return
    this.slowed = slowed
    if (this.stopped) return
    this.stop()
    this.go_on()
  }

  stop(): void {
    this.stopped = true
    for (const timer of this.all.values()) {
      this.clock.cancel(timer.job)
      timer.job = null
    }
  }

  go_on(): void {
    this.stopped = false
    for (const [id, timer] of this.all) this.arm(id, timer)
  }
}
