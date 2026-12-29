// Tries a board script on this Mac before it goes on the board (`shared/board_script.ts`). The
// drawing is a scene file with an edit file laid over it as written, the program is one the
// agent hands over, and the person's touches are a list of when and what. The program runs in
// the harness a screen runs it in (`client/script_sandbox.ts`), each request read by the same
// checks and limits, on a clock this run keeps: seconds of the program pass in well under one,
// and the same files give the same calls.
//
// Nothing stands between the program and this Mac. The context it runs in has no network, files
// or modules, but that is no wall: so a script found in the scene, which may be anyone's, is
// never run here. Only the source in the agent's own edit file, or a file it names, is.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { parseArgs } from 'node:util'
import { createTLSchema, toRichText } from '@tldraw/tlschema'
import {
  DEFAULT_THEME,
  DrawShapeUtil,
  GeoShapeUtil,
  HighlightShapeUtil,
  LineShapeUtil,
  Mat,
  PathBuilder,
  type Editor,
  type Geometry2d,
  type ShapeUtil,
  type TLGeoShape,
  type TLShape,
} from 'tldraw'
import { getIndicesAbove, type IndexKey } from '@tldraw/utils'
// the card is a geo value the schema here reads
import { card_corner, card_geo as card, card_pull } from '../shared/card_geo'
import { assert } from '../shared/assert'
import { record_ink_problem, record_packed } from '../shared/ink_points'
import { shape_extent, type Extent } from '../shared/board_block'
import {
  budget_full,
  budget_spend,
  change_moves,
  points_keyed,
  pose_back,
  script_edit_refused,
  script_meta,
  script_read,
  script_request_read,
  script_scene_shapes_max,
  script_source_bytes_max,
  shape_has_live,
  type Drag,
  type SceneShape,
  type ScriptEdit,
  type ScriptRequest,
} from '../shared/board_script'
import {
  sketch_check,
  sketch_gathered,
  sketch_moves,
  sketch_present,
  sketch_read,
  type Sketch,
  type SketchArea,
} from '../shared/living_sketch'
import { shape_is_guest } from '../shared/multiplayer'
import { native_edit_bytes_max } from '../shared/native_scene'
import { script_program } from '../client/script_sandbox'
import { box_of, type SceneRecord as ContextRecord } from './board_context'
import { failure, outcome_print, success, type Outcome, type OutputMode } from './output'
import { file_read_bounded } from './proposal_reader'
import { edit_defaults_load, edit_filled } from '../server/native_edit_fill'
import type { RoomView, SceneRecord } from '../server/native_room_view'
import { scene_request_parse } from '../server/native_scene_request'

type Json = Record<string, any>
type NamedSketch = Sketch & { readonly named?: readonly string[] }

export const try_seconds_default = 5
export const try_seconds_max = 60
const frame_ms = 1000 / 60

// As a screen waits for a change to settle before it tells a script the scene, and holds the
// words of so many shapes at once.
const scene_settle_ms = 60
const labels_max = 64
const sketch_points_max = 8192

// One call into the program may take this long, in the Mac's own time, and a run this many
// turns of timers, frames, touches and answers. A program past either is stopped, as one that
// never pauses holds up its worker for good.
const try_child_flag = '--script-try-child'
const entry_ms_max = 2000
const worker_stall_ms_max = entry_ms_max + 250
const worker_start_ms_max = 15_000
const run_wall_ms_max = 30_000
const watchdog_poll_ms = 50
const turns_max = 200_000
const waiting_max = 10_000
const touches_max = 1000
const lineage_depth_max = 64
const scene_file_bytes_max = 64 * 1024 * 1024
const touches_file_bytes_max = 1024 * 1024

// What is listed of a run. Past these, calls are counted and not listed.
export const try_calls_listed_max = 1000
const refused_listed_max = 100
const logs_listed_max = 200
const listed_length_max = 1000

export type TapTouch = string | { readonly id: string; readonly x: number; readonly y: number }
export type Touch = { readonly at: number; readonly tap?: TapTouch; readonly drag?: Drag }
type Entry = Record<string, unknown> & { readonly ms: number }
type Answer = { ok: boolean; reason?: string }

export type Tried = {
  readonly calls: Entry[]
  readonly calls_unlisted: number
  readonly refused: Entry[]
  readonly errors: Entry[]
  readonly logs: Entry[]
  readonly summary: {
    readonly seconds: number
    readonly calls: Record<string, number>
    readonly poses_per_second: number
    readonly edits: { readonly kept: number; readonly refused: number }
    readonly refused: number
    readonly ended: 'end' | 'failed' | null
  }
}

const number_of = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0

// The words of a shape, as a screen reads them: its rich text as plain lines, or a frame's name.
function text_of(shape: Json): string {
  const props = shape.props !== null && typeof shape.props === 'object' ? shape.props : {}
  const plain = (node: Json | null, depth: number): string => {
    if (depth > 16 || node === null || typeof node !== 'object') return ''

    if (node.type === 'text') return typeof node.text === 'string' ? node.text : ''

    if (node.type === 'hardBreak') return '\n'

    const parts: Json[] = Array.isArray(node.content) ? node.content : []
    const blocks = parts.some((part) => part?.type !== 'text' && part?.type !== 'hardBreak')
    return parts.map((part) => plain(part, depth + 1)).join(blocks ? '\n' : '')
  }

  if (props.richText !== undefined) return plain(props.richText, 0)

  return typeof props.name === 'string' ? props.name : ''
}

// Words an agent wrote plainly as props.text, kept as the rich text the board keeps them as.
function worded(record: Json): Json {
  const props = record.props

  if (record.typeName !== 'shape' || props === null || typeof props !== 'object') return record

  if (typeof props.text !== 'string' || props.richText !== undefined) return record

  const { text, ...rest } = props
  return { ...record, props: { ...rest, richText: toRichText(text) } }
}

// The drawing as the program's screen has it: its records by id, in the order they came.
export class Drawing {
  private minted = 0

  constructor(
    readonly records: Map<string, Json>,
    readonly page: string,
  ) {
    assert(page.startsWith('page:'), 'a drawing is a page of shapes')
  }

  // The page a shape is on, through the groups it is in, or null.
  static page_of(records: ReadonlyMap<string, Json>, id: string): string | null {
    let at = records.get(id)

    for (let depth = 0; depth < records.size && at?.typeName === 'shape'; depth += 1) {
      const parent = String(at.parentId)

      if (parent.startsWith('page:')) return parent

      at = records.get(parent)
    }

    return null
  }

  // A shape and each shape it is in, outward.
  lineage(id: string): string[] {
    const found: string[] = []
    let at = this.records.get(id)

    while (at?.typeName === 'shape' && found.length < this.records.size) {
      found.push(String(at.id))
      at = this.records.get(at.parentId)
    }

    return found
  }

  // Whether a shape is on the page and shown: not hidden, nor in a group that is.
  shown(id: string, hidden: ReadonlySet<string>): boolean {
    const lineage = this.lineage(id)
    const on_page = Drawing.page_of(this.records, id) === this.page
    return on_page && !lineage.some((held) => hidden.has(held))
  }

