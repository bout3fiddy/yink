import {
  getPointerInfo,
  setPointerCapture,
  type Editor,
  type TLShape,
  type TLShapeId,
} from 'tldraw'
import { assert } from '../shared/assert'
import { sketch_read } from '../shared/living_sketch'
import { pencil_quiet_ms } from './block_scroll'
import { downloadable } from './download'
import { contacts_listen, tap_slop_px } from './contacts'
import { board_tap, type BoardTap } from './data_widget_parts'
import { finger_holds_tool } from './finger'
import { holding, join, lift, type Gesture } from './gesture'

export const finger_hold_ms = 300

const handle_room_px = 24

const slide_rest_ms = 50

type Point = { x: number; y: number }

type Press = {
  readonly pointer: number
  readonly down: PointerEvent
  readonly from: Point
  readonly camera: Point & { z: number }
  at: Point
  at_ms: number
  speed: Point
  timer: number
}

function shape_in_sketch(editor: Editor, shape: TLShape): boolean {
  if (sketch_read(shape.meta) !== null) return true

  const family = new Set([shape.id, ...editor.getShapeAncestors(shape).map((one) => one.id)])
  const box = editor.getShapePageBounds(shape)

  for (const other of editor.getCurrentPageShapes()) {
    if (!other.meta.sketch || editor.isShapeHidden(other)) continue

    const sketch = sketch_read(other.meta)
    if (sketch === null) continue

    for (const id of family) {
      if (sketch.roles.has(id)) return true
    }

    if (box === undefined || sketch.gather.size === 0) continue

    const areas = new Set(sketch.gather.values())
    for (const [id, role] of sketch.roles) {
      if (!areas.has(role)) continue

      const area = editor.getShapePageBounds(id as TLShapeId)
      if (area?.containsPoint(box.center)) return true
    }
  }

  return false
}

function shape_scripted(editor: Editor, shape: TLShape): boolean {
  const carries = ({ meta }: TLShape) => 'script' in meta
  return (
    carries(shape) ||
    editor.findShapeAncestor(shape, carries) !== undefined ||
    shape_in_sketch(editor, shape)
  )
}

function shape_at_tap(editor: Editor, point: Point): TLShape | undefined {
  const margin = editor.options.hitTestMargin / editor.getZoomLevel()
  const direct = editor.getShapeAtPoint(point, {
    margin,
    renderingOnly: true,
    hitInside: false,
    hitLabels: true,
  })

  if (direct !== undefined) return direct

  return editor.getShapeAtPoint(point, {
    margin,
    renderingOnly: true,
    hitInside: true,
    hitLabels: true,
    filter: (shape) => shape.type !== 'draw' && shape.type !== 'frame',
  })
}

export function finger_board_install(editor: Editor): () => void {
  const canvas = editor.getContainer().querySelector<HTMLElement>('.tl-canvas')
  assert(canvas !== null, 'The board mounts with its canvas.')
  return new FingerBoard(editor, canvas).listen()
}

class FingerBoard {
  private owner: Gesture<Press> = { phase: 'free' }
  private pen_at_ms = Number.NEGATIVE_INFINITY

  constructor(
    private readonly editor: Editor,
    private readonly canvas: HTMLElement,
  ) {}

  listen(): () => void {
    const events = new AbortController()
    const options = { capture: true, signal: events.signal }
    const on = (name: string, handle: (event: PointerEvent) => void) =>
      this.canvas.addEventListener(name, handle as EventListener, options)
    this.canvas.addEventListener('touchstart', (event) => {
      const owner = this.owner
      if (event.touches.length < 2) return
      if ('press' in owner && owner.press.down.pointerType === 'touch') {
        this.change(join(owner))
      }
    }, { ...options, passive: true })
    on('pointerdown', this.down)
    on('pointermove', this.move)
    on('pointerup', (event) => this.lift(event, true))
    on('pointercancel', (event) => this.lift(event, false))
    on('lostpointercapture', (event) => {
      if (event.buttons === 0) this.lift(event, false)
    })
    const uncontact = contacts_listen({
      ended: ({ contact, reason }) => {
        if (contact.primary && contact.type === 'touch' && reason !== 'up') {
          this.end_finger_stroke()
        }
      },
    })
    const reset = () => this.reset()
    if (window.parent === window) window.addEventListener('blur', reset, { signal: events.signal })
    window.addEventListener('pagehide', reset, options)
    document.addEventListener('visibilitychange', reset, options)
    return () => {
      events.abort()
      uncontact()
      this.reset()
    }
  }

