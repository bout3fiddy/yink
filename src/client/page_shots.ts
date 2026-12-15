import { TLDOCUMENT_ID, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { document_hash_pattern } from '../shared/constants'
import { page_hashes, page_shot_bytes_max, path_page_shots } from '../shared/page_shots'
import { page_id_pattern } from '../shared/take'
import { views_controls_read } from './native_views'
import { preview_put } from './preview_request'
import { poll_fetch } from './poll_fetch'
import { signal_within } from './signal_within'

// How long a list waits to hear which pictures the board has before drawing its own.
const offered_wait_ms_max = 2000

// What the board keeps of the pictures, and what the page draws now.
export type PageShotsIO = {
  // Each page the board has a current picture of, with the hash of what it shows. Null when
  // the board cannot say, or this board's pictures are each screen's own.
  offered(gone: AbortSignal, mode?: 'idle'): Promise<ReadonlyMap<string, string> | null>
  address(page: string, hash: string): string

  // What each page draws now, by hash, or of just those named.
  hashes(only?: ReadonlySet<string>): ReadonlyMap<string, string>

  // Whether the board took the picture.
  give(page: string, hash: string, png: Blob, gone: AbortSignal): Promise<boolean>
}

// The board's own pictures, over this page's connection to it.
export function page_shots_io(editor: Editor, session: string): PageShotsIO {
  const query = board_query(session)
  let version = -1
  let cached = new Map<string, string>()
  const shared = () => views_controls_read(editor.store.get(TLDOCUMENT_ID)?.meta) === null
  const address = (page: string, hash: string) => {
    assert(page_id_pattern.test(page) && document_hash_pattern.test(hash), 'a picture is named')
    return `${path_page_shots}?${query}&page=${encodeURIComponent(page)}&hash=${hash}`
  }
  return {
    offered: async (gone, mode) => {
      if (!shared()) return null

      try {
        const path = `${path_page_shots}?${query}`
        // A visible list can fall back to drawing locally. The idle keeper
        // has no second visit to wake it. Wait for a slot before starting
        // its request clock, with the board signal covering both waits.
        const idle = mode === 'idle'
        const signal = idle ? gone : signal_within(offered_wait_ms_max, gone)
        const response = await poll_fetch(path, { cache: 'no-store', signal }, (url, init) => {
          if (!idle) return fetch(url, init)
          return fetch(url, { ...init, signal: signal_within(offered_wait_ms_max, gone) })
        })
        if (!response.ok) {
          await response.body?.cancel()
          return null
        }
        return offered_read(await response.json())
      } catch {
        return null
      }
    },
    address,
    hashes: (only) => {
      if (!shared()) return new Map()
      // The store clock changes synchronously, including edits before listeners run.
      const clock = editor.store.history.get()
      if (clock === version) return cached
      const types = editor.store.scopedTypes.document
      const records = editor.store.allRecords().filter((record) => types.has(record.typeName))
      const hashes = page_hashes(records, only)
      if (!only) {
        version = clock
        cached = hashes
      }
      return hashes
    },
    give: async (page, hash, png, gone) => {
      if (!shared()) return false

      // A refused picture is drawn again where it is next wanted.
      return preview_put(address(page, hash), png, gone).catch(() => false)
    },
  }
}

// The pages the board names, each with a well-formed hash; anything else is left out.
function offered_read(body: unknown): ReadonlyMap<string, string> | null {
  const pages = (body as { pages?: unknown } | null)?.pages

  if (pages === null || typeof pages !== 'object') return null

  const offered = new Map<string, string>()

  for (const [page, hash] of Object.entries(pages as Record<string, unknown>)) {
    if (!page_id_pattern.test(page) || typeof hash !== 'string') continue

    if (document_hash_pattern.test(hash)) offered.set(page, hash)
  }

  return offered
}

// A mutable preview is private to the open list. This single read goes through the
// page's own transport, so an image element cannot retry it on another road.
export async function picture_fetch(src: string, gone: AbortSignal): Promise<Blob | null> {
  const signal = signal_within(offered_wait_ms_max, gone)
  const response = await fetch(src, { signal, cache: 'no-store' })
  if (!response.ok || response.headers.get('content-type') !== 'image/png') {
    await response.body?.cancel()
    return null
  }
  const blob = await response.blob()
  if (blob.size > page_shot_bytes_max || signal.aborted) return null
  return blob
}
