// Places that hold one value at a time, such as a board's name. After any mix of changes, some lost
// on the way, some answered late and some at once, a place holds what one of the last of them set
// and never what a refused or an older one did.

import { alike } from './views'
import type { World } from './world'

type Write = {
  readonly value: unknown
  readonly from_ms: number
  until_ms: number
  outcome: 'waiting' | 'done' | 'refused' | 'unknown'
}

// How a place is read, from what the person's own page is told. Undefined when it is gone.
export type SlotRead = (world: World, name: string) => Promise<unknown>

type Slot = { readonly name: string; readonly read: SlotRead; readonly writes: Write[] }

const writes_max = 200
// The same field can fail on a different object in each run. Keep its full name in the detail.
const item_id = /\b(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{8,}|default)\b/g
export const slot_kind = (name: string) => name.replace(item_id, '…')

// Set by a change of which it is not known what it leaves.
export const unsure = Symbol('unsure')

export class Slots {
  private readonly all = new Map<string, Slot>()
  private readonly ended = new Set<string>()
  // Something else stands for a while where some of it is kept.
  away = false
  // How often it was so.
  away_count = 0

  constructor(private readonly world: World) {}

  // Notes a change that is asked for. What is given back is told how it was answered.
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

  // The place itself is gone, or may be, so nothing more is asked of it.
  end(name: string): void {
    this.all.delete(name)
    this.ended.add(name)
  }

  // What a place may have held at some moment since then, and what it surely did not hold any more.
  // Null for a place of which the run surely set nothing, or whose last change was taken back by
  // what happened to all that is kept.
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

  // What each may hold now: what was set and not surely replaced since. Refused values never.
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
      const from_ms = Math.max(...possible.map((write) => write.from_ms))
      if (from_ms >= this.world.older_until_ms && possible.every(({ value }) => value !== unsure) &&
          slot.writes.some(({ outcome }) => outcome === 'done')) {
        this.world.comparison('saved fields')
      }
      const right = ({ value }: Write) =>
        value === unsure || alike(value, held) || Bun.deepEquals(value, held)
      if (possible.some(right)) continue
      // A change whose fate is not known may not have been made at all, and then what was there
      // before the run knew of the place is right too.
      if (slot.writes.every(({ outcome }) => outcome !== 'done')) continue
      // An earlier release knows less of what is sent today, and keeps less of it. What it holds
      // may stay, as may what a later one kept before it.
      if (from_ms < this.world.older_until_ms) {
        const told = { value: held, from_ms, until_ms: this.world.clock.elapsed_ms() }
        slot.writes.splice(0, slot.writes.length, { ...told, outcome: 'done' },
          ...possible.map((write) => ({ ...write, until_ms: told.until_ms })))
        continue
      }
      const kind = slot_kind(slot.name)
      const since = this.world.since(from_ms)
      this.world.finding('last change kept', `last change kept: ${kind}${since}`,
        `The ${kind} does not hold what was last saved in it.`,
        `${slot.name} holds ${JSON.stringify(held)}, may hold ${
          JSON.stringify(possible.map(({ value }) => value))}\nall changes: ${
          JSON.stringify(slot.writes)}`)
      // Told once: from now on it holds what it was found to hold.
      const now_ms = this.world.clock.elapsed_ms()
      slot.writes.splice(0, slot.writes.length,
        { value: held, from_ms: now_ms, until_ms: now_ms, outcome: 'done' })
    }
  }
}
