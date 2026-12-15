// A block on the canvas: a text shape whose meta says it is a range of a file
// (`src/shared/board_block.ts`). The shape stays tldraw's own, measured, selected, moved and
// edited as any text. Around it this draws a card, the path and the line numbers; over it, the
// same words coloured as the chat colours code. None of that is stored: it is derived from the
// shape each time it is drawn, here and in the picture an agent fetches.
//
// A long block is seen through a window (`src/shared/block_window.ts`). Then the shape is as
// tall as its window to the canvas too, so it is selected, hit, placed and pictured by what is
// seen, and only the lines in and near the window are painted. The canvas's own words are not
// laid out under a window: nothing of them would show, and a long text costs the most there.
// They return, every line, while the block is edited.

import { useEffect, useMemo, useRef, type CSSProperties, type ReactNode } from 'react'
import {
  DefaultFontFaces,
  getDisplayValues,
  renderHtmlFromRichTextForMeasurement,
  Rectangle2d,
  resolveLineHeightPx,
  TextShapeUtil,
  unsafe__withoutCapture,
  useColorMode,
  useValue,
  type Editor,
  type SvgExportContext,
  type TLGeometryOpts,
  type TLTextShape,
  type TLGeoShape,
  type GeoShapeUtil,
} from 'tldraw'
import { block_card, block_read, block_title, type Block } from '../shared/board_block'
import {
  window_first,
  window_slice,
  window_top_max_px,
  type Window,
} from '../shared/block_window'
import { block_scroll_to, block_top_px, block_window_of } from './block_scroll'
import type { CodeToken } from './chat_code'
import { code_lines, rich_lines } from './code_lines'
import './chat_message.css'
import './board_block.css'

// In a picture, the card and its shadow reach this far past the text on every side.
const overhang_px = 160

// Lines painted past each end of a window, so a scroll shows lines that are already there.
const lines_spare = 12

type Face = { family: string; size_px: number; line_px: number; color: string }

// A window and where it is. `scroll` moves it, on a screen; a picture has none.
type View = { shown: Window; top_px: number; scroll?: (top_px: number) => void }
type FaceProps = {
  block: Block
  rich_text: unknown
  width: number
  height: number
  face: Face
  numbered: boolean
  painted: boolean
  scale: number
  view: View | null
}

// Never hand another shape's marked or unfamiliar rich text to the
// formatter while calculating this one's bounds.
function plain_length(rich: TLTextShape['props']['richText']): number | null {
  if (rich.type !== 'doc' || rich.content.length !== 1) return null
  const p = rich.content[0] as { type?: string; content?: unknown[] } | null
  if (p?.type !== 'paragraph' || Object.keys(p).length !== 2) return null
  if (!Array.isArray(p.content) || p.content.length !== 1) return null
  const run = p.content[0] as { type?: string; text?: unknown } | null
  if (run?.type !== 'text' || Object.keys(run).length !== 2) return null
  return typeof run.text === 'string' && run.text.length > 0 ? run.text.length : null
}

const small_batch = 768
const mixed_batch = 1200
const mixed_letters_max = 256 * 1024

// The SDK measures both the words and the cards containing them. Preparing
// just the short words on a mixed page forced a layout after every card.
// Only batch the larger set when it covers most of the page.
export function label_batches(editor: Editor, parent: TLTextShape['parentId']) {
  const ids = editor.getSortedChildIdsForParent(parent)
  const short: TLTextShape[] = []
  const mixed: (TLTextShape | TLGeoShape)[] = []
  if (ids.length < 200) return { short, mixed }
  const sample = Math.min(ids.length, small_batch)
  const end = ids.length > mixed_batch ? sample : ids.length
  let cards = 0
  let letters = 0
  for (let n = 0; n < end; n++) {
    const shape = editor.getShape(ids[n]!)
    if (!shape || (shape.type !== 'text' && shape.type !== 'geo')) continue
    if (editor.isShapeHidden(shape)) continue
    const length = plain_length(shape.props.richText)
    if (length === null || length > 768) continue
    if (shape.type === 'text' && n < sample && length <= 128) short.push(shape)
    letters += length
    if (shape.type === 'geo') cards++
    mixed.push(shape)
  }
  const covered = cards >= 50 && mixed.length * 3 >= ids.length * 2
  if (ids.length > mixed_batch || !covered || letters > mixed_letters_max) mixed.length = 0
  if (short.length < 200 || short.length * 2 < sample) short.length = 0
  return { short, mixed }
}

