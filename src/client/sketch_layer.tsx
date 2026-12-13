// The page, never the worker, owns these buttons. Pointer capture belongs to the active
// control alone. Everywhere else the canvas keeps its pen, eraser and navigation.
import './sketch_layer.css'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Box, useEditor, useValue, type Editor, type TLShapeId } from 'tldraw'
import { sketch_read, type Sketch } from '../shared/living_sketch'
import type { BoardScripts } from './board_scripts'
import { Button } from './button'
import { contacts_listen, tap_slop_px } from './contacts'
import { finger_holds_tool } from './finger'
import { Tones } from './script_tones'
import { polyline_path } from './talk_shapes'
import { SketchRun } from './sketch_run'
import { pen_through } from './view_switch'

// Large hit surfaces belong only to the active sketch so inactive ones never capture panning.
const inactive_handle_px_max = 220

type Owner = { id: string; sketch: Sketch }
type Props = { session: string; store: BoardScripts }
type Press = { pointer: number; x: number; y: number; el: HTMLButtonElement; target?: SketchRun }
type Begin = (owner: Owner) => SketchRun | null
type Control = {
  owner: Owner
  store: BoardScripts
  begin: Begin
  id: string
  name: string
  active: boolean
}

function handle_at(
  editor: Editor,
  store: BoardScripts,
  id: string,
  active: boolean,
  held: boolean,
) {
  if (store.poses.opacity(editor, id) <= 0) return null
  const box = store.poses.box(editor, id)
  if (!box) return null
  const z = editor.getZoomLevel()
  const width = box.w * z
  const height = box.h * z
  if (!active && Math.max(width, height) > inactive_handle_px_max) return null
  if (!held && !editor.getViewportPageBounds().collides(box)) return null
  const { x, y } = editor.pageToViewport(box.center)
  return { left: x, top: y, width, height }
}

function key_tap(editor: Editor, store: BoardScripts, owner: Owner, begin: Begin, id: string) {
  const box = store.poses.box(editor, id)
  const point = box ? store.poses.within(editor, id, box.center) : { x: 0, y: 0 }
  begin(owner)?.input('tap', { id, ...point })
}

function Handle({ owner, store, begin, id, name, active }: Control) {
  const held = useRef<Press | null>(null)
  const editor = useEditor()
  const at = useValue(
    'sketch handle',
    () => handle_at(editor, store, id, active, held.current !== null),
    [editor, store, id, active],
  )
  const within = (x: number, y: number) =>
    store.poses.within(editor, id, editor.screenToPage({ x, y }))
  const drag = (run: SketchRun, phase: 'start' | 'move' | 'end' | 'cancel', x: number, y: number) =>
    run.input('drag', { id, phase, ...within(x, y) })

  function cancel() {
    const press = held.current
    held.current = null
    if (press?.el.hasPointerCapture(press.pointer)) press.el.releasePointerCapture(press.pointer)
    if (press?.target) drag(press.target, 'cancel', press.x, press.y)
  }

  useEffect(() => contacts_listen({
    began(c) { if (held.current && c.id !== held.current.pointer) cancel() },
    ended({ contact: c, reason }) {
      if (held.current?.pointer === c.id && reason !== 'up') cancel()
    },
  }), [editor, store, id])
  useEffect(() => { if (!at && held.current) cancel() }, [at])

  function pointer(event: PointerEvent<HTMLButtonElement>) {
    if (event.pointerType === 'pen') {
      if (event.type === 'pointerdown') pen_through(event, event.currentTarget)
      return
    }
    const { clientX: x, clientY: y, pointerId: pointer } = event
    if (event.type === 'pointerdown') {
      if (!event.isPrimary) return void (held.current && cancel())
      if (event.button !== 0 || held.current) return
      event.stopPropagation()
      event.currentTarget.setPointerCapture(pointer)
      held.current = { pointer, x, y, el: event.currentTarget }
      return
    }
    const press = held.current
    if (!press || press.pointer !== pointer) return
    event.stopPropagation()
    if (!press.target && Math.hypot(x - press.x, y - press.y) > tap_slop_px) {
      const target = begin(owner)
      if (!target) return cancel()
      press.target = target
      drag(target, 'start', press.x, press.y)
    }
    if (event.type === 'pointermove') return void (press.target && drag(press.target, 'move', x, y))
    held.current = null
    if (press.target) drag(press.target, 'end', x, y)
    else begin(owner)?.input('tap', { id, ...within(x, y) })
  }

  if (!at) return null
  return (
    <Button kind="icon" className="sketch__handle" aria-label={name} style={at}
      onPointerDown={pointer} onPointerMove={pointer} onPointerUp={pointer}
      onLostPointerCapture={cancel} onPointerCancel={cancel}
      onClick={(e) => { if (!e.detail) key_tap(editor, store, owner, begin, id) }}
    />
  )
}

