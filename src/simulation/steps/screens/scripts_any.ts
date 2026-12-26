// Programs for shapes that call all a program may call, with what is meant for it and with all
// else, one after another. What each edit asks for is known here too, so that a drawing can be
// reckoned from those that were made.

import {
  script_edit_changes_max, script_edits_per_second, script_ids_max, script_poses_max,
  script_text_length_max, script_tone_at_max, script_tone_for_max, script_waves,
} from '../../../shared/board_script'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import { values_odd } from '../../world/classes'

// A call as it is written, and what it asks the drawing to become when it is an edit.
export type Call = { readonly code: string; readonly edit?: Edit }
export type Change = Readonly<Record<string, unknown>> & { readonly id: string }
export type Edit = {
  readonly update: readonly Change[]
  readonly remove: readonly string[]
  // The words of what it adds.
  readonly added: readonly string[]
}

// What only a program has at hand. A text cannot hold them, so they are written out.
class Written {
  constructor(readonly code: string) {}

  // What it is, when that is known here.
  get value(): unknown {
    try {
      return new Function(`return (${this.code})`)()
    } catch {
      return undefined
    }
  }
}
export const value_of = (one: unknown): unknown => one instanceof Written ? one.value : one
const only_written = [
  'NaN', 'Infinity', '-Infinity', '-0', 'undefined', '5n', '() => 1', 'Symbol()', 'new Date(0)',
  '/x/', 'new Map([[1, 2]])', 'new Uint8Array(4)', 'Object.create(null)', 'new Array(3)',
  '{ toString: null }', '{ toJSON: () => 1 }', 'new Error(\'x\')', 'self', 'board',
  '(() => { const a = []; a.push(a); return a })()', '{ get x() { throw new Error(\'got\') } }',
].map((code) => new Written(code))

export function written(value: unknown): string {
  if (value instanceof Written) return `(${value.code})`
  if (Array.isArray(value)) return `[${value.map(written).join(', ')}]`
  if (typeof value === 'object' && value !== null) {
    const parts = Object.entries(value).map(([name, one]) =>
      `[${JSON.stringify(name)}]: ${written(one)}`)
    return `{ ${parts.join(', ')} }`
  }
  if (typeof value === 'string' && value.length > 999 && /^(.)\1*$/.test(value)) {
    return `'${value[0]}'.repeat(${value.length})`
  }
  return JSON.stringify(value) ?? 'undefined'
}

const around = (most: number): number[] => [most - 1, most, most + 1]
const longest = (most: number) => around(most).map((count) => `'x'.repeat(${count})`)
const many = (code: string, most: number) =>
  around(most).map((count) => `Array(${count}).fill(${code})`)

export function mixed<T>(prng: Prng, all: readonly T[]): T[] {
  return all.map((one) => [prng.fraction(), one] as const).sort(([a], [b]) => a - b)
    .map(([, one]) => one)
}

type Given = { readonly prng: Prng; readonly ids: readonly string[]; readonly own: string }

// One of all there is, whatever it is given for.
export const odd_some = (prng: Prng): unknown =>
  prng.chance(0.4) ? pick(prng, only_written) : pick(prng, values_odd(prng)).value

type Field = (given: Given) => unknown
const id: Field = ({ prng, ids }) => pick(prng, ids)
const ids_some: Field = ({ prng, ids }) => ids.filter(() => prng.chance(0.2))
const place: Field = ({ prng }) => prng.between(-900, 900)
const turn: Field = ({ prng }) => prng.below(63) / 10
const part: Field = ({ prng }) => prng.below(11) / 10
const said: Field = ({ prng }) => pick(prng, ['well', '', 'two\nlines', 'über 9'])

const pose_fields = { id, x: place, y: place, rotation: turn, opacity: part,
  scale: ({ prng }: Given) => pick(prng, [2, 0, -1, 0.1, { x: 2, y: 0.5 }]) }
const tone_fields = { hz: ({ prng }: Given) => prng.between(20, 2000), at: part, for: part,
  gain: part, wave: ({ prng }: Given) => pick(prng, script_waves) }

// Each thing a program may call but an edit: the fields it takes, and how they are handed over.
type Verb = readonly [Readonly<Record<string, Field>>, (value: Record<string, unknown>) => string]
const verbs: Readonly<Record<string, Verb>> = {
  hide: [{ ids: ids_some }, ({ ids }) => `board.hide(${written(ids)})`],
  show: [{ ids: ids_some }, ({ ids }) => `board.show(${written(ids)})`],
  grab: [{ ids: ids_some }, ({ ids }) => `board.grab(${written(ids)})`],
  look: [{ ids: ids_some, line: ({ prng }) => pick(prng, [undefined, undefined, 1, 40]) },
    ({ ids, line }) => `board.look(${written(ids)}, ${written(line)})`],
  label: [{ id, text: said }, ({ id, text }) => `board.label(${written(id)}, ${written(text)})`],
  choose: [{ control: said, value: said }, ({ control, value }) =>
    `board.choose(${written(control)}, ${written(value)})`],
  pose: [pose_fields, (pose) => `board.pose([${written(pose)}])`],
  tone: [tone_fields, (tone) => `board.tone(${written(tone)})`],
  hush: [{}, () => 'board.hush()'],
  on: [{ name: ({ prng }) => pick(prng, ['tap', 'scene', 'drag']), run: () =>
    new Written('() => {}') }, ({ name, run }) => `board.on(${written(name)}, ${written(run)})`],
}

const whole = (fields: Readonly<Record<string, Field>>, given: Given) =>
  Object.fromEntries(Object.entries(fields).map(([name, make]) => [name, make(given)]))