  // The shapes of the page, as a script is told them (`client/board_scripts.ts`).
  scene(hidden: ReadonlySet<string>): SceneShape[] {
    const on_page = [...this.records.values()].filter(
      (record) => record.typeName === 'shape' && this.shown(record.id, new Set()),
    )
    const children = new Map<string, Json[]>()

    for (const shape of on_page) {
      children.set(shape.parentId, [...(children.get(shape.parentId) ?? []), shape])
    }

    return on_page.slice(0, script_scene_shapes_max).map((shape) => {
      const box = extent_of(shape, children, { x: 0, y: 0 }, 0)
      return {
        id: String(shape.id),
        type: String(shape.type),
        parent: String(shape.parentId),
        x: number_of(shape.x),
        y: number_of(shape.y),
        w: Math.round(box.right - box.left),
        h: Math.round(box.bottom - box.top),
        rotation: number_of(shape.rotation),
        text: text_of(shape),
        shown: this.shown(shape.id, hidden),
        meta: script_meta(shape.meta),
      }
    })
  }

  // Bound shapes of a living sketch, matching client/sketch_run.ts scene().
  sketch_scene(sketch: Sketch): Json[] {
    let left = sketch_points_max
    const named = new Set((sketch as NamedSketch).named ?? sketch.roles.keys())
    const on_page = [...this.records.values()].filter(
      (record) => record.typeName === 'shape' && this.shown(record.id, new Set()),
    )
    const children = new Map<string, Json[]>()
    for (const shape of on_page) {
      children.set(shape.parentId, [...(children.get(shape.parentId) ?? []), shape])
    }
    const bindings = [...this.records.values()].filter(
      (record) => record.typeName === 'binding' && record.type === 'arrow',
    )
    return [...sketch.roles.entries()].flatMap(([id, role]) => {
      const shape = this.records.get(id)
      if (!shape || shape.typeName !== 'shape') return []
      const bounds = this.bounds_of(shape, children)
      const [w, h] = [Math.round(bounds.w), Math.round(bounds.h)]
      const links = shape.type === 'arrow'
        ? bindings
            .filter((b) => b.fromId === id && sketch.roles.has(String(b.toId)))
            .map((b) => ({ terminal: b.props?.terminal, id: b.toId }))
        : []
      const outline = outline_of(this.records, id)
      const used = outline?.points.length ?? 0
      if (used > left && !named.has(id)) return []
      left -= used
      if (left < 0) throw new Error('Choose a smaller drawing.')
      const paths = outline === null ? [] : [{
        points: outline.points.map(({ x, y }) => ({ x, y })), width: outline.width,
        closed: outline.closed,
      }]
      const [e, f] = [number_of(shape.x), number_of(shape.y)]
      return [{
        role, id, type: String(shape.type), x: e, y: f, w, h, bounds,
        rotation: number_of(shape.rotation), text: text_of(shape), paths, links,
        transform: { a: 1, b: 0, c: 0, d: 1, e, f }, parent: String(shape.parentId),
      }]
    })
  }

  // The sketch with the marks it gathers from this drawing, as client/sketch_run.ts gathers
  // them: finished shapes of the page, outside the sketch, centred inside an area role.
  sketch_gathered(sketch: Sketch, owner: string): NamedSketch {
    if (!sketch.gather.size) return sketch
    const shapes = [...this.records.values()].filter(
      (record) => record.typeName === 'shape' && this.shown(record.id, new Set()),
    )
    const children = new Map<string, Json[]>()
    for (const shape of shapes) {
      children.set(shape.parentId, [...(children.get(shape.parentId) ?? []), shape])
    }
    const wanted = new Set(sketch.gather.values())
    const areas = new Map<string, SketchArea[]>()
    for (const [id, role] of sketch.roles) {
      const shape = this.records.get(id)
      if (!wanted.has(role) || shape?.typeName !== 'shape') continue
      areas.set(role, [...(areas.get(role) ?? []), this.bounds_of(shape, children)])
    }
    const named = (id: string) => id === owner || sketch.roles.has(id)
    const mark = (shape: Json) =>
      !['group', 'frame'].includes(String(shape.type)) && shape.isLocked !== true &&
      shape.props?.isComplete !== false &&
      !this.lineage(shape.id).some((id) => named(id) || shape_is_guest(this.records.get(id)!))
    const marks = shapes.filter(mark)
      .sort((a, b) => String(a.index).localeCompare(String(b.index)))
      .map((shape) => {
        const { cx, cy } = this.bounds_of(shape, children)
        return { id: String(shape.id), cx, cy }
      })
    const gathered = sketch_gathered(sketch, areas, marks)
    return {
      ...sketch,
      roles: new Map([...sketch.roles, ...gathered]),
      named: [...sketch.roles.keys()],
    }
  }

  bounds_of(shape: Json, children: ReadonlyMap<string, Json[]>) {
    const by_id = this.records as Map<string, ContextRecord>
    const boxed = shape.type === 'group' ? null : box_of(shape as ContextRecord, by_id)
    if (boxed !== null) {
      return { ...boxed, cx: boxed.x + boxed.w / 2, cy: boxed.y + boxed.h / 2 }
    }
    const ext = extent_of(shape, children, { x: number_of(shape.x), y: number_of(shape.y) }, 0)
    const [w, h] = [ext.right - ext.left, ext.bottom - ext.top]
    return { x: ext.left, y: ext.top, w, h, cx: ext.left + w / 2, cy: ext.top + h / 2 }
  }

  center_of(id: string): { x: number; y: number } {
    const shape = this.records.get(id)
    if (!shape || shape.typeName !== 'shape') return { x: 0, y: 0 }
    const children = new Map<string, Json[]>()
    for (const r of this.records.values()) {
      if (r.typeName === 'shape') children.set(r.parentId, [...(children.get(r.parentId) ?? []), r])
    }
    const { cx, cy } = this.bounds_of(shape, children)
    return { x: cx, y: cy }
  }

  // Makes an edit a script asked for, whole or not at all, as a screen does (`edit_apply`).
  apply(edit: ScriptEdit): Answer {
    const targets = [...edit.update.map((change) => change.id), ...edit.remove]
    // On this page, and unlocked as tldraw counts it, by itself and its groups.
    const editable = (id: string) => {
      const shape = this.records.get(id)
      const locked = this.lineage(id).some((one) => this.records.get(one)?.isLocked === true)
      const here = Drawing.page_of(this.records, id) === this.page
      return shape?.typeName === 'shape' && here && !locked && !script_read(shape.meta) &&
        !sketch_read(shape.meta) && !shape_has_live(shape.meta)
    }

    if (!targets.every(editable)) return { ok: false, reason: script_edit_refused.shapes }

    // A group or frame goes with all it holds, moved or removed, each of which must be the
    // script's to change.
    const within = (ids: Set<string>) => [...this.records.keys()].filter((id) =>
      this.lineage(id).some((one) => ids.has(one)))
    const held = within(new Set(edit.remove))
    const moved = within(new Set(edit.update.filter(change_moves).map((change) => change.id)))

    if (![...held, ...moved].every(editable)) {
      return { ok: false, reason: script_edit_refused.shapes }
    }

    // tldraw deletes bindings pointing at a removed shape (#183).
    if (held.length > 0) {
      const removed = new Set(held)
      const tied = [...this.records.values()].some(
        (record) =>
          record.typeName === 'binding' &&
          removed.has(String(record.toId)) &&
          !removed.has(String(record.fromId)) &&
          !editable(String(record.fromId)),
      )
      if (tied) return { ok: false, reason: script_edit_refused.shapes }
    }

    // Props are checked by tldraw's schema before anything is made, as a screen checks them.
    const changed = edit.update.map(({ id, text, props: laid, ...placed }): Json => {
      const shape = this.records.get(id)!
      const given = Object.entries(placed).filter(([, value]) => value !== undefined)
      const words = text !== undefined && 'richText' in (shape.props ?? {})
      const props = {
        ...shape.props,
        ...(laid && points_keyed(laid)),
        ...(words && { richText: toRichText(text) }),
      }
      return { ...shape, ...Object.fromEntries(given), props }
    })

    for (const record of changed) {
      if (laid_props_unchanged(record, this.records.get(record.id)!)) continue

      const refused = props_refused(record)
      if (refused !== null) return { ok: false, reason: `${script_edit_refused.props}: ${refused}` }
    }

    for (const record of changed) this.records.set(record.id, record)

    for (const id of held) this.records.delete(id)

    for (const add of edit.add) this.add(add)

    assert(edit.remove.every((id) => !this.records.has(id)), 'removed')
    return { ok: true }
  }

