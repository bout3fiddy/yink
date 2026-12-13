// The lasso: a stroke that draws nothing, freezing shapes against dragging, leaving a fading
// green trail, and picking what it circles or crosses by pure geometry (`stroke_pick.ts`).
// Pressed, it listens as the pen's hold does, and what is circled is given the words said with
// it (`TalkTake.aim`): the take waits in the chat and Send sends it. Without a microphone, what
// is circled is selected, for the chat to send.

import { atom, StateNode, type Editor, type TLPointerEventInfo, type TLShapeId } from 'tldraw'
import { phrase_ids_max } from '../shared/take'
import { contacts_listen } from './contacts'
import { stroke_append, stroke_pick, type StrokePoint } from './stroke_pick'
import type { TalkTake } from './talk_take'

export const lasso_tool = 'lasso'

const trail_fade_ms = 1250
const trails_max = 8
const preview_interval_ms = 32

// A tap on empty paper is this many points or fewer: it lets go of what was circled.
const tap_points_max = 4

export type LassoTrail = {
  readonly id: number
  readonly points: readonly StrokePoint[]
}

const controllers = new WeakMap<Editor, Lasso>()

export function lasso_attach(editor: Editor, lasso: Lasso): () => void {
  controllers.set(editor, lasso)
  return () => {
    if (controllers.get(editor) === lasso) controllers.delete(editor)
  }
}

export function lasso_of(editor: Editor): Lasso | undefined {
  return controllers.get(editor)
}

export class Lasso {
  readonly active = atom<readonly StrokePoint[]>('lasso active', [])
  readonly trails = atom<readonly LassoTrail[]>('lasso trails', [])
  readonly preview = atom<readonly string[]>('lasso preview', [])

  incomplete?: (message: string) => void
  private trail_serial = 0
  private preview_at_ms = 0
  private readonly timers = new Set<number>()
  private take: TalkTake | null = null

  bind_take(take: TalkTake): void {
    this.take = take
  }

  private listening(): boolean {
    const take = this.take
    return take !== null && take.mode.get() === 'lasso' && take.phase.get() !== 'idle'
  }

  // Takes the lasso up and starts its take, or puts it down, which ends the take: stopped, it
  // waits in the chat as the pen's does.
  toggle(editor: Editor): void {
    if (editor.getCurrentToolId() === lasso_tool) {
      editor.setCurrentTool('select')
      return
    }

    const take = this.take

    if (take !== null && take.phase.get() !== 'idle') take.stop()

    this.preview.set([])
    editor.run(() => editor.selectNone(), { history: 'ignore' })
    editor.setCurrentTool(lasso_tool)

    if (take !== null && take.ability === 'ready') take.start(editor, 'lasso')
  }

  on_exit(): void {
    this.stroke_cancel()

    if (this.listening()) this.take?.stop()
  }

  stroke_begin(editor: Editor, point: StrokePoint): void {
    const points = [point]
    this.active.set(points)
    this.preview_at_ms = performance.now()
    this.preview.set(stroke_pick(editor, points).ids)
  }

  stroke_move(editor: Editor, point: StrokePoint): void {
    const current = this.active.get()

    if (current.length === 0) return

    const min_step = 2 / Math.max(editor.getZoomLevel(), 0.1)
    const next = stroke_append(current, point, min_step)

    if (next.length === current.length) return

    this.active.set(next)
    const now = performance.now()

    if (now - this.preview_at_ms >= preview_interval_ms) {
      this.preview_at_ms = now
      this.preview.set(stroke_pick(editor, next).ids)
    }
  }

  stroke_end(editor: Editor, point: StrokePoint): void {
    const current = this.active.get()
    this.active.set([])
    this.preview.set([])

    if (current.length === 0) return

    const min_step = 1 / Math.max(editor.getZoomLevel(), 0.1)
    const points = stroke_append(current, point, min_step)
    this.trail_add(points)
    const { ids, omitted } = stroke_pick(editor, points)
    if (omitted) {
      this.incomplete?.(`Selected ${ids.length} of ${ids.length + omitted}. Check the marks.`)
    }

    if (this.take !== null && this.listening()) return this.aim(this.take, points, ids)

    editor.run(() => editor.setSelectedShapes(ids as TLShapeId[]), { history: 'ignore' })
  }