  private pinch_end() {
    const { editor } = this
    if (!editor.inputs.getIsPinching()) return

    editor.dispatch({
      type: 'pinch', name: 'pinch_end',
      point: editor.inputs.getCurrentScreenPoint(), delta: { x: 0, y: 0 },
      shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, accelKey: false,
    })
  }

  private end_finger_stroke() {
    if (finger_holds_tool(this.editor) && this.editor.isIn('draw.drawing')) {
      this.editor.complete()
    }
  }

  private reset() {
    this.pinch_end()
    if (this.editor.isIn('draw.drawing')) this.editor.complete()
    if (this.editor.getCurrentToolId() === 'select' && !this.editor.isIn('select.idle')) {
      this.editor.cancel()
    }
    this.change({ phase: 'free' })
  }

  private can_select(pointer_type: string): boolean {
    return pointer_type !== 'touch' || !this.editor.getInstanceState().isPenMode
  }

  private down = (event: PointerEvent) => {
    if (event.pointerType === 'touch' && event.isPrimary) this.end_finger_stroke()
    if (event.target instanceof HTMLVideoElement) return
    if (event.target instanceof Element && event.target.closest('[data-live-control]')) return

    if (event.pointerType === 'pen') this.pen_at_ms = event.timeStamp
    if (event.pointerType === 'touch' && event.isPrimary) this.pinch_end()

    if (this.owner.phase !== 'free') {
      if (event.pointerType === 'touch' && !event.isPrimary) {
        this.change(join(this.owner, event.pointerId))
        event.stopPropagation()
        return
      }

      this.change({ phase: 'free' })
    }

    if (!this.mine(event)) return

    event.stopPropagation()
    this.editor.stopCameraAnimation()
    const { pointerId: pointer, clientX: x, clientY: y, timeStamp: at_ms } = event
    const camera = { ...this.editor.getCamera() }
    const at = { x, y }
    const speed = { x: 0, y: 0 }
    const press: Press = { pointer, down: event, from: at, camera, at, at_ms, speed, timer: 0 }
    this.owner = { phase: 'press', press }

    if (this.can_select(event.pointerType)) {
      press.timer = window.setTimeout(() => this.hand(press), finger_hold_ms)
    }

    setPointerCapture(this.canvas, event)
  }

  private mine(event: PointerEvent): boolean {
    const editor = this.editor

    if (!event.isPrimary || event.button !== 0) return false

    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false

    if (editor.getCurrentToolId() !== 'select' || editor.getEditingShapeId() !== null) return false

    if (editor.inputs.getIsPinching()) return false

    if (event.pointerType === 'touch' && event.timeStamp - this.pen_at_ms < pencil_quiet_ms) {
      return false
    }

    const chosen = editor.getSelectionPageBounds()

    if (chosen === null || chosen === undefined) return true

    const room = handle_room_px / editor.getZoomLevel()
    const point = editor.screenToPage({ x: event.clientX, y: event.clientY })
    return !chosen.clone().expandBy(room).containsPoint(point)
  }

  private move = (event: PointerEvent) => {
    if (event.pointerType === 'pen' && event.buttons !== 0) this.pen_at_ms = event.timeStamp

    const owner = this.owner
    if (owner.phase === 'free' || owner.phase === 'select') return
    if ('pointers' in owner) {
      if (owner.pointers.has(event.pointerId)) event.stopPropagation()
      return
    }
    const { press } = owner
    if (event.pointerId !== press.pointer) return

    event.stopPropagation()
    if (this.editor.getCurrentToolId() !== 'select') {
      return this.change({ phase: 'draining', pointers: new Set([press.pointer]) })
    }

    const at = { x: event.clientX, y: event.clientY }
    const elapsed_ms = Math.max(1, event.timeStamp - press.at_ms)
    press.speed = {
      x: press.speed.x * 0.4 + ((at.x - press.at.x) / elapsed_ms) * 0.6,
      y: press.speed.y * 0.4 + ((at.y - press.at.y) / elapsed_ms) * 0.6,
    }
    press.at = at
    press.at_ms = event.timeStamp

    if (owner.phase === 'press') {
      if (Math.hypot(at.x - press.from.x, at.y - press.from.y) <= tap_slop_px) return
      this.change({ phase: 'pan', press })
      this.editor.setCursor({ type: 'grabbing', rotation: 0 })
    }

    const { camera, from } = press
    const x = camera.x + (at.x - from.x) / camera.z
    const y = camera.y + (at.y - from.y) / camera.z
    this.editor.setCamera({ x, y, z: camera.z })
  }

