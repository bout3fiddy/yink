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

const blend_ms = () => motion_ms('open') + motion_ms('quick')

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

const editable = (editor: Editor, shape: TLShape | undefined): shape is TLShape =>
  shape !== undefined &&
  in_front(editor, shape) &&
  !editor.isShapeOrAncestorLocked(shape) &&
  script_read(shape.meta) === null &&
  sketch_read(shape.meta) === null &&
  !shape_has_live(shape.meta)

export function edit_apply(editor: Editor, edit: ScriptEdit): { ok: boolean; reason?: string } {
  const targets = [...edit.update.map((change) => change.id), ...edit.remove]

  if (!targets.every((id) => editable(editor, editor.getShape(id as TLShapeId)))) {
    return { ok: false, reason: script_edit_refused.shapes }
  }

  const moved = edit.update.filter(change_moves).map((change) => change.id)
  const held = editor.getShapeAndDescendantIds([...moved, ...edit.remove] as TLShapeId[])

  if (![...held].every((id) => editable(editor, editor.getShape(id)))) {
    return { ok: false, reason: script_edit_refused.shapes }
  }

  const removed = edit.remove.length > 0
    ? editor.getShapeAndDescendantIds(edit.remove as TLShapeId[])
    : new Set<TLShapeId>()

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

export function labels_take(labels: Map<string, string>, id: string, text: string | null): void {
  if (text === null) labels.delete(id)
  else if (labels.has(id) || labels.size < labels_max) labels.set(id, text)
  assert(labels.size <= labels_max, 'a run holds few labels')
}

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
    }
  }

  readonly visibility = (shape: TLShape, editor: Editor): 'hidden' | 'inherit' =>
    this.hidden.get().has(shape.id) ? 'hidden' : this.views.visibility(shape, editor)

  found(editor: Editor): Map<string, Script> {
    const found = new Map<string, Script>()

    for (const shape of editor.getCurrentPageShapes()) {
      const script = script_read(shape.meta)

      if (script !== null) found.set(shape.id, script)
    }

    return found
  }

  grabs(): ReadonlySet<string> {
    return new Set([...this.running.values()].flatMap((run) => [...run.grabs]))
  }

  asleep(editor: Editor, id: string): string | null {
    const shape = editor.getShape(id as TLShapeId)
    const carries = ({ meta }: TLShape) => script_read(meta) !== null
    const own = shape === undefined || carries(shape)
    const carrier = own ? shape : editor.findShapeAncestor(shape, carries)
    return carrier === undefined || this.running.has(carrier.id) ? null : carrier.id
  }

  private tapped(editor: Editor, id: string): void {
    const asleep = this.asleep(editor, id)

    if (asleep !== null) this.start(editor, asleep)

    for (const run of this.running.values()) {
      run.sandbox.tell({ kind: 'event', name: 'tap', detail: { id } })
    }
  }

  private dragged(editor: Editor, drag: Drag): void {
    const detail = { ...drag, ...this.poses.within(editor, drag.id, drag) }

    for (const run of this.running.values()) {
      if (run.grabs.has(drag.id)) run.sandbox.tell({ kind: 'event', name: 'drag', detail })
    }
  }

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

    const changed = (entry: { changes: RecordsDiff<TLRecord> }) => {
      const { added, updated, removed } = entry.changes
      const touched = [
        ...Object.values(added),
        ...Object.values(removed),
        ...Object.values(updated).flat(),
      ]

      if (this.running.size === 0 && !touched.some((record) => scripted(record))) return

      for (const id of replaced(updated)) {
        for (const run of this.running.values()) run.poses.delete(id)
      }

      this.pose_soon()
      window.clearTimeout(timer)
      timer = window.setTimeout(settle, scene_settle_ms)
    }
    const unlisten = editor.store.listen(changed, { scope: 'document' })
    const unpage = this.watch_page(editor, settle)
    const unpose = this.poses.attach(editor)
    const untap = taps((id) => this.tapped(editor, id))
    const undrag = drags((drag) => this.dragged(editor, drag))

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
      unpage()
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

  private watch_page(editor: Editor, settle: () => void): () => void {
    const page_id = () =>
      (editor as { getCurrentPageId?: () => string }).getCurrentPageId?.() ?? null
    let page = page_id()
    const heard = () => {
      const now = page_id()
      if (now === null || now === page) return
      page = now
      for (const blend of this.blends.values()) window.clearTimeout(blend)
      this.blends.clear()
      this.standing.set(new Map())
      settle()
    }
    const unpage = editor.store.listen(heard, { scope: 'session' })
    const side = editor.sideEffects?.registerAfterChangeHandler('instance', (before, after) => {
      if (before.currentPageId !== after.currentPageId) heard()
    })
    return () => {
      unpage()
      side?.()
    }
  }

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

    for (const [id, { phase }] of this.standing.get()) if (phase === 'coming') hidden.delete(id)

    const labels = new Map(runs.flatMap((run) => [...run.labels]))
    const hides = this.hidden.get()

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

  private live(editor: Editor, id: string, run: Running): boolean {
    const owner = editor.getShape(id as TLShapeId)
    const source = owner?.meta[script_key] as { source?: unknown } | undefined
    return owner !== undefined && source?.source === run.source &&
      editor.getAncestorPageId(owner) === editor.getCurrentPageId()
  }
}
