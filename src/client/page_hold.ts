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
  save?: (pending: Pending | null) => void,
): () => void {
  const pinned = current(), client = () => pinned ?? current()
  const holder: Holder = { released: false }
  const release = page_holds(() => unsent(flush(client())))
  const look = () => watch(session, holder, client())
  const unlisten = listen?.(look) ?? (() => undefined)
  const unsocket = client()?.socket?.onReceiveMessage?.(look) ?? (() => undefined)
  const away = () => { flush(client()); look(); save?.(held_pending(session)) }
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
export function strokes_clear(name: string, text: string | null, store?: () => Store): void {
  if (text === null) return
  try {
    const held = (store ?? (() => window.localStorage))()
    if (held.getItem(kept_prefix + name) === text) held.removeItem(kept_prefix + name)
  } catch {
    return
  }
}

// Keeps the strokes an opening may not have answered for, replacing whatever was kept of the
// same board: a tab that closes writes its pending work, and the same call carries over what a
// neighbour kept, so two tabs on one board keep their strokes alike.
export function strokes_write(
  name: string, pending: Pending | null, store?: () => Store,
): void {
  const stale = kept_read(name, (text) => pending_from_json(kept_json(text)), store)
  const rows = [...(pending === null ? [] : [pending]), ...(stale === null ? [] : [stale])]
  if (rows.length === 0) return void kept_write(name, '', store)
  const text = JSON.stringify(rows.length === 1 ? rows[0]! : pending_union(rows))
  kept_write(name, text, store)
}
export function strokes_dropped(session: string): void { kept.delete(session) }
export function pending_from_json(value: unknown): Pending | null {
  if (value === null || typeof value !== 'object') return null
  const v = value as Partial<Pending>, store = push_store(v.store) ? v.store : undefined
  const pushes = pushes_read(v.pushes)
  return {
    added: records(v.added), updated: pairs(v.updated), removed: records(v.removed),
    ...(store === undefined ? {} : { store }), ...(pushes.length === 0 ? {} : { pushes }),
  }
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
