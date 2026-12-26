// The parts an agent may compose in an answer, and the reading of what it wrote. A visual is a
// json-render spec: a flat map of parts, each naming its children, and the little state its
// choices change. Only data is read here. json-render checks that the parts join up; it leaves
// loops, sizes, action hooks and state paths to us, so all of those are refused or bounded
// before a part is drawn. What does not read is never half drawn: the answer shows it as code.

import { resolveElementProps, VisibilityConditionSchema, type Spec } from '@json-render/core'
import { z } from 'zod'
import { assert } from '../shared/assert'

// Zod compiles its checks with `new Function` where it may. Nothing here needs that speed.
z.config({ jitless: true })

export const visual_language = 'visual'
export const visual_parts_max = 64
export const visual_depth_max = 8
const children_max = 16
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
  z.strictObject({
    kind: z.literal('line'),
    points: z.array(point).min(2).max(points_max),
    arrow: z.boolean().optional(),
    curve: z.boolean().optional(),
    ...line_look,
  }),
  z.strictObject({
    kind: z.literal('area'),
    points: z.array(point).min(3).max(points_max),
    curve: z.boolean().optional(),
    fill: tone.optional(),
  }),
  z.strictObject({
    kind: z.literal('box'),
    x: place,
    y: place,
    w: place.positive(),
    h: place.positive(),
    ...shape_look,
  }),
  z.strictObject({
    kind: z.literal('circle'),
    x: place,
    y: place,
    r: place.positive(),
    ...shape_look,
  }),
  z.strictObject({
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

const heading = { title: short.optional(), note: words.optional() }

export const parts = {
  Column: z.strictObject({ ...heading }),
  Row: z.strictObject({ ...heading }),
  Words: z.strictObject({ text: z.string().max(2000), quiet: z.boolean().optional() }),
  Number: z.strictObject({
    value: z.union([short, figure]),
    label: short,
    note: short.optional(),
    tone: tone.optional(),
  }),
  Meter: z.strictObject({
    label: short,
    value: figure.min(0),
    max: figure.positive().optional(),
    said: short.optional(),
    tone: tone.optional(),
  }),
  Steps: z.strictObject({
    items: z
      .array(
        z.strictObject({
          label: short,
          note: words.optional(),
          state: z.enum(['done', 'now', 'next', 'failed']).optional(),
        }),
      )
      .min(1)
      .max(24),
  }),
  Table: z
    .strictObject({
      head: z.array(short).min(1).max(8),
      rows: z.array(z.array(z.union([words, figure])).max(8)).max(60),
    })
    .refine(({ head, rows }) => rows.every((row) => row.length === head.length), 'a cell a column'),
  Chart: z
    .strictObject({
      ...heading,
      form: z.enum(['line', 'columns', 'scatter']),
      x: z
        .array(z.union([short, figure]))
        .min(1)
        .max(points_max),
      series: z
        .array(
          z.strictObject({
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
  Drawing: z.strictObject({
    ...heading,
    // What it shows, said to a reader who does not see it.
    alt: words.min(1),
    width: z.number().min(120).max(1200),
    height: z.number().min(40).max(1200),
    marks: z.array(mark).min(1).max(marks_max),
  }),
  Choice: z.strictObject({ label: short, value: short, options: z.array(short).min(2).max(6) }),
} as const

export type PartName = keyof typeof parts
export type PartProps<Name extends PartName> = z.infer<(typeof parts)[Name]>
const part_names = Object.keys(parts) as [PartName, ...PartName[]]
const holds: ReadonlySet<string> = new Set<PartName>(['Column', 'Row'])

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

const path_pattern = /^(?:\/[A-Za-z0-9_-]{1,64}){1,4}$/
const path_refused = /\/(?:__proto__|prototype|constructor)(?:\/|$)/
const path_safe = (path: unknown) =>
  typeof path === 'string' && path_pattern.test(path) && !path_refused.test(path)

const said_with: ReadonlySet<string> = new Set(['$state', '$bindState', '$cond', '$then', '$else'])

// Whether every live value in a part reads a plain place in the state. Computed values, items,
// templates and directives are json-render's, and not ours to run.
function live_safe(value: unknown, depth = 0): boolean {
  if (depth > 12) return false
  if (value === null || typeof value !== 'object') return true
  if (Array.isArray(value)) return value.every((one) => live_safe(one, depth + 1))
  return Object.entries(value).every(([key, one]) => {
    if (key.startsWith('$') && !said_with.has(key)) return false
    if ((key === '$state' || key === '$bindState') && !path_safe(one)) return false
    return live_safe(one, depth + 1)
  })
}

export type VisualRead =
  | { readonly ok: true; readonly spec: Spec }
  | { readonly ok: false; readonly problem: string }

const refused = (problem: string): VisualRead => ({ ok: false, problem })

export function visual_read(text: string): VisualRead {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return refused('This is not JSON.')
  }
  const read = visual.safeParse(raw)
  if (!read.success) return refused(z.prettifyError(read.error))
  const { root, elements, state = {} } = read.data
  if (Object.keys(elements).length > visual_parts_max) return refused('It has too many parts.')

  const seen = new Set<string>()
  const waiting: { key: string; depth: number }[] = [{ key: root, depth: 1 }]
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    const { key, depth } = next
    if (!Object.hasOwn(elements, key)) return refused(`There is no part "${key}".`)
    if (seen.has(key)) return refused(`Part "${key}" is placed twice.`)
    if (depth > visual_depth_max) return refused('Its parts are nested too deep.')
    seen.add(key)
    const { type, props, children = [], visible } = elements[key]!
    if (children.length > 0 && !holds.has(type)) return refused(`A ${type} holds no parts.`)
    if (!live_safe(props) || !live_safe(visible))
      return refused(`"${key}" reads a place it may not.`)
    const now = parts[type].safeParse(resolveElementProps(props, { stateModel: state }))
    if (!now.success) return refused(`"${key}": ${z.prettifyError(now.error)}`)
    for (const child of children) waiting.push({ key: child, depth: depth + 1 })
  }
  assert(seen.size <= visual_parts_max, 'the parts drawn are bounded')
  return { ok: true, spec: read.data as unknown as Spec }
}
