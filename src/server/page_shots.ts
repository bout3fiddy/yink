// The pictures of a board's pages, as screens draw them (src/shared/page_shots.ts). Each is
// kept under the hash of what its page drew when it was drawn, and taken only while that is
// what the page draws now, so the board never keeps a picture of a page as it was. They are
// held while the board is open: the Mac draws them again soon after it opens.

import { assert } from '../shared/assert'
import { document_hash_pattern } from '../shared/constants'
import type { DocumentRecord } from '../shared/document_hash'
import {
  page_hashes,
  page_shot_bytes_max,
  page_shot_edge_px_max,
  page_shots_count_max,
} from '../shared/page_shots'
import { png_measure } from './board_pictures'

export type PageShotsSource = { clock(): number; records(): DocumentRecord[] }
type Shot = { readonly hash: string; readonly bytes: Uint8Array }

export class PageShots {
  private readonly held = new Map<string, Shot>()
  private hashed: { clock: number; hashes: Map<string, string> } | null = null

  constructor(private readonly source: PageShotsSource) {}

  // What each page that draws anything draws now, by hash.
  hashes(): ReadonlyMap<string, string> {
    const clock = this.source.clock()

    if (this.hashed?.clock !== clock) {
      const records = this.source.records()
      const hashes = page_hashes(records)
      assert(hashes.size <= records.length, 'a page is a record')
      this.hashed = { clock, hashes }
      for (const [page, shot] of this.held) {
        if (hashes.get(page) !== shot.hash) this.held.delete(page)
      }
    }

    assert(this.hashed.clock === clock, 'the hashes are of the drawing as it is')
    return this.hashed.hashes
  }

  // The pages whose picture is of the page as it is, each with the hash it is named by.
  fresh(): Record<string, string> {
    const hashes = this.hashes()
    const fresh: Record<string, string> = {}

    for (const [page, shot] of this.held) {
      if (hashes.get(page) === shot.hash) fresh[page] = shot.hash
    }

    assert(Object.keys(fresh).length <= this.held.size, 'only held pictures are fresh')
    return fresh
  }

  // The picture of a page drawn as `hash`, while it is held.
  get(page: string, hash: string): Uint8Array | null {
    assert(document_hash_pattern.test(hash), 'a picture is asked for by its hash')
    const shot = this.held.get(page)
    assert(shot === undefined || shot.bytes.byteLength > 0, 'a held picture has bytes')
    if (shot?.hash !== hash || this.hashes().get(page) !== hash) return null

    return shot.bytes
  }

  // Keeps a picture of a page drawn as `hash`, if that is what the page draws now. A picture
  // of a page that has moved on, or of none, is refused, and so is a file that is not a
  // picture of a list's size. Pictures of pages gone or since changed are let go.
  put(page: string, hash: string, bytes: Uint8Array): 'kept' | 'stale' | 'refused' {
    assert(document_hash_pattern.test(hash), 'a picture is named by a hash')
    assert(bytes.byteLength <= page_shot_bytes_max, 'a picture is bounded before it comes here')
    const size = png_measure(bytes)

    if (size === null || Math.max(size.width, size.height) > page_shot_edge_px_max) {
      return 'refused'
    }

    const hashes = this.hashes()

    if (hashes.get(page) !== hash) return 'stale'

    if (!this.held.has(page) && this.held.size >= page_shots_count_max) return 'refused'

    this.held.set(page, { hash, bytes })
    assert(this.held.size <= Math.min(hashes.size, page_shots_count_max), 'one for each page')
    return 'kept'
  }
}