  private top_index(): string {
    let top: string | null = null
    for (const record of this.records.values()) {
      if (record.typeName !== 'shape' || record.parentId !== this.page) continue
      if (typeof record.index !== 'string') continue
      if (top === null || record.index > top) top = record.index
    }
    const [index] = getIndicesAbove(top as IndexKey | null, 1)
    assert(index !== undefined, 'a page has room above its top shape')
    return index
  }

  private add({ type, x, y, w, h, text }: ScriptEdit['add'][number]): void {
    this.minted += 1
    const id = `shape:script-${this.minted}`
    const richText = toRichText(text ?? '')
    const props = type === 'geo'
      ? {
          w: w ?? 120, h: h ?? 80, geo: 'rectangle', dash: 'draw', growY: 0, url: '',
          scale: 1, flipX: false, flipY: false, color: 'black', labelColor: 'black',
          fill: 'none', size: 'm', font: 'draw', align: 'middle', verticalAlign: 'middle',
          richText,
        }
      : type === 'text'
        ? {
            color: 'black', size: 'm', w: 8, font: 'draw', textAlign: 'start',
            autoSize: true, scale: 1, richText,
          }
        : {
            color: 'black', richText, size: 'm', font: 'draw', align: 'middle',
            verticalAlign: 'middle', labelColor: 'black', growY: 0,
            fontSizeAdjustment: 1, url: '', scale: 1, textLastEditedBy: null,
          }
    const records = this.records
    records.set(id, {
      ...(shape_schema.createDefaultProperties() as Json),
      id,
      typeName: 'shape',
      type,
      parentId: this.page,
      index: this.top_index(),
      x,
      y,
      rotation: 0,
      opacity: 1,
      isLocked: false,
      props,
      meta: {},
    })
  }
}

const pen_widths: Record<string, number> = { s: 2, m: 3.5, l: 5, xl: 10 }

function outline_width(shape: TLShape): number {
  const props = shape.props as { size?: unknown; scale?: unknown }
  const size = typeof props.size === 'string' ? (pen_widths[props.size] ?? 2) : 2
  const scale = typeof props.scale === 'number' && props.scale > 0 ? props.scale : 1
  return 1 + 1.5 * size * scale
}

function card_path(w: number, h: number, shape: TLGeoShape) {
  assert(w >= 1 && h >= 1, 'tldraw clamps a geo shape to at least one unit')
  const r = Math.min(card_corner * shape.props.scale, w / 2, h / 2)
  const c = r * (1 - card_pull)
  const isFilled = shape.props.fill !== 'none'
  return new PathBuilder()
    .moveTo(r, 0, { geometry: { isFilled } }).lineTo(w - r, 0)
    .cubicBezierTo(w, r, w - c, 0, w, c).lineTo(w, h - r)
    .cubicBezierTo(w - r, h, w, h - c, w - c, h).lineTo(r, h)
    .cubicBezierTo(0, h - r, c, h, 0, h - c).lineTo(0, r)
    .cubicBezierTo(r, 0, 0, c, c, 0).close()
}

const OutlineGeoShapeUtil = GeoShapeUtil.configure({
  customGeoTypes: { [card]: { getPath: card_path, snapType: 'polygon', icon: 'geo-rectangle' } },
})

const outline_editor = {
  getCurrentTheme: () => DEFAULT_THEME, getColorMode: () => 'light',
} as unknown as Editor

const outline_utils = new Map<string, ShapeUtil<any>>([
  ['draw', new DrawShapeUtil(outline_editor)], ['line', new LineShapeUtil(outline_editor)],
  ['highlight', new HighlightShapeUtil(outline_editor)],
  ['geo', new OutlineGeoShapeUtil(outline_editor)],
])

function outline_of(records: ReadonlyMap<string, Json>, id: string) {
  const held = records.get(id)
  const util = outline_utils.get(String(held?.type))
  if (!held || !util) return null
  const shape = record_packed({
    ...held, props: { ...util.getDefaultProps(), ...held.props },
  }) as TLShape
  let geometry: Geometry2d
  try {
    geometry = util.getGeometry(shape.type === 'geo'
      ? { ...shape, props: { ...shape.props, richText: toRichText('') } }
      : shape)
  } catch {
    return null
  }
  if (geometry.vertices.length === 0) return null
  const family: Json[] = []
  for (let at = records.get(id); at?.typeName === 'shape' && family.length < records.size;
    at = records.get(at.parentId)) family.push(at)
  const transform = family.reverse().reduce<Mat>(
    (parent, one) => Mat.Compose(
      parent,
      Mat.Identity()
        .translate(number_of(one.x), number_of(one.y))
        .rotate(number_of(one.rotation)),
    ),
    Mat.Identity(),
  )
  const points = Mat.applyToPoints(transform, geometry.vertices)
  return { points, width: outline_width(shape), closed: geometry.isClosed }
}

// tldraw's own check of a shape, with the board's card known to it.
const shape_schema = createTLSchema().types.shape
const laid_props_unchanged = (record: Json, held: Json) =>
  record.props === held.props || JSON.stringify(record.props) === JSON.stringify(held.props)

function props_refused(record: Json): string | null {
  try {
    shape_schema.validate(record)
    return record_ink_problem(record)
  } catch (error) {
    return String(error instanceof Error ? error.message : error).slice(0, 300)
  }
}

// The box a shape takes from a corner: a group's is all that is in it, and a note's its paper.
// Text is not measured here: its height is a guess from its lines.
function extent_of(
  shape: Json,
  children: ReadonlyMap<string, Json[]>,
  at: { x: number; y: number },
  depth: number,
): Extent {
  const empty = { left: at.x, top: at.y, right: at.x, bottom: at.y }
  const scale = number_of(shape.props?.scale) || 1

  if (shape.type === 'note') {
    const h = (200 + number_of(shape.props?.growY)) * scale
    return { ...empty, right: at.x + 200 * scale, bottom: at.y + h }
  }

  if (shape.type !== 'group' || depth >= lineage_depth_max) return shape_extent(shape, at)

  const inner = (children.get(shape.id) ?? []).map((child) => {
    const corner = { x: at.x + number_of(child.x), y: at.y + number_of(child.y) }
    return extent_of(child, children, corner, depth + 1)
  })
  return inner.reduce(
    (all, one) => ({
      left: Math.min(all.left, one.left),
      top: Math.min(all.top, one.top),
      right: Math.max(all.right, one.right),
      bottom: Math.max(all.bottom, one.bottom),
    }),
    inner[0] ?? empty,
  )
}

// What could not be done, said in a few words, for a request the checks refused.
function why_refused(sent: unknown): string {
  const kind = (sent as { kind?: unknown } | null)?.kind
  const reasons: Record<string, string> = {
    pose: 'a pose is {id, x, y, rotation, scale, opacity} within bounds, at most 256 at once',
    paths: 'paths is up to 64 point lists or {points, color, width} within 4096 total points',
    hide: 'ids are shape ids, at most 256',
    look: 'ids are shape ids, and a line is a whole number from 1',
    label: 'a label is for a shape id, at most 200 characters, or null',
    choose: 'a control and a value, each words',
    tone: 'a tone is hz 20 to 20000, at 0 to 600, for 0.01 to 30, gain 0 to 1, and a known wave',
    edit: 'an edit is {update, remove, add}, 1 to 64 changes in all, each as the help says',
  }
  const alike = kind === 'show' || kind === 'grab' ? 'hide' : String(kind)
  return reasons[alike] ?? 'there is no such call'
}

