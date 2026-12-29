// The scripts of one board on this page (`shared/board_script.ts`): which shapes carry one,
// which the person here has started, and what each running script has asked for. A script is
// started by its content, on this device, and is started again after a reload. What it shows,
// hides, moves, labels and sounds is this screen's alone and goes when it stops. An edit it asks
// for is made by this page as the person's own, in one step Undo takes back, and only where the
// person can draw: the Mac's screen shows a script's edits, and makes none.

import {
  atom,
  toRichText,
  type Editor,
  type RecordsDiff,
  type TLRecord,
  type TLShape,
  type TLShapeId,
  type TLShapePartial,
} from 'tldraw'
import { assert } from '../shared/assert'
import { record_ink_problem } from '../shared/ink_points'
import { in_front } from './page_in_front'
import {
  budget_full,
  budget_spend,
  change_moves,
  pose_back,
  points_keyed,
  shape_has_live,
  script_edit_refused,
  script_meta,
  script_key,
  script_ids_max,
  script_poses_max,
  script_read,
  script_scene_shapes_max,
  type Budget,
  type Drag,
  type Pose,
  type SceneShape,
  type Script,
  type ScriptEdit,
  type ScriptRequest,
} from '../shared/board_script'
import type { Role } from '../shared/constants'
import { sketch_read } from '../shared/living_sketch'
import { motion_ms } from './motion'
import { place_go } from './place_go'
import { ShapePoses } from './script_poses'
import { Sandbox } from './script_sandbox'
import { Tones } from './script_tones'

export type ScriptState = 'idle' | 'running' | { readonly failed: string; readonly hash: string }
// A failed source stays failed through unrelated changes. Starting it
// explicitly clears the failure. A new source needs its own permission.
export function activation(
  prior: ScriptState | undefined, hash: string, allowed: readonly string[],
): 'start' | Exclude<ScriptState, 'running'> {
  if (typeof prior === 'object' && prior.hash === hash) return prior
  return allowed.includes(hash) ? 'start' : 'idle'
}

type Running = {
  readonly source: string
  readonly hash: string
  readonly sandbox: Sandbox
  readonly hidden: Set<string>
  readonly labels: Map<string, string>
  readonly poses: Map<string, Pose>
  grabs: ReadonlySet<string>
  budget: Budget
}

// A stop that stands in the place of its script's own hidden shape, with the words the script
// put by that shape. It comes over the shape while the shape is still painted, and goes with
// the shape painted again under it: one turns into the other, and the paper never shows.
export type Standing = {
  readonly said: string
  readonly phase: 'coming' | 'there' | 'going'
}
type Store = Pick<Storage, 'getItem' | 'setItem'>
type Chooser = {
  choose(editor: Editor, control: string, value: string): boolean
  visibility(shape: TLShape, editor: Editor): 'hidden' | 'inherit'
}

const allowed_max = 32
const scene_settle_ms = 60
const labels_max = 64

// A quick moment longer than the stop takes to come or go, an opening's time
// (`scripts_layer.css`), so that it is whole when the shape under it is taken away, however the
// frames fall. Where the reader asks for stillness, nothing comes or goes, and nothing waits.
const blend_ms = () => motion_ms('open') + motion_ms('quick')

// The shapes of the page, as a script is told them. Positions are those an edit sets, and the
// size is the shape's own, before it turns: what a pose's scale stretches.
export function scene_of(editor: Editor): SceneShape[] {
  const shapes = editor.getCurrentPageShapes().slice(0, script_scene_shapes_max)
  assert(shapes.length <= script_scene_shapes_max, 'a script is told a bounded scene')
  return shapes.map((shape) => {
    const own = editor.getShapeGeometry(shape).bounds
    return {
      id: shape.id,
      type: shape.type,
      parent: shape.parentId,
      x: shape.x,
      y: shape.y,
      w: Math.round(own.w),
      h: Math.round(own.h),
      rotation: shape.rotation,
      text: editor.getShapeUtil(shape).getText(shape) ?? '',
      shown: !editor.isShapeHidden(shape),
      meta: script_meta(shape.meta),
    }
  })
}

// The shapes the drawing now has in another place than it had them.
function replaced(updated: RecordsDiff<TLRecord>['updated']): string[] {
  const placed = ['x', 'y', 'rotation', 'parentId'] as const
  return Object.values(updated).flatMap(([from, to]) => {
    if (from.typeName !== 'shape' || to.typeName !== 'shape') return []

    return placed.some((key) => from[key] !== to[key]) ? [to.id] : []
  })
}

