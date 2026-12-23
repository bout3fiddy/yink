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

export function strokes_unsent(): boolean {
  const diff = (globalThis as { tlsync?: Client }).tlsync?.speculativeChanges
  // A board with no client to ask may hold anything.
  if (diff === undefined) return true
  return [diff.added, diff.updated, diff.removed].some((part) => Object.keys(part).length > 0)
}
