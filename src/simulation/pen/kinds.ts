// Yink's own kinds of shapes: widgets that show a feed, plots, drawings with views to choose from,
// scripts, sketches one can play with, live components and ranges of files. Each is a few shapes
// that belong together, written as an agent writes them, with in their meta what Yink's own
// readers in src/shared take. `kinds.test.ts` holds them to those readers, and tells which of
// Yink's kinds, forms and verbs none of these has.

import { block_languages } from '../../shared/board_block'
import {
  plot_form_list, widget_kind_list, type PlotForm, type WidgetKind,
} from '../../shared/data_feed'
import type { SceneControlJson } from '../../shared/scene_controls'
import { pick, pick_weighted, prng_named } from '../outside/chance'
import type { Prng } from '../prng'
import { rich, type Canvas } from './drawing'
import type { RecordLike } from './ledger'
import {
  choices_sql, components, feed, plot_rows, scripts, sketches, stone_rows, widget_rows,
} from './kinds_text'

type Json = Record<string, unknown>
export type KindShape = {
  // What it is called among the shapes made with it.
  readonly name: string
  readonly type: 'geo' | 'text' | 'group'
  readonly x: number
  readonly y: number
  readonly props: Json
  readonly meta: Json
  readonly isLocked?: boolean
  // The name of the group it is in.
  readonly inside?: string
}
export type Made = { readonly shapes: readonly KindShape[]; readonly controls?: Controls }
type Controls = readonly SceneControlJson[]

export type Making = {
  readonly prng: Prng
  // Words with a mark in them, at most so long.
  readonly words: (length_max: number) => string
  // The id a shape made with others gets.
  readonly id: (name: string) => string
  // What the board can be asked to show one or another view of already.
  readonly controls: Controls
}

const card = { geo: 'card', color: 'grey', fill: 'none' }

function geo(name: string, meta: Json, w: number, h: number, more: Json = {}): KindShape {
  const at = Number(name === 'two') + Number(name === 'three') * 2
  return { name, type: 'geo', x: at * (w + 40), y: 0, meta, props: { ...card, w, h, ...more } }
}

// Widgets and what is bound to a feed.

const heights: Partial<Record<WidgetKind, number>> = {
  detail: 280, plot: 320, leaf: 440, table: 260,
}

function widget_meta({ prng, words }: Making, kind: WidgetKind): Json {
  const form = kind === 'plot' ? pick(prng, plot_form_list) : null
  const sql = pick(prng, form === null ? widget_rows[kind as Exclude<WidgetKind, 'plot'>]
    : plot_rows[form])
  const options = ['', 'mon', 'tue'].map((value) => ({ value, label: value || 'all' }))
  const controls = [{ key: 'day', ...(prng.chance(0.5) ? { options }
    : { options_sql: choices_sql }), ...(prng.chance(0.3) && { reset: { more: '' } }) }]
  return {
    // A feed that is not there, now and then.
    kind, sql, feed: prng.chance(0.95) ? feed : 'nowhere',
    ...(form !== null && plot_meta(prng, form)),
    ...(kind === 'header' && { controls, title: words(60) }),
    ...(kind === 'list' && { select_key: 'day' }),
    ...(kind === 'table' && {
      footer_sql: "SELECT sum(usd) AS big_val, 'in all' AS big_label, 'So far' AS note FROM spent",
    }),
    ...(prng.chance(0.15) && { scale: pick(prng, [0.5, 1.5, 4]) }),
    ...(prng.chance(0.1) && { passive: true }),
  }
}

const plot_meta = (prng: Prng, form: PlotForm): Json => ({
  form, title: 'Spent', subtitle: 'day by day',
  ...(prng.chance(0.5) && { x_label: 'day', y_label: 'usd', y_unit: 'usd' }),
  ...(prng.chance(0.4) && { y_scale: pick(prng, ['linear', 'sqrt', 'log']) }),
  ...(form === 'line' && prng.chance(0.4) && { between: ['Upper', 'Lower'], step: true }),
  ...(prng.chance(0.2) && {
    title_sql: "SELECT 'Spent' AS title, count(*) AS subtitle FROM spent",
  }),
})

