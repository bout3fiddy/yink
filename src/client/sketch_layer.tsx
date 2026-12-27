// The page, never the worker, owns these buttons. Pointer capture belongs to the active
// control alone. Everywhere else the canvas keeps its pen, eraser and navigation.
import './sketch_layer.css'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { atom, Box, useEditor, useValue, Vec, type Editor, type TLShapeId } from 'tldraw'
import { sketch_read, type Sketch } from '../shared/living_sketch'
import { shape_is_guest } from '../shared/multiplayer'
import type { BoardScripts } from './board_scripts'
import { pencil_quiet_ms } from './block_scroll'
import { Button } from './button'
import { contacts_listen, tap_slop_px } from './contacts'
import { finger_holds_tool } from './finger'
import { contact_free } from './script_drags'
import { Tones } from './script_tones'
import { polyline_path } from './talk_shapes'
import { SketchRun } from './sketch_run'
import { camera_glide } from './view_glide'
import { Presence } from './motion'
import { pen_through } from './view_switch'

// Leave room at the edges of a large idle surface to pan across it.
const inactive_handle_px_max = 220

type Owner = { id: string; sketch: Sketch }
type Props = { session: string; store: BoardScripts; guest?: boolean }
type Pointed = { pointer: number; x: number; y: number; el: HTMLButtonElement }
type Press = Pointed & ({ phase: 'armed' } | { phase: 'drag'; target: SketchRun })
type Begin = (owner: Owner) => SketchRun | null
type Control = {
  owner: Owner
  store: BoardScripts
  begin: Begin
  id: string
  name: string
  active: boolean
  toggle?: () => void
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
  if (!held && !editor.getViewportPageBounds().collides(box)) return null
  const { x, y } = editor.pageToViewport(box.center)
  const reach = (size: number) => active ? size : Math.min(size, inactive_handle_px_max)
  return { left: x, top: y, width: reach(width), height: reach(height) }
}

function key_tap(control: Control, editor: Editor) {
  const { toggle, store, id, owner, begin, active } = control
  if (toggle) return toggle()
  const box = store.poses.box(editor, id)
  const point = box ? store.poses.within(editor, id, box.center) : { x: 0, y: 0 }
  begin(owner)?.input('tap', { id, ...point, initial: !active })
}

function Handle(control: Control) {
  const { owner, store, begin, id, name, active, toggle } = control
  const held = useRef<Press | null>(null)
  const editor = useEditor()
  const position = () => handle_at(editor, store, id, active || !!toggle, held.current !== null)
  const at = useValue('sketch handle', position, [editor, store, id, active, !!toggle])
  const within = (x: number, y: number) =>
    store.poses.within(editor, id, editor.screenToPage({ x, y }))
  const drag = (run: SketchRun, phase: 'start' | 'move' | 'end' | 'cancel', x: number, y: number) =>
    run.input('drag', { id, phase, ...within(x, y) })

  function cancel() {
    const press = held.current
    held.current = null
    if (press?.el.hasPointerCapture(press.pointer)) press.el.releasePointerCapture(press.pointer)
    if (press?.phase === 'drag') drag(press.target, 'cancel', press.x, press.y)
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
      held.current = { phase: 'armed', pointer, x, y, el: event.currentTarget }
      return
    }
    let press = held.current
    if (!press || press.pointer !== pointer) return
    event.stopPropagation()
    if (press.phase === 'armed' && Math.hypot(x - press.x, y - press.y) > tap_slop_px) {
      if (toggle) return cancel()
      const target = begin(owner)
      if (!target) return cancel()
      held.current = press = { ...press, phase: 'drag', target }
      drag(target, 'start', press.x, press.y)
    }
    if (event.type === 'pointermove') {
      if (press.phase === 'drag') drag(press.target, 'move', x, y)
      return
    }
    held.current = null
    if (press.phase === 'drag') drag(press.target, 'end', x, y)
    else if (toggle) toggle()
    else begin(owner)?.input('tap', { id, ...within(x, y), initial: !active })
  }

  if (!at) return null
  return (
    <Button kind="icon" className="sketch__handle" data-touch-wake="off"
      aria-label={name} style={at}
      onPointerDown={pointer} onPointerMove={pointer} onPointerUp={pointer}
      onLostPointerCapture={cancel} onPointerCancel={cancel}
      onClick={(e) => { if (!e.detail) key_tap(control, editor) }}
    />
  )
}

// A guest starts a sketch with its own button only: a part of the drawing is no start for them,
// so a board cannot hide starts under their fingers.
function actions(
  owner: Owner, store: BoardScripts, begin: Begin, live: ReadonlyMap<string, string> | null,
  guest: boolean, claimed: ReadonlySet<string>,
) {
  const { sketch } = owner
  const active = live !== null
  const controls = active ? sketch.controls : guest ? new Set<string>() : sketch.starts
  // An idle start may share a mark with a running control. Its caption can still switch.
  const entries = [...(live ?? sketch.roles)].filter(([id, role]) =>
    controls.has(role) && (active || !claimed.has(id)))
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

// What a sketch's bar says, read where the bar is placed, so that a bar going away keeps the
// words it had.
type Said = {
  pending: ReturnType<SketchRun['pending']['get']>
  notice: string
  sending: boolean
}

function Decision({ run, said, session, done }: {
  run: SketchRun
  said: Said
  session: string
  done: () => void
}) {
  const { notice, pending, sending } = said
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
      <Button kind="quiet" onClick={done}>Dismiss</Button>
    </>
  )
}

