// What a hand does on a canvas, as the records it puts and removes: the same as tldraw's own tools
// and menus leave behind, without the screen they are used on.

import { shape_as_guest } from '../../shared/multiplayer'
import { pick } from '../outside/chance'
import type { Prng } from '../prng'
import { kind_records } from './kinds'
import type { RecordLike } from './ledger'
import type { Pen } from './pen'

export type Drawn = { readonly put: RecordLike[]; readonly remove: string[] }
// Words with a mark in them, of a kind, for a place of a certain length.
export type Words = (kind: 'shape' | 'page name', length_max: number) => string

type Props = Record<string, unknown>
type Shape = RecordLike & { type: string; parentId: string; index: string; props: Props }

const colors = ['black', 'blue', 'red', 'green', 'grey', 'orange', 'violet', 'white'] as const
const sizes = ['s', 'm', 'l', 'xl'] as const
const fills = ['none', 'semi', 'solid', 'pattern'] as const
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'

export function id_make(prng: Prng, kind: string): string {
  let id = ''
  while (id.length < 21) id += letters[prng.below(letters.length)]
  return `${kind}:${id}`
}

const at = (prng: Prng) => Math.round((prng.fraction() * 4000 - 2000) * 100) / 100

export function rich(text: string, href = '') {
  const marks = href === '' ? {} : { marks: [{ type: 'link', attrs: {
    href, target: '_blank', rel: 'noopener noreferrer nofollow', class: null,
  } }] }
  const content = text.split('\n').map((line) => line === '' ? { type: 'paragraph' }
    : { type: 'paragraph', content: [{ type: 'text', text: line, ...marks }] })
  return { type: 'doc', content }
}

export class Canvas {
  readonly records: Map<string, RecordLike>
  readonly page: string
  private last: string | null = null

  constructor(
    readonly pen: Pen,
    readonly prng: Prng,
    readonly words: Words,
    // Only what the person may do, as in a calm moment.
    readonly rightly = false,
  ) {
    this.records = pen.records()
    const pages = this.pages()
    this.page = pages.find(({ id }) => id === pen.shown)?.id ?? pages[0]?.id ?? 'page:page'
    pen.shown = this.page
  }

  pages(): RecordLike[] {
    return [...this.records.values()].filter(({ typeName }) => typeName === 'page')
      .sort((a, b) => String(a.index) < String(b.index) ? -1 : 1)
  }

  // Now and then what another page is called.
  page_name(): string {
    const { prng } = this
    return prng.chance(0.2) ? String(pick(prng, this.pages())?.name ?? 'Page 1')
      : this.words('page name', 60)
  }

  // Now and then an address, which nobody reads who does not look for it.
  address(): string {
    if (!this.prng.chance(0.12)) return ''
    return `https://a.example/${/zq[0-9a-z]{8}/.exec(this.words('shape', 60))?.[0] ?? ''}`
  }

  rich(length_max: number): ReturnType<typeof rich> {
    return rich(this.words('shape', length_max), this.address())
  }

  // The shapes on the page it shows, those in a group or frame left out.
  shapes(parent = this.page): Shape[] {
    return [...this.records.values()].filter((record): record is Shape =>
      record.typeName === 'shape' && record.parentId === parent)
      .sort((a, b) => a.index < b.index ? -1 : 1)
  }

  // Some of the shapes there, as a hand picks them: often a guest's own only.
  some(count_max: number): Shape[] {
    const { guest } = this.pen
    const own = guest !== null && (this.rightly || this.prng.chance(0.8))
    const all = this.shapes().filter(({ meta }) =>
      !own || (meta as { guest?: { id: string } }).guest?.id === guest.id)
    if (all.length === 0) return []
    const from = this.prng.below(all.length)
    return all.slice(from, from + this.prng.between(1, count_max))
  }

  // What goes with a shape when it goes: all in it, and what ties arrows to any of it. The ties
  // go first, as in tldraw's editor.
  with_all_in(ids: readonly string[]): string[] {
    const gone = new Set(ids)
    let before = -1
    while (before !== gone.size) {
      before = gone.size
      for (const record of this.records.values()) {
        const holder = record.typeName === 'shape' ? [record.parentId]
          : record.typeName === 'binding' ? [record.fromId, record.toId] : []
        if (!holder.some((id) => gone.has(id as string))) continue
        gone.add(record.id)
        // A real page gives an arrow that loses a shape an end of its own, reckoned from how it is
        // drawn, which nothing here knows. So the arrow goes too, where it is theirs to erase.
        if (record.typeName === 'binding' && this.pen.guest === null) {
          gone.add(record.fromId as string)
        }
      }
    }
    const tie = (id: string) => Number(id.startsWith('binding:'))
    return [...gone].filter((id) => this.records.has(id)).sort((a, b) => tie(b) - tie(a))
  }