// A value as it is listed: itself if it is small, and otherwise the start of its JSON.
function listed(value: unknown): unknown {
  const json = JSON.stringify(value) ?? String(value)
  return json.length <= listed_length_max ? value : `${json.slice(0, listed_length_max)}…`
}

const message_of = (error: unknown) =>
  String((error as { message?: unknown } | null)?.message ?? error)

type Task = { readonly ms: number; readonly order: number; readonly run: () => void; at: number }

const earlier = (a: Task, b: Task) => a.ms < b.ms || (a.ms === b.ms && a.order < b.order)

// What waits to happen, soonest first, and in the order it was asked for at one time.
class Tasks {
  private readonly heap: Task[] = []

  get size(): number {
    return this.heap.length
  }

  peek(): Task | undefined {
    return this.heap[0]
  }

  push(task: Task): void {
    assert(task.at === -1, 'a task enters the heap once')
    const at = this.heap.length
    this.heap.push(task)
    task.at = at
    this.sift_up(at)
  }

  // A cleared timer leaves the heap instead of sitting as a no-op turn.
  remove(task: Task): void {
    const heap = this.heap
    const at = task.at

    if (at < 0 || at >= heap.length || heap[at] !== task) return

    task.at = -1
    const last = heap.pop()!

    if (last === task) return

    heap[at] = last
    last.at = at

    if (at > 0 && earlier(heap[at]!, heap[(at - 1) >> 1]!)) this.sift_up(at)
    else this.sift_down(at)
  }

  pop(): Task | undefined {
    const heap = this.heap
    const first = heap[0]

    if (first === undefined) return undefined

    first.at = -1
    const last = heap.pop()!

    if (heap.length === 0) return first

    heap[0] = last
    last.at = 0
    this.sift_down(0)
    return first
  }

  private sift_up(start: number): void {
    const heap = this.heap

    for (let at = start; at > 0; ) {
      const up = (at - 1) >> 1

      if (!earlier(heap[at]!, heap[up]!)) break

      this.swap(at, up)
      at = up
    }
  }

  private sift_down(start: number): void {
    const heap = this.heap

    for (let at = start; ; ) {
      const [left, right] = [2 * at + 1, 2 * at + 2]
      let soonest = at

      if (left < heap.length && earlier(heap[left]!, heap[soonest]!)) soonest = left

      if (right < heap.length && earlier(heap[right]!, heap[soonest]!)) soonest = right

      if (soonest === at) break

      this.swap(at, soonest)
      at = soonest
    }
  }

  private swap(a: number, b: number): void {
    const heap = this.heap
    const moved = heap[a]!
    const other = heap[b]!
    heap[a] = other
    heap[b] = moved
    other.at = a
    moved.at = b
  }
}

const turn = () => new Promise<void>((done) => setImmediate(done))
const enter_script = new vm.Script('__enter()')

// A callback may end or fail the program before returning. Leaving the
// callback must never put an ended program back in the running state.
type Execution =
  | { phase: 'running' | 'complete' | 'end' | 'failed' }
  | { phase: 'callback'; call: () => unknown }

class Run {
  now_ms = 0
  private execution: Execution = { phase: 'running' }
  private order = 0
  private handle_last = 0
  private nesting = 0
  private frame_due = false
  private scene_wanted = 0
  private readonly tasks = new Tasks()
  private readonly live = new Map<number, Task>()
  private readonly frames = new Map<number, (ms: number) => unknown>()
  private readonly hidden = new Set<string>()
  private readonly labels = new Set<string>()
  private readonly opacities = new Map<string, number>()
  private grabs: ReadonlySet<string> = new Set()
  private budget = budget_full(0)
  private listener: ((event: object) => unknown) | null = null
  private readonly context: vm.Context
  private readonly inside: (json: string) => unknown
  private readonly counts = new Map<string, number>()
  private readonly listed = { calls: [] as Entry[], refused: [] as Entry[], logs: [] as Entry[] }
  private readonly errors: Entry[] = []
  private readonly tally = { unlisted: 0, refused: 0, kept: 0, unkept: 0 }

  private last_pulse_ms = 0

  constructor(
    private readonly drawing: Drawing,
    private readonly sketch: Sketch | null = null,
    private readonly on_pulse: ((ms: number) => void) | null = null,
  ) {
    this.context = vm.createContext(this.globals(), { microtaskMode: 'afterEvaluate' })
    this.inside = vm.runInContext('JSON.parse', this.context) as (json: string) => unknown
    const clock = '{ const begun = Date.now(); Date.now = () => begun + performance.now() }'
    vm.runInContext(clock, this.context)
  }

  private pulse(force = false): void {
    if (this.on_pulse === null) return
    const now = Date.now()
    if (!force && now - this.last_pulse_ms < watchdog_poll_ms) return
    this.last_pulse_ms = now
    this.on_pulse(Math.round(this.now_ms))
  }

  // What a worker offers the program, with this run's clock in place of the Mac's.
  private globals(): Json {
    const later = (repeat: boolean) => (callback: unknown, delay: unknown, ...rest: unknown[]) =>
      this.timer(callback, Number(delay) || 0, rest, repeat)
    const clear = (handle: unknown) => {
      const id = Number(handle)
      const task = this.live.get(id)

      if (task !== undefined) {
        this.live.delete(id)
        this.tasks.remove(task)
      }
    }
    const said = (...words: unknown[]) => this.logged(words)
    const globals: Json = {
      postMessage: (message: unknown) => this.sent(structuredClone(message)),
      addEventListener: (type: unknown, listener: unknown) => {
        if (type === 'message' && typeof listener === 'function') this.listener = listener as never
      },
      setTimeout: later(false),
      setInterval: later(true),
      clearTimeout: clear,
      clearInterval: clear,
      requestAnimationFrame: (callback: unknown) => this.frame(callback),
      cancelAnimationFrame: (handle: unknown) => void this.frames.delete(Number(handle)),
      performance: Object.freeze({ now: () => this.now_ms }),
      console: Object.freeze({ log: said, info: said, warn: said, error: said, debug: said }),
      __enter: () => this.execution.phase === 'callback' ? this.execution.call() : undefined,
    }
    globals.self = globals
    return globals
  }

  private stopped(): boolean {
    const { phase } = this.execution
    return phase !== 'running' && phase !== 'callback'
  }

  private at(ms: number, run: () => void): Task {
    assert(ms >= this.now_ms, 'nothing is done in the past')
    this.order += 1
    const task: Task = { ms, order: this.order, run, at: -1 }
    this.tasks.push(task)
    return task
  }

  // Calls into the program, as a worker's turn does, for at most `entry_ms_max` of the Mac's
  // time. What a timer or a frame gives back, the program's own promise, fails it if it fails.
  private enter(call: () => unknown): void {
    if (this.stopped()) return

    this.execution = { phase: 'callback', call }
    this.pulse()

    try {
      const timeout = entry_ms_max
      const done = enter_script.runInContext(this.context, { timeout }) as { then?: unknown }

      if (typeof done?.then === 'function') {
        ;(done as Promise<unknown>).then(undefined, (error) => this.fail(message_of(error)))
      }
    } catch (error) {
      this.fail(message_of(error))
    } finally {
      this.pulse()
      if (!this.stopped()) this.execution = { phase: 'running' }
    }
  }

