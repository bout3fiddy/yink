import { alike } from './views'
import type { World } from './world'

type Write = {
  readonly value: unknown
  readonly from_ms: number
  until_ms: number
  outcome: 'waiting' | 'done' | 'refused' | 'unknown'
}

export type SlotRead = (world: World, name: string) => Promise<unknown>

type Slot = { readonly name: string; readonly read: SlotRead; readonly writes: Write[] }

const writes_max = 200
export const unsure = Symbol('unsure')

export class Slots {
  private readonly all = new Map<string, Slot>()
  private readonly ended = new Set<string>()
  away = false
  away_count = 0

  constructor(private readonly world: World) {}

  write(
    name: string,
    read: SlotRead,
    value: unknown,
    from_ms = this.world.clock.elapsed_ms(),
  ): (answer: { status: number }) => void {
    const { clock } = this.world
    if (this.ended.has(name)) return () => {}
    let slot = this.all.get(name)
    if (slot === undefined) this.all.set(name, slot = { name, read, writes: [] })
    const write: Write = {
      value, from_ms, until_ms: Infinity, outcome: 'waiting',
    }
    slot.writes.push(write)
    if (slot.writes.length > writes_max) slot.writes.shift()
    return ({ status }) => {
      write.until_ms = clock.elapsed_ms()
      write.outcome = status === 0 || status >= 500 ? 'unknown' : status < 300 ? 'done' : 'refused'
    }
  }

  end(name: string): void {
    this.all.delete(name)
    this.ended.add(name)
  }

  since(name: string, since_ms: number): { may: unknown[]; not: unknown[] } | null {
    const writes = this.all.get(name)?.writes ?? []
    const done = writes.filter(({ outcome }) => outcome === 'done')
    if (done.length === 0 || this.world.since(done.at(-1)!.from_ms) !== '') return null
    const gone = ({ outcome, until_ms }: Write) => outcome === 'refused' ||
      done.some((later) => later.from_ms > until_ms && later.until_ms < since_ms)
    const values = (left: boolean) =>
      writes.filter((write) => gone(write) === left).map(({ value }) => value)
    return { may: values(false), not: values(true) }
  }

  private possible(slot: Slot): Write[] {
    const real = slot.writes.filter((write) => write.outcome !== 'refused')
    return real.filter((write) => !real.some((later) =>
      later.outcome === 'done' && later.from_ms > write.until_ms))
  }

  async check(): Promise<void> {
    if (this.away) return
    for (const slot of [...this.all.values()]) {
      const possible = this.possible(slot)
      if (possible.length === 0) continue
      const held = await slot.read(this.world, slot.name)
      if (held === unsure) continue
      const right = ({ value }: Write) =>
        value === unsure || alike(value, held) || Bun.deepEquals(value, held)
      if (possible.some(right)) continue
      if (slot.writes.every(({ outcome }) => outcome !== 'done')) continue
      const from_ms = Math.max(...possible.map((write) => write.from_ms))
      if (from_ms < this.world.older_until_ms) {
        const told = { value: held, from_ms, until_ms: this.world.clock.elapsed_ms() }
        slot.writes.splice(0, slot.writes.length, { ...told, outcome: 'done' },
          ...possible.map((write) => ({ ...write, until_ms: told.until_ms })))
        continue
      }
      const kind = slot.name.replace(/[0-9a-f]{8,}|default/g, '…')
      const since = this.world.since(from_ms)
      this.world.finding('last change kept', `last change kept: ${kind}${since}`,
        `The ${kind} does not hold what was last saved in it.`,
        `${slot.name} holds ${JSON.stringify(held)}, may hold ${
          JSON.stringify(possible.map(({ value }) => value))}\nall changes: ${
          JSON.stringify(slot.writes)}`)
      const now_ms = this.world.clock.elapsed_ms()
      slot.writes.splice(0, slot.writes.length,
        { value: held, from_ms: now_ms, until_ms: now_ms, outcome: 'done' })
    }
  }
}
