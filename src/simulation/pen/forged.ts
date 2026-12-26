// Changes to a drawing that no page of Yink would send: real records of the board with one thing in
// them changed, taken away or given another's name. What of it may have an effect is said here, by
// the run's own rule.

import { pick } from '../outside/chance'
import type { Prng } from '../prng'
import { odd_value } from '../world/words'
import { id_make } from './drawing'
import type { Change, RecordLike } from './ledger'

export type Stamp = { readonly id: string; readonly name: string }
export type Forged = {
  // The place it is put in, which is not always the record's own id.
  readonly id: string
  readonly op: ['put', RecordLike] | ['patch', object] | ['remove']
  readonly before: RecordLike | null
  readonly after: RecordLike | null
}

const nested = ['props', 'meta'] as const
const kinds = ['shape', 'shape', 'shape', 'page', 'binding', 'document', 'asset', 'user'] as const

const stamp_of = (record: RecordLike | null | undefined): Partial<Stamp> | undefined => {
  const meta = record?.meta as { guest?: Partial<Stamp> } | null | undefined
  return typeof meta === 'object' ? meta?.guest : undefined
}

// Another value for one thing in a record: what another record has there, or an odd one.
function altered(prng: Prng, record: RecordLike, all: readonly RecordLike[]) {
  const holder = prng.chance(0.6) ? pick(prng, nested) : null
  const inside = holder === null ? record : (record[holder] ?? {}) as Record<string, unknown>
  const names = Object.keys(inside)
  const name = names.length === 0 || prng.chance(0.05) ? pick(prng, ['guest', 'x', '__proto__'])
    : pick(prng, names)
  const others = all.flatMap((other) => {
    const held = holder === null ? other : (other[holder] ?? {}) as Record<string, unknown>
    return Object.hasOwn(held, name) ? [held[name]] : []
  })
  // What names another record is mostly made to name yet another.
  const names_one = all.some(({ id }) => id === inside[name]) && prng.chance(0.7)
  const value = names_one ? pick(prng, all).id
    : others.length > 0 && prng.chance(0.6) ? pick(prng, others) : odd_value(prng)
  const next = Object.assign(Object.create(null), inside, { [name]: value }) as object
  const op = ['put', value] as const
  return {
    record: { ...record, ...(holder === null ? next : { [holder]: next }) } as RecordLike,
    patch: holder === null ? { [name]: op } : { [holder]: ['patch', { [name]: op }] },
  }
}

// Gives a shape the name of a guest: its own, another's, or none.
function stamped(prng: Prng, record: RecordLike, own: Stamp | null, all: readonly RecordLike[]) {
  const others = all.flatMap((one) => stamp_of(one) ?? [])
  const stamp = own !== null && prng.chance(0.6) ? own
    : others.length > 0 && prng.chance(0.7) ? pick(prng, others) : undefined
  const { guest: _, ...meta } = (record.meta ?? {}) as Record<string, unknown>
  return { ...record, meta: stamp === undefined ? meta : { ...meta, guest: stamp } }
}

export function forge(
  prng: Prng, known: ReadonlyMap<string, RecordLike>, own: Stamp | null,
): Forged {
  const all = [...known.values()]
  const wanted = pick(prng, kinds)
  const own_ones = all.filter((one) => own !== null && stamp_of(one)?.id === own.id)
  const some = own_ones.length > 0 && prng.chance(0.4) ? own_ones
    : all.filter(({ typeName }) => typeName === wanted)
  const before = pick(prng, some.length > 0 ? some : all)
  const how = pick(prng, ['patched', 'patched', 'put', 'removed', 'made', 'made', 'misplaced'])
  if (how === 'removed') return { id: before.id, op: ['remove'], before, after: null }
  if (how === 'patched') {
    const { record, patch } = altered(prng, before, all)
    return { id: before.id, op: ['patch', patch], before, after: record }
  }
  const next = prng.chance(0.5) ? altered(prng, before, all).record : before
  if (how === 'put') {
    const after = stamped(prng, next, own, all)
    return { id: before.id, op: ['put', after], before, after }
  }
  const id = id_make(prng, prng.chance(0.9) ? before.typeName : 'shape')
  if (how === 'made') {
    const after = { ...stamped(prng, next, own, all), id }
    return { id, op: ['put', after], before: null, after }
  }
  // One record under the id of another.
  const other = pick(prng, all)
  return { id: other.id, op: ['put', next], before: other, after: next }
}

const id_of = (value: unknown) => typeof value === 'string' ? value : ''

// Whether a guest may do it. They may make shapes and ties of their own, and change and remove
// those, while they stay their own.
export function guest_may(
  { id, before, after }: Forged,
  own: Stamp,
  known: ReadonlyMap<string, RecordLike>,
): boolean {
  const is_own = (one: RecordLike | null | undefined) => one?.typeName === 'shape' &&
    stamp_of(one)?.id === own.id
  if (after !== null && after.id !== id) return false
  const record = after ?? before!
  if (before !== null && after !== null && before.typeName !== after.typeName) return false
  if (record.typeName === 'binding') {
    return [before, after].every((one) => one === null || is_own(known.get(id_of(one.fromId))))
  }
  if (record.typeName !== 'shape') return false
  if (before !== null && !is_own(before)) return false
  if (before !== null && after !== null && !Bun.deepEquals(stamp_of(after), own)) return false
  const parent = known.get(id_of(after?.parentId))
  return after === null || parent?.typeName !== 'shape' || is_own(parent)
}

// The change it makes to the drawing if the board takes it, as the ledger notes it.
export function change_of({ id, before, after }: Forged): Change {
  if (after === null) return { added: {}, updated: {}, removed: { [id]: before! } }
  const record = { ...after, id }
  return before === null ? { added: { [id]: record }, updated: {}, removed: {} }
    : { added: {}, updated: { [id]: [before, record] }, removed: {} }
}
