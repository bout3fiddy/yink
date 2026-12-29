import { assert } from './assert'
import { document_hash, type DocumentRecord } from './document_hash'
import { page_id_pattern } from './take'
import { pages_max } from './page_name'

export const path_page_shots = '/api/page-shots'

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

export function page_hashes(
  records: readonly DocumentRecord[],
  only?: ReadonlySet<string>,
): Map<string, string> {
  const by_id = new Map<string, Drawn>(records.map((record) => [record.id, record]))
  const page_cache = new Map<string, string | null>()
  const pages = new Map<string, Drawn[]>()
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
    const unique = [...new Map(drawn.map((record) => [record.id, record])).values()]
    if (unique.some((record) => record.typeName === 'shape')) {
      hashes.set(page, document_hash(unique))
    }
  }

  assert(hashes.size <= pages.size, 'only pages that draw something are hashed')
  assert(only === undefined || [...hashes.keys()].every((page) => only.has(page)), 'as asked')
  return hashes
}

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
