// One local instrument on a drawing page. The sandbox knows only the named roles.
// Its edits stop here as previews until the person presses Apply outside the sandbox.
import { atom, computed, type Editor, type TLRecord, type TLShape, type TLShapeId } from 'tldraw'
import {
  pose_back,
  type Drag,
  type Pose,
  type ScriptRequest,
  type SketchPaths,
  type ShapeChange,
} from '../shared/board_script'
import { document_hash } from '../shared/document_hash'
import {
  sketch_gathered,
  sketch_moves,
  sketch_path,
  sketch_reads_max,
  type Sketch,
  type SketchArea,
  type SketchMark,
} from '../shared/living_sketch'
import { shape_is_guest } from '../shared/multiplayer'
import type { BoardScripts } from './board_scripts'
import { page_write } from './page_generation'
import { Sandbox } from './script_sandbox'
import { Tones } from './script_tones'
import { outlines_of } from './talk_shapes'

const points_max = 8192
const lifetime_ms = 15 * 60 * 1000
const stale = 'The drawing changed. Check it and try again.'

// Keep the full set of records used for the preview. An unrelated stroke changes neither
// the revision nor the audio clock. A moved parent matters even when its children did not move.
// Marks drawn inside a gathering area are inputs too, from the moment their stroke is finished.
export function sketch_inputs(
  editor: Editor, owner: string, sketch: Sketch, held?: (id: string) => boolean,
) {
  const page = editor.getCurrentPageId()
  const records = new Map<string, TLRecord>()
  const parts: TLShape[] = []
  const roles = new Map(sketch.roles)
  for (const id of [owner, ...sketch.roles.keys()]) {
    const shape = editor.getShape(id as TLShapeId)
    if (!shape || editor.isShapeHidden(shape)) return null
    if (editor.getAncestorPageId(shape) !== page) return null
    const family = family_of(editor, sketch, shape, id === owner ? 'sketch' : 'role')
    if (!family) return null
    for (const record of family) records.set(record.id, record)
    if (id !== owner) parts.push(shape)
    if (records.size > sketch_reads_max) return null
  }
  // A mark past what the named roles leave is left out: no stroke of anyone's stops the sketch.
  for (const [id, role] of gathered(editor, owner, sketch)) {
    if (held?.(id)) continue
    const shape = editor.getShape(id as TLShapeId)
    const family = shape && family_of(editor, sketch, shape, 'mark')
    if (!shape || !family) continue
    const fresh = family.filter((record) => !records.has(record.id))
    if (records.size + fresh.length > sketch_reads_max) continue
    for (const record of fresh) records.set(record.id, record)
    parts.push(shape)
    roles.set(id, role)
  }
  return { parts, roles, revision: document_hash([...records.values()]) }
}

// What a part brings: itself, what holds it and an arrow's links. A guest plays with what they
// draw, so a gathered mark may be theirs; the sketch and the roles its author named never are.
function family_of(editor: Editor, sketch: Sketch, shape: TLShape, kind: Kind) {
  const family: TLRecord[] = []
  for (const member of [shape, ...editor.getShapeAncestors(shape)]) {
    if (kind !== 'mark' && shape_is_guest(member)) return null
    if (sketch.writable.size && member.isLocked) return null
    family.push(member)
  }
  if (kind !== 'sketch' && shape.type === 'arrow') {
    family.push(...editor.getBindingsFromShape(shape, 'arrow'))
  }
  return family
}

type Kind = 'sketch' | 'role' | 'mark'

// A mark is a finished shape of the page, a guest's too: not a container, not of the sketch.
function gathered(editor: Editor, owner: string, sketch: Sketch): Map<string, string> {
  if (!sketch.gather.size) return new Map()
  const wanted = new Set(sketch.gather.values())
  const areas = new Map<string, SketchArea[]>()
  for (const [id, role] of sketch.roles) {
    const box = wanted.has(role) ? editor.getShapePageBounds(id as TLShapeId) : undefined
    if (!box) continue
    areas.set(role, [...(areas.get(role) ?? []), { x: box.x, y: box.y, w: box.w, h: box.h }])
  }
  const named = (id: string) => id === owner || sketch.roles.has(id)
  const marks: SketchMark[] = []
  for (const shape of editor.getCurrentPageShapesSorted()) {
    if (named(shape.id) || ['group', 'frame'].includes(shape.type) || shape.isLocked) continue
    if ('isComplete' in shape.props && shape.props.isComplete === false) continue
    if (editor.isShapeHidden(shape)) continue
    if (editor.getShapeAncestors(shape).some((a) => named(a.id))) continue
    const box = editor.getShapePageBounds(shape)
    if (box) marks.push({ id: shape.id, cx: box.midX, cy: box.midY })
  }
  return sketch_gathered(sketch, areas, marks)
}

