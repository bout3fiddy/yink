// The picture of each page in the list of pages, kept by the board for every screen. A picture
// is named by the hash of what its page draws: its shapes, the arrows' bindings from them and
// the pictures they show. The board keeps one for a page only while that hash is the page's
// own, so a screen shown one never sees a page as it was. Drawing one took a phone half a
// second a page, each holding its list; the Mac draws them while nobody is at it, and any
// screen that had to draw one gives it to the board (src/client/page_thumbs.ts).

import { assert } from './assert'
import { document_hash, type DocumentRecord } from './document_hash'
import { page_id_pattern } from './take'
import { pages_max } from './page_name'

export const path_page_shots = '/api/page-shots'

// A picture is about 480 pixels on its longest side (page_thumbs.ts) and tens of kilobytes. A
// board keeps one for each page, at most.
export const page_shot_bytes_max = 512 * 1024
export const page_shot_edge_px_max = 1024
export const page_shots_count_max = pages_max

const page_prefix = 'page:'

type Drawn = DocumentRecord & {
  readonly meta?: Record<string, unknown>
  readonly parentId?: unknown
  readonly fromId?: unknown
  readonly props?: { readonly assetId?: unknown }
}

// Each page that draws anything, by id, with the hash of what it draws. With `only`, just
// those pages are hashed: the hashing is the cost, not finding which page holds what.
export function page_hashes(
  records: readonly DocumentRecord[],
  only?: ReadonlySet<string>,
): Map<string, string> {
  const by_id = new Map<string, Drawn>(records.map((record) => [record.id, record]))
  const page_cache = new Map<string, string | null>()
  const pages = new Map<string, Drawn[]>()
  // Views and running scripts can hide shapes on just one screen, without changing
  // any records. In that case each screen keeps its own pictures.
  for (const record of by_id.values()) {
    if (record.typeName === 'document' && record.meta?.view_controls) return new Map()
    if (record.typeName === 'shape' && (record.meta?.script || record.meta?.sketch)) {
      return new Map()
    }
  }
  const on = (page: string | null, record: Drawn | undefined) => {
    if (page === null || record === undefined || (only && !only.has(page))) return

    const drawn = pages.get(page) ?? []
    drawn.push(record)
    pages.set(page, drawn)
  }

  for (const record of by_id.values()) {
    if (record.typeName === 'shape') {
      const page = page_of(by_id, record, page_cache)
      on(page, record)
      const asset = record.props?.assetId
      if (typeof asset === 'string') on(page, by_id.get(asset))
    }

    if (record.typeName === 'binding' && typeof record.fromId === 'string') {
      const from = by_id.get(record.fromId)
      if (from?.typeName === 'shape') on(page_of(by_id, from, page_cache), record)
    }
  }

  const hashes = new Map<string, string>()

  for (const [page, drawn] of pages) {
    // A picture shown twice on a page is one record.
    const unique = [...new Map(drawn.map((record) => [record.id, record])).values()]
    if (unique.some((record) => record.typeName === 'shape')) {
      hashes.set(page, document_hash(unique))
    }
  }

  assert(hashes.size <= pages.size, 'only pages that draw something are hashed')
  assert(only === undefined || [...hashes.keys()].every((page) => only.has(page)), 'as asked')
  return hashes
}

// The page a shape is drawn on, through the groups and frames that hold it, however deeply they
// nest, or null for one that has lost its way or loops. Memoized per pass so deep chains stay
// linear in the number of records.
function page_of(
  by_id: ReadonlyMap<string, Drawn>,
  shape: Drawn,
  cache: Map<string, string | null>,
): string | null {
  assert(shape.typeName === 'shape', 'only a shape is on a page')
  const cached = cache.get(shape.id)
  if (cached !== undefined) return cached

  const trail: string[] = [shape.id]
  const seen = new Set<string>(trail)
  let at: unknown = shape.parentId
  let resolved: string | null = null

  for (let depth = 0; depth < by_id.size; depth++) {
    if (typeof at !== 'string') break
    if (at.startsWith(page_prefix)) {
      resolved = page_id_pattern.test(at) && by_id.get(at)?.typeName === 'page' ? at : null
      break
    }
    const known = cache.get(at)
    if (known !== undefined) {
      resolved = known
      break
    }
    if (seen.has(at)) break
    const above = by_id.get(at)
    if (above?.typeName !== 'shape') break
    seen.add(at)
    trail.push(at)
    at = above.parentId
  }

  for (const id of trail) cache.set(id, resolved)
  assert(trail.length <= by_id.size, 'a lineage walk stays within the board records')
  return resolved
}
