// One local instrument on a drawing page. The sandbox knows only the named roles.
// Its edits stop here as previews until the person presses Apply outside the sandbox.
import { atom, type Editor, type TLRecord, type TLShape, type TLShapeId } from 'tldraw'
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
export function sketch_inputs(editor: Editor, owner: string, sketch: Sketch) {
  const page = editor.getCurrentPageId()
  const records = new Map<string, TLRecord>()
  const parts: TLShape[] = []
  const marks = gathered(editor, owner, sketch)
  const roles = new Map([...sketch.roles, ...marks])
  for (const id of [owner, ...roles.keys()]) {
    const shape = editor.getShape(id as TLShapeId)
    // A guest plays with what they draw: a gathered mark may be theirs. The sketch and the
    // roles its author named never are, and gathering never feeds a sketch that edits.
    const authored = !marks.has(id)
    if (!shape || editor.isShapeHidden(shape) || (authored && shape_is_guest(shape))) return null
    if (editor.getAncestorPageId(shape) !== page) return null
    const family = [shape, ...editor.getShapeAncestors(shape)]
    for (const member of family) {
      if (authored && shape_is_guest(member)) return null
      if (sketch.writable.size && member.isLocked) return null
      records.set(member.id, member)
    }
    if (id !== owner) parts.push(shape)
    if (id !== owner && shape.type === 'arrow') {
      for (const link of editor.getBindingsFromShape(shape, 'arrow')) records.set(link.id, link)
    }
    if (records.size > sketch_reads_max) return null
  }
  return { parts, roles, revision: document_hash([...records.values()]) }
}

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

function scene(editor: Editor, parts: TLShape[], roles: ReadonlyMap<string, string>) {
  let left = points_max
  return parts.map((shape) => {
    const { id, type, x, y, rotation } = shape
    const { w, h } = editor.getShapeGeometry(shape).bounds
    const { a, b, c, d, e, f } = editor.getShapePageTransform(shape)
    const pb = editor.getShapePageBounds(shape)
    const bounds = pb
      ? { x: pb.minX, y: pb.minY, w: pb.w, h: pb.h, cx: pb.midX, cy: pb.midY }
      : { x: e, y: f, w, h, cx: e + w / 2, cy: f + h / 2 }
    const outlines = ['draw', 'line', 'highlight', 'geo'].includes(type)
      ? outlines_of(editor, [id]) : []
    const paths = outlines.map(({ points, width, closed }) => {
      left -= points.length
      if (left < 0) throw new Error('Choose a smaller drawing.')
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

type Pending = { call: number; moves: readonly ShapeChange[] }

export class SketchRun {
  readonly paths = atom<SketchPaths>('local sketch lines', [])
  readonly labels = atom<ReadonlyMap<string, string>>('sketch labels', new Map())
  readonly pending = atom<Pending | null>('sketch preview', null)
  readonly notice = atom('sketch notice', '')
  readonly sending = atom('applying sketch', false)
  readonly poses = new Map<string, Pose>()
  // The named roles and, while it runs, the marks gathered into them.
  readonly roles = atom<ReadonlyMap<string, string>>('sketch roles', new Map())
  private revision = ''
  private sandbox: Sandbox | null = null
  private timer = 0
  private unlisten?: () => void

  constructor(
    readonly editor: Editor,
    readonly store: BoardScripts,
    readonly owner: string,
    readonly sketch: Sketch,
    private readonly tones: Tones,
  ) {}

  start() {
    const inputs = sketch_inputs(this.editor, this.owner, this.sketch)
    if (!inputs) return this.stop('A part is missing. Reconnect the drawing.')
    if (this.editor.getSelectedShapeIds().length > 0) {
      this.editor.run(() => this.editor.selectNone(), { history: 'ignore' })
    }
    this.revision = inputs.revision
    this.roles.set(inputs.roles)
    this.tones.wake()
    try {
      const detail = scene(this.editor, inputs.parts, inputs.roles)
      this.sandbox = new Sandbox(this.sketch.source, (request) => this.hear(request), true)
      this.sandbox.tell({ kind: 'event', name: 'scene', detail })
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
    const inputs = sketch_inputs(this.editor, this.owner, this.sketch)
    if (!inputs) return this.stop('A part is missing. Reconnect the drawing.')
    if (this.revision === inputs.revision) return
    // A worker able to propose moves must never use a stale response against a newer drawing.
    if (this.sketch.writable.size) return this.stop(stale)
    try {
      this.revision = inputs.revision
      this.roles.set(inputs.roles)
      const detail = scene(this.editor, inputs.parts, inputs.roles)
      this.sandbox?.tell({ kind: 'event', name: 'scene', detail })
    } catch {
      this.stop('Choose a smaller drawing.')
    }
  }

  private current() {
    return sketch_inputs(this.editor, this.owner, this.sketch)?.revision === this.revision
  }

  stop(reason = '') {
    document.removeEventListener('visibilitychange', this.visibility)
    this.unlisten?.()
    this.paths.set([])
    window.clearTimeout(this.timer)
    this.sandbox?.stop()
    this.sandbox = null
    this.tones.hush(this.owner)
    this.store.preview([])
    this.labels.set(new Map())
    this.pending.set(null)
    this.notice.set(reason)
  }

  input(
    name: 'tap' | 'drag',
    detail: Drag | { id: string; x: number; y: number; initial: boolean },
  ) {
    if (this.pending.get() || this.sending.get()) return
    const role = this.roles.get().get(detail.id)
    if (role && this.sketch.controls.has(role)) {
      this.sandbox?.tell({ kind: 'event', name, detail: { ...detail, role } })
    }
  }

  private hear(request: ScriptRequest) {
    if (this.pending.get() || this.sending.get()) return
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
        this.store.preview([...this.poses.values()])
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
        if (!moves) return this.reject(request.call)
        if (!this.current()) return this.stop(stale)
        this.pending.set({ call: request.call, moves })
        this.store.preview([...moves])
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

  private reject(call: number) {
    const result = { ok: false, reason: 'Move declined' }
    this.sandbox?.tell({ kind: 'answer', call, result })
  }

  discard() {
    const pending = this.pending.get()
    if (!pending || this.sending.get()) return
    this.pending.set(null)
    this.poses.clear()
    this.store.preview([])
    this.reject(pending.call)
  }

  async apply(session: string) {
    const pending = this.pending.get()
    if (!pending || this.sending.get() || !this.sandbox) return
    if (!this.current()) return this.stop(stale)

    this.sending.set(true)
    const edit = { update: pending.moves }
    const payload = { id: this.owner, revision: this.revision, edit }
    try {
      const url = sketch_path + '?session=' + encodeURIComponent(session)
      const response = await page_write(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      })
      if (!this.sandbox) return
      if (response.status === 412) return this.stop('Reload the board and try again.')
      if (response.status === 409) return this.stop(stale)
      if (!response.ok || !(await response.json()).ok) throw new Error('Not confirmed')
      if (this.sandbox) this.stop('Applied. Undo restores the drawing.')
    } catch {
      if (this.sandbox) this.stop('Check the board before trying again.')
    } finally {
      this.sending.set(false)
    }
  }
}