const scripted = (record: TLRecord) =>
  record.typeName === 'shape' && script_read(record.meta) !== null

function same<V>(a: ReadonlyMap<string, V>, b: ReadonlyMap<string, V>): boolean {
  assert(a !== undefined && b !== undefined, 'two maps are compared')
  return a.size === b.size && [...a].every(([key, value]) => Object.is(b.get(key), value))
}

// What stands next, given the words of each stop that should. One kept as it was is the same
// object.
export function standing_next(
  prior: ReadonlyMap<string, Standing>,
  wanted: ReadonlyMap<string, string>,
): Map<string, Standing> {
  const next = new Map<string, Standing>()

  for (const [id, held] of prior) {
    if (!wanted.has(id)) next.set(id, held.phase === 'going' ? held : { ...held, phase: 'going' })
  }

  for (const [id, said] of wanted) {
    const held = prior.get(id)
    const phase = held === undefined || held.phase === 'going' ? 'coming' : held.phase
    next.set(id, held?.said === said && held.phase === phase ? held : { said, phase })
  }

  assert(next.size <= prior.size + wanted.size, 'nothing stands unasked')
  return next
}

const storage_listener = (key: string, settle: () => void) => (event: StorageEvent) => {
  if (event.key === null || event.key === key) settle()
}

// Whether a script may change this shape: one that is there, on the page in view, unlocked as
// tldraw counts it, by itself and its groups, and no script itself.
const editable = (editor: Editor, shape: TLShape | undefined): shape is TLShape =>
  shape !== undefined &&
  in_front(editor, shape) &&
  !editor.isShapeOrAncestorLocked(shape) &&
  script_read(shape.meta) === null &&
  sketch_read(shape.meta) === null &&
  !shape_has_live(shape.meta)

// Makes the edit as one step of the person's history, whole or not at all.
export function edit_apply(editor: Editor, edit: ScriptEdit): { ok: boolean; reason?: string } {
  const targets = [...edit.update.map((change) => change.id), ...edit.remove]

  if (!targets.every((id) => editable(editor, editor.getShape(id as TLShapeId)))) {
    return { ok: false, reason: script_edit_refused.shapes }
  }

  // A group or frame goes with all it holds, moved or removed, each of which must be the script's
  // to change.
  const moved = edit.update.filter(change_moves).map((change) => change.id)
  const held = editor.getShapeAndDescendantIds([...moved, ...edit.remove] as TLShapeId[])

  if (![...held].every((id) => editable(editor, editor.getShape(id)))) {
    return { ok: false, reason: script_edit_refused.shapes }
  }

  const removed = edit.remove.length > 0
    ? editor.getShapeAndDescendantIds(edit.remove as TLShapeId[])
    : new Set<TLShapeId>()

  // tldraw deletes bindings pointing at a removed shape, which would detach a locked or
  // scripted shape bound to it (#183).
  if (edit.remove.length > 0) {
    const tied = [...removed].flatMap((id) =>
      editor.getBindingsInvolvingShape(id).filter((binding) => binding.toId === id),
    )
    if (!tied.every((b) => removed.has(b.fromId) || editable(editor, editor.getShape(b.fromId)))) {
      return { ok: false, reason: script_edit_refused.shapes }
    }
  }

  if (edit.add.length > 0 && !adds_fit(editor, removed, edit.add.length)) {
    return { ok: false, reason: script_edit_refused.shapes }
  }

  // Props are checked by tldraw before anything is made, so one it refuses makes nothing.
  const changes = edit.update.map(({ id, text, props: given, ...placed }) => {
    const shape = editor.getShape(id as TLShapeId)!
    const worded = text !== undefined && 'richText' in shape.props
    const props = {
      ...(given && points_keyed(given)),
      ...(worded && { richText: toRichText(text) }),
    }
    return { id: shape.id, type: shape.type, ...placed, props } as TLShapePartial
  })
  const refused = changes.map((change) => props_problem(editor, change)).find(Boolean)

  if (refused) return { ok: false, reason: `${script_edit_refused.props}: ${refused}` }

  editor.markHistoryStoppingPoint('script edit')
  editor.run(() => {
    for (const change of changes) editor.updateShape(change)

    editor.deleteShapes(edit.remove as TLShapeId[])

    for (const { type, x, y, w, h, text } of edit.add) {
      const sized = type === 'geo' ? { w: w ?? 120, h: h ?? 80 } : {}
      editor.createShape({ type, x, y, props: { ...sized, richText: toRichText(text ?? '') } })
    }
  })
  assert(
    edit.remove.every((id) => editor.getShape(id as TLShapeId) === undefined),
    'removed',
  )
  return { ok: true }
}

