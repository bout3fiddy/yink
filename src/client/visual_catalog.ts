// The parts an agent may compose in an answer, and the reading of what it wrote. A visual is a
// json-render spec: a flat map of parts, each naming its children, and the little state its
// choices change. Only data is read here. json-render checks that the parts join up; it leaves
// loops, sizes, action hooks and state paths to us, so all of those are refused or bounded
// before a part is drawn. What does not read is never half drawn: the answer shows it as code,
// but for one still being written, which grows by its whole parts (visual_draft.ts).

import { resolveElementProps, VisibilityConditionSchema, type Spec } from '@json-render/core'
import { z } from 'zod'
import { assert } from '../shared/assert'
import { picture_hash_pattern } from '../shared/board_picture'
import { place_named } from '../shared/shape_comments'
import { board_id_pattern } from '../shared/board_session'
import { efforts, model_pattern } from '../shared/agent_models'
import { drawn_ask_valid, drawn_says_max } from '../shared/drawn_asks'
import { start_task_max, start_title_max } from '../shared/starts'
import { visual_drafted } from './visual_draft'
import { place_put, place_read, place_safe, props_filled } from './visual_live'
import { visual_icon_names } from '../shared/visual_icon_names'

// Zod compiles its checks with `new Function` where it may. Nothing here needs that speed.
z.config({ jitless: true })

export const visual_language = 'visual'
export const visual_parts_max = 160
export const visual_depth_max = 12
const children_max = 32
const points_max = 120
const marks_max = 160

const words = z.string().max(400)
const short = z.string().max(80)
const figure = z.number().finite().min(-1e12).max(1e12)
const tone = z.enum(['ink', 'quiet', 'green', 'blue', 'amber', 'rose'])
export type Tone = z.infer<typeof tone>

const place = z.number().finite().min(-2000).max(2000)
const point = z.tuple([place, place])
const line_look = { tone: tone.optional(), dashed: z.boolean().optional() }
const shape_look = { ...line_look, fill: tone.optional(), label: short.optional() }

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
    text: short,
    align: z.enum(['start', 'middle', 'end']).optional(),
    strong: z.boolean().optional(),
    tone: tone.optional(),
  }),
])
export type Mark = z.infer<typeof mark>

// The shapes on a canvas it is of, named as a link in an answer names them: pressed, it goes
// there. One that names none well is still shown, and only not pressed.
const shapes_named = z.string().max(2500)

const heading = { title: short.optional(), note: words.optional() }

// Where a control keeps what the person sets, by its place in the visual's state.
const bind = z.string().refine(place_safe, 'a place is written "/name"')
const gap = z.enum(['none', 'small', 'medium', 'large'])

const parts_first = {
  Column: z.object({ ...heading }),
  Row: z.object({ ...heading }),
  Words: z.object({ text: z.string().max(2000), quiet: z.boolean().optional() }),
  Number: z.object({
    value: z.union([short, figure]),
    label: short,
    note: short.optional(),
    tone: tone.optional(),
  }),
  Meter: z.object({
    label: short,
    value: figure.min(0),
    max: figure.positive().optional(),
    said: short.optional(),
    tone: tone.optional(),
  }),
  Steps: z.object({
    items: z
      .array(
        z.object({
          label: short,
          note: words.optional(),
          state: z.enum(['done', 'now', 'next', 'failed']).optional(),
        }),
      )
      .min(1)
      .max(24),
  }),
  Table: z
    .object({
      head: z.array(short).min(1).max(8),
      rows: z.array(z.array(z.union([words, figure])).max(8)).max(60),
    })
    .refine(({ head, rows }) => rows.every((row) => row.length === head.length), 'a cell a column'),
  Chart: z
    .object({
      ...heading,
      form: z.enum(['line', 'columns', 'scatter']),
      x: z
        .array(z.union([short, figure]))
        .min(1)
        .max(points_max),
      series: z
        .array(
          z.object({
            name: short,
            values: z.array(figure.nullable()).max(points_max),
            tone: tone.optional(),
          }),
        )
        .min(1)
        .max(6),
      unit: z.enum(['count', 'percent', 'usd']).optional(),
      x_label: short.optional(),
      y_label: short.optional(),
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
    // What it shows, said to a reader who does not see it.
    alt: words.min(1),
    of: shapes_named.optional(),
    width: z.number().min(120).max(1200),
    height: z.number().min(40).max(1200),
    marks: z.array(mark).min(1).max(marks_max),
  }),
  Choice: z.object({
    label: short,
    value: short.optional(),
    bind: bind.optional(),
    options: z.array(short).min(2).max(6),
  }),
} as const

// The smaller parts anything can be built of, and those that set and send (`chat_builds`).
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
    text: z.string().max(2000),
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
  Option: z.object({ bind, value: short, label: short.optional() }),
  Check: z.object({ label: short, bind, note: words.optional() }),
  Field: z.object({
    label: short,
    bind,
    hint: short.optional(),
    lines: z.number().int().min(1).max(8).optional(),
    number: z.boolean().optional(),
    optional: z.boolean().optional(),
  }),
  Slider: z
    .object({
      label: short,
      bind,
      min: figure,
      max: figure,
      step: figure.positive().optional(),
      said: short.optional(),
    })
    .refine(({ min, max }) => min < max, 'a slider goes from less to more'),
  // Sets places in the state, or goes to the shapes it is `of` on the canvas.
  Button: z
    .object({
      label: short.min(1),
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
    label: short.optional(),
  }),
  // Offers to start an agent on another board (visual_start.tsx).
  Start: z.object({
    board: z.string().regex(board_id_pattern),
    title: z.string().min(1).max(start_title_max),
    task: z.string().min(1).max(start_task_max),
    agent: short.optional(),
    model: z.string().regex(model_pattern).optional(),
    effort: z.enum(efforts).optional(),
  }),
} as const

