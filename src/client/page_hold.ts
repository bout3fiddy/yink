// What would be lost if this page were loaded anew now: strokes the computer has not answered
// for, a recording, a video on its way. Whoever has such a thing says so here while the page is
// theirs, and the page is not changed for a newer build (kept_page.ts) until none has.

import { kept_json, kept_prefix, kept_read, kept_write, type Store } from './kept'
import { assert } from '../shared/assert'

type Held = () => boolean
const holders = new Set<Held>()

// Returns how to stop being asked.
export function page_holds(held: Held): () => void {
  holders.add(held)
  assert(holders.size <= 1024, 'few parts of a page hold it')
  return () => void holders.delete(held)
}

export function page_held(): boolean {
  return [...holders].some((held) => held())
}

export type RecordLike = { id: string; typeName: string; [key: string]: unknown }
type Pair = [RecordLike, RecordLike]
export type PendingPush = { clock: number; diff: Record<string, unknown> }
export type Pending = {
  added: RecordLike[]; updated: Pair[]; removed: RecordLike[]
  store?: string; pushes?: PendingPush[]
}
function pending_union(rows: readonly Pending[]): Pending {
  const removed = rows.flatMap((row) => row.removed)
  const gone = new Set(removed.map((row) => row.id))
  const added = [...new Map(rows.flatMap((row) => row.added)
    .filter((row) => !gone.has(row.id)).map((row) => [row.id, row])).values()]
  const updated = rows.flatMap((row) => row.updated).filter((pair) => !gone.has(pair[1].id))
  const receipt = rows.find((row) => (row.pushes?.length ?? 0) > 0) ??
    rows.find((row) => row.store !== undefined)
  return {
    added, updated, removed,
    ...(receipt?.store === undefined ? {} : { store: receipt.store }),
    ...(receipt?.pushes === undefined ? {} : { pushes: receipt.pushes }),
  }
}
type Client = {
  speculativeChanges?: { added?: unknown; updated?: unknown; removed?: unknown }
  pendingPushRequests?: { clientClock?: unknown; diff?: unknown }[]
  unsentChanges?: { nextDiff?: unknown }
  store?: { _flushHistory?: () => void }
  pushStoreId?: string
  isConnectedToRoom?: boolean; socket?: { onReceiveMessage?: (run: () => void) => () => void }
}
type Holder = { released: boolean }
const kept = new Map<string, Map<Holder, Pending>>()
const current = (): Client | null => (globalThis as { tlsync?: Client | null }).tlsync ?? null
const is_record = (v: unknown): v is RecordLike =>
  v !== null && typeof v === 'object' && !Array.isArray(v) &&
  typeof (v as RecordLike).id === 'string' && (v as RecordLike).id !== '__proto__' &&
  typeof (v as RecordLike).typeName === 'string'
const records = (g: unknown): RecordLike[] =>
  g !== null && typeof g === 'object' ? Object.values(g).filter(is_record) : []
const pairs = (g: unknown): Pair[] =>
  g !== null && typeof g === 'object' ? Object.values(g).flatMap((x) =>
    Array.isArray(x) && is_record(x[0]) && is_record(x[1]) ? [[x[0], x[1]] as Pair] : []) : []
const plain = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const network_diff = (v: unknown): v is Record<string, unknown> => plain(v) &&
  Object.entries(v).every(([id, op]) => Array.isArray(op) && (
    op[0] === 'put' ? op.length === 2 && is_record(op[1]) && op[1].id === id :
    op[0] === 'patch' ? op.length === 2 && plain(op[1]) :
    op[0] === 'remove' && op.length === 1))
