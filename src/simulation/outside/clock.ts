import { assert } from '../../shared/assert'

export type Owner = {
  readonly gone: boolean
  enter(run: () => void): void
}

export type Job = {
  at_ms: number
  order: number
  run: () => void
  readonly owner: Owner | null
  readonly every_ms: number | null
  state: 'waiting' | 'done' | 'cancelled'
}

const jobs_max = 200_000
const settle_turns = 2
const immediate = globalThis.setImmediate

const turn = () => new Promise<void>((done) => immediate(done))

export class Clock {
  private now = 0
  private orders = 0
  private readonly heap: Job[] = []
  private holds: { held: (owner: Owner) => boolean; until_ms: number }[] = []
  jobs_count = 0
  running: Owner | null = null

  constructor(readonly started_ms: number) {
    assert(Number.isSafeInteger(started_ms) && started_ms > 0, 'a run begins on a real date')
  }

  elapsed_ms(): number {
    return this.now
  }

  date_ms(): number {
    return this.started_ms + this.now
  }

  waiting_count(): number {
    let count = 0
    for (const job of this.heap) if (job.state === 'waiting' && !job.owner?.gone) count += 1
    return count
  }

  after(delay_ms: number, owner: Owner | null, run: () => void, every_ms: number | null = null) {
    assert(this.heap.length < jobs_max, 'waiting work is bounded')
    const delay = Number.isFinite(delay_ms) ? Math.max(0, delay_ms) : 0
    const at_ms = this.awake_ms(owner, this.now + delay)
    const job: Job = { at_ms, order: ++this.orders, run, owner, every_ms, state: 'waiting' }
    this.push(job)
    return job
  }

  first(owner: Owner | null, run: () => void): void {
    const at_ms = this.awake_ms(owner, this.now)
    this.push({ at_ms, order: 0, run, owner, every_ms: null, state: 'waiting' })
  }

  cancel(job: Job | null | undefined): void {
    if (job && job.state === 'waiting') job.state = 'cancelled'
  }

  hold(held: (owner: Owner) => boolean, until_ms: number, shifts: boolean): void {
    assert(until_ms >= this.now, 'a sleep ends later')
    const asleep_ms = until_ms - this.now
    const jobs = this.heap.splice(0, this.heap.length)
    for (const job of jobs) {
      if (job.owner !== null && held(job.owner)) {
        job.at_ms = shifts ? job.at_ms + asleep_ms : Math.max(job.at_ms, until_ms)
      }
      this.push(job)
    }
    this.holds.push({ held, until_ms })
  }

  private awake_ms(owner: Owner | null, at_ms: number): number {
    if (this.holds.length === 0 || owner === null) return at_ms
    if (this.holds.some((hold) => hold.until_ms <= this.now)) {
      this.holds = this.holds.filter((hold) => hold.until_ms > this.now)
    }
    let at = at_ms
    for (const { held, until_ms } of this.holds) if (held(owner)) at = Math.max(at, until_ms)
    return at
  }

  async step(until_ms: number): Promise<boolean> {
    assert(until_ms >= this.now, 'time does not run backwards')
    const job = this.take(until_ms)
    if (job === null) {
      this.now = until_ms
      return false
    }

    this.now = Math.max(this.now, job.at_ms)
    this.jobs_count += 1
    if (job.every_ms === null) job.state = 'done'
    else {
      job.at_ms = this.now + Math.max(1, job.every_ms)
      job.order = ++this.orders
      this.push(job)
    }

    const { on_ran } = this
    const before = on_ran === null ? null : process.cpuUsage()
    await this.enter(job.owner, job.run)
    this.on_job?.(job.owner)
    if (before !== null) {
      const { user, system } = process.cpuUsage(before)
      on_ran?.(job.owner, (user + system) / 1000)
    }
    return true
  }

  on_ran: ((owner: Owner | null, cpu_ms: number) => void) | null = null

  on_job: ((owner: Owner | null) => void) | null = null

  async enter(owner: Owner | null, run: () => void): Promise<void> {
    assert(this.running === null, 'one thing is run at a time')
    this.running = owner
    try {
      if (owner === null) run()
      else owner.enter(run)
      await this.settle()
    } finally {
      this.running = null
    }
  }

  async settle(): Promise<void> {
    for (let count = 0; count < settle_turns; count += 1) await turn()
  }

  async run_for(duration_ms: number): Promise<void> {
    const until_ms = this.now + duration_ms
    while (await this.step(until_ms)) {}
  }

  async run_until(done: () => boolean, most_ms: number): Promise<boolean> {
    const until_ms = this.now + most_ms
    while (!done()) if (!(await this.step(until_ms))) return done()
    return true
  }

  private take(until_ms: number): Job | null {
    while (this.heap.length > 0) {
      const first = this.heap[0]!
      if (first.state !== 'waiting' || first.owner?.gone) {
        this.pop()
        continue
      }
      if (first.at_ms > until_ms) return null
      this.pop()
      return first
    }
    return null
  }

  private push(job: Job): void {
    const { heap } = this
    let at = heap.length
    heap.push(job)
    while (at > 0) {
      const parent = (at - 1) >> 1
      if (!before(job, heap[parent]!)) break
      heap[at] = heap[parent]!
      at = parent
    }
    heap[at] = job
  }

  private pop(): void {
    const { heap } = this
    const last = heap.pop()!
    if (heap.length === 0) return
    let at = 0
    for (;;) {
      let child = at * 2 + 1
      if (child >= heap.length) break
      if (child + 1 < heap.length && before(heap[child + 1]!, heap[child]!)) child += 1
      if (!before(heap[child]!, last)) break
      heap[at] = heap[child]!
      at = child
    }
    heap[at] = last
  }
}

const before = (a: Job, b: Job) => a.at_ms < b.at_ms || (a.at_ms === b.at_ms && a.order < b.order)