const limits = (given: Given): readonly string[] => [
  ...longest(script_text_length_max).map((text) =>
    `board.label('${given.own}', ${text})`),
  ...many(`'${given.own}'`, script_ids_max).map((ids) => `board.hide(${ids})`),
  ...many(`{ id: '${given.own}', x: 1 }`, script_poses_max).map((poses) =>
    `board.pose(${poses})`),
  ...around(script_tone_at_max).map((at) => `board.tone({ hz: 99, at: ${at} })`),
  ...around(script_tone_for_max).map((length) => `board.tone({ hz: 99, for: ${length} })`),
]

// Every one of them as it is meant, and each of its fields with something else. Then messages that
// none of them makes.
export function calls_all(given: Given): Call[] {
  const { prng } = given
  const calls: string[] = []
  for (const [name, [fields, write]] of Object.entries(verbs)) {
    for (let count = 0; count < 3; count += 1) calls.push(write(whole(fields, given)))
    for (const field of Object.keys(fields)) {
      calls.push(write({ ...whole(fields, given), [field]: odd_some(prng) }))
      if (Object.keys(fields).length < 2) continue
      const { [field]: _, ...rest } = whole(fields, given)
      calls.push(write(rest))
    }
    calls.push(`board.${name}()`, `self.postMessage({ kind: '${name}' })`)
    const more = { kind: name, ...whole(fields, given), [pick(prng, ['x', 'kind '])]: 1 }
    calls.push(`self.postMessage(${written(more)})`)
  }
  for (let count = 0; count < 8; count += 1) {
    const value = odd_some(prng)
    calls.push(`self.postMessage(${written(value)})`,
      `self.postMessage({ kind: ${written(odd_some(prng))}, id: ${written(value)} })`)
  }
  calls.push(...limits(given))
  return mixed(prng, calls).map((code) => ({ code }))
}

// `kept`: one that a program may not change.
export type Target = {
  readonly id: string; readonly props: Readonly<Record<string, unknown>>; readonly kept: boolean
}

const colors = ['blue', 'red', 'green', 'violet']
const props_some = (prng: Prng, props: Target['props']): Record<string, unknown> => ({
  ...(prng.chance(0.15) && { [pick(prng, [...Object.keys(props), 'x'])]: odd_some(prng) }),
  ...('color' in props && { color: pick(prng, colors) }),
  ...('w' in props && prng.chance(0.5) && { w: prng.between(20, 400) }),
  ...('dash' in props && prng.chance(0.5) && { dash: 'dashed' }),
})

function change_some(prng: Prng, target: Target): Change {
  const all: Record<string, unknown> = {
    x: prng.between(-900, 900), y: prng.between(-900, 900), rotation: prng.below(63) / 10,
    opacity: prng.below(11) / 10, text: `said ${prng.below(1000)}`,
    props: props_some(prng, target.props),
  }
  const names = Object.keys(all).filter(() => prng.chance(0.35))
  const given = Object.fromEntries((names.length > 0 ? names : ['x']).map((name) =>
    [name, all[name]]))
  if (prng.chance(0.8)) return { id: target.id, ...given }
  return { id: target.id, ...given, [pick(prng, [...Object.keys(all), 'type', 'meta', 'parentId',
    'isLocked', '__proto__', 'constructor'])]: odd_some(prng) }
}

// An edit of any of the shapes there. Each adds something with words of its own, so that it can be
// told afterwards whether it was made.
export function edit_some(prng: Prng, targets: readonly Target[], words: string): Call {
  const free = targets.filter(({ kept }) => !kept)
  const some = mixed(prng, prng.chance(0.75) ? free : targets).slice(0, prng.below(4))
  const remove = some.filter(() => prng.chance(0.08)).map(({ id }) => id)
  const update = some.filter(({ id }) => !remove.includes(id)).map((one) => change_some(prng, one))
  if (prng.chance(0.03) && update[0] !== undefined) update.push(update[0])
  const more = prng.chance(0.03) ? script_edit_changes_max : 1
  const added = Array.from({ length: more }, (_, at) => `${words}${at === 0 ? '' : `-${at}`}`)
  const add = added.map((text) => ({
    type: pick(prng, ['geo', 'text', 'note']), x: prng.between(-900, 900),
    y: prng.between(900, 1900), text,
    ...(prng.chance(0.1) && { [pick(prng, ['x', 'w', 'h', 'type', 'id'])]: odd_some(prng) }),
  }))
  const code = `board.edit(${written({ update, remove, add })})`
  return { code, edit: { update, remove, added } }
}

// Each in its turn, edits as often as they are taken, and at the end the program says which edits
// it was told were made. It tells it in the drawing: it has no other way.
export const edit_ms = Math.ceil(1000 / script_edits_per_second) + 10
export const call_ms = 4
export const told_words = 'made:'

export function program_of(calls: readonly Call[], run: string, begins: string, ends: string) {
  return `const made = []
const calls = [
${calls.map(({ code }) => `() => ${code}`).join(',\n')}
]
const edits = ${JSON.stringify(calls.flatMap(({ edit }, at) => edit === undefined ? [] : [at]))}
const told = (at) => (done) => { if (done.ok === true) made.push(at) }
let next = 0
const ends = () => { ${ends} }
const one = () => {
  if (next === calls.length) {
    setTimeout(() => {
      const text = '${told_words}${run}:' + made.join(',')
      board.edit({ add: [{ type: 'text', x: 0, y: -900, text }] })
      setTimeout(ends, 500)
    }, 2500)
    return
  }
  const at = next
  next += 1
  try {
    const done = calls[at]()
    if (edits.includes(at)) done.then(told(at))
  } catch {}
  setTimeout(one, edits.includes(at) ? ${edit_ms} : ${call_ms})
}
${begins}`
}