// A guest cannot save a move for everyone, so a sketch that edits is not one they play; and a
// sketch is the board's, never a guest's.
function owners(editor: Editor, guest: boolean): Owner[] {
  const found: Owner[] = []
  for (const shape of editor.getCurrentPageShapes()) {
    if (!shape.meta.sketch || editor.isShapeHidden(shape) || shape_is_guest(shape)) continue
    const sketch = sketch_read(shape.meta)
    if (!sketch || sketch.roles.has(shape.id) || (guest && sketch.writable.size)) continue
    found.push({ id: shape.id, sketch })
  }
  return found
}

// A named start at overview scale brings just that drawing within reach, gliding there as every
// move of the view does. Never change the camera under a finger that's already working a mark.
function bring_close(editor: Editor, { id, sketch }: Owner) {
  const boxes = [id, ...sketch.roles.keys()].flatMap((key) => {
    const box = editor.getShapePageBounds(key as TLShapeId)
    return box ? [box] : []
  })
  if (!boxes.length) return
  const bounds = Box.Common(boxes)
  if (![bounds.x, bounds.y, bounds.w, bounds.h].every(Number.isFinite)) return
  const { w, h } = editor.getViewportScreenBounds()
  // Match the side strip in styles.css. On phones the tools sit below the drawing.
  const inset = w > 720 && h > 480 ? 160 : 48
  const fit = Math.min(1, (w - inset) / bounds.w, (h - inset) / bounds.h)

  if (editor.getZoomLevel() >= fit * 0.8) return

  const x = -bounds.x + (w - bounds.w * fit) / 2 / fit
  const y = -bounds.y + (h - bounds.h * fit) / 2 / fit
  if (![x, y, fit].every(Number.isFinite) || !(fit > 0)) return
  camera_glide(editor, new Vec(x, y, fit))
}

function position(editor: Editor, id: string) {
  const box = editor.getShapePageBounds(id as TLShapeId)
  if (!box) return null
  const at = editor.pageToViewport({ x: box.minX, y: box.maxY })
  const { w, h } = editor.getViewportScreenBounds()
  const right = editor.pageToViewport({ x: box.maxX, y: box.maxY }).x
  const outside = right < 0 || at.x >= w || at.y < 0 || at.y >= h
  // A decision or error must remain reachable even after panning away.
  if (outside) return { left: 0, top: 64, maxWidth: w }
  const left = Math.max(0, Math.min(at.x, w - 320))
  const maxWidth = Math.min(w - left, 360)
  if (editor.getZoomLevel() < 0.55 && at.y > 200) {
    return { left, bottom: h - at.y + 68, maxWidth }
  }
  return { left, top: Math.max(0, Math.min(at.y, h - 144)), maxWidth }
}

// Empty paper stops every sketch except those waiting for a move decision or reply.
function use_empty_tap(editor: Editor, current: { get(): Runs }, done: () => void) {
  useEffect(() => {
    let pen_at = Number.NEGATIVE_INFINITY
    return contacts_listen({
      began(contact) {
        if (contact.type === 'pen') pen_at = contact.at_ms
      },
      ended({ contact, tap, x, y }) {
        if (contact.type === 'pen') pen_at = performance.now()
        if (!tap || !contact.primary || contact.button !== 0 || !current.get().size) return
        if (contact.type === 'touch' && contact.at_ms - pen_at < pencil_quiet_ms) return
        const mouse = contact.type === 'mouse' && editor.getCurrentToolId() === 'select'
          && contact.target instanceof Element && contact.target.closest('.tl-canvas')
        if (!mouse && !contact_free(editor, contact)) return
        const point = editor.screenToPage({ x, y })
        if (!editor.getShapeAtPoint(point, { hitInside: true })) done()
      },
    })
  }, [editor, current])
}

// The handles sit beside .tl-canvas. Keep their taps and drags here, but let the canvas's
// own pinch recognizer see both fingers, even when one starts on paper and one on a handle.
// WebKit in desktop mode sends gesture events instead. Only the canvas needs the copy.
function use_sketch_pinch(editor: Editor, visible: boolean) {
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = layer.current
    const canvas = editor.getContainer().querySelector('.tl-canvas')
    if (!root || !canvas) return

    const events = new AbortController()
    const options = { signal: events.signal, passive: false }
    const touch = (event: TouchEvent) => {
      if (!(event.target instanceof Element && event.target.closest('.sketch__handle'))) return
      const { touches, type } = event
      if (touches.length < 2 && (type === 'touchstart' || type === 'touchmove')) return
      canvas.dispatchEvent(Object.assign(new Event(type), { touches }))
    }
    const gesture = (event: Event) => {
      if (!(event.target instanceof Element && event.target.closest('.sketch__handle'))) return
      const { clientX, clientY, scale } = event as MouseEvent & { scale: number }
      const copy = new Event(event.type, { cancelable: true })
      Object.assign(copy, { clientX, clientY, scale })
      if (!canvas.dispatchEvent(copy)) event.preventDefault()
    }
    for (const name of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) {
      root.addEventListener(name, touch, options)
    }
    for (const name of ['gesturestart', 'gesturechange', 'gestureend']) {
      root.addEventListener(name, gesture, options)
    }
    return () => events.abort()
  }, [editor, visible])
  return layer
}