function adds_fit(editor: Editor, removed: ReadonlySet<string>, count: number): boolean {
  const current = editor.getCurrentPageShapeIds()
  const freed = [...removed].filter((id) => current.has(id as TLShapeId)).length
  return current.size - freed + count <= editor.options.maxShapesPerPage
}

// What tldraw's schema says of a shape once a change's props are laid over its own, or null.
function props_problem(editor: Editor, change: TLShapePartial): string | null {
  const shape = editor.getShape(change.id)!

  if (Object.keys(change.props ?? {}).length === 0) return null

  try {
    const props = { ...shape.props, ...change.props }
    editor.store.schema.types.shape.validate({ ...shape, props })
    return record_ink_problem({ ...shape, props })
  } catch (error) {
    return String(error instanceof Error ? error.message : error).slice(0, 300)
  }
}

// A run holds words beside at most labels_max shapes, and changes those it holds at will.
export function labels_take(labels: Map<string, string>, id: string, text: string | null): void {
  if (text === null) labels.delete(id)
  else if (labels.has(id) || labels.size < labels_max) labels.set(id, text)
  assert(labels.size <= labels_max, 'a run holds few labels')
}

// A script hides shapes on the board alone: a run never holds more than the board has.
export function hides_take(editor: Editor, hidden: Set<string>, ids: readonly string[]): void {
  assert(ids.length <= script_ids_max, 'a request names few shapes')
  for (const held of hidden) {
    if (editor.getShape(held as TLShapeId) === undefined) hidden.delete(held)
  }
  for (const id of ids) if (editor.getShape(id as TLShapeId) !== undefined) hidden.add(id)
}

const on_page = (editor: Editor, id: string): boolean => {
  const shape = editor.getShape(id as TLShapeId)
  return shape !== undefined && in_front(editor, shape)
}

export class BoardScripts {
  // What running scripts hide and label on this screen, and the state of each script shape.
  readonly hidden = atom<ReadonlySet<string>>('script hidden', new Set())
  readonly labels = atom<ReadonlyMap<string, string>>('script labels', new Map())
  readonly states = atom<ReadonlyMap<string, ScriptState>>('script states', new Map())
  readonly standing = atom<ReadonlyMap<string, Standing>>('script stops standing', new Map())
  readonly poses = new ShapePoses()
  private readonly sketch_poses = new Map<string, readonly Pose[]>()
  private pose_frame: 'idle' | number = 'idle'
  private readonly blends = new Map<string, number>()
  private readonly running = new Map<string, Running>()
  private readonly key: string
  private allowed: string[]
  // Storage refused the last word from here: until it takes one, this device's own stands.
  private unsaved = false

  constructor(
    session: string,
    private readonly role: Role,
    private readonly views: Chooser,
    private readonly storage: () => Store | null = () => window.localStorage,
    private readonly tones = new Tones(),
  ) {
    assert(session.length > 0, 'scripts belong to a board')
    this.key = `tldraw-sync.scripts.${session}`
    this.allowed = this.stored() ?? []
  }

  private stored(): string[] | null {
    try {
      const store = this.storage()

      if (store === null) return null

      const held = JSON.parse(store.getItem(this.key) ?? '[]') as unknown
      const valid = Array.isArray(held) && held.every((hash) => typeof hash === 'string')
      return valid ? (held as string[]).slice(-allowed_max) : []
    } catch {
      return null
    }
  }

  // What this device has allowed as it stands now: another tab on this board may have written
  // there since, and what storage refused keeps this device's own word until it is taken.
  private consent(): string[] {
    const fresh = this.stored()

    if (fresh !== null && !this.unsaved) this.allowed = fresh

    return this.allowed
  }

  private allow(hash: string, allowed: boolean): void {
    const rest = this.consent().filter((held) => held !== hash)
    this.allowed = (allowed ? [...rest, hash] : rest).slice(-allowed_max)

    try {
      this.storage()?.setItem(this.key, JSON.stringify(this.allowed))
      this.unsaved = false
    } catch {
      this.unsaved = true
      // A device that cannot store asks again after a reload.
    }
  }

  // Given to the canvas in place of the views' own: a running script hides on top of them.
  readonly visibility = (shape: TLShape, editor: Editor): 'hidden' | 'inherit' =>
    this.hidden.get().has(shape.id) ? 'hidden' : this.views.visibility(shape, editor)

