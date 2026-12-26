// Programs for shapes, tried before they are put on a board. Half of them are those an agent puts
// on boards, tried with the drawing that is there and the touches of a hand. The others are made
// of doings whose outcome is known beforehand, by what the help says of each, so that all that the
// try tells of them can be compared.

import {
  script_edits_burst_max, script_edits_per_second, script_text_length_max,
} from '../../shared/board_script'
import { pick, pick_weighted } from '../outside/chance'
import { kind_make } from '../pen/kinds'
import type { Prng } from '../prng'
import { bind, said, type Given, type Json, type Made } from './commands'
import { file_text, type Scene } from './commands_canvas'
import { file_put } from './file_put'

type Touch = { at: number; tap?: unknown; drag?: Json }
type Line = { readonly ms: number; readonly text: string }

const id = (name: string) => `shape:new-${name}`
// One inside a group, one that is locked, and one that carries the program.
const shape_names = ['own', 'one', 'group', 'inside', 'locked']
const page = { id: 'page:page', typeName: 'page', name: 'Page 1', index: 'a1', meta: {} }
const phases = ['start', 'move', 'move', 'end', 'cancel']

// What of a drawing a program changed, for the screen it runs on or for all.
class Drawn {
  readonly there = new Set(shape_names)
  readonly hidden = new Set<string>()
  grabbed: readonly string[] = []
  added = 0
  tokens = script_edits_burst_max
  edited_ms = 0
  readonly calls: Line[] = []
  readonly logs: Line[] = []
  readonly edits = { kept: 0, refused: 0 }
  readonly scenes: Line[] = []
  refused = 0

  within = (name: string) => name === 'inside' ? ['inside', 'group'] : [name]
  shown = (name: string) =>
    this.there.has(name) && !this.within(name).some((one) => this.hidden.has(one))

  call(ms: number, kind: string, ...about: unknown[]): void {
    this.calls.push({ ms, text: JSON.stringify([kind, ...about]) })
  }

  // An edit is made whole or not at all, and only so many in a while.
  edit(ms: number, names: readonly string[], remove: boolean, add: number): void {
    const earned = (ms - this.edited_ms) * script_edits_per_second / 1000
    this.tokens = Math.min(script_edits_burst_max, this.tokens + earned)
    this.edited_ms = ms
    const free = this.tokens >= 1
    if (free) this.tokens -= 1
    const ok = free && names.every((one) => this.there.has(one) && !['own', 'locked'].includes(one))
    this.edits[ok ? 'kept' : 'refused'] += 1
    this.call(ms, 'edit', ok)
    this.logs.push({ ms, text: `edited ${ok}` })
    if (!ok) return
    if (remove) for (const one of names) this.there.delete(one)
    if (remove && names.includes('group')) this.there.delete('inside')
    this.added += add
    // The scene is told once the changes have settled.
    this.scenes.push({ ms: ms + 60, text: `scene ${this.there.size + this.added}` })
  }
}

type Doing = (prng: Prng, ms: number, drawn: Drawn) => string
const some = (prng: Prng) => pick(prng, shape_names)
const several = (prng: Prng, part: number) => shape_names.filter(() => prng.chance(part))
const quoted = (value: unknown) => JSON.stringify(value)

