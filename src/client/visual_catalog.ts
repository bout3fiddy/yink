import { resolveElementProps, VisibilityConditionSchema, type Spec } from '@json-render/core'
import { z } from 'zod'
import { assert } from '../shared/assert'
import { picture_hash_pattern } from '../shared/board_picture'
import { place_named } from '../shared/shape_comments'
import { board_id_pattern, text_shows_words } from '../shared/board_session'
import { efforts, model_pattern } from '../shared/agent_models'
import { drawn_ask_valid, drawn_says_max } from '../shared/drawn_asks'
import { start_task_max, start_title_max } from '../shared/starts'
import { visual_drafted } from './visual_draft'
import { place_put, place_read, place_safe, props_filled } from './visual_live'
import { visual_icon_names } from '../shared/visual_icon_names'

z.config({ jitless: true })

export const visual_language = 'visual'
export const visual_parts_max = 160
export const visual_depth_max = 12
const children_max = 32
const points_max = 120
const marks_max = 160

const words = z.string().max(2000)
const figure = z.number().finite().min(-1e12).max(1e12)
const tone = z.enum(['ink', 'quiet', 'green', 'blue', 'amber', 'rose'])
export type Tone = z.infer<typeof tone>

const place = z.number().finite().min(-2000).max(2000)
const point = z.tuple([place, place])
const line_look = { tone: tone.optional(), dashed: z.boolean().optional() }
const shape_look = { ...line_look, fill: tone.optional(), label: words.optional() }

export const mark = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('line'),
    points: z.array(point).min(2).max(points_max),
    arrow: z.boolean().optional(),
    curve: z.boolean().optional(),
    ...line_look,
  }),
  z.object({
    kind: z.literal('area'),
    points: z.array(point).min(3).max(points_max),
    curve: z.boolean().optional(),
    fill: tone.optional(),
  }),
  z.object({
    kind: z.literal('box'),
    x: place,
    y: place,
    w: place.positive(),
    h: place.positive(),
    ...shape_look,
  }),
  z.object({
    kind: z.literal('circle'),
    x: place,
    y: place,
    r: place.positive(),
    ...shape_look,
  }),
  z.object({
    kind: z.literal('text'),
    x: place,
    y: place,
    text: words,
    align: z.enum(['start', 'middle', 'end']).optional(),
    strong: z.boolean().optional(),
    tone: tone.optional(),
  }),
])
export type Mark = z.infer<typeof mark>

const shapes_named = z.string().max(2500)

const heading = { title: words.optional(), note: words.optional() }

const bind = z.string().refine(place_safe, 'a place is written "/name"')
const gap = z.enum(['none', 'small', 'medium', 'large'])

const parts_first = {
  Column: z.object({ ...heading }),
  Row: z.object({ ...heading }),
  Words: z.object({ text: words, quiet: z.boolean().optional() }),
  Number: z.object({
    value: z.union([words, figure]),
    label: words,
    note: words.optional(),
    tone: tone.optional(),
  }),
  Meter: z.object({
    label: words,
    value: figure.min(0),
    max: figure.positive().optional(),
    said: words.optional(),
    tone: tone.optional(),
  }),
  Steps: z.object({
    items: z
      .array(
        z.object({
          label: words,
          note: words.optional(),
          state: z.enum(['done', 'now', 'next', 'failed']).optional(),
        }),
      )
      .min(1)
      .max(24),
  }),
  Table: z
    .object({
      head: z.array(words).min(1).max(8),
      rows: z.array(z.array(z.union([words, figure])).max(8)).max(60),
    })
    .refine(({ head, rows }) => rows.every((row) => row.length === head.length), 'a cell a column'),
  Chart: z
    .object({
      ...heading,
      form: z.enum(['line', 'columns', 'scatter']),
      x: z
        .array(z.union([words, figure]))
        .min(1)
        .max(points_max),
      series: z
        .array(
          z.object({
            name: words,
            values: z.array(figure.nullable()).max(points_max),
            tone: tone.optional(),
          }),
        )
        .min(1)
        .max(6),
      unit: z.enum(['count', 'percent', 'usd']).optional(),
      x_label: words.optional(),
      y_label: words.optional(),
    })
    .refine(
      ({ x, series }) => series.every(({ values }) => values.length === x.length),
      'a value an x',
    )
    .refine(
      ({ form, x }) => form !== 'scatter' || x.every((one) => typeof one === 'number'),
      'a dot has numbers',
    )
    .refine(
      ({ form, series }) =>
        form !== 'columns' || series.every(({ values }) => values.every((one) => (one ?? 0) >= 0)),
      'a column stands up',
    ),
  Drawing: z.object({
    ...heading,
    alt: words.min(1),
    of: shapes_named.optional(),
    width: z.number().min(120).max(1200),
    height: z.number().min(40).max(1200),
    marks: z.array(mark).min(1).max(marks_max),
  }),
  Choice: z.object({
    label: words,
    value: words.optional(),
    bind: bind.optional(),
    options: z.array(words).min(2).max(6),
  }),
} as const