function actions(owner: Owner, store: BoardScripts, begin: Begin, active: boolean) {
  const { sketch } = owner
  const entries = [...sketch.roles].filter(([, role]) => sketch.controls.has(role))
  const names = new Map<string, number>()
  return entries.map(([id, role]) => {
    const n = (names.get(role) ?? 0) + 1
    names.set(role, n)
    const name = n === 1 ? role : role + ' ' + n
    return <Handle key={owner.id + ':' + id} {...{ owner, store, begin, id, name, active }} />
  })
}

function Feedback({ run }: { run: SketchRun }) {
  const labels = useValue('sketch labels', () => [...run.labels.get()].map(([id, text]) => {
    const box = run.store.poses.box(run.editor, id)
    const at = box && run.editor.pageToViewport({ x: box.midX, y: box.maxY })
    if (!at) return null
    const { w } = run.editor.getViewportScreenBounds()
    const maxInlineSize = 2 * Math.min(at.x, w - at.x)
    if (maxInlineSize <= 0) return null
    return <span key={id} className="sketch__label"
      style={{ left: at.x, top: at.y, maxInlineSize }}>{text}</span>
  }), [run])
  const paths = useValue('sketch paths', () => run.paths.get().map((path) => ({
    d: polyline_path(path.points, (p) => run.editor.pageToViewport(p)),
    color: path.color,
    width: path.width,
  })), [run])
  return (
    <>
      {paths.length > 0 && <svg className="sketch__paths" aria-hidden="true">
        {paths.map(({ d, color, width }, index) => (
          <path key={index} d={d} data-color={color} data-width={width} />
        ))}
      </svg>}
      <div role="status">{labels}</div>
    </>
  )
}

function Active({ run, session, done }: {
  run: SketchRun
  session: string
  done: () => void
}) {
  const notice = useValue('sketch outcome', () => run.notice.get(), [run])
  const pending = useValue('preview', () => run.pending.get(), [run])
  const sending = useValue('applying', () => run.sending.get(), [run])
  if (pending) {
    const names = pending.moves.map(({ id }) => run.sketch.roles.get(id))
    const what = names.join(', ').length <= 36 ? names.join(', ') : names.length + ' marks'
    return (
      <>
        <span role="status">Move {what} for everyone?</span>
        <Button kind="quiet" disabled={sending} onClick={() => run.discard()}>Discard</Button>
        <Button kind="action" disabled={sending} onClick={() => void run.apply(session)}>
          {sending ? 'Applying' : 'Apply move'}
        </Button>
      </>
    )
  }
  return (
    <>
      {notice && <span role="status">{notice}</span>}
      <Button kind="quiet" onClick={done}>Done</Button>
    </>
  )
}

function owners(editor: Editor): Owner[] {
  const found: Owner[] = []
  for (const shape of editor.getCurrentPageShapes()) {
    if (!shape.meta.sketch || editor.isShapeHidden(shape)) continue
    const sketch = sketch_read(shape.meta)
    if (sketch && !sketch.roles.has(shape.id)) found.push({ id: shape.id, sketch })
  }
  return found
}