const doings: readonly (readonly [Doing, number])[] = [
  [(prng, ms, drawn) => {
    const [name, text] = [some(prng), pick(prng, ['well', 'über 9', '', null])]
    drawn.call(ms, 'label', id(name), text)
    return `board.label(${quoted(id(name))}, ${quoted(text)})`
  }, 2],
  [(prng, ms, drawn) => {
    const [name, kind] = [some(prng), pick(prng, ['hide', 'hide', 'show'])]
    if (kind === 'hide') drawn.hidden.add(name)
    else drawn.hidden.delete(name)
    drawn.call(ms, kind, [id(name)])
    return `board.${kind}(${quoted(id(name))})`
  }, 3],
  [(prng, ms, drawn) => {
    const grabbed = several(prng, 0.5)
    if (grabbed.length > 0) drawn.grabbed = grabbed
    const ids = drawn.grabbed.map(id)
    if (ids.length === 0) return ''
    drawn.call(ms, 'grab', ids)
    return `board.grab(${quoted(ids)})`
  }, 3],
  [(prng, ms, drawn) => {
    const pose = { id: id(some(prng)), x: prng.below(500), opacity: 0.5 }
    drawn.call(ms, 'pose', [pose])
    return `board.pose(${quoted(pose)})`
  }, 1],
  [(prng, ms, drawn) => {
    const hz = prng.between(100, 900)
    drawn.call(ms, 'tone', hz)
    return `board.tone({ hz: ${hz}, for: 0.2 })`
  }, 1],
  [(_, ms, drawn) => {
    drawn.logs.push({ ms, text: `at ${ms}` })
    return `console.log('at', ${ms})`
  }, 1],
  [(prng, ms, drawn) => {
    const names = several(prng, 0.3)
    const [remove, add] = [prng.chance(0.3), names.length === 0 || prng.chance(0.2) ? 1 : 0]
    drawn.edit(ms, names, remove, add)
    const all = {
      ...(remove ? { remove: names.map(id) }
        : { update: names.map((one) => ({ id: id(one), x: prng.below(300) })) }),
      ...(add > 0 && { add: [{ type: 'note', x: 9, y: 9, text: 'new' }] }),
    }
    return `edit(${quoted(all)})`
  }, 4],
  [(prng, ms, drawn) => {
    const count = prng.between(2, script_edits_burst_max + 9)
    for (let at = 0; at < count; at += 1) drawn.edit(ms, ['one'], false, 0)
    return `for (let at = 0; at < ${count}; at += 1) {
  edit({ update: [{ id: '${id('one')}', y: at }] })
}`
  }, 1],
  // Not what the help says a screen takes: told as refused, and the program goes on.
  [(prng, _, drawn) => {
    drawn.refused += 1
    return pick(prng, [
      `board.label('${id('one')}', 'x'.repeat(${script_text_length_max + 1}))`, 'board.hide([7])',
      `board.pose([{ id: '${id('one')}', x: 'far' }])`, 'board.tone({ hz: -5, for: 1 })',
    ])
  }, 1],
]
const begins = `board.on('scene', (shapes) => console.log('scene ' + shapes.length))
board.on('tap', ({ id }) => board.label(id, 'tapped'))
board.on('drag', ({ id, phase }) => console.log(phase, id))
const edit = async (all) => console.log('edited', (await board.edit(all)).ok)`

function touch_made(prng: Prng, ms: number, drawn: Drawn): Touch {
  const name = some(prng)
  const at = ms / 1000
  const [x, y] = [prng.below(300), prng.below(300)]
  if (prng.chance(0.5)) {
    if (drawn.shown(name)) drawn.call(ms, 'label', id(name), 'tapped')
    else drawn.refused += 1
    return { at, tap: prng.chance(0.5) ? id(name) : { id: id(name), x, y } }
  }
  const phase = pick(prng, phases)
  const held = drawn.within(name).find((one) => drawn.grabbed.includes(one))
  if (held === undefined || !drawn.shown(name)) drawn.refused += 1
  else drawn.logs.push({ ms, text: `${phase} ${id(held)}` })
  return { at, drag: { id: id(name), phase, x, y } }
}

type Plan = { source: string; touches: Touch[]; seconds: number; drawn: Drawn
  ended: 'end' | 'failed' | null; ended_ms: number }

