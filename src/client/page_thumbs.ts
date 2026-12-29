import { atom, Box, type Editor, type TLPageId, type TLRecord } from 'tldraw'
import { assert } from '../shared/assert'
import { canvas_records_count_max } from '../shared/constants'
import { background_turn } from './after_paint'
import { export_lane, preview_changes } from './export_lane'
import { preview_draw } from './preview_layers'
import { page_shots_io, type PageShotsIO } from './page_shots'

const shot_px = 480
const shot_padding = 24

export type Shots = ReadonlyMap<string, string | null>

const draws_per_page_max = 4
const measure_slice_ms = 6

export class PageThumbs {
  readonly shots = atom<Shots>('page shots', new Map())
  private readonly dirty = new Set<string>()
  private everything = true
  private revision = 0
  private readonly rendering = new Set<AbortController>()
  private phase: 'idle' | 'drawing' | 'disposed' = 'idle'
  private list = new AbortController()
  private keeper: AbortController | null = null
  private readonly failed = new Map<string, string>()
  private readonly incomplete = new Set<string>()
  private uploading = 0
  private readonly stop: () => void
  private readonly changed = new Set<() => void>()

  private order: readonly string[] = []
  private readonly seen = new Set<string>()
  private lists_open = 0

  constructor(
    private readonly editor: Editor,
    private readonly now_ms = () => performance.now(),
    private readonly shared: PageShotsIO | null = null,
  ) {
    const edits_stop = preview_changes(editor.store, () => {
      this.revision++
      for (const drawing of this.rendering) drawing.abort()
    })
    const stop = editor.store.listen(({ changes }) => this.heard(changes), {
      scope: 'document',
    })
    this.stop = () => {
      edits_stop()
      stop()
    }
  }

  open(order: readonly string[]): () => void {
    if (!this.lists_open) {
      for (const id of this.incomplete) this.dirty.add(id)
      this.incomplete.clear()
    }
    this.lists_open += 1
    this.order = order

    if (this.list.signal.aborted) this.list = new AbortController()
    this.start()

    let closed = false
    return () => {
      assert(!closed && this.lists_open > 0, 'a list closes once, after it opened')
      closed = true
      this.lists_open -= 1

      if (this.lists_open === 0) {
        this.seen.clear()
        this.list.abort()
      }
    }
  }

  view(page: string, shown: boolean) {
    if (shown) this.seen.add(page)
    else this.seen.delete(page)
  }

  missing(id: string, url: string) {
    if (this.phase === 'disposed' || url.startsWith('blob:')) return
    if (this.shots.get().get(id) !== url) return
    this.failed.set(id, url)
    this.dirty.add(id)
    this.start()
  }

  private start() {
    if (this.phase !== 'idle' || !this.lists_open) return
    const { signal } = this.list
    this.phase = 'drawing'
    void this.drain(signal).finally(() => {
      if (this.phase === 'disposed') return
      this.phase = 'idle'
      if (signal.aborted) this.start()
    })
  }

  board_keep(quiet: () => Promise<void>): () => void {
    assert(!this.keeper, 'only one keeper per editor')
    const controller = new AbortController()
    this.keeper = controller
    const { signal } = controller
    const run = async () => {
      const refused = new Map<string, string>()
      while (!signal.aborted && this.shared) {
        await quiet()
        if (signal.aborted) return
        const offered = await this.shared.offered(signal, 'idle')
        if (signal.aborted) return
        const due = offered && this.unkept(offered, refused)
        if (!due) {
          await this.change()
          continue
        }
        const { id, hash } = due
        const before = this.revision
        const blob = await this.render(id, hash, signal)
        if (signal.aborted) return
        if (before !== this.revision) continue
        if (!blob || !(await this.shared.give(id, hash, blob, signal))) refused.set(id, hash)
      }
    }
    void run()
    return () => {
      controller.abort()
      if (this.keeper !== controller) return
      this.keeper = null
      this.settle()
    }
  }

  dispose() {
    this.phase = 'disposed'
    this.list.abort()
    this.keeper?.abort()
    this.stop()
    this.settle()

    for (const url of this.shots.get().values()) url_let_go(url)

    this.shots.set(new Map())
  }

  private async drain(signal: AbortSignal) {
    const pages = () => this.editor.getPages().map((page) => page.id)
    const draws_max = draws_per_page_max * Math.max(1, pages().length)
    if (!this.next(pages())) return

    const offered = this.shared && (await this.shared.offered(signal))
    for (let draws = 0; draws < draws_max && !signal.aborted; draws++) {
      const listed = pages()
      const id = this.next(listed)
      if (!id) return

      this.dirty.delete(id)
      const hash = offered && this.shared?.hashes(new Set([id])).get(id)
      const url = hash && offered?.get(id) === hash ? this.shared!.address(id, hash) : null

      if (url && this.failed.get(id) !== url) {
        this.shot_set(id, url, listed)
      } else {
        const png = await this.render(id, hash ?? null, signal)
        if (png && hash && !signal.aborted && this.uploading < 2) {
          this.uploading++
          void this.shared!.give(id, hash, png, signal).finally(() => this.uploading--)
        }
      }
      await background_turn()
    }
  }