  index_next(parent = this.page): string {
    const top = this.last ?? this.shapes(parent).at(-1)?.index ?? null
    return this.last = this.pen.tools.index_above(top)
  }

  // A guest's bears their name, and nothing that runs.
  shape(type: string, props: Props, given: Partial<Shape> = {}): Shape {
    const { prng, pen } = this
    const shape = {
      id: id_make(prng, 'shape'), typeName: 'shape', type, x: at(prng), y: at(prng), rotation: 0,
      index: this.index_next(), parentId: this.page, isLocked: false, opacity: 1, meta: {},
      ...given, props,
    }
    return pen.guest === null ? shape : shape_as_guest(shape, pen.guest)
  }
}

const text_props = { font: 'draw', align: 'middle', verticalAlign: 'middle', growY: 0 }

export function stroke_points(prng: Prng, count: number) {
  const points = [{ x: 0, y: 0, z: 0.5 }]
  while (points.length < count) {
    const { x, y } = points.at(-1)!
    points.push({
      x: Math.round((x + prng.fraction() * 20 - 8) * 10) / 10,
      y: Math.round((y + prng.fraction() * 20 - 10) * 10) / 10, z: 0.5,
    })
  }
  return points
}

export function stroke(canvas: Canvas, count: number, given: Partial<Shape> = {}): Shape {
  const { prng, pen } = canvas
  const type = prng.chance(0.85) ? 'draw' : 'highlight'
  const path = pen.tools.points_pack(stroke_points(prng, count))
  return canvas.shape(type, {
    segments: [{ type: 'free', path }], color: pick(prng, colors), size: pick(prng, sizes),
    isComplete: false, isPen: pen.browser.kind === 'ipad', scale: 1, scaleX: 1, scaleY: 1,
    ...(type === 'draw' && { fill: 'none', dash: 'draw', isClosed: false }),
  }, given)
}

const made: ((canvas: Canvas) => Shape)[] = [
  (canvas) => stroke(canvas, canvas.prng.between(1, 60)),
  (canvas) => canvas.shape('geo', {
    ...text_props, url: canvas.address(),
    w: canvas.prng.between(1, 600), h: canvas.prng.between(1, 400),
    geo: pick(canvas.prng, ['rectangle', 'ellipse', 'diamond', 'cloud', 'check-box']),
    dash: 'draw', scale: 1, flipX: false, flipY: false, color: pick(canvas.prng, colors),
    labelColor: 'black', fill: pick(canvas.prng, fills), size: 'm',
    richText: canvas.prng.chance(0.7) ? canvas.rich(300) : rich(''),
  }),
  (canvas) => canvas.shape('note', {
    ...text_props, url: canvas.address(), color: pick(canvas.prng, colors),
    size: 'm', fontSizeAdjustment: 1, scale: 1,
    labelColor: 'black', textLastEditedBy: null, richText: canvas.rich(300),
  }),
  (canvas) => canvas.shape('text', {
    color: pick(canvas.prng, colors), size: 'm', w: 200, font: 'draw', textAlign: 'start',
    autoSize: true, scale: 1, richText: canvas.rich(2000),
  }),
  (canvas) => canvas.shape('frame', {
    w: 320, h: 180, name: canvas.words('shape', 60), color: 'black',
  }),
  (canvas) => {
    const second = canvas.pen.tools.index_above('a1')
    return canvas.shape('line', {
      dash: 'draw', size: 'm', color: 'black', spline: 'line', scale: 1, points: {
        a1: { id: 'a1', index: 'a1', x: 0, y: 0 },
        [second]: { id: second, index: second, x: at(canvas.prng), y: at(canvas.prng) },
      },
    })
  },
]

function arrow(canvas: Canvas): Drawn {
  const { prng } = canvas
  const line = canvas.shape('arrow', {
    kind: pick(prng, ['arc', 'elbow']), elbowMidPoint: 0.5, dash: 'draw', size: 'm',
    fill: 'none', color: 'black', labelColor: 'black', bend: 0, start: { x: 0, y: 0 },
    end: { x: at(prng), y: at(prng) }, arrowheadStart: 'none', arrowheadEnd: 'arrow',
    richText: prng.chance(0.3) ? canvas.rich(100) : rich(''), labelPosition: 0.5,
    font: 'draw', scale: 1,
  })
  const ties = canvas.shapes().slice(-2).map((shape, end) => ({
    id: id_make(prng, 'binding'), typeName: 'binding', type: 'arrow', fromId: line.id,
    toId: shape.id, meta: {}, props: {
      terminal: end === 0 ? 'start' : 'end', isPrecise: false, isExact: false, snap: 'none',
      normalizedAnchor: { x: 0.5, y: 0.5 },
    },
  }))
  return { put: [line, ...ties], remove: [] }
}

