// Which pages of a board this device last visited, newest first, kept in local storage so the
// board's home and main Home can return the person to where they were last working without
// hunting through folders. Bounded to a small fixed history per board.

import { assert } from '../shared/assert'
import { board_id_pattern, type BoardSession } from '../shared/board_session'
import { board_home_hold } from './board_home_open'
import { page_key, type PageListed } from './board_pages'

export type PageVisit = {
  readonly id: string
  readonly at_ms: number
  readonly name?: string
}

type StoredPageVisit = PageVisit & {
  readonly seq?: number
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
const visit_order_max = Number.MAX_SAFE_INTEGER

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

function valid_visit(value: unknown): StoredPageVisit | null {
  if (typeof value !== 'object' || value === null) return null

  const { id, at_ms, name, seq } = value as {
    id?: unknown
    at_ms?: unknown
    name?: unknown
    seq?: unknown
  }

  if (typeof id !== 'string' || id === '') return null
  if (typeof at_ms !== 'number' || !Number.isFinite(at_ms) || at_ms < 0) return null

  const trimmed = typeof name === 'string' ? name.trim() : ''
  const order = valid_seq(seq)
  const base: StoredPageVisit = trimmed === '' ? { id, at_ms } : { id, at_ms, name: trimmed }
  return order === undefined ? base : { ...base, seq: order }
}

function visit_public(visit: StoredPageVisit): PageVisit {
  return visit.name === undefined
    ? { id: visit.id, at_ms: visit.at_ms }
    : { id: visit.id, at_ms: visit.at_ms, name: visit.name }
}

// Largest stored sequence across every board in `store` so a damaged, missing, or stale counter
// never assigns a sequence behind another board's visit.
function visit_order_max_stored(store: Storage): number {
  let max = 0
  try {
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i)
      if (key === null || !key.startsWith(visit_key_prefix)) continue
      const session = key.slice(visit_key_prefix.length)
      if (!board_id_pattern.test(session)) continue
      for (const one of page_visits_stored_read(session, () => store)) {
        if (one.seq !== undefined && one.seq > max) max = one.seq
      }
    }
  } catch {
    // Storage enumeration unavailable; fall back to the current board's stored entries.
  }
  return max
}

// Renumber every stored sequenced visit across all boards into dense ranks 1..K when a stored
// visit reaches Number.MAX_SAFE_INTEGER, preserving strict and equal sequence order so new visits
// always stay strictly higher.
function visit_order_compact(
  store: Storage,
  session: string,
  existing: readonly StoredPageVisit[],
): { readonly prior: number; readonly existing: StoredPageVisit[] } {
  const boards = new Map<string, StoredPageVisit[]>()
  boards.set(session, [...existing])
  try {
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i)
      if (key === null || !key.startsWith(visit_key_prefix)) continue
      const board = key.slice(visit_key_prefix.length)
      if (!board_id_pattern.test(board) || boards.has(board)) continue
      boards.set(board, page_visits_stored_read(board, () => store))
    }
  } catch {
    // Fall back to compacting the current board alone when enumeration is unavailable.
  }
  const refs: { board: string; index: number; seq: number }[] = []
  for (const [board, visits] of boards) {
    for (let index = 0; index < visits.length; index += 1) {
      const seq = visits[index]!.seq
      if (seq !== undefined) refs.push({ board, index, seq })
    }
  }
  refs.sort((a, b) => (a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0))
  let rank = 0
  let prev: number | undefined
  for (const ref of refs) {
    if (ref.seq !== prev) {
      rank += 1
      prev = ref.seq
    }
    const list = boards.get(ref.board)!
    list[ref.index] = { ...list[ref.index]!, seq: rank }
  }
  for (const [board, visits] of boards) {
    if (board === session) continue
    try {
      store.setItem(visit_key(board), JSON.stringify(visits))
    } catch {
      // Keep going if another board's key cannot be rewritten.
    }
  }
  return { prior: rank, existing: boards.get(session)! }
}

// A device-wide monotonic counter for cross-board order so wall-clock steps reorder nothing.
function visit_order_next(
  store: Storage | null,
  session: string,
  existing: StoredPageVisit[],
): { readonly seq: number | undefined; readonly existing: StoredPageVisit[] } {
  if (store === null) return { seq: undefined, existing }
  let prior = 0
  try {
    const raw = store.getItem(visit_order_key)
    if (raw !== null) {
      const parsed = valid_seq(JSON.parse(raw))
      if (parsed !== undefined && parsed < visit_order_max) prior = parsed
    }
  } catch {
    // Damaged counter recovers past every board's stored sequence numbers below.
  }
  let stored = visit_order_max_stored(store)
  for (const one of existing) {
    if (one.seq !== undefined && one.seq > stored) stored = one.seq
  }
  let kept = existing
  if (stored >= visit_order_max) {
    const compacted = visit_order_compact(store, session, existing)
    prior = compacted.prior
    kept = compacted.existing
  } else if (stored > prior) {
    prior = stored
  }
  const next = prior + 1
  assert(Number.isSafeInteger(next) && next > 0, 'visit order stays a positive integer')
  try {
    store.setItem(visit_order_key, JSON.stringify(next))
  } catch {
    // Keep the computed order even when persisting the counter fails: the stored visit
    // restores the device-wide maximum on the next keep across any board.
  }
  return { seq: next, existing: kept }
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
  const { seq, existing } = visit_order_next(store, session, loaded)
  const kept_name =
    typeof name === 'string' && name.trim() !== ''
      ? name.trim()
      : existing.find((one) => one.id === page)?.name
  const base: StoredPageVisit =
    kept_name === undefined ? { id: page, at_ms } : { id: page, at_ms, name: kept_name }
  const entry: StoredPageVisit = seq === undefined ? base : { ...base, seq }
  const prior = existing.filter((one) => one.id !== page)
  const next = [entry, ...prior].slice(0, page_visits_max)

  if (store !== null) {
    try {
      store.setItem(visit_key(session), JSON.stringify(next))
    } catch {
      // Storage full or disabled: keep going without history.
    }
  }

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
  readonly seq: number | undefined
  readonly index: number
}

function home_visit_compare(a: RankedHomeVisit, b: RankedHomeVisit): number {
  if (a.seq !== undefined && b.seq !== undefined) {
    if (a.seq !== b.seq) return a.seq < b.seq ? 1 : -1
  } else if (a.seq !== undefined) {
    return -1
  } else if (b.seq !== undefined) {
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
        seq: visit.seq,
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