// One view of a few widgets under a header, as a board of numbers has them.
function widgets(making: Making): Made {
  const { prng } = making
  const count = prng.between(1, 3)
  const id = pick(prng, ['sums', 'more'])
  // A view has one name, whatever parts of it stand on a board.
  const anchor = { id, label: id === 'sums' ? 'So far' : 'In detail', order: prng.between(1, 9),
    ...(prng.chance(0.2) && { home: true }) }
  const kinds = ['header', ...Array.from({ length: count }, () => pick(prng, widget_kind_list))]
  let y = 0
  return { shapes: kinds.map((kind, at) => {
    const h = heights[kind as WidgetKind] ?? 120
    const shape = geo(`widget-${at}`, {
      widget: widget_meta(making, kind as WidgetKind), view_anchor: anchor,
      ...(at === 0 && prng.chance(0.6) && { state_defaults: { day: pick(prng, ['', 'mon']) } }),
    }, 420, h, { dash: 'none' })
    y += h + 20
    return { ...shape, y: y - h - 20, isLocked: true }
  }) }
}

const stones = (making: Making): Made => ({ shapes: ['one', 'two'].map((name) =>
  geo(name, { bind: {
    feed, sql: pick(making.prng, stone_rows), select_key: 'day',
    select_value: name === 'one' ? 'mon' : 'tue', tap_set: { day: name === 'one' ? 'mon' : 'tue' },
    ...(making.prng.chance(0.3) && { go_view: 'more' }),
  } }, 104, 62, { text: making.words(40) })) })

// A drawing with a few views, of which each screen shows the one chosen there.
const all_controls: Controls = [
  { id: 'topic', kind: 'choice', label: 'Topic', options: [
    { value: 'a', label: 'First' }, { value: 'b', label: 'Second' },
    { value: 'c', label: 'Third' }] },
  { id: 'step', kind: 'steps', label: 'Step', options: [
    { value: '1', label: 'Begin' }, { value: '2', label: 'End' }] },
  { id: 'notes', kind: 'toggle', label: 'Notes' },
]
const values_of = ({ kind, options }: SceneControlJson) =>
  kind === 'toggle' ? ['off', 'on'] : options!.map(({ value }) => value)

function views(making: Making): Made {
  const { prng, words } = making
  const controls = making.controls.length > 0 ? making.controls
    : all_controls.slice(0, prng.between(1, all_controls.length))
  const shapes = ['one', 'two', 'three'].map((name) => {
    const control = pick(prng, controls)
    const values = values_of(control)
    const seen = values.slice(prng.below(values.length))
    const view = {
      ...(name !== 'one' && { visible_when: [{ control: control.id, values: seen }] }),
      ...(name !== 'two' && { on_tap: { control: control.id, value: pick(prng, values) } }),
    }
    return geo(name, { view }, 180, 80, { text: words(80) })
  })
  return { shapes, controls }
}

// What runs on a screen once somebody there starts it.

function script(making: Making): Made {
  const { prng, words } = making
  const source = pick(prng, scripts)
  const parts = ['one', 'two'].map((name) => ({
    ...geo(name, { name }, 120, 80, { text: words(60) }), inside: 'all',
  }))
  return { shapes: [
    { name: 'all', type: 'group', x: 0, y: 0, props: {}, meta: { script: { source } } }, ...parts,
  ] }
}

function sketch(making: Making): Made {
  const { prng, id, words } = making
  const { roles, ...text } = pick(prng, sketches)
  const given = Object.fromEntries(Object.entries(roles)
    .map(([role, names]) => [role, names.map(id)]))
  const parts = ['one', 'two', 'three'].map((name) =>
    geo(name, {}, name === 'three' ? 400 : 90, name === 'three' ? 300 : 60,
      { text: words(40) }))
  const caption: KindShape = { name: 'caption', type: 'text', x: 0, y: -60,
    props: { text: words(40) }, meta: { sketch: { ...text, roles: given } } }
  return { shapes: [caption, ...parts] }
}

function component(making: Making): Made {
  const { prng, words } = making
  const { name, source } = pick(prng, components)
  const data = { from: prng.below(9), title: words(40) }
  // Too small, it shows only its name.
  const w = prng.chance(0.85) ? 360 : 120
  return { shapes: [geo('one', { live: { name, source, data } }, w, 240,
    { geo: 'rectangle', text: name })] }
}

