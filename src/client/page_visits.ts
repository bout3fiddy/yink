// Which pages of a board this device last visited, newest first, kept in local storage so the
// board's home and main Home can return the person to where they were last working without
// hunting through folders. Bounded to a small fixed history per board.

import { useSyncExternalStore } from 'react'
import { assert } from '../shared/assert'
import { board_id_pattern, type BoardSession } from '../shared/board_session'
import { page_name_saved } from '../shared/page_name'
import { board_home_hold } from './board_home_open'
import { page_key, type PageListed } from './board_pages'

export type PageVisit = {
  readonly id: string
  readonly at_ms: number
  readonly name?: string
}

type StoredPageVisit = PageVisit & {
  readonly seq?: number
  readonly gen?: number | string
}

type OrderRank = {
  readonly gen: bigint
  readonly seq: number
}

export type HomePageVisit = {
  readonly board: string
  readonly page: string
  readonly name: string
  readonly at_ms: number
}

// How many visited pages are kept per board, how many Board Home shows, and how many Home shows.
export const page_visits_max = 8
export const page_visits_shown = 4
export const home_page_visits_shown = 6

const visit_key_prefix = 'yink-page-visits-'
const visit_key = (session: string) => `${visit_key_prefix}${session}`
const visit_order_key = 'yink-page-visit-order'

let visits_revision = 0
const visits_listeners = new Set<() => void>()

function visits_changed(): void {
  visits_revision += 1
  for (const listener of visits_listeners) listener()
}

function visits_heard(event: StorageEvent): void {
  if (event.key === null || event.key.startsWith(visit_key_prefix)) visits_changed()
}

function visits_subscribe(listener: () => void): () => void {
  if (
    visits_listeners.size === 0 &&
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  ) {
    window.addEventListener('storage', visits_heard)
  }
  visits_listeners.add(listener)
  return () => {
    visits_listeners.delete(listener)
    if (
      visits_listeners.size === 0 &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('storage', visits_heard)
    }
  }
}

export function use_page_visits_revision(): number {
  return useSyncExternalStore(visits_subscribe, () => visits_revision, () => 0)
}
const visit_order_max = Number.MAX_SAFE_INTEGER
const visit_order_max_big = BigInt(visit_order_max)

function storage_open(storage: () => Storage | null): Storage | null {
  try {
    return storage()
  } catch {
    return null
  }
}

function valid_seq(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= visit_order_max
    ? value
    : undefined
}

function valid_generation(value: unknown): bigint | undefined {
  if (value === 0) return 0n
  const plain = valid_seq(value)
  if (plain !== undefined) return BigInt(plain)
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return undefined
  try {
    const parsed = BigInt(value)
    return parsed > visit_order_max_big ? parsed : undefined
  } catch {
    return undefined
  }
}

function generation_write(gen: bigint): number | string {
  return gen <= visit_order_max_big ? Number(gen) : gen.toString()
}

function valid_order(value: unknown): OrderRank | undefined {
  const plain = valid_seq(value)
  if (plain !== undefined) return { gen: 0n, seq: plain }
  if (typeof value !== 'object' || value === null) return undefined
  const { gen, seq } = value as { gen?: unknown; seq?: unknown }
  const parsed_gen = valid_generation(gen)
  const parsed_seq = valid_seq(seq)
  return parsed_gen !== undefined && parsed_seq !== undefined
    ? { gen: parsed_gen, seq: parsed_seq }
    : undefined
}

function order_compare(a: OrderRank, b: OrderRank): number {
  if (a.gen !== b.gen) return a.gen < b.gen ? -1 : 1
  return a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0
}

function visit_rank(visit: StoredPageVisit): OrderRank | undefined {
  if (visit.seq === undefined) return undefined
  const gen = visit.gen === undefined ? 0n : valid_generation(visit.gen)
  return gen === undefined ? undefined : { gen, seq: visit.seq }
}

function valid_visit(value: unknown): StoredPageVisit | null {
  if (typeof value !== 'object' || value === null) return null

  const { id, at_ms, name, seq, gen } = value as {
    id?: unknown
    at_ms?: unknown
    name?: unknown
    seq?: unknown
    gen?: unknown
  }

  if (typeof id !== 'string' || id === '') return null
  if (typeof at_ms !== 'number' || !Number.isFinite(at_ms) || at_ms < 0) return null

  const trimmed = typeof name === 'string' ? (page_name_saved(name) ?? '') : ''
  const order = valid_seq(seq)
  const epoch = valid_generation(gen)
  const base: StoredPageVisit = trimmed === '' ? { id, at_ms } : { id, at_ms, name: trimmed }
  if (order === undefined) return base
  return epoch === undefined || epoch === 0n
    ? { ...base, seq: order }
    : { ...base, seq: order, gen: generation_write(epoch) }
}

function visit_public(visit: StoredPageVisit): PageVisit {
  return visit.name === undefined
    ? { id: visit.id, at_ms: visit.at_ms }
    : { id: visit.id, at_ms: visit.at_ms, name: visit.name }
}