  // The script shapes of the page, by shape id.
  found(editor: Editor): Map<string, Script> {
    const found = new Map<string, Script>()

    for (const shape of editor.getCurrentPageShapes()) {
      const script = script_read(shape.meta)

      if (script !== null) found.set(shape.id, script)
    }

    return found
  }

  // The shapes a finger can drag now, for whichever script it is.
  grabs(): ReadonlySet<string> {
    return new Set([...this.running.values()].flatMap((run) => [...run.grabs]))
  }

  // The script of the drawing a shape is part of, while it is not running. A script belongs to
  // all of the shape that carries it, and a group is all that is in it.
  asleep(editor: Editor, id: string): string | null {
    const shape = editor.getShape(id as TLShapeId)
    const carries = ({ meta }: TLShape) => script_read(meta) !== null
    const own = shape === undefined || carries(shape)
    const carrier = own ? shape : editor.findShapeAncestor(shape, carries)
    return carrier === undefined || this.running.has(carrier.id) ? null : carrier.id
  }

  // A drawing that carries a script is its own start: the person's touch on any part of it,
  // while it is not running, starts it here as a press on its marker does. The script then
  // hears that touch after its first scene, so one both starts it and is answered.
  private tapped(editor: Editor, id: string): void {
    const asleep = this.asleep(editor, id)

    if (asleep !== null) this.start(editor, asleep)

    for (const run of this.running.values()) {
      run.sandbox.tell({ kind: 'event', name: 'tap', detail: { id } })
    }
  }

  // Told in the terms the script places the shape in, so a drawing works wherever it is moved to.
  private dragged(editor: Editor, drag: Drag): void {
    const detail = { ...drag, ...this.poses.within(editor, drag.id, drag) }

    for (const run of this.running.values()) {
      if (run.grabs.has(drag.id)) run.sandbox.tell({ kind: 'event', name: 'drag', detail })
    }
  }

  // Keeps what runs in step with the drawing, tells scripts of changes, and hears the person.
  attach(
    editor: Editor,
    taps: (tapped: (id: string) => void) => () => void,
    drags: (dragged: (drag: Drag) => void) => () => void,
  ): () => void {
    let timer = 0
    const settle = () => {
      this.reconcile(editor)
      const scene = this.running.size > 0 ? scene_of(editor) : []

      for (const run of this.running.values()) {
        run.sandbox.tell({ kind: 'event', name: 'scene', detail: scene })
      }
    }

    // A pen stroke on a board with no script running costs one look at the records it
    // touched, and nothing else: no scan of the page, and nothing the canvas reads changes.
    const changed = (entry: { changes: RecordsDiff<TLRecord> }) => {
      const { added, updated, removed } = entry.changes
      const touched = [
        ...Object.values(added),
        ...Object.values(removed),
        ...Object.values(updated).flat(),
      ]

      if (this.running.size === 0 && !touched.some((record) => scripted(record))) return

      // A place the drawing is given, by this script or anyone, is where the shape now is.
      for (const id of replaced(updated)) {
        for (const run of this.running.values()) run.poses.delete(id)
      }

      this.pose_soon()
      window.clearTimeout(timer)
      timer = window.setTimeout(settle, scene_settle_ms)
    }
    const unlisten = editor.store.listen(changed, { scope: 'document' })
    const unpose = this.poses.attach(editor)
    const untap = taps((id) => this.tapped(editor, id))
    const undrag = drags((drag) => this.dragged(editor, drag))

    // A script running again after a reload is silent until the person touches the page:
    // a browser lets a page be heard only then. No script, no sound to prepare.
    const touched = () => {
      if (this.running.size > 0) this.tones.wake()
    }
    const storage_heard = storage_listener(this.key, settle)
    for (const name of ['pointerup', 'keydown']) window.addEventListener(name, touched, true)
    window.addEventListener('storage', storage_heard)
    settle()
    return () => {
      window.clearTimeout(timer)
      for (const name of ['pointerup', 'keydown']) window.removeEventListener(name, touched, true)
      window.removeEventListener('storage', storage_heard)
      unlisten()
      untap()
      undrag()

      for (const id of [...this.running.keys()]) this.halt(id)

      this.publish()
      this.cancel_preview()
      unpose()

      for (const blend of this.blends.values()) window.clearTimeout(blend)

      this.blends.clear()
      this.standing.set(new Map())
    }
  }