export const parts = { ...parts_first, ...parts_build }
export type PartName = keyof typeof parts
export type PartProps<Name extends PartName> = z.infer<(typeof parts)[Name]>
const part_names = Object.keys(parts) as [PartName, ...PartName[]]
const holds: ReadonlySet<string> = new Set<PartName>(['Column', 'Row', 'Box', 'Grid', 'Option'])
const pressed: ReadonlySet<string> = new Set<PartName>([
  'Choice', 'Option', 'Check', 'Field', 'Slider', 'Button', 'Ask', 'Send', 'Start',
])
// Props read as they were written, as what they say is worked out where it is shown.
export const props_kept = ['says'] as const

const element = z.strictObject({
  type: z.enum(part_names),
  props: z.record(z.string(), z.unknown()).default({}),
  children: z.array(z.string()).max(children_max).optional(),
  visible: VisibilityConditionSchema.optional(),
})
const visual = z.strictObject({
  root: z.string(),
  elements: z.record(z.string(), element),
  state: z.record(z.string(), z.unknown()).optional(),
})

const said_with: ReadonlySet<string> = new Set([
  '$state', '$bindState', '$cond', '$then', '$else', '$and', '$or', '$calc',
])

// Whether every live value in a part reads a plain place in the state. Computed values, items,
// templates and directives are json-render's, and not ours to run.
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

// A visual as it is drawn. `optional`: the places a person may leave empty; `labels`: what each
// place is called on screen, to say what a Send still waits for; `heads`: the part that shows
// each question, where several answer the same one.
export type VisualDrawn = {
  readonly spec: Spec
  readonly optional: ReadonlySet<string>
  readonly labels: ReadonlyMap<string, string>
  readonly heads: ReadonlySet<string>
}
export type VisualRead =
  | ({ readonly ok: true } & VisualDrawn)
  | { readonly ok: false; readonly problem: string }

type Element = z.infer<typeof element>
type Elements = Record<string, Element>
type State = Record<string, unknown>
const refused = (problem: string) => ({ ok: false, problem }) as const

// What is wrong with one part by itself, or null.
function part_problem(key: string, one: Element, state: State, builds: boolean): string | null {
  const { type, props, children = [], visible } = one
  if (!builds && Object.hasOwn(parts_build, type)) return `There is no part ${type}.`
  if (children.length > 0 && !holds.has(type)) return `A ${type} holds no parts.`
  if (!live_safe(props) || !live_safe(visible)) return `"${key}" reads a place it may not.`
  const filled = props_filled(resolveElementProps(props, { stateModel: state }), state, props_kept)
  const now = parts[type].safeParse(filled)
  if (!now.success) return `"${key}": ${z.prettifyError(now.error)}`
  const sets = type === 'Button' ? Object.keys((props.set ?? {}) as object) : []
  return sets.every(place_safe) ? null : `"${key}" sets a place it may not.`
}

// A control shows a value from the start, so the state holds it from the start.
function state_begun(elements: Elements, given: State): State {
  let state = given
  for (const { type, props } of Object.values(elements)) {
    const place = props.bind
    if (!place_safe(place) || place_read(state, place) !== undefined) continue
    if (type === 'Slider' && typeof props.min === 'number')
      state = place_put(state, place, props.min)
    if (type === 'Check') state = place_put(state, place, false)
  }
  return state
}

// Every part from the root down, each placed once and joined up, or what is wrong with them.
function parts_walked(root: string, elements: Elements): string | readonly string[] {
  const seen = new Set<string>()
  const waiting = [{ key: root, depth: 1, inside: false }]
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    const { key, depth, inside } = next
    if (!Object.hasOwn(elements, key)) return `There is no part "${key}".`
    if (seen.has(key)) return `Part "${key}" is placed twice.`
    if (depth > visual_depth_max) return 'Its parts are nested too deep.'
    seen.add(key)
    const { type, children = [] } = elements[key]!
    if (inside && pressed.has(type)) return `"${key}" is pressed inside an Option.`
    const under = { depth: depth + 1, inside: inside || type === 'Option' }
    for (const child of [...children].reverse()) waiting.push({ key: child, ...under })
  }
  return [...seen]
}

// Of a visual still being written, the parts that are whole and read, and no others.
function parts_whole(elements: Elements, state: State, builds: boolean): Elements {
  const whole = Object.entries(elements).filter(
    ([key, one]) => part_problem(key, one, state, builds) === null,
  )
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
  const state = state_begun(read.data.elements, read.data.state ?? {})
  const elements = part ? parts_whole(read.data.elements, state, builds) : read.data.elements
  const keys = parts_walked(root, elements)
  if (typeof keys === 'string') return refused(keys)

  for (const key of keys) {
    const problem = part_problem(key, elements[key]!, state, builds)
    if (problem !== null) return refused(problem)
  }
  assert(keys.length <= visual_parts_max, 'the parts drawn are bounded')
  const keyed = Object.fromEntries(
    keys.map((key) => [key, { ...elements[key]!, props: { ...elements[key]!.props, part: key } }]),
  )
  const spec = { root, elements: keyed, state } as unknown as Spec
  return { ok: true, spec, ...drawn_of(elements, keys) }
}
