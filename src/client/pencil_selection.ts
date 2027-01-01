import { DrawShapeTool, EraserTool, StateNode, type TLPointerEventInfo } from 'tldraw'
import { assert } from '../shared/assert'
import { contacts_listen } from './contacts'
import { eraser_rub_lift, eraser_rub_start } from './eraser_ink_first'

function blank_press(tool: StateNode, info: TLPointerEventInfo) {
  const { editor } = tool

  if (!info.isPen || info.button !== 0) return

  if (tool.getCurrent()?.id === BlankPress.id) tool.transition('idle')

  if (info.target !== 'canvas') return

  if (info.shiftKey || info.altKey || info.ctrlKey || info.metaKey) return

  if (!editor.getSelectedShapeIds().length || tool.getCurrent()?.id !== 'idle') return

  const hit = editor.getShapeAtPoint(editor.inputs.currentPagePoint, {
    renderingOnly: true,
    hitInside: true,
    hitFrameInside: true,
    hitLabels: true,
    hitLocked: true,
    margin: editor.options.hitTestMargin / editor.getZoomLevel(),
  })

  if (!hit) tool.transition(BlankPress.id, info)
}

class BlankPress extends StateNode {
  static override id = 'blank_press'
  private down!: TLPointerEventInfo

  private unlisten: (() => void) | null = null

  override onEnter(info: TLPointerEventInfo) {
    this.down = info
    this.release()
    this.unlisten = contacts_listen({
      ended: (ending) => {
        if (ending.contact.id === this.down.pointerId && ending.reason !== 'up') {
          this.parent.transition('idle')
        }
      },
    })
    this.editor.disposables.add(this.release)
  }

  private release = () => {
    this.unlisten?.()
    this.unlisten = null
    this.editor.disposables.delete(this.release)
  }

  override onExit = this.release

  override onPointerUp(info: TLPointerEventInfo) {
    if (info.pointerId !== this.down.pointerId) return

    const dx = info.point.x - this.down.point.x
    const dy = info.point.y - this.down.point.y
    const { coarseDragDistanceSquared, dragDistanceSquared } = this.editor.options
    const coarse = this.editor.getInstanceState().isCoarsePointer

    if (dx * dx + dy * dy > (coarse ? coarseDragDistanceSquared : dragDistanceSquared)) {
      this.start_tool()
      this.parent.getCurrent()?.onPointerMove?.(info)
      this.parent.getCurrent()?.onPointerUp?.(info)
      return
    }

    this.parent.transition('idle')
    this.editor.run(
      () => {
        this.editor.selectNone()
        this.editor.setHoveredShape(null)
      },
      { history: 'ignore' },
    )
  }

  override onPointerMove(info: TLPointerEventInfo) {
    if (info.pointerId !== this.down.pointerId || !this.editor.inputs.isDragging) return

    this.start_tool()
    this.parent.getCurrent()?.onPointerMove?.(info)
  }

  override onLongPress(info: TLPointerEventInfo) {
    if (info.pointerId === this.down.pointerId) this.start_tool()
  }

  private start_tool() {
    this.parent.transition('idle')
    const idle = this.parent.getCurrent()
    assert(typeof idle?.onPointerDown === 'function', 'the native idle tool takes a press')
    idle.onPointerDown(this.down)
  }

  override onCancel() {
    this.parent.transition('idle')
  }

  override onInterrupt = this.onCancel
  override onComplete = this.onCancel
}

class BoardPen extends DrawShapeTool {
  static override children() {
    return [...super.children(), BlankPress]
  }

  override onPointerDown(info: TLPointerEventInfo) {
    blank_press(this, info)
  }
}

class BoardEraser extends EraserTool {
  static override children() {
    return [...super.children(), BlankPress]
  }

  private pointer_id: number | null = null
  private unlisten: (() => void) | null = null

  override onEnter(info: { onInteractionEnd?: string } = {}) {
    super.onEnter(info)
    this.release()
    this.unlisten = contacts_listen({
      ended: ({ contact, reason }) => {
        if (contact.id !== this.pointer_id) return
        this.pointer_id = null
        if (reason !== 'up') this.interrupt_rub()
      },
    })
    this.editor.disposables.add(this.release)
  }

  private release = () => {
    this.unlisten?.()
    this.unlisten = null
    this.editor.disposables.delete(this.release)
  }

  override onExit = () => {
    this.release()
    this.pointer_id = null
    super.onExit()
  }

  private interrupt_rub() {
    if (this.getCurrent()?.id === 'idle') return
    eraser_rub_lift(this.editor)
    this.editor.cancel()
  }

  override onPointerDown(info: TLPointerEventInfo) {
    if (this.getCurrent()?.id === 'idle') {
      this.pointer_id = info.pointerId
      eraser_rub_start(this.editor)
    }

    blank_press(this, info)
  }

  override onPointerUp(info: TLPointerEventInfo) {
    if (info.pointerId === this.pointer_id) this.pointer_id = null
    this.rub_lift()
  }

  override onComplete() {
    this.pointer_id = null
    this.rub_lift()
  }

  private rub_lift() {
    const state = this.getCurrent()?.id

    if (state === 'pointing' || state === 'erasing') eraser_rub_lift(this.editor)
  }
}

export const pencil_tools = [BoardPen, BoardEraser]
