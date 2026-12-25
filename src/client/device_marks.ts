// The small things this device remembers of how it was left: what has been read, which chat a
// board is on, whether the chat is open, and how wide. A browser gives an address little room,
// and one that is full refuses even these. Then the dashboards' saved answers, which the
// computer gives again, make way; a draft or a recording never does. What still does not fit is
// held by the page, so nothing seen or set comes undone while it is open, and the computer is
// told once, with what fills the room, by the app's own names alone.

import { assert } from '../shared/assert'
import { telemetry_storage } from './telemetry'

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>
type Writer = Pick<Storage, 'setItem'>

export const feed_cache_prefix = 'yink.data-feed.v1.'

const keys_max = 4096
const local = (): Store => window.localStorage

// What storage refused, by its key, until it takes it or another tab writes there.
const held = new Map<string, string>()
let told = false

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key !== null) held.delete(event.key)
  })
}

export function mark_get(key: string, store: () => Store = local): string | null {
  assert(key.length > 0, 'a mark has a name')
  const here = held.get(key)

  if (here !== undefined) return here

  try {
    return store().getItem(key)
  } catch {
    return null
  }
}

export function mark_set(key: string, value: string, store: () => Writer | null = local): void {
  assert(key.length > 0, 'a mark has a name')

  const room = store as () => Store

  if (written(key, value, store) || (feeds_drop(room) && written(key, value, store))) {
    held.delete(key)
    return
  }

  held.set(key, value)

  if (told) return

  const most = storage_most(room)
  told = telemetry_storage(key_family(key), most.family, most.chars)
}

function written(key: string, value: string, store: () => Writer | null): boolean {
  try {
    const kept = store()

    if (kept === null) return false

    kept.setItem(key, value)
    return true
  } catch {
    return false
  }
}

function keys_of(store: Store): string[] {
  const keys: string[] = []

  for (let at = 0; at < store.length && at < keys_max; at++) {
    const key = store.key(at)

    if (key !== null) keys.push(key)
  }

  return keys
}

// Lets go of the dashboards' saved answers, but for `keep`. Whether there were any.
export function feeds_drop(store: () => Store = local, keep?: string): boolean {
  try {
    const kept = store()
    const feeds = keys_of(kept).filter((key) => key.startsWith(feed_cache_prefix) && key !== keep)

    for (const key of feeds) kept.removeItem(key)

    return feeds.length > 0
  } catch {
    return false
  }
}

export function feeds_chars(store: () => Store = local, except?: string): number {
  const kept = store()
  return keys_of(kept)
    .filter((key) => key.startsWith(feed_cache_prefix) && key !== except)
    .reduce((sum, key) => sum + (kept.getItem(key)?.length ?? 0), 0)
}

// A key without the board, chat or page it is of: only the app's own words are left.
export function key_family(key: string): string {
  return key.replace(/[._-]?(m-)?[0-9a-f]{8,}.*$/, '').replace(/[^\w.-].*$/, '')
}

// What takes the most room, and how much.
export function storage_most(store: () => Store = local): { family: string; chars: number } {
  const sizes = new Map<string, number>()

  try {
    const kept = store()

    for (const key of keys_of(kept)) {
      const family = key_family(key)
      const chars = key.length + (kept.getItem(key)?.length ?? 0)
      sizes.set(family, (sizes.get(family) ?? 0) + chars)
    }
  } catch {
    return { family: 'none', chars: 0 }
  }

  const [family, chars] = [...sizes].sort((a, b) => b[1] - a[1])[0] ?? ['none', 0]
  return { family, chars }
}

export function marks_held_forget(): void {
  held.clear()
  told = false
}