// Largest stored rank across every board in `store` so a damaged, missing, or stale counter
// never assigns a rank behind another board's visit.
function visit_order_max_stored(store: Storage): OrderRank {
  let max: OrderRank = { gen: 0n, seq: 0 }
  try {
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i)
      if (key === null || !key.startsWith(visit_key_prefix)) continue
      const session = key.slice(visit_key_prefix.length)
      if (!board_id_pattern.test(session)) continue
      for (const one of page_visits_stored_read(session, () => store)) {
        const rank = visit_rank(one)
        if (rank !== undefined && order_compare(rank, max) > 0) max = rank
      }
    }
  } catch {
    // Storage enumeration unavailable; fall back to the current board's stored entries.
  }
  return max
}

// Renumber every stored sequenced visit across all boards into dense ranks 1..K (gen 0) when a
// stored visit reaches Number.MAX_SAFE_INTEGER. Returns null and restores any rewritten peer keys
// if enumeration or any peer rewrite fails, so caller can advance generation without losing order.
function visit_order_compact(
  store: Storage,
  session: string,
  existing: readonly StoredPageVisit[],
): { readonly prior: number; readonly existing: StoredPageVisit[] } | null {
  const boards = new Map<string, StoredPageVisit[]>()
  const originals = new Map<string, StoredPageVisit[]>()
  boards.set(session, [...existing])
  try {
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i)
      if (key === null || !key.startsWith(visit_key_prefix)) continue
      const board = key.slice(visit_key_prefix.length)
      if (!board_id_pattern.test(board) || boards.has(board)) continue
      const visits = page_visits_stored_read(board, () => store)
      originals.set(board, visits)
      boards.set(board, [...visits])
    }
  } catch {
    return null
  }
  const refs: { board: string; index: number; rank: OrderRank }[] = []
  for (const [board, visits] of boards) {
    for (let index = 0; index < visits.length; index += 1) {
      const rank = visit_rank(visits[index]!)
      if (rank !== undefined) refs.push({ board, index, rank })
    }
  }
  refs.sort((a, b) => order_compare(a.rank, b.rank))
  let rank = 0
  let prev: OrderRank | undefined
  for (const ref of refs) {
    if (prev === undefined || order_compare(ref.rank, prev) !== 0) {
      rank += 1
      prev = ref.rank
    }
    const list = boards.get(ref.board)!
    const { gen: _, ...rest } = list[ref.index]!
    list[ref.index] = { ...rest, seq: rank }
  }
  const rewritten: string[] = []
  for (const [board, visits] of boards) {
    if (board === session) continue
    try {
      store.setItem(visit_key(board), JSON.stringify(visits))
      rewritten.push(board)
    } catch {
      for (const one of rewritten) {
        try {
          store.setItem(visit_key(one), JSON.stringify(originals.get(one)!))
        } catch {
          // Best-effort rollback of already rewritten peers.
        }
      }
      return null
    }
  }
  return { prior: rank, existing: boards.get(session)! }
}

// A device-wide monotonic rank for cross-board order so wall-clock steps reorder nothing.
function visit_order_next(
  store: Storage | null,
  session: string,
  existing: StoredPageVisit[],
): { readonly order: OrderRank | undefined; readonly existing: StoredPageVisit[] } {
  if (store === null) return { order: undefined, existing }
  let prior: OrderRank = { gen: 0n, seq: 0 }
  try {
    const raw = store.getItem(visit_order_key)
    if (raw !== null) {
      const parsed = valid_order(JSON.parse(raw))
      if (parsed !== undefined && parsed.seq < visit_order_max) prior = parsed
    }
  } catch {
    // Damaged counter recovers past every board's stored ranks below.
  }
  let stored = visit_order_max_stored(store)
  for (const one of existing) {
    const rank = visit_rank(one)
    if (rank !== undefined && order_compare(rank, stored) > 0) stored = rank
  }
  let kept = existing
  let next: OrderRank
  if (stored.seq >= visit_order_max) {
    const compacted = visit_order_compact(store, session, existing)
    if (compacted !== null) {
      next = { gen: 0n, seq: compacted.prior + 1 }
      kept = compacted.existing
    } else {
      next = { gen: stored.gen + 1n, seq: 1 }
    }
  } else {
    const best = order_compare(stored, prior) > 0 ? stored : prior
    next = { gen: best.gen, seq: best.seq + 1 }
  }
  assert(Number.isSafeInteger(next.seq) && next.seq > 0, 'visit order stays a positive integer')
  try {
    const counter =
      next.gen === 0n ? next.seq : { gen: generation_write(next.gen), seq: next.seq }
    store.setItem(visit_order_key, JSON.stringify(counter))
  } catch {
    // Keep the computed order even when persisting the counter fails: the stored visit
    // restores the device-wide maximum on the next keep across any board.
  }
  return { order: next, existing: kept }
}