// A caption owns one worker. Only sketches that can pose the same mark have to
// switch. Check every conflict before stopping any of them, including on a drag.
type Runs = ReadonlyMap<string, SketchRun>

function claims(run: SketchRun, id: string) {
  return !run.notice.get() && (run.owner === id || run.roles.get().has(id))
}

function protected_move(run: SketchRun) {
  return !!run.pending.get() || run.sending.get()
}

function use_runs(editor: Editor, store: BoardScripts, drawings: Owner[]) {
  const [tones] = useState(() => new Tones())
  // Pointer events can arrive before React renders the preceding start or stop.
  const [current] = useState(() => atom<Runs>('local sketches', new Map()))
  const runs = useValue('sketch runs', () => current.get(), [current])

  function remove(ended: SketchRun[]) {
    if (!ended.length) return
    const next = new Map(current.get())
    for (const run of ended) {
      if (next.get(run.owner) !== run) continue
      run.stop()
      next.delete(run.owner)
    }
    current.set(next)
  }

  useEffect(() => {
    const visible = new Set(drawings.map(({ id }) => id))
    remove([...current.get().values()].filter((run) => !visible.has(run.owner)))
  }, [drawings, current])
  useEffect(() => () => {
    for (const run of current.get().values()) run.stop()
    current.set(new Map())
  }, [current])

  use_empty_tap(editor, current, () => {
    remove([...current.get().values()].filter((run) => !protected_move(run)))
  })

  function begin({ id, sketch }: Owner) {
    const active = current.get().get(id)
    if (active) return protected_move(active) || active.notice.get() ? null : active
    const parts = [id, ...sketch.roles.keys()]
    const conflicts = [...current.get().values()].filter((run) =>
      parts.some((part) => claims(run, part)))
    if (conflicts.some(protected_move)) return null
    remove(conflicts)

    // Newly gathered ink belongs to the first drawing to take it.
    const held = (part: string) => {
      for (const run of current.get().values()) {
        if (run.owner !== id && claims(run, part)) return true
      }
      return false
    }
    const next = new SketchRun(editor, store, id, sketch, tones, held)
    next.start()
    current.set(new Map(current.get()).set(id, next))
    return next
  }

  return { runs, begin, remove }
}

export function SketchLayer({ store, session, guest = false }: Props) {
  const editor = useEditor()
  const drawings = useValue('sketches', () => owners(editor, guest), [editor, guest])
  const drawing = useValue('sketch drawing tool', () => finger_holds_tool(editor), [editor])
  const layer = use_sketch_pinch(editor, drawings.length > 0)
  const { runs, begin, remove } = use_runs(editor, store, drawings)
  const items = useValue('sketch controls', () => drawings.map((owner) => {
    const run = runs.get(owner.id)
    const notice = run?.notice.get()
    const live = run?.roles.get() ?? null
    const said = run && { pending: run.pending.get(), notice: notice!, sending: run.sending.get() }
    const decision = said && (said.pending || notice) ? position(editor, owner.id) : null
    return { owner, run, live, notice, said, decision }
  }), [editor, runs, drawings])

  const claimed = new Set<string>()
  for (const { live, notice } of items) {
    if (live && !notice) for (const id of live.keys()) claimed.add(id)
  }

  function launch(owner: Owner) {
    const started = begin(owner)
    if (started && !started.notice.get()) bring_close(editor, owner)
  }

  if (!drawings.length) return null
  return (
    <div ref={layer} className="sketch" data-running={runs.size > 0 || undefined}>
      {items.map(({ run }) => run && <Feedback key={run.owner} run={run} />)}
      {!drawing && items.flatMap(({ owner, live, notice }) =>
        notice ? [] : actions(owner, store, begin, live, guest, claimed))}
      {!drawing && items.map(({ owner, run, decision }) => {
        if (decision) return null
        return <Handle key={owner.id} {...{ owner, store, begin }} active={!!run} id={owner.id}
          name={run ? 'Done' : owner.sketch.action}
          toggle={run ? () => remove([run]) : () => launch(owner)} />
      })}
      {items.map(({ owner, run, said, decision }) => (
        <Presence key={owner.id} show={decision !== null}>
          {decision && run && said && (
            <div className="sketch__actions" style={decision}
              onPointerDown={(event) => event.stopPropagation()}>
              <Decision run={run} said={said} session={session} done={() => remove([run])} />
            </div>
          )}
        </Presence>
      ))}
    </div>
  )
}