  // Stops what has gone or changed, and starts what this device was told to run.
  private reconcile(editor: Editor): void {
    const allowed = this.consent()
    const found = this.found(editor)

    for (const [id, run] of this.running) {
      if (found.get(id)?.hash !== run.hash || !allowed.includes(run.hash)) this.halt(id)
    }

    this.prune(editor)

    const states = new Map<string, ScriptState>()
    for (const [id, script] of found) {
      if (this.running.has(id)) {
        states.set(id, 'running')
        continue
      }
      const state = activation(this.states.get().get(id), script.hash, allowed)
      if (state === 'start') this.run(editor, id, script)
      states.set(id, state === 'start' ? 'running' : state)
    }

    if (!same(states, this.states.get())) this.states.set(states)

    this.publish()
  }

  private prune(editor: Editor): void {
    if (this.running.size === 0) return

    const here = new Set<string>(editor.getCurrentPageShapes().map((shape) => shape.id))

    for (const run of this.running.values()) {
      for (const id of [...run.hidden]) if (!here.has(id)) run.hidden.delete(id)
      for (const id of [...run.labels.keys()]) if (!here.has(id)) run.labels.delete(id)
      for (const id of [...run.poses.keys()]) if (!here.has(id)) run.poses.delete(id)
      if ([...run.grabs].some((id) => !here.has(id))) {
        run.grabs = new Set([...run.grabs].filter((id) => here.has(id)))
      }
    }
  }

  start(editor: Editor, id: string, pressed = true): void {
    const script = this.found(editor).get(id)

    if (script === undefined || this.running.has(id)) return

    // The press that starts a script is the one that lets this page be heard. A finger still
    // down is no press yet: asked for then, the sound would wait for one and never wake.
    if (pressed) this.tones.wake()

    this.allow(script.hash, true)
    this.states.set(new Map([...this.states.get()].filter(([held]) => held !== id)))
    this.reconcile(editor)
    this.running.get(id)?.sandbox.tell({ kind: 'event', name: 'scene', detail: scene_of(editor) })
  }

  stop(editor: Editor, id: string): void {
    const run = this.running.get(id)

    if (run === undefined) return

    this.allow(run.hash, false)
    this.halt(id)
    this.reconcile(editor)
  }

  private run(editor: Editor, id: string, script: Script): void {
    const heard = (request: ScriptRequest) => this.heard(editor, id, request)
    const sandbox = new Sandbox(script.source, heard)
    const budget = budget_full(performance.now())
    const shown = {
      hidden: new Set<string>(),
      labels: new Map<string, string>(),
      poses: new Map<string, Pose>(),
      grabs: new Set<string>(),
    }
    this.running.set(id, { ...script, sandbox, ...shown, budget })
  }

  private halt(id: string): void {
    this.running.get(id)?.sandbox.stop()
    this.tones.hush(id)
    this.running.delete(id)
    assert(!this.running.has(id), 'a halted script is not running')
  }

  // Which stops stand for their shapes, each moved on from coming or going after its time.
  private stand(): void {
    const own = [...this.running].filter(([id, run]) => run.hidden.has(id))
    const wanted = new Map(own.map(([id, run]) => [id, run.labels.get(id) ?? '']))
    const prior = this.standing.get()
    const next = standing_next(prior, wanted)

    if (same(next, prior)) return

    for (const [id, { phase }] of next) {
      if (phase === 'there' || phase === prior.get(id)?.phase) continue

      window.clearTimeout(this.blends.get(id))
      this.blends.set(id, window.setTimeout(() => this.blended(id), blend_ms()))
    }

    this.standing.set(next)
  }

  private blended(id: string): void {
    const standing = new Map(this.standing.get())
    const held = standing.get(id)
    this.blends.delete(id)

    if (held?.phase === 'coming') standing.set(id, { ...held, phase: 'there' })
    else standing.delete(id)

    this.standing.set(standing)
    this.publish()
  }

  // Poses are asked for as often as a screen draws, so they are gathered and painted once a
  // frame, and nothing else a script shows is looked at for them.
  // Compose local previews with the existing painter. Neither moves the document.
  preview(owner: string, poses: readonly Pose[]): void {
    if (poses.length) this.sketch_poses.set(owner, poses)
    else this.sketch_poses.delete(owner)
    this.pose_soon()
  }

  private cancel_preview(): void {
    if (this.pose_frame !== 'idle') cancelAnimationFrame(this.pose_frame)
    this.pose_frame = 'idle'
    this.sketch_poses.clear()
  }

