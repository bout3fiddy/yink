// Which pages of a board this device last visited, newest first, kept in local storage so the
// board's home can return the person to where they were last working without hunting through
// folders. Bounded to a small fixed history per board.

import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import type { PageListed } from './board_pages'

export type PageVisit = {
  readonly id: string
  readonly at_ms: number
}

// How many visited pages are kept per board, and how many the board's home shows.
export const page_visits_max = 8
export const page_visits_shown = 4

const visit_key = (session: string) => `yink-page-visits-${session}`

function storage_open(storage: () => Storage | null): Storage | null {
  try {
    return storage()
  } catch {
    return null
  }
}

function valid_visit(value: unknown): PageVisit | null {
  if (typeof value !== 'object' || value === null) return null

  const { id, at_ms } = value as { id?: unknown; at_ms?: unknown }

  if (typeof id !== 'string' || id === '') return null
  if (typeof at_ms !== 'number' || !Number.isFinite(at_ms) || at_ms < 0) return null

  return { id, at_ms }
}

// The pages this device visited on `session`, newest first, deduplicated and capped. The order is
// the one they were kept in: the clock may have been put back between two visits.
export function page_visits_read(
  session: string,
  storage: () => Storage | null = () => window.localStorage,
): PageVisit[] {
  assert(board_id_pattern.test(session), 'page visits belong to a board')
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
  const out: PageVisit[] = []
  const valid = parsed
    .map(valid_visit)
    .filter((one): one is PageVisit => one !== null)

  for (const visit of valid) {
    if (seen.has(visit.id)) continue

    seen.add(visit.id)
    out.push(visit)

    if (out.length >= page_visits_max) break
  }

  return out
}

// Record `page` as visited now on `session`, moving it to the front and keeping the history small.
export function page_visit_keep(
  session: string,
  page: string,
  at_ms: number = Date.now(),
  storage: () => Storage | null = () => window.localStorage,
): PageVisit[] {
  assert(board_id_pattern.test(session), 'page visits belong to a board')
  assert(page.length > 0, 'a visited page has an id')
  assert(Number.isFinite(at_ms) && at_ms >= 0, 'a visit time is finite')

  const prior = page_visits_read(session, storage).filter((one) => one.id !== page)
  const next = [{ id: page, at_ms }, ...prior].slice(0, page_visits_max)
  const store = storage_open(storage)

  if (store !== null) {
    try {
      store.setItem(visit_key(session), JSON.stringify(next))
    } catch {
      // Storage full or disabled: keep going without history.
    }
  }

  assert(next.length <= page_visits_max, 'page visits stay bounded')
  return next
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
