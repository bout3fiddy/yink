export type RecordLike = { readonly id: string; readonly typeName: string } &
  Record<string, unknown>
export type Change = {
  readonly added: Record<string, RecordLike>
  readonly updated: Record<string, [RecordLike, RecordLike]>
  readonly removed: Record<string, RecordLike>
}

export type Write = {
  readonly value: unknown
  readonly by: string
  readonly from_ms: number
  until_ms: number
  outcome: 'waiting' | 'done' | 'refused' | 'unknown'
  if_gone?: true
}

export type Wrong = {
  readonly id: string
  readonly place: string
  readonly held: unknown
  readonly may: readonly unknown[]
  readonly writes: readonly Write[]
}

const writes_max = 60
const heard_ms_max = 5_000
const always = new Set(['page:page', 'document:document'])
const first = 'how it was before'
const gone = Symbol('gone')
const nested = new Set(['props', 'meta'])
export const drawn = new Set(['shape', 'page', 'binding', 'document', 'asset'])

function* values(record: RecordLike): Generator<[string, unknown]> {
  for (const [name, value] of Object.entries(record)) {
    if (!nested.has(name) || typeof value !== 'object' || value === null) yield [name, value]
    else for (const [key, one] of Object.entries(value as object)) yield [`${name}.${key}`, one]
  }
}

export class Ledger {
  private readonly places = new Map<string, Map<string, Write[]>>()

  get empty(): boolean {
    return this.places.size === 0
  }

  ids(): string[] {
    return [...this.places.keys()]
  }

  last(id: string, place: string): unknown {
    const writes = this.places.get(id)?.get(place) ?? []
    return writes.filter(({ outcome }) => outcome !== 'refused').at(-1)?.value
  }

  known(id: string): boolean {
    return this.places.has(id)
  }

  note(
    change: Change, by: string, now_ms: number, outcome: Write['outcome'] = 'waiting',
    whole = false,
  ): Write[] {
    const made: Write[] = []
    const writes_of = (id: string, place: string, ...before: unknown[]) => {
      const record = this.places.get(id) ?? new Map<string, Write[]>()
      this.places.set(id, record)
      const writes = record.get(place) ?? before.map((value): Write => (
        { value, by: first, from_ms: -1, until_ms: -1, outcome: 'done' }))
      record.set(place, writes)
      return writes
    }
    const write = (id: string, place: string, value: unknown, ...before: unknown[]) => {
      const writes = writes_of(id, place, ...before)
      const one: Write = {
        value, by, from_ms: now_ms, outcome,
        until_ms: outcome === 'waiting' ? Infinity : now_ms,
      }
      writes.push(one)
      if (writes.length > writes_max) writes.shift()
      made.push(one)
    }
    for (const record of Object.values(change.added)) {
      if (!drawn.has(record.typeName) || (outcome === 'refused' && always.has(record.id))) continue
      write(record.id, 'there', true, false)
      for (const [place, value] of values(record)) write(record.id, place, value)
    }
    for (const [from, to] of Object.values(change.updated)) {
      if (!drawn.has(to.typeName)) continue
      const before = new Map(values(from))
      if (whole) write(to.id, 'there', true, true)
      for (const [place, value] of values(to)) {
        const old = before.has(place) ? before.get(place) : gone
        if (whole || !Bun.deepEquals(old, value)) write(to.id, place, value, old)
        before.delete(place)
      }
      for (const [place, old] of before) write(to.id, place, gone, old)
    }
    for (const record of Object.values(change.removed)) {
      if (!drawn.has(record.typeName)) continue
      write(record.id, 'there', false, true)
      for (const [place, value] of values(record)) writes_of(record.id, place, value)
    }
    return made
  }

  lost(from_ms: number, until_ms: number): void {
    for (const places of this.places.values()) {
      for (const write of [...places.values()].flat()) {
        if (write.outcome !== 'done' || write.until_ms < from_ms) continue
        if (write.from_ms <= until_ms) write.outcome = 'unknown'
      }
    }
  }

  unsure(id: string): boolean {
    const there = this.places.get(id)?.get('there') ?? []
    return there.some((write) => write.if_gone && this.gone_before(there, write))
  }

  private gone_before(there: readonly Write[], { from_ms }: Write): boolean {
    const real = there.filter(({ outcome, if_gone }) => outcome !== 'refused' && !if_gone)
    return real.some(({ value, until_ms, ...removal }) => value === false &&
      removal.from_ms <= from_ms + heard_ms_max && !real.some((later) =>
      later.value === true && later.outcome === 'done' && later.from_ms > until_ms &&
      later.until_ms < from_ms))
  }

  private possible(writes: readonly Write[], there: readonly Write[]): Write[] {
    const real = writes.filter((write) => write.outcome !== 'refused' &&
      (!write.if_gone || this.gone_before(there, write)))
    return real.filter((write, at) => !real.some((later, later_at) => later.outcome === 'done' &&
      (later.from_ms > write.until_ms || (later.by === write.by && later_at > at))))
  }

  wrong(records: ReadonlyMap<string, RecordLike>): Wrong[] {
    const found: Wrong[] = []
    for (const [id, places] of this.places) {
      const record = records.get(id)
      const held = new Map(record === undefined ? [] : values(record))
      const judge = (place: string, value: unknown) => {
        const writes = places.get(place) ?? []
        const may = this.possible(writes, places.get('there') ?? [])
        const holds = (write: Write) => write.value === gone ? value === undefined
          : Bun.deepEquals(write.value, value)
        if (may.some(holds)) return
        const refused = writes.some((write) => write.outcome === 'refused' && holds(write))
        const known = writes.some(({ outcome, by }) => outcome === 'done' && by !== first)
        const mixed = may.length > 1 && (typeof value === 'string' || Array.isArray(value))
        if (mixed || (!known && !refused)) return
        found.push({ id, place, held: value, may: may.map((write) => write.value), writes })
      }
      judge('there', record !== undefined)
      if (record === undefined) continue
      for (const place of places.keys()) if (place !== 'there') judge(place, held.get(place))
    }
    return found
  }
}