const changed = (shapes: Shape[], change: (shape: Shape) => Partial<Shape>): Drawn =>
  ({ put: shapes.map((shape) => ({ ...shape, ...change(shape) })), remove: [] })

// What a guest's page has no way to do.
export const not_for_guests = new Set([
  'put in a frame', 'a page more', 'a page renamed', 'a page deleted',
])

// Each gives what is put and removed at once. Nothing, when there is nothing to do it to.
export const deeds: Record<string, [number, (canvas: Canvas) => Drawn]> = {
  'a shape': [8, (canvas) => ({ put: [pick(canvas.prng, made)(canvas)], remove: [] })],
  'an arrow': [1.5, arrow],
  'many at once': [0.7, (canvas) => {
    const count = canvas.prng.between(2, canvas.prng.chance(0.2) ? 200 : 25)
    return { put: Array.from({ length: count }, () => pick(canvas.prng, made)(canvas)), remove: [] }
  }],
  'one of Yink’s own kinds': [1.5, (canvas) =>
    ({ put: kind_records(canvas, at(canvas.prng), at(canvas.prng)), remove: [] })],
  'copied': [1, (canvas) => ({
    put: canvas.some(1).filter(({ type }) => type !== 'group' && type !== 'frame')
      .map((shape) => canvas.shape(shape.type, shape.props, { meta: shape.meta })), remove: [],
  })],
  'moved': [4, (canvas) => changed(canvas.some(4), () => (
    { x: at(canvas.prng), y: at(canvas.prng) }))],
  'turned': [0.5, (canvas) => changed(canvas.some(2), () => (
    { rotation: canvas.prng.fraction() * 6 }))],
  'restyled': [1.5, (canvas) => changed(canvas.some(4), ({ props, opacity }) => (
    'color' in props ? { props: { ...props, color: pick(canvas.prng, colors) } }
      : { opacity: opacity === 1 ? 0.5 : 1 }))],
  'reworded': [3, (canvas) => changed(canvas.some(6).filter(({ props }) => 'richText' in props)
    .slice(0, 1), ({ props }) => (
    { props: { ...props, richText: canvas.rich(300) } }))],
  'resized': [1, (canvas) => changed(canvas.some(3).filter(({ props }) => 'h' in props),
    ({ props }) => ({ props: { ...props, w: canvas.prng.between(1, 900) } }))],
  'locked': [0.3, (canvas) => changed(canvas.some(1), ({ isLocked }) => ({ isLocked: !isLocked }))],
  'brought to the front': [0.7, (canvas) => changed(canvas.some(2), () => (
    { index: canvas.index_next() }))],
  'erased': [2.5, (canvas) => ({
    put: [], remove: canvas.with_all_in(canvas.some(4).map(({ id }) => id)),
  })],
  'grouped': [1, (canvas) => {
    const inside = canvas.some(5)
    if (inside.length < 2) return { put: [], remove: [] }
    const group = canvas.shape('group', {})
    const moved = inside.map((shape) => ({ ...shape, parentId: group.id }))
    return { put: [group, ...moved], remove: [] }
  }],
  'ungrouped': [0.7, (canvas) => {
    const group = canvas.shapes().find(({ type }) => type === 'group')
    if (group === undefined) return { put: [], remove: [] }
    const inside = canvas.shapes(group.id).map((shape) => (
      { ...shape, parentId: canvas.page, index: canvas.index_next() }))
    const kept = new Set(inside.map(({ id }) => id))
    return {
      put: inside, remove: canvas.with_all_in([group.id]).filter((id) => !kept.has(id) &&
        canvas.records.get(id)?.typeName === 'shape'),
    }
  }],
  'put in a frame': [0.5, (canvas) => {
    const frame = canvas.shapes().find(({ type }) => type === 'frame')
    const inside = canvas.some(2).filter(({ id, type }) => id !== frame?.id && type !== 'frame')
    return frame === undefined ? { put: [], remove: [] }
      : changed(inside, () => ({ parentId: frame.id }))
  }],
  'a page more': [0.8, (canvas) => {
    const pages = canvas.pages()
    const page = {
      id: id_make(canvas.prng, 'page'), typeName: 'page', name: canvas.page_name(),
      index: canvas.pen.tools.index_above(String(pages.at(-1)?.index ?? 'a1')), meta: {},
    }
    canvas.pen.shown = page.id
    return { put: [page], remove: [] }
  }],
  'a page renamed': [0.5, (canvas) => ({
    put: [{ ...canvas.records.get(canvas.page)!, name: canvas.page_name() }], remove: [],
  })],
  'a page deleted': [0.3, (canvas) => canvas.pages().length < 2 ? { put: [], remove: [] }
    : { put: [], remove: canvas.with_all_in([canvas.page]) }],
  'another page shown': [1, (canvas) => {
    canvas.pen.shown = pick(canvas.prng, canvas.pages()).id
    return { put: [], remove: [] }
  }],
}