// The named roles must fit; a gathered mark gets only what they leave, and past it is left out.
function scene(editor: Editor, sketch: Sketch, parts: TLShape[], roles: Map<string, string>) {
  let left = points_max
  return parts.flatMap((shape) => {
    const { id, type, x, y, rotation } = shape
    const { w, h } = editor.getShapeGeometry(shape).bounds
    const { a, b, c, d, e, f } = editor.getShapePageTransform(shape)
    const pb = editor.getShapePageBounds(shape)
    const bounds = pb
      ? { x: pb.minX, y: pb.minY, w: pb.w, h: pb.h, cx: pb.midX, cy: pb.midY }
      : { x: e, y: f, w, h, cx: e + w / 2, cy: f + h / 2 }
    const outlines = ['draw', 'line', 'highlight', 'geo'].includes(type)
      ? outlines_of(editor, [id]) : []
    const used = outlines.reduce((sum, { points }) => sum + points.length, 0)
    if (used > left && !sketch.roles.has(id)) return []
    left -= used
    if (left < 0) throw new Error('Choose a smaller drawing.')
    const paths = outlines.map(({ points, width, closed }) => {
      return { points: points.map(({ x, y }) => ({ x, y })), width, closed }
    })
    const links = type === 'arrow' ? editor.getBindingsFromShape(shape, 'arrow')
      .filter((link) => roles.has(link.toId))
      .map((link) => ({ terminal: link.props.terminal, id: link.toId })) : []
    const text = editor.getShapeUtil(shape).getText(shape)?.slice(0, 2000) ?? ''
    return {
      role: roles.get(id), id, type, x, y, w, h, bounds, rotation, text, paths, links,
      transform: { a, b, c, d, e, f }, parent: shape.parentId,
    }
  })
}

// Readers can refresh their scene. A writer must never propose a move
// based on an older input set after a document change.
export function revision_change(was: string, now: string, writers: number) {
  if (was === now) return 'same'
  return writers === 0 ? 'refresh' : 'stale'
}

type Pending = { call: number; moves: readonly ShapeChange[] }

// Review freezes the worker's input. While a write is in flight, stopping
// retires its preview but keeps its place until that write settles.
type Run =
  | { phase: 'idle' }
  | { phase: 'running'; sandbox: Sandbox }
  | { phase: 'review' | 'sending'; sandbox: Sandbox; pending: Pending }
  | { phase: 'retiring' | 'stopped'; notice: string }

export class SketchRun {
  readonly paths = atom<SketchPaths>('local sketch lines', [])
  readonly labels = atom<ReadonlyMap<string, string>>('sketch labels', new Map())
  private readonly run = atom<Run>('local sketch', { phase: 'idle' })
  readonly pending = computed('sketch preview', () => {
    const run = this.run.get()
    return 'pending' in run ? run.pending : null
  })
  readonly notice = computed('sketch notice', () => {
    const run = this.run.get()
    return 'notice' in run ? run.notice : ''
  })
  readonly sending = computed('applying sketch', () => {
    const { phase } = this.run.get()
    return phase === 'sending' || phase === 'retiring'
  })
  readonly poses = new Map<string, Pose>()
  // The named roles and, while it runs, the marks gathered into them.
  readonly roles = atom<ReadonlyMap<string, string>>('sketch roles', new Map())
  private revision = ''
  private timer = 0
  private unlisten?: () => void

  constructor(
    readonly editor: Editor,
    readonly store: BoardScripts,
    readonly owner: string,
    readonly sketch: Sketch,
    private readonly tones: Tones,
    private readonly held: (id: string) => boolean,
  ) {}

  start() {
    if (this.run.get().phase !== 'idle') return
    const inputs = sketch_inputs(this.editor, this.owner, this.sketch, this.held)
    if (!inputs) return this.stop('A part is missing. Reconnect the drawing.')
    if (this.editor.getSelectedShapeIds().length > 0) {
      this.editor.run(() => this.editor.selectNone(), { history: 'ignore' })
    }
    this.revision = inputs.revision
    this.roles.set(inputs.roles)
    this.tones.wake()
    try {
      const detail = scene(this.editor, this.sketch, inputs.parts, inputs.roles)
      const sandbox = new Sandbox(this.sketch.source, (request) => this.hear(request), true)
      this.run.set({ phase: 'running', sandbox })
      sandbox.tell({ kind: 'event', name: 'scene', detail })
    } catch {
      return this.stop('Cannot start. Try a smaller drawing.')
    }
    this.timer = window.setTimeout(() => this.stop('Time is up. Start again.'), lifetime_ms)
    const caption = this.editor.getShape(this.owner as TLShapeId)
    this.unlisten = this.editor.store.listen(() => {
      if (this.sending.get()) return
      if (this.editor.getShape(this.owner as TLShapeId) !== caption) return this.stop(stale)
      this.refresh()
    }, { scope: 'document' })
    document.addEventListener('visibilitychange', this.visibility)
  }

  private visibility = () => {
    if (document.hidden) this.stop('Paused. Start again when you are ready.')
  }

