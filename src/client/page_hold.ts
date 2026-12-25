// What would be lost if this page were loaded anew now: strokes the computer has not answered
// for, a recording, a video on its way. Whoever has such a thing says so here while the page is
// theirs, and the page is not changed for a newer build (kept_page.ts) until none has.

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
export type Pending = { added: RecordLike[]; updated: Pair[]; removed: RecordLike[] }
type Client = {
  speculativeChanges?: { added?: unknown; updated?: unknown; removed?: unknown }
  pendingPushRequests?: unknown[]; unsentChanges?: { nextDiff?: unknown }
  isConnectedToRoom?: boolean; socket?: { onReceiveMessage?: (run: () => void) => () => void }
}
const kept = new Map<string, Pending>(), unacked = new Set<string>()
const current = (): Client | null => (globalThis as { tlsync?: Client | null }).tlsync ?? null
const is_record = (v: unknown): v is RecordLike =>
  v !== null && typeof v === 'object' && !Array.isArray(v) &&
  typeof (v as RecordLike).id === 'string' && typeof (v as RecordLike).typeName === 'string'
const records = (g: unknown): RecordLike[] =>
  g !== null && typeof g === 'object' ? Object.values(g).filter(is_record) : []
const pairs = (g: unknown): Pair[] =>
  g !== null && typeof g === 'object' ? Object.values(g).flatMap((x) =>
    Array.isArray(x) && is_record(x[0]) && is_record(x[1]) ? [[x[0], x[1]] as Pair] : []) : []
function unsent(client: Client | null): boolean {
  const d = client?.speculativeChanges; if (d === undefined) return true
  return [d.added, d.updated, d.removed].some(
    (p) => p !== null && typeof p === 'object' && Object.keys(p).length > 0)
}
export const strokes_unsent = (): boolean => unsent(current())
function watch(session: string, client: Client | null): void {
  const d = client?.speculativeChanges; if (d === undefined) return
  const added = records(d.added), updated = pairs(d.updated), removed = records(d.removed)
  if (added.length + updated.length + removed.length > 0) {
    return void (unacked.add(session), kept.set(session, { added, updated, removed }))
  }
  const busy = (client?.pendingPushRequests?.length ?? 0) > 0 ||
    client?.unsentChanges?.nextDiff != null
  if (busy || (client?.isConnectedToRoom === false && unacked.has(session))) return
  unacked.delete(session); kept.delete(session)
}
export function strokes_hold(
  session: string, listen?: (run: () => void) => () => void,
  save?: (pending: Pending | null) => void,
): () => void {
  const pinned = current(), client = () => pinned ?? current()
  const release = page_holds(() => unsent(client())), look = () => watch(session, client())
  const unlisten = listen?.(look) ?? (() => undefined)
  const unsocket = client()?.socket?.onReceiveMessage?.(look) ?? (() => undefined)
  const away = () => { look(); save?.(kept.get(session) ?? null) }
  const hears = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
  if (hears) window.addEventListener('pagehide', away)
  return () => {
    unlisten(); unsocket(); release(); if (hears) window.removeEventListener('pagehide', away)
    away()
  }
}
export function strokes_held(session: string): readonly RecordLike[] {
  const p = kept.get(session); return p ? [...p.added, ...p.updated.map(([, to]) => to)] : []
}
export function strokes_take(session: string): Pending | null {
  const p = kept.get(session) ?? null
  strokes_dropped(session); return p
}
export function strokes_dropped(session: string): void {
  kept.delete(session); unacked.delete(session)
}
export function pending_from_json(value: unknown): Pending | null {
  if (value === null || typeof value !== 'object') return null
  const v = value as Partial<Pending>
  return { added: records(v.added), updated: pairs(v.updated), removed: records(v.removed) }
}