  private lift = (event: PointerEvent, up: boolean) => {
    if (event.pointerType === 'pen') this.pen_at_ms = event.timeStamp

    const owner = this.owner
    const next = lift(owner, event.pointerId)
    if (owner === next) return

    if (owner.phase === 'select' && up) {
      this.owner = next
      return
    }
    event.stopPropagation()
    this.change(next)
    if (!up || !('press' in owner)) return
    const { press } = owner
    if (owner.phase === 'press') return this.tapped(press)
    if (owner.phase !== 'pan') return

    if (press.down.pointerType === 'touch') {
      const speed = Math.min(Math.hypot(press.speed.x, press.speed.y), 2)
      const thrown = event.timeStamp - press.at_ms < slide_rest_ms && speed > 0.1

      if (thrown) this.editor.slideCamera({ speed, direction: { ...press.speed, z: 0 } })
    }
  }

  private hand(press: Press) {
    if (!holding(this.owner, press)) return
    const hit = shape_at_tap(this.editor, this.editor.screenToPage(press.at))
    if (press.down.pointerType !== 'pen' && downloadable(hit)) return
    const sketch_running =
      this.canvas.closest('.tl-container')?.querySelector('.sketch[data-running="true"]') !== null
    const in_running =
      press.down.pointerType === 'touch' &&
      sketch_running &&
      hit !== undefined &&
      shape_in_sketch(this.editor, hit)
    if (in_running) return
    if (
      this.editor.getCurrentToolId() !== 'select' ||
      !this.can_select(press.down.pointerType)
    ) {
      return
    }

    this.change({ phase: 'select', press })
    const info = getPointerInfo(this.editor, press.down)
    const point = { x: press.at.x, y: press.at.y, z: press.down.pressure }
    const down = { type: 'pointer', target: 'canvas', name: 'pointer_down' } as const
    this.editor.dispatch({ ...down, ...info, point })
  }

  private change(next: Gesture<Press>) {
    const owner = this.owner
    this.owner = next
    if (owner.phase === 'press') window.clearTimeout(owner.press.timer)
    if (owner.phase === 'pan') this.editor.setCursor({ type: 'default', rotation: 0 })
    if (owner.phase !== 'select') return
    this.editor.interrupt()
    const info = { ...getPointerInfo(this.editor, owner.press.down), button: 0 }
    this.editor.dispatch({ type: 'pointer', target: 'canvas', name: 'pointer_up', ...info })
  }

  private tapped(press: Press) {
    const editor = this.editor
    const under = press.down.target
    const live = under instanceof Element ? under.closest('[data-board-tap]') : null
    if (live !== null) {
      live.dispatchEvent(new CustomEvent<BoardTap>(board_tap, { detail: press.at }))
      return
    }

    const point = editor.screenToPage(press.at)
    const hit = shape_at_tap(editor, point)

    if (hit === undefined) {
      if (editor.getSelectedShapeIds().length > 0) {
        editor.run(
          () => {
            editor.selectNone()
            editor.setHoveredShape(null)
          },
          { history: 'ignore' },
        )
      }

      return
    }

    if (!this.can_select(press.down.pointerType)) return

    const touch = press.down.pointerType === 'touch'
    if (touch && hit.type === 'video') return
    if ((touch || press.down.pointerType === 'mouse') && shape_scripted(editor, hit)) return

    const target = editor.getOutermostSelectableShape(hit)
    editor.run(() => editor.select(target.id), { history: 'ignore' })
  }
}