function block(making: Making): Made {
  const { prng, words } = making
  const count = prng.between(1, prng.chance(0.3) ? 200 : 30)
  const lines = Array.from({ length: count }, (_, at) => at % 7 === 0 ? '' : `const a${at} = ${at}`)
  const language = prng.chance(0.9) ? pick(prng, block_languages) : null
  return { shapes: [{
    name: 'one', type: 'text', x: 0, y: 0,
    props: { text: [`// ${words(80).split('\n')[0]}`, ...lines].join('\n'), font: 'mono',
      size: 's', scale: 0.75, textAlign: 'start' },
    meta: { block: { language, label: 'src/notes.ts', first: prng.between(1, 900),
      ...(prng.chance(0.6) && { rows: prng.between(4, 24) }) } },
  }] }
}

// What was pasted from a long document, or a page that filled up over months.
function crowd(making: Making): Made {
  const { prng, words } = making
  const long = prng.chance(0.5)
  const count = long ? prng.between(5, 12) : prng.between(60, 260)
  const line = 'one more line of the minutes of that day, and what came of it. '
  return { shapes: Array.from({ length: count }, (_, at): KindShape => ({
    name: `part-${at}`, type: long ? 'text' : 'geo', x: at % 10 * 130, y: Math.floor(at / 10) * 90,
    meta: {}, props: {
      text: `${at === 0 ? words(60) : `note ${at}`}${long ? `\n${line.repeat(160)}` : ''}`,
      ...(!long && { ...card, geo: 'rectangle', w: 110, h: 70 }),
    },
  })) }
}

export const kinds: Readonly<Record<string, readonly [number, (making: Making) => Made]>> = {
  widgets: [3, widgets], stones: [1.5, stones], views: [2, views], script: [2.5, script],
  sketch: [3, sketch], component: [1.5, component], block: [1.5, block],
  crowd: [0.4, crowd],
}

// Some people have mostly one kind of thing on their boards. Undefined: any.
export function kind_some(seed: number, prng: Prng): string | undefined {
  if (prng.chance(0.5)) return undefined
  return pick(prng_named(seed, 'the kind on most boards'), Object.keys(kinds))
}

export const kind_make = (making: Making, kind?: string): Made =>
  (kind === undefined ? pick_weighted(making.prng,
    Object.values(kinds).map(([weight, make]) => [make, weight])) : kinds[kind]![1])(making)

// The same as the records a page puts: as when they are pasted from another board. A page keeps
// the words of a shape as rich text and gives each prop.
export function kind_records(canvas: Canvas, x: number, y: number, kind?: string): RecordLike[] {
  const { prng } = canvas
  const all = new Map<string, RecordLike>()
  const id = (name: string) => {
    const known = all.get(name)?.id ?? canvas.shape('geo', {}).id
    if (!all.has(name)) all.set(name, { id: known, typeName: 'shape' })
    return known
  }
  const words = (length_max: number) => canvas.words('shape', length_max)
  const { shapes } = kind_make({ prng, id, words, controls: [] }, kind)
  return shapes.map((shape) => {
    const { text, ...props } = shape.props
    const whole = { group: {}, geo: geo_props, text: text_props }[shape.type]
    const parentId = shape.inside === undefined ? canvas.page : id(shape.inside)
    const at = shape.inside === undefined ? { x: x + shape.x, y: y + shape.y } : shape
    return canvas.shape(shape.type, {
      ...whole, ...props, ...(shape.type !== 'group' && { richText: rich(String(text ?? '')) }),
    }, { id: id(shape.name), parentId, x: at.x, y: at.y, isLocked: shape.isLocked ?? false,
      meta: shape.meta })
  })
}

const text_props = {
  color: 'black', size: 'm', w: 200, font: 'draw', textAlign: 'start', autoSize: true, scale: 1,
}
const geo_props = {
  geo: 'rectangle', color: 'black', fill: 'none', w: 100, h: 60,
  font: 'draw', align: 'middle', verticalAlign: 'middle', url: '', growY: 0, dash: 'draw',
  scale: 1, flipX: false, flipY: false, labelColor: 'black', size: 'm',
}