  private fail(message: string): void {
    if (this.stopped()) return

    const request = script_request_read({ kind: 'failed', message })
    assert(request?.kind === 'failed', 'a failure is always heard')
    this.heard(request)
  }

  private timer(callback: unknown, delay_ms: number, rest: unknown[], repeat: boolean): number {
    this.handle_last += 1
    const handle = this.handle_last

    // A string is code to evaluate, which no screen allows a script.
    if (typeof callback !== 'function') return handle

    if (this.live.size >= waiting_max) {
      this.fail(`more than ${waiting_max} timers waiting`)
      return handle
    }

    const task = this.timer_set(handle, () => callback(...rest), delay_ms, repeat, this.nesting + 1)
    this.live.set(handle, task)
    return handle
  }

  // As a browser does, a timer set by a timer set by … five deep waits at least 4 ms.
  private timer_set(
    handle: number,
    call: () => unknown,
    delay_ms: number,
    repeat: boolean,
    nesting: number,
  ): Task {
    const wait_ms = nesting > 5 && delay_ms < 4 ? 4 : Math.max(0, delay_ms)
    const task = this.at(this.now_ms + wait_ms, () => {
      if (this.live.get(handle) !== task) return

      if (repeat) this.live.set(handle, this.timer_set(handle, call, delay_ms, repeat, nesting + 1))
      else this.live.delete(handle)

      this.nesting = nesting
      this.enter(call)
      this.nesting = 0
    })
    return task
  }

  private frame(callback: unknown): number {
    this.handle_last += 1

    if (typeof callback !== 'function') throw new TypeError('requestAnimationFrame: a function')

    if (this.frames.size >= waiting_max) this.fail(`more than ${waiting_max} frames waiting`)
    else this.frames.set(this.handle_last, callback as (ms: number) => unknown)

    if (!this.frame_due) {
      this.frame_due = true
      this.at((Math.floor(this.now_ms / frame_ms + 1e-9) + 1) * frame_ms, () => {
        this.frame_due = false
        const due = [...this.frames.values()]
        this.frames.clear()

        for (const call of due) this.enter(() => call(this.now_ms))
      })
    }

    return this.handle_last
  }

  private logged(words: unknown[]): void {
    const said = (word: unknown) => {
      try {
        return typeof word === 'string' ? word : (JSON.stringify(word) ?? String(word))
      } catch {
        return String(word)
      }
    }
    const text = words.map(said).join(' ').slice(0, listed_length_max)

    if (this.listed.logs.length < logs_listed_max) {
      this.listed.logs.push({ ms: Math.round(this.now_ms), text })
    }
  }

  // Tells the program something, as the page's message reaches its worker: as its own data.
  private tell(message: object): void {
    const listener = this.listener

    const data = () => this.inside(JSON.stringify(message))

    if (listener !== null) this.enter(() => listener({ data: data() }))
  }

  private scene_tell(): void {
    try {
      const detail = this.sketch
        ? this.drawing.sketch_scene(this.sketch)
        : this.drawing.scene(this.hidden)
      this.tell({ kind: 'event', name: 'scene', detail })
    } catch (error) {
      this.fail(message_of(error))
    }
  }

  // What the program sent. A screen reads it with `script_request_read`, and so does this.
  private sent(message: unknown): void {
    if (this.stopped() || (message as { kind?: unknown } | null)?.kind === 'ready') return

    const request = script_request_read(message)

    if (request === null) return this.refuse({ sent: listed(message), why: why_refused(message) })

    this.heard(request)
  }

  private refuse(entry: Record<string, unknown>): void {
    this.tally.refused += 1

    if (this.listed.refused.length < refused_listed_max) {
      this.listed.refused.push({ ms: Math.round(this.now_ms), ...entry })
    }
  }

  // Does what a screen does with a request (`BoardScripts.heard` or `SketchRun.hear`), here.
  private heard(request: ScriptRequest): void {
    if (this.sketch !== null && !this.sketch_allow(request)) return

    const entry: Record<string, unknown> = { ...request }

    if (request.kind === 'failed') {
      this.errors.push({ ms: Math.round(this.now_ms), message: request.message })
      this.execution = { phase: 'failed' }
      return
    }

    if (request.kind === 'end') this.execution = { phase: 'end' }
    else if (request.kind === 'pose') this.poses_track(request.poses)
    else if (request.kind === 'hide') request.ids.forEach((id) => this.hidden.add(id))
    else if (request.kind === 'show') request.ids.forEach((id) => this.hidden.delete(id))
    else if (request.kind === 'grab') this.grabs = new Set(request.ids)
    else if (request.kind === 'label') {
      if (request.text === null) this.labels.delete(request.id)
      else if (this.labels.has(request.id) || this.labels.size < labels_max) {
        this.labels.add(request.id)
      }
      else return this.refuse({ sent: request, why: `at most ${labels_max} labels at once` })
    } else if (request.kind === 'edit') {
      const result = this.edit(request.edit)
      entry.result = result
      this.at(this.now_ms, () => this.tell({ kind: 'answer', call: request.call, result }))
    }

    this.called(entry)
  }

  private poses_track(poses: readonly { id: string; opacity?: number }[]): void {
    for (const pose of poses) {
      if (pose_back(pose)) this.opacities.delete(pose.id)
      else if (pose.opacity !== undefined) this.opacities.set(pose.id, pose.opacity)
    }
  }

  private sketch_allow(request: ScriptRequest): boolean {
    const sketch = this.sketch!
    if (['hide', 'show', 'grab', 'look', 'choose'].includes(request.kind)) {
      this.refuse({ sent: request, why: 'not available in living sketches' })
      return false
    }
    if (request.kind === 'pose' && !request.poses.every((p) => sketch.roles.has(p.id))) {
      this.refuse({ sent: request, why: 'pose target is not in meta.sketch.roles' })
      return false
    }
    if (request.kind === 'label' && !sketch.roles.has(request.id)) {
      this.refuse({ sent: request, why: 'label target is not in meta.sketch.roles' })
      return false
    }
    if (request.kind === 'edit' && sketch_moves(sketch, request.edit) === null) {
      const result = { ok: false, reason: 'Move declined' }
      this.refuse({ sent: request, why: 'only x, y or rotation updates to writable roles' })
      this.at(this.now_ms, () => this.tell({ kind: 'answer', call: request.call, result }))
      return false
    }
    return true
  }

  private effective_opacity(id: string): number {
    return this.drawing.lineage(id).reduce((acc, member) => {
      const shape = this.drawing.records.get(member)
      const base = shape && typeof shape.opacity === 'number' ? shape.opacity : 1
      return acc * base * (this.opacities.get(member) ?? 1)
    }, 1)
  }

  private called(entry: Record<string, unknown>): void {
    const kind = String(entry.kind)
    this.counts.set(kind, (this.counts.get(kind) ?? 0) + 1)

    if (this.listed.calls.length < try_calls_listed_max) {
      this.listed.calls.push({ ms: Math.round(this.now_ms), ...entry })
    } else {
      this.tally.unlisted += 1
    }
  }

  private edit(edit: ScriptEdit): Answer {
    const budget = budget_spend(this.budget, this.now_ms)

    if (budget === null) {
      this.tally.unkept += 1
      return { ok: false, reason: script_edit_refused.rate }
    }

    this.budget = budget
    const result = this.drawing.apply(edit)

    if (!result.ok) {
      this.tally.unkept += 1
      return result
    }

    // A screen tells the scene once changes have settled, so a run of edits is told once.
    this.tally.kept += 1
    this.scene_wanted += 1
    const wanted = this.scene_wanted
    this.at(this.now_ms + scene_settle_ms, () => {
      if (wanted === this.scene_wanted) this.scene_tell()
    })
    return result
  }

