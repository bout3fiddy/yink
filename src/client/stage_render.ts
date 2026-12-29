import { Box, type Editor, type TLPageId, type TLShape, type TLShapeId } from 'tldraw'
import { assert } from '../shared/assert'
import {
  area_valid,
  path_render,
  render_ask_read,
  render_id_pattern,
  render_margin_units,
  render_png_bytes_max,
  render_scale,
  render_settle_ms_max,
  render_shapes_listed_max,
  type RenderAnswer,
  type RenderRequest,
  type RenderShape,
} from '../shared/board_render'
import { board_query } from '../shared/board_session'
import { document_hash_pattern } from '../shared/constants'
import { document_hash } from '../shared/document_hash'
import { shape_is_guest } from '../shared/multiplayer'
import { block_card_box } from './block_reach'
import type { NativeViewChoice } from './native_view_choice'
import { page_write, reply_unused } from './page_generation'
import { bytes_base64 } from './picture_attach'
import { stage_lent_used } from './stage_lent'

type Answering = (request: RenderRequest) => void

const stages = new Map<string, Answering>()

export function render_heard(session: string, data: unknown): void {
  const { type, id, document_hash: hash, ...ask } = (data ?? {}) as Record<string, unknown>
  const asked = render_ask_read(ask)

  if (type !== 'render' || typeof id !== 'string' || !render_id_pattern.test(id)) return

  if (typeof hash !== 'string' || !document_hash_pattern.test(hash) || asked === null) return

  stage_lent_used()
  stages.get(session)?.({ ...asked, type, id, document_hash: hash })
}

export function render_start(editor: Editor, session: string, views: NativeViewChoice) {
  const answering: Answering = (request) => {
    const sent = picture_of(editor, views, request)
      .catch((): RenderAnswer => ({ error: 'render_failed' }))
      .then((answer) => answer_send(session, request.id, answer))
    void sent.catch(() => undefined)
  }
  stages.set(session, answering)
  return () => {
    if (stages.get(session) === answering) stages.delete(session)
  }
}

async function picture_of(
  editor: Editor,
  views: NativeViewChoice,
  request: RenderRequest,
): Promise<RenderAnswer> {
  const hash = await drawing_reached(editor, request.document_hash)
  const page = render_page(editor, request)

  if (page === null) return { error: 'nothing_there' }

  const layout = views.at_rest(() => {
    const named =
      'shapes' in request ? named_box(editor, page, request.shapes) : Box.From(request.area)

    if (!(named instanceof Box)) return named

    const inside = shapes_inside(editor, page, named)

    if (inside.length === 0) return { error: 'nothing_there' as const }

    return {
      named,
      ids: inside.map((shape) => shape.id),
      shapes: inside
        .slice(0, render_shapes_listed_max)
        .map((shape) => shape_listed(editor, shape)),
      shapes_count: inside.length,
    }
  })

  if (!('named' in layout)) return layout

  const scale = render_scale(layout.named)
  const options = {
    format: 'png' as const,
    background: true,
    padding: 0,
    pixelRatio: scale,
    bounds: layout.named,
    atRest: <T>(run: () => T) => views.at_rest(run),
  }
  const image = await views.at_rest(() => editor.toImage(layout.ids, options))
  const bytes = new Uint8Array(await image.blob.arrayBuffer())

  if (bytes.byteLength > render_png_bytes_max) return { error: 'render_failed' }

  return {
    document_hash: hash,
    bounds: box_plain(layout.named),
    scale,
    shapes: layout.shapes,
    shapes_count: layout.shapes_count,
    png: bytes_base64(bytes),
  }
}

function render_page(editor: Editor, request: RenderRequest): TLPageId | null {
  if ('shapes' in request) {
    const first = editor.getShape(request.shapes[0] as TLShapeId)
    return first === undefined ? editor.getCurrentPageId() : editor.getAncestorPageId(first)!
  }

  const named = request.page as TLPageId | undefined
  return named === undefined ? editor.getCurrentPageId() : (editor.getPage(named)?.id ?? null)
}

function named_box(editor: Editor, page: TLPageId, ids: readonly string[]): Box | RenderAnswer {
  const shapes = ids.map((id) => editor.getShape(id as TLShapeId))
  const missing = ids.filter((_, n) => {
    const shape = shapes[n]
    return shape === undefined || editor.getAncestorPageId(shape) !== page
  })

  if (missing.length > 0) return { error: 'unknown_shapes', missing }

  const shown = shapes.filter(
    (shape) => !shape_is_guest(shape!) && !editor.isShapeHidden(shape!),
  )
  const boxes = shown.map((shape) => drawn_box(editor, shape!)).filter((box) => box !== undefined)

  if (boxes.length === 0) return { error: 'nothing_there' }

  const box = Box.Common(boxes).expandBy(render_margin_units)
  assert(boxes.length > 0 && box.w > 0 && box.h > 0, 'named shapes have a box with room in it')

  return area_valid(box_plain(box)) ? box : { error: 'too_large' }
}

function shapes_inside(editor: Editor, page: TLPageId, box: Box): TLShape[] {
  return painted(editor, page).filter((shape) => {
    if (shape_is_guest(shape) || editor.isShapeHidden(shape)) return false
    const drawn = drawn_box(editor, shape)
    return (
      drawn !== undefined &&
      drawn.minX <= box.maxX &&
      drawn.maxX >= box.minX &&
      drawn.minY <= box.maxY &&
      drawn.maxY >= box.minY
    )
  })
}

function painted(editor: Editor, parent: TLPageId | TLShapeId, into: TLShape[] = []): TLShape[] {
  for (const id of editor.getSortedChildIdsForParent(parent)) {
    const shape = editor.getShape(id)

    if (shape === undefined) continue

    into.push(shape)
    painted(editor, id, into)
  }

  return into
}

function drawn_box(editor: Editor, shape: TLShape): Box | undefined {
  return block_card_box(editor, shape) ?? editor.getShapePageBounds(shape)
}

function shape_listed(editor: Editor, shape: TLShape): RenderShape {
  const box = drawn_box(editor, shape)!
  return { id: shape.id, type: shape.type, ...box_plain(box) }
}

function box_plain(box: Box) {
  const rounded = (value: number) => Math.round(value * 1000) / 1000
  return { x: rounded(box.x), y: rounded(box.y), w: rounded(box.w), h: rounded(box.h) }
}

function document_records(editor: Editor) {
  const types = editor.store.scopedTypes.document
  return editor.store.allRecords().filter((record) => types.has(record.typeName))
}

function drawing_reached(editor: Editor, hash: string): Promise<string> {
  const now = () => document_hash(document_records(editor))

  if (now() === hash) return Promise.resolve(hash)

  return new Promise((resolve) => {
    const done = (reached: string) => {
      stop()
      window.clearTimeout(timer)
      resolve(reached)
    }
    const stop = editor.store.listen(() => now() === hash && done(hash), { scope: 'document' })
    const timer = window.setTimeout(() => done(now()), render_settle_ms_max)
  })
}

async function answer_send(session: string, id: string, answer: RenderAnswer): Promise<void> {
  const query = `${board_query(session)}&request=${id}`
  const response = await page_write(`${path_render}?${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(answer),
  })
  reply_unused(response)
}