  private refresh() {
    const run = this.run.get()
    if (run.phase !== 'running' && run.phase !== 'review') return
    const inputs = sketch_inputs(this.editor, this.owner, this.sketch, this.held)
    if (!inputs) return this.stop('A part is missing. Reconnect the drawing.')
    const next = revision_change(this.revision, inputs.revision, this.sketch.writable.size)
    if (next === 'same') return
    if (next === 'stale') return this.stop(stale)
    try {
      // Release a departing mark before another drawing can gather it.
      const labels = new Map(this.labels.get())
      for (const id of this.roles.get().keys()) {
        if (inputs.roles.has(id)) continue
        this.poses.delete(id)
        labels.delete(id)
      }
      if (labels.size !== this.labels.get().size) this.labels.set(labels)
      this.store.preview(this.owner, [...this.poses.values()])
      this.revision = inputs.revision
      this.roles.set(inputs.roles)
      const detail = scene(this.editor, this.sketch, inputs.parts, inputs.roles)
      run.sandbox.tell({ kind: 'event', name: 'scene', detail })
    } catch {
      this.stop('Choose a smaller drawing.')
    }
  }

  private current() {
    const inputs = sketch_inputs(this.editor, this.owner, this.sketch, this.held)
    return inputs?.revision === this.revision
  }

  stop(reason = '') {
    const run = this.run.get()
    if (run.phase === 'retiring' || run.phase === 'stopped') return
    const phase = run.phase === 'sending' ? 'retiring' : 'stopped'
    this.run.set({ phase, notice: reason })
    document.removeEventListener('visibilitychange', this.visibility)
    this.unlisten?.()
    this.paths.set([])
    window.clearTimeout(this.timer)
    if ('sandbox' in run) run.sandbox.stop()
    this.tones.hush(this.owner)
    this.store.preview(this.owner, [])
    this.labels.set(new Map())
    this.poses.clear()
  }

  input(
    name: 'tap' | 'drag',
    detail: Drag | { id: string; x: number; y: number; initial: boolean },
  ) {
    const run = this.run.get()
    if (run.phase !== 'running') return
    const role = this.roles.get().get(detail.id)
    if (role && this.sketch.controls.has(role)) {
      run.sandbox.tell({ kind: 'event', name, detail: { ...detail, role } })
    }
  }

  private hear(request: ScriptRequest) {
    const run = this.run.get()
    if (run.phase !== 'running') return
    const roles = this.roles.get()
    switch (request.kind) {
      case 'paths':
        this.paths.set(request.paths)
        return
      case 'pose':
        if (!request.poses.every((p) => roles.has(p.id))) return
        for (const p of request.poses) {
          if (pose_back(p)) this.poses.delete(p.id)
          else this.poses.set(p.id, p)
        }
        this.store.preview(this.owner, [...this.poses.values()])
        return
      case 'label': {
        if (!roles.has(request.id)) return
        const labels = new Map(this.labels.get())
        if (request.text === null) labels.delete(request.id)
        else labels.set(request.id, request.text)
        this.labels.set(labels)
        return
      }
      case 'tone':
        this.tones.play(this.owner, request.tone)
        return
      case 'hush':
        this.tones.hush(this.owner)
        return
      case 'edit': {
        const moves = sketch_moves(this.sketch, request.edit)
        if (!moves) return this.reject(run.sandbox, request.call)
        if (!this.current()) return this.stop(stale)
        const pending = { call: request.call, moves }
        this.run.set({ phase: 'review', sandbox: run.sandbox, pending })
        this.store.preview(this.owner, [...moves])
        return
      }
      case 'failed':
        return this.stop('The sketch stopped. Check its rules.')
      case 'end':
        return this.stop('Finished.')
      // No page navigation, global view changes, hidden shapes or unbound grabs.
      default:
        return
    }
  }

  private reject(sandbox: Sandbox, call: number) {
    const result = { ok: false, reason: 'Move declined' }
    sandbox.tell({ kind: 'answer', call, result })
  }

  discard() {
    const run = this.run.get()
    if (run.phase !== 'review') return
    this.run.set({ phase: 'running', sandbox: run.sandbox })
    this.poses.clear()
    this.store.preview(this.owner, [])
    this.reject(run.sandbox, run.pending.call)
  }

  async apply(session: string) {
    const run = this.run.get()
    if (run.phase !== 'review') return
    if (!this.current()) return this.stop(stale)

    const posting = { ...run, phase: 'sending' } as const
    this.run.set(posting)
    const edit = { update: run.pending.moves }
    const payload = { id: this.owner, revision: this.revision, edit }
    try {
      const url = sketch_path + '?session=' + encodeURIComponent(session)
      const response = await page_write(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      })
      if (this.run.get() !== posting) return
      if (response.status === 412) return this.stop('Reload the board and try again.')
      if (response.status === 409) return this.stop(stale)
      if (!response.ok || !(await response.json()).ok) throw new Error('Not confirmed')
      if (this.run.get() === posting) this.stop('Applied. Undo restores the drawing.')
    } catch {
      if (this.run.get() === posting) this.stop('Check the board before trying again.')
    } finally {
      const retired = this.run.get()
      if (retired.phase === 'retiring') this.run.set({ phase: 'stopped', notice: retired.notice })
    }
  }
}