  // A touch reaches what a finger could reach on the screen: a tap any shape that is shown, and
  // a drag only what the program grabs (or a control role in a living sketch).
  private touch(touch: Touch): void {
    const { tap, drag } = touch
    const raw_id = typeof tap === 'string' ? tap : (tap?.id ?? drag?.id ?? '')
    const id = this.resolve_target(raw_id)

    if (!this.drawing.shown(id, this.hidden)) {
      return this.refuse({ touch, why: 'no shape of that id is shown on the page' })
    }

    if (this.sketch !== null) return this.sketch_touch(touch, id)

    if (tap !== undefined) {
      const detail = typeof tap === 'string' ? { id } : { id, x: tap.x, y: tap.y }
      return this.tell({ kind: 'event', name: 'tap', detail })
    }

    const held = this.drawing.lineage(id).find((inner) => this.grabs.has(inner))

    if (drag === undefined || held === undefined) {
      return this.refuse({ touch, why: 'not grabbed: a finger drags only what board.grab names' })
    }

    this.tell({ kind: 'event', name: 'drag', detail: { ...drag, id: held } })
  }

  private resolve_target(target: string): string {
    if (this.sketch === null || this.drawing.records.has(target)) return target
    for (const [id, role] of this.sketch.roles) {
      if (role === target) return id
    }
    return target
  }

  private sketch_touch(touch: Touch, id: string): void {
    const sketch = this.sketch!
    const role = sketch.roles.get(id)
    if (!role || !sketch.controls.has(role)) {
      return this.refuse({ touch, why: 'not a control role in meta.sketch.controls' })
    }
    if (this.effective_opacity(id) <= 0) {
      return this.refuse({ touch, why: 'shape handle is disabled at opacity 0' })
    }
    if (touch.tap !== undefined) {
      const coords = typeof touch.tap === 'string'
        ? this.drawing.center_of(id)
        : { x: touch.tap.x, y: touch.tap.y }
      return this.tell({ kind: 'event', name: 'tap', detail: { id, role, ...coords } })
    }
    if (touch.drag !== undefined) {
      this.tell({ kind: 'event', name: 'drag', detail: { ...touch.drag, id, role } })
    }
  }

  async go(source: string, touches: readonly Touch[], end_ms: number): Promise<void> {
    assert(end_ms > 0 && end_ms <= try_seconds_max * 1000, 'a run is bounded in time')
    this.pulse(true)
    let program: vm.Script

    try {
      program = new vm.Script(script_program(source, this.sketch !== null), {
        filename: 'script.js',
      })
    } catch (error) {
      return this.fail(message_of(error))
    }

    try {
      program.runInContext(this.context, { timeout: entry_ms_max })
    } catch (error) {
      return this.fail(message_of(error))
    }

    this.pulse()
    this.at(0, () => this.scene_tell())

    for (const touch of touches) this.at(touch.at * 1000, () => this.touch(touch))

    for (let turns = 0; !this.stopped(); turns += 1) {
      this.pulse()
      await turn()
      this.pulse()
      const next = this.tasks.peek()

      if (this.stopped() || next === undefined || next.ms > end_ms) break

      if (turns >= turns_max) return this.fail(`more than ${turns_max} timers, frames and touches`)

      this.tasks.pop()
      this.now_ms = next.ms
      next.run()
    }

    if (!this.stopped()) {
      this.now_ms = end_ms
      this.execution = { phase: 'complete' }
    }
  }

  tried(): Tried {
    const seconds = this.now_ms / 1000
    const { phase } = this.execution
    const poses = this.counts.get('pose') ?? 0
    return {
      calls: this.listed.calls,
      calls_unlisted: this.tally.unlisted,
      refused: this.listed.refused,
      errors: this.errors,
      logs: this.listed.logs,
      summary: {
        seconds: Math.round(seconds * 1000) / 1000,
        calls: Object.fromEntries(this.counts),
        poses_per_second: seconds > 0 ? Math.round((poses / seconds) * 10) / 10 : 0,
        edits: { kept: this.tally.kept, refused: this.tally.unkept },
        refused: this.tally.refused,
        ended: phase === 'end' || phase === 'failed' ? phase : null,
      },
    }
  }
}

type EncodedSketch = {
  readonly named: string[]
  readonly source: string
  readonly action: string
  readonly roles: [string, string][]
  readonly controls: string[]
  readonly starts: string[]
  readonly writable: string[]
  readonly gather: [string, string][]
}

type ChildInput = {
  readonly records: [string, Json][]
  readonly page: string
  readonly source: string
  readonly touches: readonly Touch[]
  readonly seconds: number
  readonly sketch: EncodedSketch | null
}

type ChildResult = { readonly tried: Tried; readonly records: [string, Json][] }

function sketch_encode(sketch: NamedSketch | null): EncodedSketch | null {
  if (sketch === null) return null
  return {
    named: [...(sketch.named ?? sketch.roles.keys())],
    source: sketch.source,
    action: sketch.action,
    roles: [...sketch.roles],
    controls: [...sketch.controls],
    starts: [...sketch.starts],
    writable: [...sketch.writable],
    gather: [...sketch.gather],
  }
}

function sketch_decode(sketch: EncodedSketch | null): NamedSketch | null {
  if (sketch === null) return null
  return {
    named: sketch.named,
    source: sketch.source,
    action: sketch.action,
    roles: new Map(sketch.roles),
    controls: new Set(sketch.controls),
    starts: new Set(sketch.starts),
    writable: new Set(sketch.writable),
    gather: new Map(sketch.gather),
  }
}

function timed_out(ms: number, message: string): Tried {
  return {
    calls: [],
    calls_unlisted: 0,
    refused: [],
    errors: [{ ms, message }],
    logs: [],
    summary: {
      seconds: Math.round(ms) / 1000,
      calls: {},
      poses_per_second: 0,
      edits: { kept: 0, refused: 0 },
      refused: 0,
      ended: 'failed',
    },
  }
}

let child_started = false

// Runs a script in a dedicated child process so microtask loops that bypass vm's synchronous
// timeout on Bun are stopped cleanly via SIGKILL at the entry deadline.
export async function script_try_child(): Promise<void> {
  if (child_started) return
  child_started = true
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array))
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ChildInput
  const drawing = new Drawing(new Map(input.records), input.page)
  const run = new Run(drawing, sketch_decode(input.sketch), (ms) => {
    process.stdout.write(`b:${ms}\n`)
  })
  await run.go(input.source, input.touches, input.seconds * 1000)
  const done: ChildResult = { tried: run.tried(), records: [...drawing.records] }
  await new Promise<void>((resolve) => {
    process.stdout.write(`d:${JSON.stringify(done)}\n`, () => resolve())
  })
  process.exit(0)
}

function records_apply(drawing: Drawing, records: readonly [string, Json][]): void {
  drawing.records.clear()
  for (const [id, record] of records) drawing.records.set(id, record)
}