const parts_build = {
  Box: z.object({
    ...heading,
    direction: z.enum(['down', 'across']).optional(),
    gap: gap.optional(),
    align: z.enum(['start', 'center', 'end', 'spread']).optional(),
    ground: z.union([z.literal('well'), tone]).optional(),
    grow: z.boolean().optional(),
  }),
  Grid: z.object({
    ...heading,
    columns: z.number().int().min(1).max(4),
    gap: gap.optional(),
  }),
  Text: z.object({
    text: words,
    role: z.enum(['title', 'heading', 'body', 'small', 'figure', 'code']).optional(),
    tone: tone.optional(),
    align: z.enum(['start', 'center', 'end']).optional(),
  }),
  Icon: z.object({ name: z.enum(visual_icon_names), tone: tone.optional() }),
  Rule: z.object({}),
  Picture: z.object({
    hash: z.string().regex(picture_hash_pattern),
    alt: words.min(1),
    of: shapes_named.optional(),
  }),
  Option: z.object({ bind, value: words, label: words.optional() }),
  Check: z.object({ label: words, bind, note: words.optional() }),
  Field: z.object({
    label: words,
    bind,
    hint: words.optional(),
    lines: z.number().int().min(1).max(8).optional(),
    number: z.boolean().optional(),
    optional: z.boolean().optional(),
  }),
  Slider: z
    .object({
      label: words,
      bind,
      min: figure,
      max: figure,
      step: figure.positive().optional(),
      said: words.optional(),
    })
    .refine(({ min, max }) => min < max, 'a slider goes from less to more'),
  Button: z
    .object({
      label: words.min(1),
      set: z.record(z.string(), z.unknown()).optional(),
      of: shapes_named.optional(),
      icon: z.enum(visual_icon_names).optional(),
      quiet: z.boolean().optional(),
    })
    .refine(({ set, of }) => (set === undefined) !== (of === undefined), 'a button does one thing')
    .refine(
      ({ label, of }) => of === undefined || place_named(label, of) !== null,
      'no such place',
    ),
  Ask: z.object({ ask: z.string().refine(drawn_ask_valid, 'a short question') }),
  Send: z.object({
    ask: z.string().refine(drawn_ask_valid, 'a short question'),
    says: z.string().min(1).max(drawn_says_max),
    label: words.optional(),
  }),
  Start: z.object({
    board: z.string().regex(board_id_pattern),
    title: z.string().min(1).max(start_title_max).refine(text_shows_words, 'shows words'),
    task: z.string().min(1).max(start_task_max).refine(text_shows_words, 'shows words'),
    agent: words.refine(text_shows_words, 'shows words').optional(),
    model: z.string().regex(model_pattern).optional(),
    effort: z.enum(efforts).optional(),
  }),
} as const

export const parts = { ...parts_first, ...parts_build }
export type PartName = keyof typeof parts
export type PartProps<Name extends PartName> = z.infer<(typeof parts)[Name]>
const holds: ReadonlySet<string> = new Set<PartName>(['Column', 'Row', 'Box', 'Grid', 'Option'])
const pressed: ReadonlySet<string> = new Set<PartName>([
  'Choice', 'Option', 'Check', 'Field', 'Slider', 'Button', 'Ask', 'Send', 'Start',
])
export const props_kept = ['says'] as const
const looks: ReadonlySet<PropertyKey> = new Set([
  'tone', 'fill', 'role', 'align', 'gap', 'direction', 'ground', 'icon', 'state', 'unit',
])
const left_out = { type: 'Words', props: { text: 'Part of this could not be drawn.', quiet: true } }