const push_store = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-zA-Z0-9_-]{21}$/.test(v)
const push_clock = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
function pushes_read(value: unknown): PendingPush[] {
  return (Array.isArray(value) ? value : []).flatMap((p) =>
    plain(p) && push_clock(p.clock) && network_diff(p.diff)
      ? [{ clock: p.clock, diff: p.diff }] : [])
}
const owners_max = 16
const owner_ok = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 40 && /^[a-zA-Z0-9_-]*$/.test(v)
let owner_count = 0
function owner_new(): string {
  owner_count = (owner_count + 1) % 1_000_000
  const at = Date.now().toString(36)
  const some = Math.floor(Math.random() * 0x100000000).toString(36)
  return `${at}-${owner_count.toString(36)}-${some}`
}
function pending_fields(v: unknown): Pending {
  const o = plain(v) ? v : {}
  const store = push_store(o.store) ? o.store : undefined
  const pushes = pushes_read(o.pushes)
  return {
    added: records(o.added), updated: pairs(o.updated), removed: records(o.removed),
    ...(store === undefined ? {} : { store }), ...(pushes.length === 0 ? {} : { pushes }),
  }
}
function pending_none(p: Pending): boolean {
  return p.added.length === 0 && p.updated.length === 0 && p.removed.length === 0 &&
    p.store === undefined && (p.pushes?.length ?? 0) === 0
}
type Stored = { rows: Map<string, Pending>; top: string }
function stored_parse(text: string): Stored | null {
  const value = kept_json(text)
  if (!plain(value)) return null
  const top = owner_ok(value.owner) ? value.owner : ''
  const rows = new Map<string, Pending>()
  const first = pending_fields(value)
  if (!pending_none(first)) rows.set(top, first)
  if (!plain(value.owners)) return { rows, top }
  for (const [id, one] of Object.entries(value.owners)) {
    if (!owner_ok(id) || id === top || !plain(one)) continue
    const p = pending_fields(one)
    if (pending_none(p)) continue
    if (rows.size < owners_max) rows.set(id, p)
    else {
      const key = rows.keys().next().value as string
      rows.set(key, pending_union([rows.get(key)!, p]))
    }
  }
  return { rows, top }
}
function stored_text(rows: Map<string, Pending>, top: string): string {
  const key = rows.has(top) ? top : rows.keys().next().value as string
  const first = rows.get(key)!
  const others: Record<string, Pending> = Object.create(null) as Record<string, Pending>
  let count = 0
  for (const [id, row] of rows) if (id !== key) { others[id] = row; count += 1 }
  return JSON.stringify({
    ...first,
    ...(key === '' ? {} : { owner: key }),
    ...(count === 0 ? {} : { owners: others }),
  })
}
const flush = (client: Client | null): Client | null => {
  client?.store?._flushHistory?.()
  return client
}
function unsent(client: Client | null): boolean {
  const d = client?.speculativeChanges; if (d === undefined) return true
  return [d.added, d.updated, d.removed].some(
    (p) => p !== null && typeof p === 'object' && Object.keys(p).length > 0)
}
export const strokes_unsent = (): boolean => unsent(flush(current()))
function watch(session: string, holder: Holder, client: Client | null): void {
  const d = client?.speculativeChanges; if (d === undefined) return
  const added = records(d.added), updated = pairs(d.updated), removed = records(d.removed)
  const busy = (client?.pendingPushRequests?.length ?? 0) > 0 ||
    client?.unsentChanges?.nextDiff != null
  const rows = kept.get(session)
  if (added.length + updated.length + removed.length === 0 && !busy) {
    if (rows !== undefined) {
      for (const one of [...rows.keys()]) if (one === holder || one.released) rows.delete(one)
      if (rows.size === 0) kept.delete(session)
    }
    return
  }
  const next = rows ?? new Map<Holder, Pending>()
  const store = push_store(client?.pushStoreId) ? client.pushStoreId : undefined
  const pushes = pushes_read((client?.pendingPushRequests ?? []).map((p) =>
    ({ clock: p?.clientClock, diff: p?.diff })))
  next.set(holder, {
    added, updated, removed,
    ...(store === undefined ? {} : { store }), ...(pushes.length === 0 ? {} : { pushes }),
  })
  kept.set(session, next)
}
function held_pending(session: string): Pending | null {
  const pendings = [...(kept.get(session)?.values() ?? [])]
  if (pendings.length === 0) return null
  return pendings.length === 1 ? pendings[0]! : pending_union(pendings)
}
export function strokes_hold(
  session: string, listen?: (run: () => void) => () => void,
  save?: (pending: Pending | null, owner: string) => void,
): () => void {
  const owner = owner_new()
  const pinned = current(), client = () => pinned ?? current()
  const holder: Holder = { released: false }
  let held = false
  const release = page_holds(() => unsent(flush(client())))
  const look = () => {
    watch(session, holder, client())
    const now = kept.get(session)?.has(holder) ?? false
    if (held && !now) save?.(held_pending(session), owner)
    held = now
  }
  const unlisten = listen?.(look) ?? (() => undefined)
  const unsocket = client()?.socket?.onReceiveMessage?.(look) ?? (() => undefined)
  const away = () => { flush(client()); look(); save?.(held_pending(session), owner) }
  const hears = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
  if (hears) window.addEventListener('pagehide', away)
  return () => {
    unlisten(); unsocket(); release(); if (hears) window.removeEventListener('pagehide', away)
    away()
    holder.released = true
  }
}
export function strokes_held(session: string): readonly RecordLike[] {
  const p = held_pending(session)
  return p ? [...p.added, ...p.updated.map(([, to]) => to)] : []
}
export type Taken = { pending: Pending | null; text: string | null }
export function strokes_take_kept(session: string, store?: () => Store): Taken {
  const memory = held_pending(session)
  kept.delete(session)
  let text: string | null = null
  try {
    text = (store ?? (() => window.localStorage))().getItem(kept_prefix + `strokes.${session}`)
  } catch {
    text = null
  }
  const found = text === null ? null : pending_from_json(kept_json(text))
  const rows: Pending[] = []
  const seen = new Set<string>()
  for (const row of [...(memory === null ? [] : [memory]), ...(found === null ? [] : [found])]) {
    const json = JSON.stringify(row)
    if (seen.has(json)) continue
    seen.add(json)
    rows.push(row)
  }
  const pending = rows.length === 0 ? null : rows.length === 1 ? rows[0]! : pending_union(rows)
  return { pending, text }
}
export function strokes_take(session: string, store?: () => Store): Pending | null {
  return strokes_take_kept(session, store).pending
}
// What a kept pending keeps once the rows one opening took are served: the rows another opening
// kept stay, and the taken pushes go with their writing stream, which this opening has answered.
function pending_after_taking(whole: Pending, taken: Pending): Pending | null {
  const gone = new Set(taken.removed.map((row) => row.id))
  const marks = new Set(taken.updated.map((pair) => JSON.stringify(pair)))
  const made = new Set(taken.added.map((row) => JSON.stringify(row)))
  const added = whole.added
    .filter((row) => !gone.has(row.id) && !made.has(JSON.stringify(row)))
  const updated = whole.updated.filter((pair) =>
    !gone.has(pair[1].id) && !marks.has(JSON.stringify(pair)))
  const removed = whole.removed.filter((row) => !gone.has(row.id))
  const taken_pushes = taken.pushes ?? []
  const pushes = (whole.pushes ?? []).filter((push) =>
    whole.store !== taken.store || !taken_pushes.some((one) => one.clock === push.clock))
  if (added.length + updated.length + removed.length === 0 && pushes.length === 0) return null
  return {
    added, updated, removed,
    ...(whole.store === undefined ? {} : { store: whole.store }),
    ...(pushes.length === 0 ? {} : { pushes }),
  }
}