function child_watched(child: ChildProcessWithoutNullStreams, drawing: Drawing): Promise<Tried> {
  return new Promise<Tried>((resolve) => {
    let settled = false
    const opened = Date.now()
    let begun = 0
    let stalled = opened
    let last_ms = 0
    let buffer = ''
    const decoder = new StringDecoder('utf8')

    const finish = (tried: Tried, kill: boolean, records?: readonly [string, Json][]) => {
      if (settled) return
      settled = true
      clearInterval(watch)
      if (records !== undefined) records_apply(drawing, records)
      const alive = child.pid !== undefined && child.exitCode === null && child.signalCode === null
      if (alive) {
        child.once('close', () => resolve(tried))
        if (kill) child.kill('SIGKILL')
        return
      }
      resolve(tried)
    }

    child.stdout.on('data', (chunk: Buffer) => {
      buffer += decoder.write(chunk)
      for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        if (line.startsWith('b:')) {
          const now = Date.now()
          if (begun === 0) begun = now
          stalled = now
          const ms = Number(line.slice(2))
          if (Number.isFinite(ms)) last_ms = ms
        } else if (line.startsWith('d:')) {
          const done = JSON.parse(line.slice(2)) as ChildResult
          finish(done.tried, false, done.records)
        }
      }
    })

    const watch = setInterval(() => {
      const now = Date.now()
      if (begun === 0) {
        if (now - opened > worker_start_ms_max) {
          finish(timed_out(0, 'Script runner failed to start in time'), true)
        }
      } else if (now - stalled > worker_stall_ms_max) {
        finish(timed_out(last_ms, `Script execution timed out after ${entry_ms_max}ms`), true)
      } else if (now - begun > run_wall_ms_max) {
        finish(timed_out(last_ms, `Script execution exceeded ${run_wall_ms_max / 1000}s`), true)
      }
    }, watchdog_poll_ms)

    child.on('error', (error: Error) => finish(timed_out(last_ms, message_of(error)), true))
    child.on('close', () => finish(timed_out(last_ms, 'Script runner stopped'), false))
  })
}

// Runs a program against a drawing for some seconds of its own clock, with the person's touches.
export async function script_try(
  drawing: Drawing,
  source: string,
  touches: readonly Touch[],
  seconds: number,
  sketch: NamedSketch | null = null,
): Promise<Tried> {
  assert(seconds > 0 && seconds <= try_seconds_max, 'a try is bounded in time')
  assert(touches.length <= touches_max, 'a try has a bounded number of touches')
  const entry = fileURLToPath(import.meta.url)
  const child = spawn(process.execPath, [entry, try_child_flag], {
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const input: ChildInput = {
    records: [...drawing.records],
    page: drawing.page,
    source,
    touches,
    seconds,
    sketch: sketch_encode(sketch),
  }
  const result = child_watched(child, drawing)
  child.stdin.on('error', () => undefined)
  child.stdin.end(JSON.stringify(input))
  return await result
}

type Read<T> = { readonly value: T } | { readonly problem: string }

function json_read(file: string, bytes_max: number, what: string): Read<unknown> {
  if (file === '') return { problem: `The ${what} cannot be read.` }

  const read = file_read_bounded(file, bytes_max)

  if (read.kind === 'too_large') return { problem: `Keep the ${what} to ${bytes_max} bytes.` }

  if (read.kind === 'unreadable') return { problem: `The ${what} cannot be read.` }

  try {
    return { value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(read.bytes)) }
  } catch {
    return { problem: `The ${what} is not JSON.` }
  }
}

const is_record = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && typeof (value as Json).id === 'string'

// The scene's records with the edit laid over them as the board would write it, or what is
// wrong. The edit is read and filled by the board's own code (`native_edit_fill.ts`): what an
// add leaves out takes tldraw's default, an update keeps what it does not name, and only the
// placeholder ids stay as written.
async function records_laid(scene: unknown, edit: Json | null): Promise<Read<Map<string, Json>>> {
  const records = (scene as Json | null)?.records

  if (!Array.isArray(records)) {
    return { problem: 'The scene file has no records: give the file whiteboard-scene wrote.' }
  }

  const held = new Map(records.filter(is_record).map((record) => [record.id, worded(record)]))

  if (edit === null) return { value: held }

  // Match whiteboard-edit: omitted adds/updates/deletes default to empty lists.
  const normalized =
    typeof edit === 'object' && !Array.isArray(edit)
      ? { adds: [], updates: [], deletes: [], ...edit }
      : edit
  const parsed = scene_request_parse(normalized)

  if (!parsed.ok) {
    return { problem: `whiteboard-edit would refuse the edit file: ${parsed.errors.join('; ')}.` }
  }

  const { request } = parsed
  const documents = new Map(
    [...held].map(([id, state]) => [id, { state: state as SceneRecord, lastChangedClock: 0 }]),
  )
  const view: RoomView = {
    room_epoch: 'script-try',
    clock: 0,
    document_clock: 0,
    documents,
    tombstones: new Map(),
  }
  const filled = edit_filled(view, request, await edit_defaults_load())

  for (const { id } of request.deletes) {
    if (!held.delete(id)) return { problem: `The edit deletes ${id}, not in the scene.` }
  }

  for (const { record } of filled.updates) {
    if (!held.has(record.id)) return { problem: `The edit updates ${record.id}, not in the scene.` }

    held.set(record.id, worded(record as Json))
  }

  for (const record of filled.adds) held.set(record.id, worded(record as Json))

  assert(held.size <= records.length + request.adds.length, 'an edit adds only its adds')
  return { value: held }
}

type Program = { readonly source: string; readonly sketch: Sketch | null }

// The program to run: the source the agent wrote, in its edit file or a file of its own. Never
// a script or sketch that is only in the scene.
function program_read(edit: Json | null, shape: string, file: string | undefined): Read<Program> {
  const adds = Array.isArray(edit?.adds) ? edit.adds : []
  const updates = Array.isArray(edit?.updates) ? edit.updates : []
  const written = [...adds, ...updates.map((u: Json) => u?.record)]
  const carried = written.find((record) => is_record(record) && record.id === shape)
  let override: string | undefined

  if (file !== undefined) {
    const read = file === '' ? { kind: 'unreadable' as const }
      : file_read_bounded(file, script_source_bytes_max)
    if (read.kind !== 'read') {
      return { problem: `--source is a file of at most ${script_source_bytes_max} bytes.` }
    }
    override = new TextDecoder('utf-8').decode(read.bytes)
  }

  if (sketch_present(carried?.meta)) {
    const raw = (carried.meta as { sketch?: Record<string, unknown> }).sketch
    const meta = override !== undefined && raw && typeof raw === 'object'
      ? { sketch: { ...raw, source: override } }
      : carried.meta
    const checked = sketch_check(meta)
    if (!checked.ok) return { problem: `${shape} ${checked.error}.` }
    return { value: { source: checked.sketch.source, sketch: checked.sketch } }
  }

  const source = override ?? script_read(carried?.meta)?.source
  if (source === undefined) {
    const why = "a script in the scene file may be anyone's, and is not run here"
    return { problem: `${shape} carries no script in the edit file. Give it, or --source: ${why}.` }
  }
  return script_read({ script: { source } }) === null
    ? { problem: 'The program is empty.' }
    : { value: { source, sketch: null } }
}

function sketch_validate(drawing: Drawing, owner: string, sketch: Sketch): string | null {
  if (sketch.roles.has(owner)) return `${owner} meta.sketch.roles cannot include its own id.`
  const needs_unlocked = sketch.writable.size > 0
  for (const id of [owner, ...sketch.roles.keys()]) {
    const lineage = drawing.lineage(id)
    if (!lineage.length || Drawing.page_of(drawing.records, id) !== drawing.page) {
      return `${id} in meta.sketch is missing or on another page.`
    }
    for (const member of lineage) {
      const rec = drawing.records.get(member)
      if (!rec || shape_is_guest(rec)) return `${id} in meta.sketch is a guest shape.`
      if (needs_unlocked && rec.isLocked === true) {
        return `${id} in meta.sketch is locked while writable roles are set.`
      }
    }
  }
  return null
}

const phases = ['start', 'move', 'end', 'cancel']

function tap_valid(value: unknown): value is TapTouch {
  if (typeof value === 'string') return true
  const obj = value as Json | null
  const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n)
  return (
    obj !== null &&
    typeof obj === 'object' &&
    typeof obj.id === 'string' &&
    finite(obj.x) &&
    finite(obj.y) &&
    Object.keys(obj).length === 3
  )
}