function plan_made(prng: Prng): Plan {
  const drawn = new Drawn()
  // Never the very moment of a picture, which may count as before the end or after.
  const hundredths = pick(prng, [51, 201, 501, 1201])
  const seconds = hundredths / 100
  const ended = pick(prng, [null, null, 'end', 'failed'] as const)
  const ended_ms = ended === null ? hundredths * 10 : prng.below(hundredths) * 10 + 5
  const [lines, touches] = [[begins], [] as Touch[]]
  const moments = Array.from({ length: prng.between(1, 25) }, () => prng.below(hundredths))
  for (const moment of [...new Set(moments)].sort((a, b) => a - b)) {
    const ms = moment * 10 + 3
    // What was to come after the end does not.
    const heard = ms < ended_ms ? drawn : new Drawn()
    if (prng.chance(0.4)) {
      touches.push(touch_made(prng, ms, heard))
      continue
    }
    const doing = pick_weighted(prng, doings)(prng, ms, heard)
    lines.push(`setTimeout(() => { ${doing} }, ${ms})`)
  }
  if (prng.chance(0.4)) lines.push(beat_made(prng, drawn, ended_ms))
  if (ended === 'end') {
    drawn.call(ended_ms, 'end')
    lines.push(`setTimeout(() => board.end(), ${ended_ms})`)
  }
  if (ended === 'failed') {
    lines.push(`setTimeout(() => { throw new Error('no more') }, ${ended_ms})`)
  }
  return { source: lines.join('\n'), touches, seconds, drawn, ended, ended_ms }
}

// What goes on by itself, by the clock or with each picture the screen draws.
function beat_made(prng: Prng, drawn: Drawn, ended_ms: number): string {
  if (prng.chance(0.5)) {
    // Which comes first is open where the last beat and the end are at the same moment.
    let every_ms = prng.between(2, 40) * 10
    while (ended_ms % every_ms === 0) every_ms += 10
    for (let ms = every_ms; ms <= ended_ms; ms += every_ms) drawn.call(ms, 'choose', 'step', 'on')
    return `setInterval(() => board.choose('step', 'on'), ${every_ms})`
  }
  const count = prng.between(1, 90)
  for (let at = 1; at <= count && at * 1000 / 60 <= ended_ms; at += 1) {
    drawn.call(Math.round(at * 1000 / 60), 'hush')
  }
  return `let left = ${count}
const draw = () => { board.hush(); left -= 1; if (left > 0) requestAnimationFrame(draw) }
requestAnimationFrame(draw)`
}

const in_order = (lines: readonly Line[]) =>
  lines.map(({ ms, text }) => `${String(ms).padStart(6)} ${text}`).sort()

// Each call in the words of `Drawn.call`.
function call_told({ ms, kind, ...rest }: Json): Line {
  const about = kind === 'edit' ? [rest.result?.ok] : kind === 'tone' ? [rest.tone?.hz]
    : Object.values(rest)
  return { ms, text: JSON.stringify([kind, ...about]) }
}

// Of two lists, only what one of them has.
function apart(is: unknown, due: unknown): string {
  if (!Array.isArray(is) || !Array.isArray(due)) return `is ${quoted(is)}, due ${quoted(due)}`
  const more = is.filter((one) => !due.includes(one))
  const less = due.filter((one) => !is.includes(one))
  return `too much ${quoted(more)}\nmissing ${quoted(less)}`
}

function plan_judged({ world }: Given, plan: Plan, told: Json, code: number): void {
  const { drawn, ended, ended_ms } = plan
  const last = drawn.scenes.filter(({ ms }, at, all) =>
    ms <= ended_ms && (all[at + 1] === undefined || all[at + 1]!.ms > ms + 60))
  const first = { ms: 0, text: `scene ${shape_names.length}` }
  const due = {
    ends: [ended, ended === 'failed' ? 1 : 0], seconds: ended_ms / 1000,
    calls: in_order(drawn.calls), logs: in_order([first, ...last, ...drawn.logs]),
    edits: drawn.edits, refused: drawn.refused,
    errors: ended === 'failed' ? [`${ended_ms} no more`] : [],
  }
  const summary = told.summary ?? {}
  const is = {
    ends: [summary.ended, code], seconds: summary.seconds,
    calls: in_order((told.calls ?? []).map(call_told)), logs: in_order(told.logs ?? []),
    edits: summary.edits, refused: summary.refused,
    errors: (told.errors ?? []).map(({ ms, message }: Json) => `${ms} ${message}`),
  }
  for (const part of Object.keys(due) as (keyof typeof due)[]) {
    if (Bun.deepEquals(due[part], is[part])) continue
    world.finding('the rest keeps working', `a script is tried otherwise: ${part}`,
      'What a try of a script tells is not what the script does.',
      `${told.message}\n${plan.source}\ntouches ${quoted(plan.touches)}\n` +
        apart(is[part], due[part]))
    return
  }
}

