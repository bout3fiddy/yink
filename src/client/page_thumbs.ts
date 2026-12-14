// A small picture of each page of a board, for the list of pages. A picture is drawn again only
// once something on its page has changed, here or on another screen, and only while the list is
// open: a board that is never turned costs nothing. Pages in view are drawn first, then the rest
// in the list's order, one at a time with the page's turn between them, and drawing stops as
// the list closes: drawing a page holds the page for a moment, and ten in a row held a phone's
// list for five seconds while it was in use.
//
// Pictures are fetched no wider than they are drawn, so a page of screenshots is drawn from
// small copies, not from the files themselves.

import { atom, Box, type Editor, type TLPageId, type TLRecord } from 'tldraw'
import { assert } from '../shared/assert'

// The picture's longest side, in device pixels: a tile is about 224 points across, twice that
// on a sharp screen.
const shot_px = 480
const shot_padding = 24

// Each page's picture as an address the list can show, or none for a blank page.
export type Shots = ReadonlyMap<string, string | null>

// A page changed again and again while the list is open is drawn again this many times over.
const draws_per_page_max = 4
const measure_slice_ms = 6

const next_turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

export class PageThumbs {
  readonly shots = atom<Shots>('page shots', new Map())
  private readonly dirty = new Set<string>()
  private everything = true
  private running: Promise<void> | null = null
  private disposed = false
  private readonly stop: () => void

  // The pages in the list's order, those of them in view, and how many lists are open.
  private order: readonly string[] = []
  private readonly seen = new Set<string>()
  private lists_open = 0
  private painting: AbortController | null = null

  constructor(
    private readonly editor: Editor,
    private readonly now_ms = () => performance.now(),
  ) {
    this.stop = editor.store.listen(({ changes }) => this.heard(changes), {
      scope: 'document',
    })
  }

  // A list showing the pages in `order` has opened. Draws every page whose picture is missing or
  // out of date until the list closes, by calling what this returns.
  open(order: readonly string[]): () => void {
    this.lists_open += 1
    this.order = order

    if (!this.disposed) {
      this.running ??= this.drain().finally(() => {
        this.running = null
      })
    }

    let closed = false
    return () => {
      assert(!closed && this.lists_open > 0, 'a list closes once, after it opened')
      closed = true
      this.lists_open -= 1

      if (this.lists_open === 0) {
        this.seen.clear()
        this.painting?.abort()
      }
    }
  }

  // Whether a page's picture is in view in the open list.
  view(page: string, shown: boolean) {
    if (shown) this.seen.add(page)
    else this.seen.delete(page)
  }

  dispose() {
    this.disposed = true
    this.painting?.abort()
    this.stop()

    for (const url of this.shots.get().values()) if (url !== null) URL.revokeObjectURL(url)

    this.shots.set(new Map())
  }

  private async drain() {
    const draws_max = draws_per_page_max * Math.max(1, this.editor.getPages().length)

    for (let draws = 0; draws < draws_max; draws++) {
      if (this.disposed || this.lists_open === 0) return

      const pages = this.editor.getPages().map((page) => page.id)
      const id = this.next(pages)

      if (id === null) return

      this.dirty.delete(id)
      const url = await this.draw(id as TLPageId).catch(() => null)

      // An interrupted measurement leaves the picture due, even if an old one is still shown.
      if (url === undefined) {
        this.dirty.add(id)
        continue
      }

      this.keep(id, url, pages)

      // Lets a tap or a scroll in before the next picture.
      await next_turn()
    }
  }

  // The next page to draw: the first out of date in view, else the first in the list's order.
  private next(pages: readonly string[]): string | null {
    if (this.everything) for (const id of pages) this.dirty.add(id)

    this.everything = false
    const held = this.shots.get()
    const listed = this.order.filter((id) => pages.includes(id))
    const ordered = [...listed, ...pages.filter((id) => !listed.includes(id))]
    const due = ordered.filter((id) => this.dirty.has(id) || !held.has(id))
    return due.find((id) => this.seen.has(id)) ?? due[0] ?? null
  }

  private keep(id: string, url: string | null, pages: readonly string[]) {
    if (this.disposed) {
      if (url !== null) URL.revokeObjectURL(url)
      return
    }

    const next = new Map(this.shots.get())
    const before = next.get(id)

    if (before) URL.revokeObjectURL(before)

    next.set(id, url)

    // A page that has gone takes its picture with it.
    for (const [gone, shot] of next) {
      if (pages.includes(gone)) continue

      if (shot) URL.revokeObjectURL(shot)

      next.delete(gone)
    }

    this.shots.set(next)
  }

  // tldraw's export draws shapes from any page, not only the one in front, so the board's own
  // canvas draws each page's picture.
  private async draw(page: TLPageId): Promise<string | null | undefined> {
    const { editor } = this

    if (!editor.getPage(page)) return null

    // On an unseen page each text shape can force a layout. The editor keeps the bounds, so
    // measure in short turns, then read the current shapes together in case a turn held an edit.
    let end_ms = this.now_ms() + measure_slice_ms

    for (const id of editor.getSortedChildIdsForParent(page)) {
      editor.getShapeMaskedPageBounds(id)
      if (this.now_ms() < end_ms) continue

      await next_turn()
      if (this.disposed || this.lists_open === 0 || !editor.getPage(page)) return

      end_ms = this.now_ms() + measure_slice_ms
    }

    const ids = editor.getSortedChildIdsForParent(page)
    const boxes = ids.flatMap((id) => editor.getShapeMaskedPageBounds(id) ?? [])

    if (boxes.length === 0) return null

    const box = Box.Common(boxes)
    const side = Math.max(box.w, box.h) + 2 * shot_padding
    const scale = Math.min(1, shot_px / Math.max(side, 1))
    // On WebKit an image can wait for fonts while the list closes. Cancel before
    // the final drawImage, which can monopolise the canvas for seconds on long notes.
    const painting = (this.painting = new AbortController())
    const options = {
      format: 'png' as const,
      scale,
      pixelRatio: 1,
      padding: shot_padding,
      background: false,
      signal: painting.signal,
    }
    try {
      const image = await editor.toImage(ids, options)
      return URL.createObjectURL(image.blob)
    } catch (error) {
      if (!painting.signal.aborted) throw error
      return
    } finally {
      this.painting = null
    }
  }

  // Which pages a change touched. A shape whose page cannot be found any more could have been
  // on any of them.
  private heard(changes: {
    added: Record<string, TLRecord>
    updated: Record<string, [TLRecord, TLRecord]>
    removed: Record<string, TLRecord>
  }) {
    const touched = [
      ...Object.values(changes.added),
      ...Object.values(changes.updated).flatMap(([from, to]) => [from, to]),
      ...Object.values(changes.removed),
    ]

    for (const record of touched) {
      if (record.typeName === 'page') {
        this.dirty.add(record.id)
        continue
      }

      if (record.typeName !== 'shape') continue

      const page = this.page_of(record.parentId)

      if (page === null) this.everything = true
      else this.dirty.add(page)
    }
  }

  private page_of(parent: string): string | null {
    let at = parent

    for (let depth = 0; depth < 64; depth++) {
      if (at.startsWith('page:')) return at

      const above = this.editor.store.get(at as TLRecord['id'])

      if (!above || above.typeName !== 'shape') return null

      at = above.parentId
    }

    return null
  }
}
