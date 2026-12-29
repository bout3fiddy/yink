import {
  Box,
  Mat,
  atom,
  isShapeId,
  react,
  type Atom,
  type Editor,
  type MatModel,
  type TLShape,
  type TLShapeId,
  type VecLike,
} from 'tldraw'
import { assert } from '../shared/assert'
import type { Pose } from '../shared/board_script'

export type Poses = ReadonlyMap<string, Pose>

const moved_atoms = new WeakMap<Editor, Atom<ReadonlySet<string>>>()

function moved_of(editor: Editor): Atom<ReadonlySet<string>> {
  const held = moved_atoms.get(editor)

  if (held !== undefined) return held

  const made = atom<ReadonlySet<string>>('script shapes moved', new Set())
  moved_atoms.set(editor, made)
  return made
}

export const pose_holds = (editor: Editor, id: string) => moved_of(editor).get().has(id)

function lineage(editor: Editor, shape: TLShape): TLShape[] {
  const found: TLShape[] = []

  for (let next: TLShape | undefined = shape; next !== undefined; ) {
    found.push(next)
    next = isShapeId(next.parentId) ? editor.getShape(next.parentId) : undefined
  }

  assert(found[0] === shape, 'a shape is first in its own lineage')
  return found
}

const sides = (scale: Pose['scale']) =>
  scale === undefined ? { x: 1, y: 1 } : typeof scale === 'number' ? { x: scale, y: scale } : scale

function placed(editor: Editor, poses: Poses, shape: TLShape): Mat {
  let at = Mat.Identity()

  for (const next of lineage(editor, shape)) {
    const pose = poses.get(next.id)
    const { x = next.x, y = next.y, rotation = next.rotation } = pose ?? {}
    const stretch = sides(pose?.scale)
    const own = Mat.Identity().translate(x, y).rotate(rotation).scale(stretch.x, stretch.y)
    at = Mat.Compose(own, at)
  }

  return at
}

const faded = (editor: Editor, poses: Poses, shape: TLShape) =>
  lineage(editor, shape).reduce((shown, next) => shown * (poses.get(next.id)?.opacity ?? 1), 1)

const determinant = (m: MatModel) => m.a * m.d - m.b * m.c

type Paint = {
  readonly moved: Mat
  readonly rotation: number
  readonly x: number
  readonly y: number
  readonly at: Mat
}

function paint_of(editor: Editor, poses: Poses, shape: TLShape): Paint {
  const drawn = editor.getShapePageTransform(shape)
  const asked = Mat.Compose(Mat.Inverse(drawn), placed(editor, poses, shape))
  const x_side = Math.hypot(asked.a, asked.b)
  const flat_x = x_side === 0
  const rotation = flat_x ? Math.atan2(-asked.c, asked.d) : Math.atan2(asked.b, asked.a)
  const y_side = flat_x ? Math.hypot(asked.c, asked.d) : determinant(asked) / x_side
  const turned = Mat.Compose(Mat.Translate(asked.e, asked.f), Mat.Rotate(rotation))
  const moved = Mat.Compose(drawn, turned, Mat.Inverse(drawn))
  const at = Mat.Compose(drawn, turned, Mat.Scale(x_side, y_side))
  assert(Number.isFinite(rotation), 'a painted turn is a number')
  assert(Math.abs(determinant(moved) - 1) < 1e-6, 'a move and turn of the page keeps its size')
  return { moved, rotation, x: x_side, y: y_side, at }
}

const moved_by = (editor: Editor, poses: Poses, shape: TLShape) =>
  Mat.Compose(paint_of(editor, poses, shape).at, Mat.Inverse(editor.getShapePageTransform(shape)))

const painted_at = (editor: Editor, poses: Poses, shape: TLShape) =>
  paint_of(editor, poses, shape).at

const flat = (m: MatModel) => Math.abs(determinant(m)) < 1e-12
const unit = (value: number) => Math.abs(value - 1) < 1e-9

const same = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id))

type Inner = { readonly element: HTMLElement | SVGElement; readonly from: VecLike }
type Elements = { readonly outer: HTMLElement[]; readonly inner: Inner[] }

const styled = (element: Element) =>
  element instanceof HTMLElement || element instanceof SVGElement

function inner_of(element: Element): Inner {
  assert(styled(element), 'what is stretched has a style')
  const [x = 0, y = 0] = getComputedStyle(element).transformOrigin.split(' ').map(parseFloat)
  const placed = element instanceof HTMLElement
  const from = { x: x + (placed ? element.offsetLeft : 0), y: y + (placed ? element.offsetTop : 0) }
  return { element: element as HTMLElement | SVGElement, from }
}