// The pages this device visited on `session`, newest first, deduplicated and capped. The order is
// the one they were kept in: the clock may have been put back between two visits.
function page_visits_stored_read(
  session: string,
  storage: () => Storage | null,
): StoredPageVisit[] {
  const store = storage_open(storage)

  if (store === null) return []

  let parsed: unknown
  try {
    const raw = store.getItem(visit_key(session))

    if (raw === null) return []

    parsed = JSON.parse(raw)
  } catch {
    return []
  }

  if (!Array.isArray(parsed)) return []

  const seen = new Set<string>()
  const out: StoredPageVisit[] = []
  const valid = parsed
    .map(valid_visit)
    .filter((one): one is StoredPageVisit => one !== null)

  for (const visit of valid) {
    if (seen.has(visit.id)) continue

    seen.add(visit.id)
    out.push(visit)

    if (out.length >= page_visits_max) break
  }

  return out
}

export function page_visits_read(
  session: string,
  storage: () => Storage | null = () => window.localStorage,
): PageVisit[] {
  assert(board_id_pattern.test(session), 'page visits belong to a board')
  return page_visits_stored_read(session, storage).map(visit_public)
}

// Record `page` as visited now on `session`, moving it to the front and keeping the history small.
export function page_visit_keep(
  session: string,
  page: string,
  at_ms: number = Date.now(),
  storage: () => Storage | null = () => window.localStorage,
  name?: string,
): PageVisit[] {
  assert(board_id_pattern.test(session), 'page visits belong to a board')
  assert(page.length > 0, 'a visited page has an id')
  assert(Number.isFinite(at_ms) && at_ms >= 0, 'a visit time is finite')

  const store = storage_open(storage)
  const loaded = page_visits_stored_read(session, () => store)
  const { order, existing } = visit_order_next(store, session, loaded)
  const kept_name =
    typeof name === 'string' && name.trim() !== ''
      ? (page_name_saved(name) ?? undefined)
      : existing.find((one) => one.id === page)?.name
  const base: StoredPageVisit =
    kept_name === undefined ? { id: page, at_ms } : { id: page, at_ms, name: kept_name }
  const entry: StoredPageVisit =
    order === undefined
      ? base
      : order.gen === 0n
        ? { ...base, seq: order.seq }
        : { ...base, seq: order.seq, gen: generation_write(order.gen) }
  const prior = existing.filter((one) => one.id !== page)
  const next = [entry, ...prior].slice(0, page_visits_max)

  let wrote = false
  if (store !== null) {
    try {
      store.setItem(visit_key(session), JSON.stringify(next))
      wrote = true
    } catch {
      // Storage full or disabled: keep going without history.
    }
  }
  if (wrote) visits_changed()

  assert(next.length <= page_visits_max, 'page visits stay bounded')
  return next.map(visit_public)
}

// The visited pages that still exist on the board, newest first, up to `limit`.
export function page_visits_listed(
  visits: readonly PageVisit[],
  listed: readonly PageListed[],
  limit: number = page_visits_shown,
): PageVisit[] {
  assert(limit >= 0, 'visit limit is non-negative')
  const existing = new Set(listed.map((one) => one.id))
  return visits.filter((one) => existing.has(one.id)).slice(0, limit)
}

type RankedHomeVisit = {
  readonly visit: HomePageVisit
  readonly rank: OrderRank | undefined
  readonly index: number
}

function home_visit_compare(a: RankedHomeVisit, b: RankedHomeVisit): number {
  if (a.rank !== undefined && b.rank !== undefined) {
    const cmp = order_compare(a.rank, b.rank)
    if (cmp !== 0) return cmp < 0 ? 1 : -1
  } else if (a.rank !== undefined) {
    return -1
  } else if (b.rank !== undefined) {
    return 1
  }
  if (a.visit.board === b.visit.board) return a.index - b.index
  return b.visit.at_ms - a.visit.at_ms
}

// Recently visited named pages across `boards`, newest first, capped at `limit`.
export function home_page_visits_read(
  boards: readonly Pick<BoardSession, 'id'>[],
  limit: number = home_page_visits_shown,
  storage: () => Storage | null = () => window.localStorage,
): HomePageVisit[] {
  assert(limit >= 0, 'visit limit is non-negative')
  if (limit === 0) return []

  const seen = new Set<string>()
  const ranked: RankedHomeVisit[] = []

  for (const board of boards) {
    if (!board_id_pattern.test(board.id) || seen.has(board.id)) continue
    seen.add(board.id)

    const visits = page_visits_stored_read(board.id, storage)
    for (let index = 0; index < visits.length; index += 1) {
      const visit = visits[index]!
      if (visit.name === undefined) continue
      ranked.push({
        visit: { board: board.id, page: visit.id, name: visit.name, at_ms: visit.at_ms },
        rank: visit_rank(visit),
        index,
      })
    }
  }

  ranked.sort(home_visit_compare)
  return ranked.slice(0, limit).map((one) => one.visit)
}

// Open a recently visited page directly from Home, skipping the board's home.
export function page_visit_open(
  board: string,
  page: string,
  choose: (board: string) => void,
  storage: () => Pick<Storage, 'setItem'> | null = () => window.localStorage,
): void {
  assert(board_id_pattern.test(board), 'a visited page belongs to a board')
  assert(page.length > 0, 'a visited page has an id')

  try {
    storage()?.setItem(page_key(board), page)
  } catch {
    // Storage unavailable: open the board where it was.
  }

  board_home_hold(board)
  choose(board)
}