export class SurfaceText extends TextShapeUtil {
  private readonly prepared = new Set<string>()

  // Only share DOM elements within this turn. The stock measurement still
  // reads the real rectangle every time and tracks changes to the font.
  override getMinDimensions(shape: TLTextShape) {
    const page = shape.parentId
    if (page.startsWith('page:') && !this.prepared.has(page)) {
      unsafe__withoutCapture(() => {
        if (page !== this.editor.getCurrentPageId()) return
        this.prepared.add(page)
        this.prepare_labels(shape)
      })
    }
    return super.getMinDimensions(shape)
  }

  private prepare_labels(first: TLTextShape) {
    const editor = this.editor
    type Options = Parameters<typeof editor.textMeasure.measureHtml>[1]
    const measure = editor.textMeasure as typeof editor.textMeasure & {
      prepareText?: (html: string, opts: Options) => void
    }
    if (!measure.prepareText) return
    const { short, mixed } = label_batches(editor, first.parentId)
    for (const shape of mixed.length ? mixed : short) {
      if (shape.type === 'geo') {
        const { richText, w, scale } = shape.props
        const geo = editor.getShapeUtil('geo') as GeoShapeUtil
        const dv = getDisplayValues(geo, shape)
        const html = renderHtmlFromRichTextForMeasurement(editor, richText)
        measure.prepareText(html, {
          lineHeight: dv.labelLineHeight,
          fontWeight: 'normal',
          fontStyle: 'normal',
          padding: '0px',
          fontFamily: dv.labelFontFamily,
          fontSize: dv.labelFontSize,
          minWidth: dv.labelMinWidth,
          maxWidth: Math.max(
            0,
            Math.ceil(dv.labelMinWidth + dv.labelExtraPadding),
            Math.ceil(w / scale - dv.labelPadding * 2),
          ),
        })
        continue
      }
      const { richText, w, autoSize } = shape.props
      const dv = getDisplayValues(this, shape)
      const html = renderHtmlFromRichTextForMeasurement(editor, richText)
      measure.prepareText(html, {
        lineHeight: dv.lineHeight,
        fontWeight: dv.fontWeight,
        fontStyle: dv.fontStyle,
        padding: '0px',
        fontFamily: dv.fontFamily,
        fontSize: dv.fontSize,
        maxWidth: autoSize ? null : Math.max(16, Math.floor(w)),
      })
    }
  }

  // A block's card lies outside the text the canvas measures, so it is never taken off the
  // screen by that measure alone.
  override canCull(shape: TLTextShape) {
    return block_read(shape.meta) === null && super.canCull(shape)
  }

  // Comments are set in italics, so a block asks for that face as well as the upright one.
  override getFontFaces(shape: TLTextShape) {
    const faces = super.getFontFaces(shape)
    const coloured = shape.props.font === 'mono' && block_read(shape.meta)?.language != null
    return coloured ? [...faces, DefaultFontFaces.tldraw_mono.italic.normal] : faces
  }

  // Seen through a window, a block is its window to the canvas: as wide as its text and as
  // tall as the rows in view.
  override getGeometry(shape: TLTextShape, opts: TLGeometryOpts) {
    const whole = super.getGeometry(shape, opts)
    const shown = block_window_of(this.editor, shape)

    if (shown === null) return whole

    return new Rectangle2d({
      x: whole.bounds.x,
      width: whole.bounds.w,
      height: shown.rows * shown.line_px * shape.props.scale,
      isFilled: true,
      isLabel: true,
    })
  }

