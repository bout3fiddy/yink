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

// Records changed here and not yet known to be with the computer, as the sync library counts
// them. It names its client for the page to find, though not in its types.
type Diff = { readonly added: object; readonly updated: object; readonly removed: object }
type Client = { readonly speculativeChanges?: Diff }

// A record as the canvas keeps it: its own name, its kind, and all else the canvas gave it.
export type RecordLike = {
  readonly id: string
  readonly typeName: string
} & Record<string, unknown>

// The records each board had kept at the departure, to be drawn again at its next visit.
const kept = new Map<string, readonly RecordLike[]>()

const sync_client = (): Client | undefined => (globalThis as { tlsync?: Client }).tlsync

function unsent(client: Client | undefined): boolean {
  const diff = client?.speculativeChanges
  // A board with no client to ask may hold anything.
  if (diff === undefined) return true
  return [diff.added, diff.updated, diff.removed].some((part) => Object.keys(part).length > 0)
}

// An addition is the record itself; an update carries [before, after], of which the newer half
// is the record of the change. Anything else is not one to draw again.
function changed(value: unknown): RecordLike | null {
  const record = Array.isArray(value) ? value[1] : value
  if (record === null || typeof record !== 'object') return null
  const found = record as Record<string, unknown>
  return typeof found.id === 'string' && typeof found.typeName === 'string'
    ? (found as RecordLike)
    : null
}

// The records of a board's change the computer has not answered: added whole or moved by an
// update, each once, and none the board itself has taken away.
function unanswered(client: Client | undefined): readonly RecordLike[] {
  const diff = client?.speculativeChanges
  if (diff === undefined) return []
  const gone = diff.removed as Record<string, unknown>
  const records: RecordLike[] = []
  for (const part of [diff.added, diff.updated]) {
    for (const value of Object.values(part)) {
      const record = changed(value)
      if (record === null || record.id in gone || records.some((one) => one.id === record.id)) {
        continue
      }
      records.push(record)
    }
  }
  return records
}

// Keeps a board's unanswered records at the departure; none lets go of them.
function strokes_kept(session: string, records: readonly RecordLike[]): void {
  if (records.length === 0) kept.delete(session)
  else kept.set(session, [...records])
}

// The records kept for a board, to be drawn again on its next store.
export function strokes_held(session: string): readonly RecordLike[] {
  return kept.get(session) ?? []
}

// The records a board had kept are drawn again; it keeps nothing more for now.
export function strokes_dropped(session: string): void {
  kept.delete(session)
}

// While a board's records are unanswered the page is held; at the departure whatever of them
// is still unanswered is kept for that board alone, so it is drawn again at the next visit.
// What the computer has answered is kept by nothing: leaving with no change pending lets go.
export function strokes_hold(session: string): () => void {
  const client = sync_client()
  const release = page_holds(() => unsent(client))
  return () => {
    strokes_kept(session, unanswered(client))
    release()
  }
}