const element_keys: ReadonlySet<string> = new Set(['type', 'props', 'children', 'visible'])
const visual = z.strictObject({
  root: z.string(),
  elements: z.record(z.string(), z.unknown()),
  state: z.record(z.string(), z.unknown()).optional(),
})

const said_with: ReadonlySet<string> = new Set([
  '$state', '$bindState', '$cond', '$then', '$else', '$and', '$or', '$calc',
])

function live_safe(value: unknown, depth = 0): boolean {
  if (depth > 12) return false
  if (value === null || typeof value !== 'object') return true
  if (Array.isArray(value)) return value.every((one) => live_safe(one, depth + 1))
  return Object.entries(value).every(([key, one]) => {
    if (key.startsWith('$') && !said_with.has(key)) return false
    if ((key === '$state' || key === '$bindState') && !place_safe(one)) return false
    return live_safe(one, depth + 1)
  })
}

export type VisualDrawn = {
  readonly spec: Spec
  readonly optional: ReadonlySet<string>
  readonly labels: ReadonlyMap<string, string>
  readonly heads: ReadonlySet<string>
}
export type VisualRead =
  | ({ readonly ok: true } & VisualDrawn)
  | { readonly ok: false; readonly problem: string }

type Element = {
  type: string
  props: Record<string, unknown>
  children?: string[]
  visible?: z.infer<typeof VisibilityConditionSchema>
}
type Elements = Record<string, Element>
type State = Record<string, unknown>
const refused = (problem: string) => ({ ok: false, problem }) as const

function look_dropped(props: unknown, path: readonly PropertyKey[]): unknown {
  const [key, ...rest] = path
  if (key === undefined || props === null || typeof props !== 'object') return props
  const copy = (Array.isArray(props) ? [...props] : { ...props }) as Record<PropertyKey, unknown>
  if (rest.length === 0) delete copy[key]
  else copy[key] = look_dropped(copy[key], rest)
  return copy
}

function element_read(key: string, raw: unknown): Element | string {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    return `"${key}" is not a part.`
  const one = raw as Record<string, unknown>
  const extra = Object.keys(one).find((name) => !element_keys.has(name))
  if (extra !== undefined) return `"${key}" has "${extra}".`
  if (typeof one.type !== 'string') return `"${key}" has no type.`
  const props = one.props === undefined ? {} : one.props
  if (props === null || typeof props !== 'object' || Array.isArray(props))
    return `"${key}" has no props.`
  const children = one.children === undefined ? [] : one.children
  if (
    !Array.isArray(children) ||
    children.length > children_max ||
    !children.every((child) => typeof child === 'string')
  )
    return `"${key}" holds no list of parts.`
  const visible = one.visible
  const read_visible =
    visible === undefined ? undefined : VisibilityConditionSchema.safeParse(visible)
  if (read_visible !== undefined && !read_visible.success)
    return `"${key}": ${z.prettifyError(read_visible.error)}`
  return {
    type: one.type,
    props: props as Record<string, unknown>,
    ...(one.children === undefined ? {} : { children: children as string[] }),
    ...(read_visible === undefined ? {} : { visible: read_visible.data }),
  }
}

function part_read(key: string, raw: unknown, state: State, builds: boolean): Element | string {
  const envelope = element_read(key, raw)
  if (typeof envelope === 'string') return envelope
  const { type, children = [], visible } = envelope
  let { props } = envelope
  if (!Object.hasOwn(parts, type) || (!builds && Object.hasOwn(parts_build, type)))
    return `There is no part ${type}.`
  const name = type as PartName
  if (children.length > 0 && !holds.has(name)) return `A ${name} holds no parts.`
  if (!live_safe(props) || !live_safe(visible)) return `"${key}" reads a place it may not.`
  const read = () => {
    const resolved = resolveElementProps(props, { stateModel: state })
    return parts[name].safeParse(props_filled(resolved, state, props_kept))
  }
  let now = read()
  const unknown = now.error?.issues.filter(({ path }) => looks.has(path.at(-1) ?? '')) ?? []
  if (unknown.length > 0) {
    for (const { path } of unknown) props = look_dropped(props, path) as Element['props']
    now = read()
  }
  if (!now.success) return `"${key}": ${z.prettifyError(now.error)}`
  const sets = name === 'Button' ? Object.keys((props.set ?? {}) as object) : []
  return sets.every(place_safe) ? { ...envelope, props } : `"${key}" sets a place it may not.`
}