export function script_known(given: Given): Made {
  const { prng } = given
  const plan = plan_made(prng)
  const name = `try-${prng.below(1e6)}`
  const put = (what: string, value: unknown) =>
    file_put(given, `${name}-${what}.json`, JSON.stringify(value))
  const box = { type: 'geo', x: 0, y: 0, props: { w: 90, h: 90 } }
  const own = { ...box, meta: { script: { source: plan.source } } }
  const adds = shape_names.map((one) => ({
    ...(one === 'own' ? own : one === 'group' ? { type: 'group', x: 0, y: 0, props: {} } : box),
    id: id(one), parentId: one === 'inside' ? id('group') : page.id,
    ...(one === 'locked' && { isLocked: true }),
  }))
  const scene = { session: given.board, base_sequence: 0, records: [page], hashes: {} }
  const scene_file = put('scene', scene)
  const { refused_ms } = given.world.mac
  const refused_before = refused_ms.length
  return {
    args: ['--scene', scene_file, '--edit', put('edit', { adds }), '--shape', id('own'),
      '--touches', put('touches', plan.touches), `--seconds=${plan.seconds}`, '--json'],
    works: false,
    judge: (told, code) => {
      // With its folder renamed meanwhile, the files are elsewhere. A try needs a program of its
      // own, which the computer may refuse to start.
      if (file_text(given.world, scene_file) === null) return
      if (refused_ms.length === refused_before) plan_judged(given, plan, told, code)
    },
  }
}

// One of those agents put on boards, laid over the drawing of the board.
export async function script_real(given: Given): Promise<Made | null> {
  const { prng, board, world } = given
  const read = await given.ask(['whiteboard-scene', ...bind(given), '--json'])
  const text = typeof read?.scene_path === 'string' ? file_text(world, read.scene_path) : null
  if (text === null) return null
  const { records } = JSON.parse(text) as Scene
  const parent = pick(prng, records.filter(({ typeName }) => typeName === 'page')).id
  const kind = pick(prng, ['script', 'sketch'])
  const { shapes } = kind_make({
    prng, id, words: (length_max) => said(given, 'shape', length_max, board).text, controls: [],
  }, kind)
  const adds = shapes.map(({ name, inside, ...shape }) => ({
    ...shape, id: id(name), parentId: inside === undefined ? parent : id(inside),
  }))
  const names = shapes.map(({ name }) => id(name)).concat('knob', 'key', 'piece', 'shape:none')
  const touches = Array.from({ length: prng.below(12) }, () => {
    const [on, x, y] = [pick(prng, names), prng.below(400), prng.below(400)]
    const what = prng.chance(0.5) ? { tap: prng.chance(0.5) ? on : { id: on, x, y } }
      : { drag: { id: on, phase: pick(prng, phases), x, y } }
    return { at: prng.below(500) / 100, ...what }
  })
  const name = `try-${prng.below(1e6)}`
  const put = (what: string, value: unknown) =>
    file_put(given, `${name}-${what}.json`, JSON.stringify(value))
  return {
    args: ['--scene', String(read!.scene_path), '--edit', put('edit', { adds }),
      '--shape', adds[0]!.id,
      ...(prng.chance(0.7) ? ['--touches', put('touches', touches)] : []),
      ...(prng.chance(0.4) ? ['--tap', `${pick(prng, names)}@4,9`] : []), '--json'],
    works: false,
  }
}