  override component(shape: TLTextShape) {
    const stock = super.component(shape)
    const editor = this.editor
    const editing = useValue('block edited', () => editor.getEditingShapeId() === shape.id, [
      editor,
      shape.id,
    ])
    const mode = useColorMode()
    const block = block_read(shape.meta)
    const shown = editing ? null : block_window_of(editor, shape)
    const top_px = useValue(
      'block top',
      () => (shown === null ? 0 : block_top_px(shape.id, shown)),
      [shape.id, shown?.rows, shown?.lines_count, shown?.line_px],
    )

    if (block === null) return stock

    const painted = !editing && rich_lines(shape.props.richText) !== null
    const scroll = (to_px: number) => shown !== null && block_scroll_to(shape.id, to_px, shown)
    const view = shown === null ? null : { shown, top_px, scroll }
    return (
      <>
        <BlockFace {...this.face_props(shape, block, mode, shown)} painted={painted} view={view} />
        {shown === null && (
          <div className="board-block__stock" data-painted={painted}>
            {stock}
          </div>
        )}
      </>
    )
  }

  // A picture shows a window from its first line, so it is the size the canvas bounds it by.
  override toSvg(shape: TLTextShape, ctx: SvgExportContext) {
    const block = block_read(shape.meta)

    if (block === null) return super.toSvg(shape, ctx)

    // The export scales the whole shape itself, so the face is drawn at its own size.
    const shown = block_window_of(this.editor, shape)
    const props = this.face_props(shape, block, ctx.colorMode, shown)
    const view = shown === null ? null : { shown, top_px: 0 }
    const side_px = overhang_px * 2
    return (
      <foreignObject
        x={-overhang_px}
        y={-overhang_px}
        width={props.width + side_px}
        height={props.height + side_px}
        className="tl-export-embed-styles"
      >
        <div style={{ position: 'absolute', top: overhang_px, left: overhang_px }}>
          <BlockFace {...props} painted scale={1} view={view} />
        </div>
      </foreignObject>
    )
  }

  // The face, size and line the canvas sets this shape's words in, and the box it measured:
  // of all its lines, or of its window.
  private face_props(
    shape: TLTextShape,
    block: Block,
    mode: 'light' | 'dark',
    shown: Window | null,
  ) {
    const values = getDisplayValues(this, shape, mode)
    const { width, height } = this.getMinDimensions(shape)
    const face = {
      family: values.fontFamily,
      size_px: values.fontSize,
      line_px: resolveLineHeightPx(values.fontSize, values.lineHeight),
      color: values.color,
    }
    return {
      block,
      rich_text: shape.props.richText,
      width: Math.ceil(width),
      height: Math.ceil(shown === null ? height : shown.rows * shown.line_px),
      face,
      numbered: shape.props.autoSize,
      scale: shape.props.scale,
    }
  }
}