  stroke_cancel(): void {
    this.active.set([])
    this.preview.set([])
  }

  private trail_add(points: readonly StrokePoint[]): void {
    const id = (this.trail_serial += 1)
    const next = [...this.trails.get(), { id, points }].slice(-trails_max)
    this.trails.set(next)
    const timer = window.setTimeout(() => {
      this.timers.delete(timer)
      this.trails.set(this.trails.get().filter((trail) => trail.id !== id))
    }, trail_fade_ms)
    this.timers.add(timer)
  }

  // What is circled is added to what the phrase being said is about. A tap on empty paper lets
  // go of it all; a wide miss leaves it alone.
  private aim(take: TalkTake, points: readonly StrokePoint[], ids: readonly string[]): void {
    if (ids.length === 0) {
      if (points.length <= tap_points_max) take.aim([])

      return
    }

    const aimed = take.aimed.get()
    const all = [...aimed, ...ids.filter((id) => !aimed.includes(id))]
    if (all.length > phrase_ids_max) this.incomplete?.('Too many marks. Circle fewer at a time.')
    take.aim(all.slice(0, phrase_ids_max))
  }

  dispose(): void {
    for (const timer of this.timers) window.clearTimeout(timer)

    this.timers.clear()
  }
}

class LassoIdle extends StateNode {
  static override id = 'idle'

  override onPointerDown(info: TLPointerEventInfo): void {
    if (info.button !== 0 || this.editor.inputs.getIsPinching()) return

    this.parent.transition('stroking', info)
  }
}

class LassoStroking extends StateNode {
  static override id = 'stroking'
  private pointer_id: number | null = null
  private unlisten: (() => void) | null = null

  override onEnter(info: TLPointerEventInfo): void {
    this.pointer_id = info.pointerId
    this.release()
    this.unlisten = contacts_listen({
      ended: (ending) => {
        if (ending.contact.id === this.pointer_id && ending.reason !== 'up') {
          this.cancel()
        }
      },
    })
    this.editor.disposables.add(this.release)
    const pt = this.editor.inputs.currentPagePoint
    lasso_of(this.editor)?.stroke_begin(this.editor, { x: pt.x, y: pt.y })
  }

  private release = (): void => {
    this.unlisten?.()
    this.unlisten = null
    this.editor.disposables.delete(this.release)
  }

  override onExit = (): void => {
    this.release()
    this.pointer_id = null
  }

  private cancel(): void {
    lasso_of(this.editor)?.stroke_cancel()
    this.parent.transition('idle')
  }

  override onPointerDown(): void {
    this.cancel()
  }

  override onPointerMove(info: TLPointerEventInfo): void {
    if (info.pointerId !== this.pointer_id) return

    if (this.editor.inputs.getIsPinching()) return this.cancel()

    const pt = this.editor.inputs.currentPagePoint
    lasso_of(this.editor)?.stroke_move(this.editor, { x: pt.x, y: pt.y })
  }

  override onPointerUp(info: TLPointerEventInfo): void {
    if (info.pointerId !== this.pointer_id) return

    const pt = this.editor.inputs.currentPagePoint
    lasso_of(this.editor)?.stroke_end(this.editor, { x: pt.x, y: pt.y })
    this.parent.transition('idle')
  }

  override onCancel = () => this.cancel()
  override onInterrupt = () => this.cancel()
  override onComplete = () => this.cancel()
}

export class LassoTool extends StateNode {
  static override id = lasso_tool
  static override initial = 'idle'

  static override children() {
    return [LassoIdle, LassoStroking]
  }

  override onEnter(): void {
    this.editor.setCursor({ type: 'cross', rotation: 0 })
  }

  override onExit(): void {
    this.editor.setCursor({ type: 'default', rotation: 0 })
    lasso_of(this.editor)?.on_exit()
  }

  override onKeyDown(info: { key: string }): void {
    if (info.key === 'Escape') this.editor.setCurrentTool('select')
  }
}
