// The page, never the worker, owns these buttons. Pointer capture belongs to the active
// control alone. Everywhere else the canvas keeps its pen, eraser and navigation.
import './sketch_layer.css'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { useEditor, useValue, type Editor, type TLShapeId } from 'tldraw'
import { sketch_read, type Sketch } from '../shared/living_sketch'
import type { BoardScripts } from './board_scripts'
import { Button } from './button'
import { contacts_listen, tap_slop_px } from './contacts'
import { Tones } from './script_tones'
import { polyline_path } from './talk_shapes'
import { SketchRun } from './sketch_run'

type Owner = { id: string; sketch: Sketch }
type Props = { session: string; store: BoardScripts }
type Press = { pointer: number; x: number; y: number; moving: boolean }

function Handle({ run, id, name }: { run: SketchRun; id: string; name: string }) {
  const held = useRef<Press | null>(null)
  const { editor, store } = run
  const at = useValue('sketch handle', () => {
    const box = store.poses.box(editor, id)
    return box && editor.pageToViewport(box.center)
  }, [run, id])

  function drag(phase: 'start' | 'move' | 'end' | 'cancel', x: number, y: number) {
    const point = editor.screenToPage({ x, y })
    run.input('drag', { id, phase, ...store.poses.within(editor, id, point) })
  }

  useEffect(() => contacts_listen({
    began(contact) {
      if (held.current && contact.id !== held.current.pointer) cancel()
    },
    ended({ contact, reason }) {
      if (held.current?.pointer === contact.id && reason !== 'up') cancel()
    },
  }), [run, id])

  function cancel() {
    const press = held.current
    held.current = null
    if (press?.moving) drag('cancel', press.x, press.y)
  }

  function pointer(event: PointerEvent<HTMLButtonElement>) {
    event.stopPropagation()
    const { clientX: x, clientY: y, pointerId: pointer } = event
    if (event.type === 'pointerdown') {
      if (!event.isPrimary || event.button !== 0 || held.current) return
      event.currentTarget.setPointerCapture(pointer)
      held.current = { pointer, x, y, moving: false }
      return
    }
    const press = held.current
    if (!press || press.pointer !== pointer) return
    if (!press.moving && Math.hypot(x - press.x, y - press.y) > tap_slop_px) {
      press.moving = true
      drag('start', press.x, press.y)
    }
    if (event.type === 'pointermove') {
      if (press.moving) drag('move', x, y)
      return
    }
    held.current = null
    if (press.moving) drag('end', x, y)
    else run.input('tap', { id })
  }

  if (!at) return null
  return (
    <Button kind="icon" className="sketch__handle" aria-label={name}
      style={{ left: at.x, top: at.y }}
      onPointerDown={pointer} onPointerMove={pointer} onPointerUp={pointer}
      onLostPointerCapture={cancel} onPointerCancel={cancel}
      onClick={(event) => { if (!event.detail) run.input('tap', { id }) }}
    />
  )
}

function actions(run: SketchRun) {
  const entries = [...run.sketch.roles].filter(([, role]) => run.sketch.controls.has(role))
  const names = new Map<string, number>()
  return entries.map(([id, role]) => {
    const n = (names.get(role) ?? 0) + 1
    names.set(role, n)
    return <Handle key={id} id={id} run={run} name={n === 1 ? role : role + ' ' + n} />
  })
}

function Feedback({ run }: { run: SketchRun }) {
  const labels = useValue('sketch labels', () => [...run.labels.get()].map(([id, text]) => {
    const box = run.store.poses.box(run.editor, id)
    const at = box && run.editor.pageToViewport({ x: box.midX, y: box.maxY })
    return at && <span key={id} className="sketch__label"
      style={{ left: at.x, top: at.y }}>{text}</span>
  }), [run])
  const paths = useValue('sketch paths', () => run.paths.get().map((points) =>
    polyline_path(points, (p) => run.editor.pageToViewport(p))), [run])
  return (
    <>
      {paths.length > 0 && <svg className="sketch__paths" aria-hidden="true">
        {paths.map((d, index) => <path key={index} d={d} />)}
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

function position(editor: Editor, id: string, active: boolean) {
  const box = editor.getShapePageBounds(id as TLShapeId)
  if (!box) return null
  const at = editor.pageToViewport({ x: box.minX, y: box.maxY })
  const { w, h } = editor.getViewportScreenBounds()
  if (!active && (at.x < 0 || at.x >= w || at.y < 0 || at.y >= h)) return null
  const left = Math.max(0, Math.min(at.x, w - Math.min(w, active ? 320 : 144)))
  const maxWidth = Math.min(w - left, active ? 360 : 180)
  // At fit-to-page scale a full-size action can cover the first row of marks.
  // Float above the heading when zoomed out. Allow the confirmation to grow upward.
  if (editor.getZoomLevel() < 0.55 && at.y > 200 && at.y <= h) {
    return { left, bottom: h - at.y + 68, maxWidth }
  }
  const top = Math.max(0, Math.min(at.y, h - 144))
  return { left, top, maxWidth }
}

// One focused instrument. Turning the page, disabling the flag or losing its caption
// releases both worker and local preview, even while the worker is awaiting a reply.
export function SketchLayer({ store, session }: Props) {
  const editor = useEditor()
  const [tones] = useState(() => new Tones())
  const [run, set] = useState<SketchRun | null>(null)
  const drawings = useValue('sketches', () => owners(editor), [editor])
  const visible = useValue('sketch controls', () => drawings.flatMap(({ id, sketch }) => {
    if (run && id !== run.owner) return []
    const style = position(editor, id, id === run?.owner)
    return style ? [{ id, sketch, style }] : []
  }), [editor, drawings, run])
  const live = useValue('sketch active', () =>
    run && !run.notice.get() && !run.pending.get(), [run])
  useEffect(() => {
    if (run && !drawings.some((d) => d.id === run.owner)) set(null)
  }, [drawings, run])
  useEffect(() => () => run?.stop(), [run])

  function start(id: string, sketch: Sketch) {
    const next = new SketchRun(editor, store, id, sketch, tones)
    next.start()
    set(next)
  }

  if (!visible.length) return null
  return (
    <div className="sketch">
      {visible.map(({ id, sketch, style }) => (
        <div key={id} className="sketch__actions" style={style}
          onPointerDown={(event) => event.stopPropagation()}>
          {run?.owner === id
            ? <Active run={run} session={session} done={() => set(null)} />
            : <Button kind="action" onClick={() => start(id, sketch)}>{sketch.action}</Button>}
        </div>
      ))}
      {run && <Feedback run={run} />}
      {run && live && actions(run)}
    </div>
  )
}