// A named start at overview scale brings just that drawing within reach.
// Never change the camera under a finger that's already working a mark.
function bring_close(editor: Editor, { id, sketch }: Owner) {
  const boxes = [id, ...sketch.roles.keys()].flatMap((key) => {
    const box = editor.getShapePageBounds(key as TLShapeId)
    return box ? [box] : []
  })
  if (!boxes.length) return
  const bounds = Box.Common(boxes)
  const { w, h } = editor.getViewportScreenBounds()
  // Match the side strip in styles.css. On phones the tools sit below the drawing.
  const inset = w > 720 && h > 480 ? 160 : 48
  const fit = Math.min(1, (w - inset) / bounds.w, (h - inset) / bounds.h)
  if (editor.getZoomLevel() < fit * 0.8) {
    editor.zoomToBounds(bounds, { inset, targetZoom: fit })
  }
}

function position(editor: Editor, id: string, active: boolean, expanded: boolean) {
  const box = editor.getShapePageBounds(id as TLShapeId)
  if (!box) return null
  const at = editor.pageToViewport({ x: box.minX, y: box.maxY })
  const { w, h } = editor.getViewportScreenBounds()
  const right = editor.pageToViewport({ x: box.maxX, y: box.maxY }).x
  const outside = right < 0 || at.x >= w || at.y < 0 || at.y >= h
  // Project one page point through every camera change. The hit area stays finger-sized.
  // Keep the active layer mounted for gestures even when its caption leaves the viewport.
  if (!expanded) {
    if (outside && !active) return null
    return { left: at.x, top: at.y, maxWidth: 180 }
  }

  // A decision or error must remain reachable even after panning away.
  if (outside) return { left: 0, top: 64, maxWidth: w }
  const left = Math.max(0, Math.min(at.x, w - 320))
  const maxWidth = Math.min(w - left, 360)
  if (editor.getZoomLevel() < 0.55 && at.y > 200) {
    return { left, bottom: h - at.y + 68, maxWidth }
  }
  return { left, top: Math.max(0, Math.min(at.y, h - 144)), maxWidth }
}

// One focused instrument. Turning the page, disabling the flag or losing its caption
// releases both worker and local preview, even while the worker is awaiting a reply.
export function SketchLayer({ store, session }: Props) {
  const editor = useEditor()
  const [tones] = useState(() => new Tones())
  const [run, set] = useState<SketchRun | null>(null)
  const current = useRef<SketchRun | null>(null)
  const drawings = useValue('sketches', () => owners(editor), [editor])
  const drawing = useValue('sketch drawing tool', () => finger_holds_tool(editor), [editor])
  const pending = useValue('reviewing', () => !!run?.pending.get(), [run])
  const notice = useValue('stopped', () => !!run?.notice.get(), [run])
  const visible = useValue('sketch controls', () => drawings.flatMap((owner) => {
    const active = owner.id === run?.owner
    const style = position(editor, owner.id, active, active && (pending || notice))
    return style ? [{ owner, style }] : []
  }), [editor, drawings, run, pending, notice])
  useEffect(() => {
    if (run && !drawings.some((d) => d.id === run.owner)) done()
  }, [drawings, run])
  useEffect(() => () => current.current?.stop(), [])

  function done() {
    current.current?.stop()
    current.current = null
    set(null)
  }

  // Stop before starting so old poses cannot clear the new preview. The first
  // gesture goes straight to the new worker, even before React has rendered it.
  function begin({ id, sketch }: Owner) {
    const previous = current.current
    if (previous?.pending.get() || previous?.sending.get()) return null
    if (previous?.owner === id) return previous
    previous?.stop()
    const next = new SketchRun(editor, store, id, sketch, tones)
    current.current = next
    next.start()
    set(next)
    return next
  }

  function launch(owner: Owner) {
    const started = begin(owner)
    if (started && !started.notice.get()) bring_close(editor, owner)
  }

  if (!visible.length) return null
  return (
    <div className="sketch">
      {visible.map(({ owner, style }) => (
        <div key={owner.id} className="sketch__actions" style={style}
          onPointerDown={(event) => event.stopPropagation()}>
          {run?.owner === owner.id
            ? <Active run={run} session={session} done={done} />
            : <Button kind="action" disabled={pending} onClick={() => launch(owner)}>
                {owner.sketch.action}
              </Button>}
        </div>
      ))}
      {run && <Feedback run={run} />}
      {run && !drawing && drawings.flatMap((owner) =>
        notice && run.owner === owner.id
          ? []
          : actions(owner, store, begin, run.owner === owner.id))}
    </div>
  )
}