function touch_valid(value: unknown, seconds: number): value is Touch {
  const touch = value as Json | null
  const drag = touch?.drag as Json | null | undefined
  const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n)

  if (touch === null || typeof touch !== 'object' || !finite(touch.at)) return false

  if (touch.at < 0 || touch.at > seconds || Object.keys(touch).length !== 2) return false

  if (tap_valid(touch.tap)) return true

  return (
    drag !== null &&
    typeof drag === 'object' &&
    typeof drag.id === 'string' &&
    phases.includes(drag.phase) &&
    finite(drag.x) &&
    finite(drag.y)
  )
}

function quick_tap_read(spec: string | undefined, seconds: number): Read<Touch | null> {
  if (spec === undefined) return { value: null }
  const at = Math.min(0.1, seconds / 2)
  const split = spec.lastIndexOf('@')
  if (split > 0) {
    const id = spec.slice(0, split)
    const parts = spec.slice(split + 1).split(',').map(Number)
    if (parts.length !== 2 || !parts.every(Number.isFinite) || !id) {
      return { problem: '--tap takes <id-or-role> or <id-or-role>@<x>,<y>.' }
    }
    return { value: { at, tap: { id, x: parts[0]!, y: parts[1]! } } }
  }
  if (!spec.trim()) return { problem: '--tap takes <id-or-role> or <id-or-role>@<x>,<y>.' }
  return { value: { at, tap: spec } }
}

function touches_read(file: string | undefined, seconds: number): Read<Touch[]> {
  if (file === undefined) return { value: [] }

  const read = json_read(file, touches_file_bytes_max, 'touches file')

  if ('problem' in read) return read

  const list = read.value

  if (!Array.isArray(list) || list.length > touches_max) {
    return { problem: `The touches file is a list of at most ${touches_max}.` }
  }

  const wrong = list.findIndex((touch) => !touch_valid(touch, seconds))

  if (wrong >= 0) {
    const shapes = `{"at": s, "tap": id | {id, x, y}} or {"at": s, "drag": {id, phase, x, y}}`
    return { problem: `Touch ${wrong + 1} is not ${shapes}, at 0 to ${seconds} s.` }
  }

  return { value: list as Touch[] }
}

type Asked = {
  scene?: string
  edit?: string
  shape?: string
  source?: string
  touches?: string
  tap?: string
  seconds?: string
}

type Given = {
  drawing: Drawing
  source: string
  sketch: Sketch | null
  touches: Touch[]
  seconds: number
}

// The files an agent gave, read and checked, or what is wrong with them.
async function given_read(asked: Asked): Promise<Read<Given>> {
  const seconds = asked.seconds === undefined ? try_seconds_default : Number(asked.seconds)

  if (!(seconds > 0 && seconds <= try_seconds_max)) {
    return { problem: `--seconds is more than 0 and at most ${try_seconds_max}.` }
  }

  if (asked.scene === undefined || asked.shape === undefined) {
    return { problem: 'Name the scene with --scene <file> and the script shape with --shape <id>.' }
  }

  const scene = json_read(asked.scene, scene_file_bytes_max, 'scene file')
  const edit = asked.edit !== undefined
    ? json_read(asked.edit, native_edit_bytes_max, 'edit file')
    : null

  if ('problem' in scene) return scene

  if (edit && 'problem' in edit) return edit

  const written = edit ? (edit.value as Json | null) : null
  const laid = await records_laid(scene.value, written)
  if ('problem' in laid) return laid

  const program = program_read(written, asked.shape, asked.source)
  const touches = touches_read(asked.touches, seconds)
  const quick = quick_tap_read(asked.tap, seconds)

  if ('problem' in program) return program
  if ('problem' in touches) return touches
  if ('problem' in quick) return quick

  const page = Drawing.page_of(laid.value, asked.shape)
  if (page === null) return { problem: `${asked.shape} is no shape on a page of the drawing.` }

  const shape = laid.value.get(asked.shape)!
  const meta = program.value.sketch
    ? shape.meta
    : { ...shape.meta, script: { source: program.value.source } }
  laid.value.set(asked.shape, { ...shape, meta })
  const drawing = new Drawing(laid.value, page)

  if (program.value.sketch) {
    const problem = sketch_validate(drawing, asked.shape, program.value.sketch)
    if (problem !== null) return { problem }
  }

  const all_touches = quick.value ? [quick.value, ...touches.value] : touches.value
  if (all_touches.length > touches_max) {
    return { problem: `A try takes at most ${touches_max} touches, counting --tap.` }
  }
  return {
    value: {
      drawing,
      source: program.value.source,
      sketch: program.value.sketch && drawing.sketch_gathered(program.value.sketch, asked.shape),
      touches: all_touches,
      seconds,
    },
  }
}

const try_help = 'yink script-try --help'

export async function script_try_main(args: string[]): Promise<number> {
  const mode: OutputMode = args.includes('--json')
    ? 'json'
    : args.includes('--quiet') || args.includes('-q')
      ? 'quiet'
      : 'human'
  const text = { type: 'string' } as const
  const flag = { type: 'boolean' } as const
  const options = {
    scene: text, edit: text, shape: text, source: text, touches: text, tap: text, seconds: text,
    json: flag, quiet: { ...flag, short: 'q' }, help: { ...flag, short: 'h' },
  } as const
  let asked: Asked

  try {
    asked = parseArgs({ args, options, allowPositionals: false, strict: true }).values
  } catch (error) {
    return outcome_print(usage(message_of(error).replace(/\.?$/, '.')), mode)
  }

  const given = await given_read(asked)

  if ('problem' in given) return outcome_print(usage(given.problem), mode)

  const { drawing, source, sketch, touches, seconds } = given.value
  const tried = await script_try(drawing, source, touches, seconds, sketch)
  return outcome_print(tried_outcome(tried, args), mode)
}

function tried_outcome(tried: Tried, args: readonly string[]): Outcome {
  const { summary } = tried
  const kinds = Object.entries(summary.calls).map(([kind, count]) => `${kind} ${count}`)
  const ending = { end: ' It called board.end().', failed: '', none: '' }[summary.ended ?? 'none']
  const human =
    `Ran ${summary.seconds} s: ${kinds.join(', ') || 'no calls'}; ` +
    `${summary.poses_per_second} poses a second, ${summary.edits.kept} edits kept, ` +
    `${summary.refused} refused.${ending}`
  const data = { ...tried }

  if (summary.ended !== 'failed') {
    return success('script_tried', human, String(tried.calls.length), data)
  }

  const threw = String(tried.errors[0]?.message ?? 'an error').replace(/\.?$/, '.')
  const again = { action: 'run' as const, command: `yink script-try ${args.join(' ')}` }
  return failure('script_threw', `The program threw: ${threw}`, again, 1, data)
}

function usage(message: string): Outcome {
  return failure('usage_error', message, { action: 'fix_usage', command: try_help })
}

if (process.argv[2] === try_child_flag && import.meta.url.endsWith('.ts')) {
  void script_try_child()
}