// Awaiting strokes this opening has taken are served once its store is synced. Take them out of
// what is kept, row by row and leaving every opening's row carrying its own label, even where a
// neighbour rewrote the kept text meanwhile: what no one waits for any more is not carried over
// and replayed over a later peer edit on its next opening, and a neighbour's own closing write
// can still find and take its row away.
export function strokes_dismiss(name: string, taken: Pending | null, store?: () => Store): void {
  if (taken === null) return
  try {
    const held = (store ?? (() => window.localStorage))()
    const text = held.getItem(kept_prefix + name)
    if (text === null) return
    const stored = stored_parse(text)
    const left = new Map<string, Pending>()
    if (stored !== null) for (const [id, row] of stored.rows) {
      const one = pending_after_taking(row, taken)
      if (one !== null) left.set(id, one)
    }
    if (stored === null || left.size === 0) held.removeItem(kept_prefix + name)
    else kept_write(name, stored_text(left, stored.top), store ?? (() => window.localStorage))
  } catch {
    return
  }
}

// Keeps the strokes an opening may not have answered for, replacing whatever was kept of the
// same board: a tab that closes writes its pending work, and the same call carries over what a
// neighbour kept, so two tabs on one board keep their strokes alike.
export function strokes_write(
  name: string, pending: Pending | null, store?: () => Store, owner?: string,
): void {
  if (owner === undefined || owner === '') {
    if (pending === null) return
    const stale = kept_read(name, (text) => pending_from_json(kept_json(text)), store)
    const rows = [pending, ...(stale === null ? [] : [stale])]
    kept_write(name, JSON.stringify(rows.length === 1 ? rows[0]! : pending_union(rows)), store)
    return
  }
  const stored = kept_read(name, stored_parse, store)
  const rows = stored?.rows ?? new Map<string, Pending>()
  const row = pending !== null && !pending_none(pending) ? pending : null
  if (row === null) rows.delete(owner)
  else rows.set(owner, row)
  if (rows.size === 0) return void kept_write(name, '', store)
  let top = owner
  if (row === null) {
    top = stored !== null && rows.has(stored.top)
      ? stored.top : rows.keys().next().value as string
  }
  kept_write(name, stored_text(rows, top), store)
}
export function strokes_dropped(session: string): void { kept.delete(session) }
export function strokes_return(session: string, pending: Pending): void {
  if (pending_none(pending)) return
  const rows = kept.get(session) ?? new Map<Holder, Pending>()
  rows.set({ released: true }, pending)
  kept.set(session, rows)
}
export function pending_from_json(value: unknown): Pending | null {
  if (value === null || typeof value !== 'object') return null
  const first = pending_fields(value)
  if (!plain(value) || !plain(value.owners)) return first
  const rows: Pending[] = pending_none(first) ? [] : [first]
  for (const [id, one] of Object.entries(value.owners)) {
    if (!owner_ok(id) || !plain(one)) continue
    const p = pending_fields(one)
    if (!pending_none(p)) rows.push(p)
  }
  if (rows.length === 0) return first
  return rows.length === 1 ? rows[0]! : pending_union(rows)
}

export function strokes_restore(pending: Pending): boolean | null {
  const client = current()
  if (!client || !push_store(pending.store) || client.pushStoreId !== pending.store) return false
  const by = <T extends { id: string }>(rows: T[]) =>
    Object.fromEntries(rows.map((r) => [r.id, r]))
  client.speculativeChanges = {
    added: by(pending.added),
    updated: Object.fromEntries(pending.updated.map((pair) => [pair[1].id, pair])),
    removed: by(pending.removed),
  }
  client.pendingPushRequests = (pending.pushes ?? []).map((p) => ({
    type: 'push', clientClock: p.clock, diff: p.diff,
  }))
  return true
}