function BlockFace(props: FaceProps) {
  const { block, rich_text, width, height, face, numbered, painted, scale, view } = props
  const lines = useMemo(() => rich_lines(rich_text), [rich_text])
  const tokens = useMemo(
    () => (lines === null ? null : code_lines(lines.join('\n'), block.language)),
    [lines, block.language],
  )
  const count = lines?.length ?? 1
  const last = block.first + count - 1
  const all = view === null ? { from: 0, to: count } : null
  const { from, to } = all ?? window_slice(view!.top_px, view!.shown, lines_spare)
  const first = view === null ? 0 : window_first(view.top_px, view.shown)
  const style = {
    width,
    height,
    transform: `scale(${scale})`,
    fontFamily: face.family,
    fontSize: face.size_px,
    lineHeight: `${face.line_px}px`,
    color: face.color,
    '--block-digits': String(last).length,
    '--block-head': `${block_card.head_px}px`,
    '--block-pad': `${block_card.pad_px}px`,
    '--block-foot': `${block_card.foot_px}px`,
    '--block-gap': `${block_card.gutter_px}px`,
    '--block-min': `${block_card.min_px}px`,
  }

  // Shown whole, as when it is edited, a block says all its lines whatever window it keeps.
  const said = view === null ? { ...block, rows: null } : block
  const title = lines === null ? block.label : block_title(said, count, first)
  const body = (
    <>
      {numbered && lines !== null && <BlockNumbers first={block.first} from={from} to={to} />}
      {painted && tokens !== null && <BlockPaint tokens={tokens} from={from} to={to} />}
    </>
  )
  return (
    <div className="board-block" style={style as CSSProperties}>
      <div className="board-block__card">
        <div className="board-block__title">{title}</div>
      </div>
      {view === null ? (
        body
      ) : (
        <BlockWindow view={view} title={title} lift_px={from * view.shown.line_px - view.top_px}>
          {body}
        </BlockWindow>
      )}
    </div>
  )
}

type WindowProps = { view: View; title: string; lift_px: number; children: ReactNode }

// What a window shows: its lines, carried up by the scroll, fading at an end where more
// lines wait. It is named as the block is and, with the focus, scrolls by the keys.
function BlockWindow({ view, title, lift_px, children }: WindowProps) {
  const { shown, top_px, scroll } = view
  const element = useRef<HTMLDivElement>(null)
  const latest = useRef(view)
  latest.current = view
  const keyed = scroll !== undefined
  useEffect(() => {
    const node = element.current

    if (node === null || !keyed) return

    // Heard on the element itself: the canvas hears keys on its container, before React does.
    const keys = (event: KeyboardEvent) => {
      const to_px = key_scroll(event.key, latest.current)

      if (to_px === null || event.metaKey || event.ctrlKey || event.altKey) return

      event.preventDefault()
      event.stopPropagation()
      latest.current.scroll?.(to_px)
    }
    node.addEventListener('keydown', keys)
    return () => node.removeEventListener('keydown', keys)
  }, [keyed])
  return (
    <div
      ref={element}
      className="board-block__window"
      role="group"
      aria-label={title}
      tabIndex={keyed ? 0 : undefined}
      data-above={top_px > 0}
      data-below={top_px < window_top_max_px(shown)}
    >
      <div className="board-block__lines" style={{ transform: `translateY(${lift_px}px)` }}>
        {children}
      </div>
    </div>
  )
}

// Where a key takes a window, or null for a key that is not its own.
function key_scroll(key: string, { shown, top_px }: View): number | null {
  const page_px = (shown.rows - 1) * shown.line_px
  const moves: Record<string, number> = {
    ArrowDown: top_px + shown.line_px,
    ArrowUp: top_px - shown.line_px,
    PageDown: top_px + page_px,
    PageUp: top_px - page_px,
    Home: 0,
    End: window_top_max_px(shown),
  }
  return Object.hasOwn(moves, key) ? moves[key]! : null
}

type Rows = { from: number; to: number }

function BlockNumbers({ first, from, to }: Rows & { first: number }) {
  const numbers = useMemo(
    () => Array.from({ length: to - from }, (_, index) => first + from + index).join('\n'),
    [first, from, to],
  )
  return <div className="board-block__numbers">{numbers}</div>
}

function BlockPaint({ tokens, from, to }: Rows & { tokens: CodeToken[][] }) {
  const painted = useMemo(
    () =>
      tokens.slice(from, to).map((line, index) => (
        <p key={from + index}>
          {line.map((token, at) =>
            token.kind === 'plain' ? (
              token.text
            ) : (
              <span key={at} className={`chat-code__${token.kind}`}>
                {token.text}
              </span>
            ),
          )}
        </p>
      )),
    [tokens, from, to],
  )
  return <div className="board-block__paint">{painted}</div>
}