function painting({ outer, inner }: Elements, paint: Paint, opacity: number): void {
  const { moved, rotation, x, y } = paint
  const stretched = !unit(x) || !unit(y)

  for (const { style } of outer) {
    style.translate = `${moved.e}px ${moved.f}px`
    style.rotate = `${rotation}rad`
    style.filter = opacity === 1 ? '' : `opacity(${opacity})`
  }

  for (const { element, from } of inner) {
    element.style.scale = stretched ? `${x} ${y}` : ''
    element.style.translate = stretched ? `${(x - 1) * from.x}px ${(y - 1) * from.y}px` : ''
  }
}

function unpainted({ outer, inner }: Elements): void {
  for (const { style } of outer) style.translate = style.rotate = style.filter = ''

  for (const { element } of inner) element.style.translate = element.style.scale = ''
}

export class ShapePoses {
  private readonly shown = atom<Poses>('script poses', new Map())

  set(poses: Poses): void {
    if (poses.size > 0 || this.shown.get().size > 0) this.shown.set(poses)
  }

  moved(editor: Editor): ReadonlySet<string> {
    return moved_of(editor).get()
  }

  opacity(editor: Editor, id: string): number {
    const shape = editor.getShape(id as TLShapeId)
    if (shape === undefined) return 0
    return lineage(editor, shape).reduce(
      (shown, next) => shown * next.opacity * (this.shown.get().get(next.id)?.opacity ?? 1),
      1,
    )
  }

  box(editor: Editor, id: string): Box | undefined {
    const shape = editor.getShape(id as TLShapeId)

    if (shape === undefined || !pose_holds(editor, id)) {
      return editor.getShapePageBounds(id as TLShapeId)
    }

    const corners = editor.getShapeGeometry(shape).boundsVertices
    return Box.FromPoints(painted_at(editor, this.shown.get(), shape).applyToPoints(corners))
  }

  within(editor: Editor, id: string, point: VecLike): { x: number; y: number } {
    const parent = editor.getShapeParent(id as TLShapeId)
    const poses = this.shown.get()
    const shown = parent === undefined ? Mat.Identity() : painted_at(editor, poses, parent)
    const at = parent !== undefined && flat(shown) ? editor.getShapePageTransform(parent) : shown
    const { x, y } = Mat.applyToPoint(Mat.Inverse(at), point)
    return { x, y }
  }

  at(editor: Editor, point: VecLike, margin: number, ids: ReadonlySet<string>): string | null {
    const named = new Map<TLShapeId, string>()

    for (const id of ids) {
      if (editor.getShape(id as TLShapeId) === undefined) continue

      for (const inner of editor.getShapeAndDescendantIds([id as TLShapeId])) named.set(inner, id)
    }

    const front_first = named.size === 0 ? [] : [...editor.getCurrentPageShapesSorted()].reverse()

    for (const shape of front_first) {
      const id = named.get(shape.id)

      if (id === undefined || shape.type === 'group' || editor.isShapeHidden(shape)) continue

      if (this.opacity(editor, shape.id) <= 0) continue

      const by = moved_by(editor, this.shown.get(), shape)

      if (flat(by)) continue

      const under = Mat.applyToPoint(Mat.Inverse(by), point)

      if (editor.isPointInShape(shape, under, { hitInside: true, margin })) return id
    }

    return null
  }

  attach(editor: Editor): () => void {
    const layer = editor.getContainer().querySelector('.tl-shapes')
    const moved = moved_of(editor)
    const painted = new Map<string, Elements>()
    assert(layer !== null, 'the canvas has a layer of shapes')
    const found = (id: string): Elements => {
      const at = `:scope > [data-shape-id="${CSS.escape(id)}"]`
      const outer = [...layer.querySelectorAll<HTMLElement>(at)]
      const inner = outer.flatMap((element) => [...element.children].filter(styled).map(inner_of))
      return { outer, inner }
    }
    const paint = () => {
      const poses = this.shown.get()

      for (const [id, elements] of painted) {
        if (moved.get().has(id)) continue

        unpainted(elements)
        painted.delete(id)
      }

      for (const id of moved.get()) {
        const shape = editor.getShape(id as TLShapeId)

        if (shape === undefined) continue

        const elements = painted.get(id) ?? found(id)
        painted.set(id, elements)
        painting(elements, paint_of(editor, poses, shape), faded(editor, poses, shape))
      }
    }

    const remade = new MutationObserver((changes) => {
      const shapes = changes.some(({ target }) => target === layer || target.parentNode === layer)

      if (!shapes) return

      painted.clear()
      paint()
    })
    const unwatch = react('script shapes moved', () => {
      const posed = [...this.shown.get().keys()] as TLShapeId[]
      const ids = editor.getShapeAndDescendantIds(posed.filter((id) => editor.getShape(id)))

      if (same(ids, moved.get())) return

      moved.set(ids)
      remade.disconnect()

      if (ids.size > 0) remade.observe(layer, { childList: true, subtree: true })
    })
    const unpaint = react('script poses', paint)
    return () => {
      this.set(new Map())
      unpaint()
      unwatch()
      remade.disconnect()
    }
  }
}