  private next(pages: readonly string[]): string | null {
    if (this.everything) for (const id of pages) this.dirty.add(id)

    this.everything = false
    const held = this.shots.get()
    const listed = this.order.filter((id) => pages.includes(id))
    const ordered = [...listed, ...pages.filter((id) => !listed.includes(id))]
    const due = ordered.filter((id) => this.dirty.has(id) || !held.has(id))
    return due.find((id) => this.seen.has(id)) ?? due[0] ?? null
  }

  private unkept(offered: ReadonlyMap<string, string>, refused: Map<string, string>) {
    assert(this.shared !== null, 'only a shared board keeps pictures')
    const hashes = this.shared.hashes()
    const front = this.editor.getCurrentPageId()
    const pages = this.editor.getPages().map((page) => page.id)
    for (const id of refused.keys()) if (hashes.get(id) !== refused.get(id)) refused.delete(id)
    for (const id of [front, ...pages.filter((id) => id !== front)]) {
      const hash = hashes.get(id)
      if (hash && offered.get(id) !== hash && refused.get(id) !== hash) return { id, hash }
    }
    return null
  }

  private async render(id: string, hash: string | null, signal: AbortSignal) {
    const page = id as TLPageId
    const before = this.revision
    if (signal.aborted) return null
    const drawing = new AbortController()
    const stop = () => drawing.abort()
    this.rendering.add(drawing)
    signal.addEventListener('abort', stop)
    let blob: Blob | null = null
    let failed = false
    try {
      blob = await this.draw(page, drawing.signal)
    } catch {
      failed = true
    } finally {
      signal.removeEventListener('abort', stop)
      this.rendering.delete(drawing)
    }
    if (this.phase === 'disposed' || !this.editor.getPage(page)) return null
    if (before !== this.revision || (signal.aborted && !blob)) {
      this.dirty.add(id)
      return null
    }
    if (!hash && (this.dirty.has(id) || this.everything)) return null
    if (hash && this.shared!.hashes(new Set([id])).get(id) !== hash) {
      this.dirty.add(id)
      return null
    }
    this.dirty.delete(id)
    const pages = this.editor.getPages().map((one) => one.id)
    this.shot_set(id, blob ? URL.createObjectURL(blob) : null, pages)
    if (failed) this.incomplete.add(id)
    return blob
  }

  private change(): Promise<void> {
    return new Promise((resolve) => this.changed.add(resolve))
  }

  private settle() {
    for (const resolve of this.changed) resolve()

    this.changed.clear()
  }

  private shot_set(id: string, url: string | null, pages: readonly string[]) {
    if (this.phase === 'disposed') {
      url_let_go(url)
      return
    }

    this.incomplete.delete(id)
    const next = new Map(this.shots.get())
    url_let_go(next.get(id) ?? null)
    next.set(id, url)

    for (const [gone, shot] of next) {
      if (pages.includes(gone)) continue

      url_let_go(shot)
      this.failed.delete(gone)
      this.incomplete.delete(gone)
      this.dirty.delete(gone)
      next.delete(gone)
    }

    this.shots.set(next)
  }

  private async draw(page: TLPageId, signal: AbortSignal): Promise<Blob | null> {
    const { editor } = this
    if (!editor.getPage(page)) return null
    let end_ms = this.now_ms() + measure_slice_ms

    for (const id of editor.getSortedChildIdsForParent(page)) {
      editor.getShapeMaskedPageBounds(id)
      if (this.now_ms() < end_ms) continue
      await background_turn()
      if (signal.aborted || !editor.getPage(page)) return null
      end_ms = this.now_ms() + measure_slice_ms
    }

    return export_lane(
      async () => {
        const ids = editor.getSortedChildIdsForParent(page)
        const boxes = ids.flatMap((id) => editor.getShapeMaskedPageBounds(id) ?? [])
        if (boxes.length === 0) return null

        const box = Box.Common(boxes)
        const side = Math.max(box.w, box.h) + 2 * shot_padding
        const scale = Math.min(1, shot_px / Math.max(side, 1))
        const options = {
          format: 'png' as const,
          scale,
          pixelRatio: 1,
          padding: shot_padding,
          background: false,
          signal,
        }
        const image = await preview_draw(editor, ids, options)
        return image.blob
      },
      editor,
      signal,
    )
  }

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

      if (record.typeName !== 'shape') {
        this.everything = true
        continue
      }

      const page = this.page_of(record.parentId)

      if (page === null) this.everything = true
      else this.dirty.add(page)
    }

    this.settle()
    this.start()
  }

  private page_of(parent: string): string | null {
    let at = parent
    const seen = new Set<string>()

    for (let depth = 0; depth <= canvas_records_count_max; depth++) {
      if (at.startsWith('page:')) return at
      if (seen.has(at)) return null
      seen.add(at)

      const above = this.editor.store.get(at as TLRecord['id'])

      if (!above || above.typeName !== 'shape') return null

      at = above.parentId
    }

    return null
  }
}

function url_let_go(url: string | null) {
  if (url?.startsWith('blob:')) URL.revokeObjectURL(url)
}

const drawers = new WeakMap<Editor, PageThumbs>()

export function page_thumbs_for(editor: Editor, session: string): PageThumbs {
  const held = drawers.get(editor)

  if (held) return held

  const made = new PageThumbs(editor, undefined, page_shots_io(editor, session))
  drawers.set(editor, made)
  editor.on('dispose', () => made.dispose())
  return made
}
