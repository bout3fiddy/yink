// With nothing held (`select`), one finger, an Apple Pencil, or a mouse/trackpad drags to move
// the board with momentum glide — even starting over an unselected shape, so nothing is nudged
// by accident. A tap on an unselected shape chooses it (with Pencil or mouse, or a finger on a
// phone for non-scripted shapes), and a tap on empty paper lets go. A drag on what is already
// chosen (or its handles) moves or resizes it natively, and holding still a moment hands off to
// tldraw's select tool (marquee box or direct grab). Interactive drawings (`script_drags.ts`)
// and scrolling blocks (`block_scroll.ts`) listen above the canvas and keep their own contacts.
// Two fingers always pinch-zoom natively.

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
import { tap_slop_px } from './contacts'

// Long enough to tell a hold from the start of a drag, short of the iPad's own long press.
export const finger_hold_ms = 300

// Room round what is chosen for its handles, which a finger meets from outside it.
const handle_room_px = 24

// A pointer still this long before it lifts lets the board stop where it is.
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
  panning: boolean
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
  private press: Press | null = null
  private pen_at_ms = Number.NEGATIVE_INFINITY

  // Pointers kept from the canvas until each lifts: the one moving the board, and a second touch.
  private readonly kept = new Set<number>()

  // A held pointer handed to the select tool, whose cancel the canvas would not pass on.
  private handed: number | null = null

  constructor(
    private readonly editor: Editor,
    private readonly canvas: HTMLElement,
  ) {}

  listen(): () => void {
    const events = new AbortController()
    const options = { capture: true, signal: events.signal }
    const on = (name: string, handle: (event: PointerEvent) => void) =>
      this.canvas.addEventListener(name, handle as EventListener, options)
    // The second finger can land on a game control beside the canvas. Its pointer stays
    // there, but the touch reaches the canvas to pinch. Stop panning with the first finger.
    this.canvas.addEventListener('touchstart', (event) => {
      if (event.touches.length > 1 && this.press?.down.pointerType === 'touch') this.press_drop()
    }, { ...options, passive: true })
    on('pointerdown', this.down)
    on('pointermove', this.move)
    on('pointerup', (event) => this.lift(event, true))
    on('pointercancel', (event) => this.lift(event, false))
    on('lostpointercapture', (event) => {
      if (event.buttons === 0) this.lift(event, false)
    })
    const reset = () => this.reset()
    if (window.parent === window) window.addEventListener('blur', reset, { signal: events.signal })
    window.addEventListener('pagehide', reset, options)
    document.addEventListener('visibilitychange', reset, options)
    return () => {
      events.abort()
      this.reset()
    }
  }

  // The canvas waits for touchend before taking a new stroke. Leaving the app can remove
  // the touched game control, or lose the lift altogether. Finish the gesture as the SDK
  // would, so that it releases its saved selection as well as the two fingers.
  private pinch_end() {
    const { editor } = this
    if (!editor.inputs.getIsPinching()) return

    editor.dispatch({
      type: 'pinch', name: 'pinch_end',
      point: editor.inputs.getCurrentScreenPoint(), delta: { x: 0, y: 0 },
      shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, accelKey: false,
    })
  }

  private reset() {
    this.pinch_end()
    this.press_drop()
    this.kept.clear()
    this.handed = null
  }

  // On iPad (once a Pencil has been seen), only the Pencil selects; fingers only pan and run
  // scripts. Elsewhere (phone touch or desktop mouse), every primary pointer can select too.
  private can_select(pointer_type: string): boolean {
    return pointer_type !== 'touch' || !this.editor.getInstanceState().isPenMode
  }

  private down = (event: PointerEvent) => {
    if (event.target instanceof HTMLVideoElement) return

    if (event.pointerType === 'pen') this.pen_at_ms = event.timeStamp
    if (event.pointerType === 'touch' && event.isPrimary) this.pinch_end()

    // A second finger beside a kept one: the two are the pinch's, and the board stops following.
    // A new primary touch proves an earlier lift was lost, so start fresh instead of swallowing it.
    if (this.kept.size > 0) {
      if (event.pointerType === 'touch' && !event.isPrimary) {
        this.kept.add(event.pointerId)
        this.press_drop()
        event.stopPropagation()
        return
      }

      this.press_drop()
      this.kept.clear()
    }

    if (!this.mine(event)) return

    event.stopPropagation()
    this.editor.stopCameraAnimation()
    const { pointerId: pointer, clientX: x, clientY: y, timeStamp: at_ms } = event
    const camera = { ...this.editor.getCamera() }
    const at = { x, y }
    const speed = { x: 0, y: 0 }
    const still = { timer: 0, panning: false }
    const press: Press = { pointer, down: event, from: at, camera, at, at_ms, speed, ...still }

    if (this.can_select(event.pointerType)) {
      press.timer = window.setTimeout(() => this.hand(press), finger_hold_ms)
    }

    this.press = press
    this.kept.add(pointer)

    // The pointer's moves come to the canvas even once what it began on is gone from under it.
    setPointerCapture(this.canvas, event)
  }

  // Primary pointer when all tools are off, clear of already-chosen shapes and their handles.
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

    if (!this.kept.has(event.pointerId)) return

    event.stopPropagation()
    const press = this.press

    if (press === null || event.pointerId !== press.pointer) return

    if (this.editor.getCurrentToolId() !== 'select') return this.press_drop()

    const at = { x: event.clientX, y: event.clientY }
    const elapsed_ms = Math.max(1, event.timeStamp - press.at_ms)
    press.speed = {
      x: press.speed.x * 0.4 + ((at.x - press.at.x) / elapsed_ms) * 0.6,
      y: press.speed.y * 0.4 + ((at.y - press.at.y) / elapsed_ms) * 0.6,
    }
    press.at = at
    press.at_ms = event.timeStamp

    if (!press.panning && Math.hypot(at.x - press.from.x, at.y - press.from.y) <= tap_slop_px) {
      return
    }

    window.clearTimeout(press.timer)

    if (!press.panning) {
      press.panning = true
      this.editor.setCursor({ type: 'grabbing', rotation: 0 })
    }

    const { camera, from } = press
    const x = camera.x + (at.x - from.x) / camera.z
    const y = camera.y + (at.y - from.y) / camera.z
    this.editor.setCamera({ x, y, z: camera.z })
  }

  private lift = (event: PointerEvent, up: boolean) => {
    if (event.pointerType === 'pen') this.pen_at_ms = event.timeStamp

    if (event.pointerId === this.handed) return this.handed_lift(event, up)

    if (!this.kept.delete(event.pointerId)) return

    event.stopPropagation()
    const press = this.press

    if (press === null || press.pointer !== event.pointerId) return

    this.press_drop()

    if (!up) return

    if (!press.panning) return this.tapped(press)

    // Touch flicks glide on as a thrown board does; Pencil and mouse stop cleanly where lifted.
    if (press.down.pointerType === 'touch') {
      const speed = Math.min(Math.hypot(press.speed.x, press.speed.y), 2)
      const thrown = event.timeStamp - press.at_ms < slide_rest_ms && speed > 0.1

      if (thrown) this.editor.slideCamera({ speed, direction: { ...press.speed, z: 0 } })
    }
  }

  // Held still: from here the press is the select tool's, from where it rests.
  private hand(press: Press) {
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
      this.press !== press ||
      press.panning ||
      this.editor.getCurrentToolId() !== 'select' ||
      !this.can_select(press.down.pointerType)
    ) {
      return
    }

    this.press = null
    this.kept.delete(press.pointer)
    this.handed = press.pointer
    const info = getPointerInfo(this.editor, press.down)
    const point = { x: press.at.x, y: press.at.y, z: press.down.pressure }
    const down = { type: 'pointer', target: 'canvas', name: 'pointer_down' } as const
    this.editor.dispatch({ ...down, ...info, point })
  }

  // The canvas tells the select tool of the lift, but not of a cancel of a press it never saw.
  private handed_lift(event: PointerEvent, up: boolean) {
    this.handed = null

    if (up) return

    event.stopPropagation()
    this.editor.interrupt()
    const info = { ...getPointerInfo(this.editor, event), button: 0 }
    this.editor.dispatch({ type: 'pointer', target: 'canvas', name: 'pointer_up', ...info })
  }

  // A tap on empty paper lets go of what was chosen; a tap on a shape chooses it (except a
  // finger tap on iPad with Pencil, or a finger tap on a scripted drawing on a phone).
  private tapped(press: Press) {
    const editor = this.editor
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
    if (touch && (hit.type === 'video' || shape_scripted(editor, hit))) return

    const target = editor.getOutermostSelectableShape(hit)
    editor.run(() => editor.select(target.id), { history: 'ignore' })
  }

  private press_drop() {
    if (this.press !== null) {
      window.clearTimeout(this.press.timer)

      if (this.press.panning) this.editor.setCursor({ type: 'default', rotation: 0 })
    }

    this.press = null
  }
}
