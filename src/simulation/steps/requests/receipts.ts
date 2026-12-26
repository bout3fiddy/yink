// A successful reply must describe the change that was asked for. Check it right away, even if
// another writer replaces it before a page reads it. Compare the returned row with the list
// separately: a server can lose a field and still tell all its readers the same thing.

import type { Json } from '../../world/effects'
import { unsure } from '../../world/slots'
import { json_of, type World } from '../../world/world'

export type Observer = Pick<World, 'finding' | 'comparison'>
const rule = 'a receipt matches the change'

// A workflow list can be 2 MiB and its changed record is sent alongside it. Read only replies
// to observed writes this far. A chunk can end in the middle of a character or JSON token.
export const receipt_bytes_max = 4 * 1024 * 1024
export class ReceiptBody {
  private readonly chunks: Uint8Array[] = []
  private size = 0

  add(chunk: Uint8Array): void {
    this.size += chunk.length
    if (this.size <= receipt_bytes_max) this.chunks.push(chunk)
    else this.chunks.length = 0
  }

  read(world: Pick<World, 'finding' | 'not_simulated'>, path: string): Json | null {
    if (this.size > receipt_bytes_max) {
      world.not_simulated.add(`large receipt for ${path}`)
      return null
    }
    const body = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks)
    const got = json_of(body, receipt_bytes_max)
    if (got === null) {
      world.finding(rule, `missing receipt: ${path}`,
        `Yink accepted a write at ${path} without returning a readable result.`,
        `The complete answer had ${this.size} bytes.`)
    }
    return got
  }
}

export const record = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

// An omitted field makes no promise here. A field set to null is a promise to clear it.
export function fields_check(
  world: Observer, action: string, wanted: Json, got: Json,
): void {
  for (const [field, value] of Object.entries(wanted)) {
    if (value === undefined || value === unsure) continue
    world.comparison('accepted fields')
    if (Bun.deepEquals(value, got[field])) continue
    world.finding(rule, `receipt: ${action} ${field}`,
      `Yink accepted “${action}” but returned a different ${field}.`,
      `asked ${JSON.stringify(value)}, got ${JSON.stringify(got[field])} on ${got.id}`)
  }
}

// A reply that names a row and gives a snapshot must show exactly that row once in the snapshot.
// The snapshot is absent on routes which only tell the caller about one object.
export function record_check(
  world: Observer, action: string, wanted: Json, got: unknown,
  list?: { rows: unknown }, read: (row: Json) => Json = (row) => row,
): void {
  if (!record(got) || typeof got.id !== 'string' || got.id.length === 0) {
    world.finding(rule, `receipt: ${action} missing record`,
      `Yink accepted “${action}” without naming the result.`, JSON.stringify(got))
    return
  }
  fields_check(world, action, wanted, read(got))
  if (list === undefined) return
  const rows = Array.isArray(list.rows) ? list.rows.filter((one) =>
    record(one) && one.id === got.id) : []
  world.comparison('returned list')
  if (rows.length === 1 && Bun.deepEquals(rows[0], got)) return
  world.finding(rule, `receipt: ${action} inconsistent list`,
    `The result of “${action}” disagrees with the list returned with it.`,
    `got ${JSON.stringify(got)}, listed ${rows.length} times: ${JSON.stringify(rows[0])}`)
}

type Snapshot = { readonly version: number; readonly rows: readonly Json[] }

// Keep one complete list per server. A later reply may arrive first, another device may have
// written between replies, or a restart may restore an earlier version. Only a change with the
// very next version can tell us what its own writer left untouched.
export class Versions {
  private readonly latest = new WeakMap<object, Snapshot>()

  before(server: object, version: unknown, rows: unknown, changed: boolean): readonly Json[] {
    if (typeof version !== 'number' || !Number.isSafeInteger(version) ||
        !Array.isArray(rows) || !rows.every(record)) return []
    const last = this.latest.get(server)
    if (last !== undefined && last.version >= version) return []
    this.latest.set(server, { version, rows })
    return changed && last?.version === version - 1 ? last.rows : []
  }
}

// Check what a patch did not name, including nulls and optional fields. A derived field whose
// new value we do not know (unsure) was changed too.
export function untouched_check(
  world: Observer, action: string, fields: readonly string[], wanted: Json, was: Json, now: Json,
): void {
  for (const field of fields) {
    if (wanted[field] !== undefined) continue
    world.comparison('untouched fields')
    if (Bun.deepEquals(was[field], now[field])) continue
    world.finding('a partial change keeps the rest', `changed too: ${action} ${field}`,
      `Yink also changed ${field} on “${action}” when nobody asked it to.`,
      `${now.id} was ${JSON.stringify(was[field])}, now ${JSON.stringify(now[field])}`)
  }
}
