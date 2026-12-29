import { getPointerInfo, setPointerCapture, type Editor, type TLEventInfo } from 'tldraw'
import type { TLShapeId } from 'tldraw'
import { contacts_listen } from './contacts'

// In 4.2.3 the canvas pinch recognizer pairs pointer IDs, including a Pencil and a resting
// hand. While pinching the editor ignores pen-up, so the draw tool can stay in the old stroke.
// Send drawing pen-downs only to the canvas tool. Finger pairs still reach the pinch recognizer;
// movement, capture release, completion and the “draw start” mark stay with tldraw.
function stroke_phase(editor: Editor): 'drawing' | 'pending' | 'idle' {
  if (editor.isIn('draw.drawing')) return 'drawing'
  if (editor.isIn('draw.blank_press')) return 'pending'
  return 'idle'
}

type StrokeState = {
  info?: { pointerId?: number }
  down?: { pointerId?: number }
  initialShape?: { id: TLShapeId }
}

function stroke_pointer(editor: Editor): number | null {
  const phase = stroke_phase(editor)
  if (phase === 'idle') return null
  const path = phase === 'drawing' ? 'draw.drawing' : 'draw.blank_press'
  const state = editor.getStateDescendant(path) as StrokeState | undefined
  return (phase === 'drawing' ? state?.info : state?.down)?.pointerId ?? null
}

function drawing_stroke(editor: Editor): { pointer: number; shape: TLShapeId } | null {
  if (!editor.isIn('draw.drawing')) return null
  const state = editor.getStateDescendant('draw.drawing') as StrokeState | undefined
  const pointer = state?.info?.pointerId
  const shape = state?.initialShape?.id
  if (pointer === undefined || shape === undefined) return null
  return { pointer, shape }
}

function complete_later(editor: Editor, stroke: { pointer: number; shape: TLShapeId }) {
  queueMicrotask(() => {
    const now = drawing_stroke(editor)
    if (now === null || now.pointer !== stroke.pointer || now.shape !== stroke.shape) return
    if (editor.getShape(stroke.shape) === undefined) return
    editor.complete()
  })
}

function stroke_guard(editor: Editor, doc: Document): () => void {
  const move = (event: PointerEvent) => {
    const pointer = stroke_pointer(editor)
    if (pointer === null || editor.inputs.getIsPinching()) return
    if (editor.getInstanceState().isPenMode && event.pointerType !== 'pen') return
    const pressing = event.pointerId === pointer &&
      (event.pointerType === 'touch' || (event.buttons & 1) !== 0)
    if (pressing) return
    editor.markEventAsHandled(event)
  }
  const end = (event: PointerEvent) => {
    const stroke = drawing_stroke(editor)
    if (stroke === null || stroke.pointer !== event.pointerId) return
    complete_later(editor, stroke)
  }
  const down = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return
    if (!event.isPrimary || event.button !== 0) return
    if (drawing_stroke(editor) !== null) editor.complete()
  }
  const before = (info: TLEventInfo) => {
    if (info.type !== 'pointer' || info.name !== 'pointer_move') return
    if (editor.inputs.getIsPinching()) return
    if (editor.getInstanceState().isPenMode && !info.isPen) return
    const stroke = drawing_stroke(editor)
    if (stroke === null || info.pointerId === stroke.pointer) return
    info.name = 'long_press'
  }
  const contacts = contacts_listen({
    ended: ({ contact, reason }) => {
      if (contact.type === 'touch') return
      const stroke = drawing_stroke(editor)
      if (stroke === null || stroke.pointer !== contact.id) return
      if (reason === 'reset') return
      if (reason === 'superseded') {
        editor.complete()
        return
      }
      complete_later(editor, stroke)
    },
  })
  doc.addEventListener('pointermove', move, true)
  doc.addEventListener('pointerdown', down, true)
  doc.addEventListener('pointerup', end, true)
  doc.addEventListener('pointercancel', end, true)
  editor.on('before-event', before)
  return () => {
    contacts()
    editor.off('before-event', before)
    doc.removeEventListener('pointermove', move, true)
    doc.removeEventListener('pointerdown', down, true)
    doc.removeEventListener('pointerup', end, true)
    doc.removeEventListener('pointercancel', end, true)
  }
}

export function pencil_contact_install(editor: Editor): () => void {
  const container = editor.getContainer()
  const down = (event: PointerEvent) => {
    if (event.target instanceof HTMLVideoElement) return

    if (event.pointerType !== 'pen' || !event.isPrimary || event.button !== 0) return

    if (editor.getCurrentToolId() !== 'draw' || editor.wasEventAlreadyHandled(event)) return

    const canvas = event.target instanceof Element && event.target.closest('.tl-canvas')

    if (!canvas || !container.contains(canvas)) return

    // A Pencil stroke beside a draft is not a request to move the caret or hide the keyboard.
    if (document.activeElement?.matches('.chat__field')) event.preventDefault()

    event.stopPropagation()

    // A new primary tip cannot continue a previous contact whose release never arrived.
    if (stroke_phase(editor) === 'drawing') editor.complete()

    setPointerCapture(canvas, event)
    editor.dispatch({
      type: 'pointer',
      target: 'canvas',
      name: 'pointer_down',
      ...getPointerInfo(editor, event),
    })
  }

  const stop_guard = stroke_guard(editor, container.ownerDocument)
  container.addEventListener('pointerdown', down, true)
  return () => {
    stop_guard()
    container.removeEventListener('pointerdown', down, true)
  }
}

// Capture stays on the canvas until lift, even when the tip moves over chat. Finish at the
// last exposed sample. Check SDK samples (including coalesced moves), not event.target.
export function pencil_chat_boundary(editor: Editor, drawer: HTMLElement, board: HTMLElement) {
  let edge_x = 0
  let edge_y = 0
  const measure = () => {
    // Anchor from the board's bottom-right using layout size so opening translate animations
    // do not skew the resting edge for either a right-hand column or a phone bottom sheet.
    const box = board.getBoundingClientRect()
    edge_x = box.right - drawer.offsetWidth
    edge_y = box.bottom - drawer.offsetHeight
  }
  const before = (event: TLEventInfo) => {
    if (event.type !== 'pointer' || !event.isPen) return

    if (event.name !== 'pointer_move' && event.name !== 'pointer_up') return

    if (event.point.x < edge_x || event.point.y < edge_y) return

    if (stroke_phase(editor) !== 'idle') editor.complete()
  }

  // Rotation, the keyboard, docking the rail or dragging the divider changes the footprint.
  // Do not force a layout read for every sample of a moving Pencil.
  measure()
  const observer = new ResizeObserver(measure)
  observer.observe(board)
  observer.observe(drawer)
  editor.on('before-event', before)
  return () => {
    editor.off('before-event', before)
    observer.disconnect()
  }
}