function state_begun(elements: Record<string, unknown>, given: State): State {
  let state = given
  for (const [key, raw] of Object.entries(elements)) {
    const one = element_read(key, raw)
    if (typeof one === 'string') continue
    const { type, props } = one
    const place = props.bind
    if (!place_safe(place) || place_read(state, place) !== undefined) continue
    if (type === 'Slider' && typeof props.min === 'number')
      state = place_put(state, place, props.min)
    if (type === 'Check') state = place_put(state, place, false)
  }
  return state
}

function parts_walked(
  root: string,
  elements: Record<string, unknown>,
  state: State,
  builds: boolean,
): { readonly keys: readonly string[]; readonly mended: Elements } | string {
  const seen = new Set<string>()
  const mended: Elements = {}
  const waiting = [{ key: root, depth: 1, inside: false }]
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    const { key, depth, inside } = next
    if (!Object.hasOwn(elements, key)) return `There is no part "${key}".`
    if (seen.has(key)) return `Part "${key}" is placed twice.`
    if (depth > visual_depth_max) return 'Its parts are nested too deep.'
    seen.add(key)
    const one = part_read(key, elements[key], state, builds)
    if (typeof one === 'string') {
      if (key === root) return one
      mended[key] = left_out
      continue
    }
    if (inside && pressed.has(one.type)) return `"${key}" is pressed inside an Option.`
    mended[key] = one
    const under = { depth: depth + 1, inside: inside || one.type === 'Option' }
    for (const child of [...(one.children ?? [])].reverse()) waiting.push({ key: child, ...under })
  }
  return { keys: [...seen], mended }
}

function parts_whole(
  elements: Record<string, unknown>,
  state: State,
  builds: boolean,
): Elements {
  const whole = Object.entries(elements).flatMap(([key, one]) => {
    const read = part_read(key, one, state, builds)
    return typeof read === 'string' ? [] : [[key, read] as const]
  })
  const known = new Set(whole.map(([key]) => key))
  return Object.fromEntries(
    whole.map(([key, one]) => [
      key,
      { ...one, ...(one.children && { children: one.children.filter((at) => known.has(at)) }) },
    ]),
  )
}

function drawn_of(elements: Elements, keys: readonly string[]) {
  const optional = new Set<string>()
  const labels = new Map<string, string>()
  const heads = new Map<unknown, string>()
  for (const key of keys) {
    const { type, props } = elements[key]!
    if (typeof props.bind === 'string') {
      if (type === 'Field' && props.optional === true) optional.add(props.bind)
      if (type !== 'Option' && typeof props.label === 'string') labels.set(props.bind, props.label)
    }
    if ((type === 'Send' || type === 'Ask') && !heads.has(props.ask)) heads.set(props.ask, key)
  }
  return { optional, labels, heads: new Set(heads.values()) }
}

export type VisualHow = { readonly builds?: boolean; readonly writing?: boolean }

export function visual_read(text: string, how: VisualHow = {}): VisualRead {
  const { builds = false, writing = false } = how
  let raw: unknown
  let part = false
  try {
    raw = JSON.parse(text)
  } catch {
    part = writing
    raw = writing ? visual_drafted(text) : null
    if (raw === null) return refused('This is not JSON.')
  }
  const read = visual.safeParse(raw)
  if (!read.success) return refused(z.prettifyError(read.error))
  const { root } = read.data
  if (Object.keys(read.data.elements).length > visual_parts_max) {
    return refused('It has too many parts.')
  }
  const given = read.data.state ?? {}
  const begun = state_begun(read.data.elements, given)
  const elements = part ? parts_whole(read.data.elements, begun, builds) : read.data.elements
  const walked = parts_walked(root, elements, begun, builds)
  if (typeof walked === 'string') return refused(walked)
  const { keys, mended } = walked
  assert(keys.length <= visual_parts_max, 'the parts drawn are bounded')
  const drawn: Elements = Object.fromEntries(keys.map((key) => [key, mended[key]!]))
  const state = state_begun(drawn, given)
  const keyed = Object.fromEntries(
    keys.map((key) => [key, { ...mended[key]!, props: { ...mended[key]!.props, part: key } }]),
  )
  const spec = { root, elements: keyed, state } as unknown as Spec
  return { ok: true, spec, ...drawn_of(mended, keys) }
}