  private pose_soon(): void {
    if (this.pose_frame !== 'idle') return
    this.pose_frame = requestAnimationFrame(() => {
      this.pose_frame = 'idle'
      const poses = new Map([...this.running.values()].flatMap((run) => [...run.poses]))
      for (const preview of this.sketch_poses.values()) {
        for (const pose of preview) poses.set(pose.id, pose)
      }
      this.poses.set(poses)
    })
  }

  private posed(run: Running, poses: readonly Pose[]): void {
    for (const pose of poses) {
      if (pose_back(pose)) run.poses.delete(pose.id)
      else if (run.poses.has(pose.id) || run.poses.size < script_poses_max) {
        run.poses.set(pose.id, pose)
      }
    }

    this.pose_soon()
  }

  private publish(): void {
    this.stand()
    this.pose_soon()
    const runs = [...this.running.values()]
    const hidden = new Set(runs.flatMap((run) => [...run.hidden]))

    // Still painted under the stop that is coming over it.
    for (const [id, { phase }] of this.standing.get()) if (phase === 'coming') hidden.delete(id)

    const labels = new Map(runs.flatMap((run) => [...run.labels]))
    const hides = this.hidden.get()

    // The canvas asks again about every shape when this changes: it is set only when it does.
    if (hidden.size !== hides.size || [...hidden].some((id) => !hides.has(id))) {
      this.hidden.set(hidden)
    }

    if (!same(labels, this.labels.get())) this.labels.set(labels)
  }

  private heard(editor: Editor, id: string, request: ScriptRequest): void {
    const run = this.running.get(id)

    if (run === undefined) return

    if (!this.consent().includes(run.hash) || !this.live(editor, id, run)) {
      this.halt(id)
      return this.reconcile(editor)
    }

    if (request.kind === 'pose') {
      return this.posed(run, request.poses.filter((pose) => on_page(editor, pose.id)))
    }

    if (request.kind === 'failed') {
      this.allow(run.hash, false)
      this.halt(id)
      const failed = { failed: request.message, hash: run.hash }
      this.states.set(new Map([...this.states.get(), [id, failed]]))
      return this.reconcile(editor)
    } else if (request.kind === 'hide') {
      // Its own shape too: the stop that is the person's then stands in that shape's place.
      hides_take(editor, run.hidden, request.ids.filter((held) => on_page(editor, held)))
    } else if (request.kind === 'show') {
      for (const shown of request.ids) run.hidden.delete(shown)
    } else if (request.kind === 'grab') {
      run.grabs = new Set(request.ids.filter((held) => on_page(editor, held)))
    } else if (request.kind === 'label') {
      if (request.text === null || on_page(editor, request.id)) {
        labels_take(run.labels, request.id, request.text)
      }
    } else if (request.kind === 'look') {
      const ids = request.ids.filter((held) => on_page(editor, held))
      const { line } = request

      if (ids.length > 0) place_go(editor, line === undefined ? { ids } : { ids, line }, 'walk')
    } else if (request.kind === 'choose') {
      this.views.choose(editor, request.control, request.value)
    } else if (request.kind === 'tone') {
      this.tones.play(id, request.tone)
    } else if (request.kind === 'hush') {
      this.tones.hush(id)
    } else if (request.kind === 'end') {
      return this.stop(editor, id)
    } else if (request.kind === 'edit') {
      const result = this.edit(editor, id, run, request.edit)
      run.sandbox.tell({ kind: 'answer', call: request.call, result })
    }

    this.publish()
  }

  private edit(editor: Editor, id: string, run: Running, edit: ScriptEdit) {
    if (this.role !== 'draw') return { ok: false, reason: script_edit_refused.screen }

    const budget = budget_spend(run.budget, performance.now())

    if (budget === null) return { ok: false, reason: script_edit_refused.rate }

    run.budget = budget
    if (!this.live(editor, id, run)) return { ok: false, reason: script_edit_refused.shapes }
    return edit_apply(editor, edit)
  }

  // Reconciliation is debounced. During that gap a retired worker
  // must not speak on behalf of a changed, moved or removed script.
  private live(editor: Editor, id: string, run: Running): boolean {
    const owner = editor.getShape(id as TLShapeId)
    const source = owner?.meta[script_key] as { source?: unknown } | undefined
    return owner !== undefined && source?.source === run.source &&
      editor.getAncestorPageId(owner) === editor.getCurrentPageId()
  }
}
