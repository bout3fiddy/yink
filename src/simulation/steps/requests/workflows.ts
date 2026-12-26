// Workflows: words an agent is given again and again, by hand or at times of the day.

import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Json } from '../../world/effects'
import { unsure, type SlotRead } from '../../world/slots'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { clean, yours } from '../boards'
import { removed_workflow } from './lists'
import { plays_of, runs_max } from './plays'
import { record, record_check, untouched_check, Versions } from './receipts'
import {
  read_began_ms, read_once, row_made, type Asked, type Left, type Row, type Rule,
} from './watch'

export const path_workflows = '/api/workflows'
type Schedule = {
  days: number[]; minute: number; also?: number[]; from: string | null; until: string | null
  on: boolean; done?: unknown
}
type Workflow = {
  id: string; name: string; board: string; recipe: string; done_means?: string
  schedule: Schedule | null; thinking?: Thinking | null; fallback?: Thinking | null
}
type Thinking = { agent: string; model: string; effort: string | null }
type Run = {
  id: string; workflow: string; board: string; cause: string; phase: string
  request_id: string; outcome: unknown
}
type State = { workflows: Workflow[]; runs: Run[] }

async function listed(world: World): Promise<State | null> {
  const state = await read_once(world, path_workflows) as State | null
  if (!Array.isArray(state?.workflows) || !Array.isArray(state?.runs)) return null
  runs_counted(world, state.runs)
  return state
}

// When it runs, without when that is next, and whether it is switched on, which is set by itself.
function times({ days, minute, also, from, until, done }: Partial<Schedule>) {
  return {
    days: Array.isArray(days) ? [...new Set(days)].sort() : days, minute, also: also ?? [],
    from: from ?? null, until: until ?? null, done: done !== undefined && done !== false,
  }
}

const read: SlotRead = async (world, name) => {
  const [, id, field] = name.split(' ')
  const all = await listed(world)
  if (all === null) return unsure
  const found = all.workflows.find((one) => one.id === id)
  if (found === undefined) return undefined
  if (field === 'on') return found.schedule?.on ?? false
  if (field === 'times') return found.schedule === null ? null : times(found.schedule)
  if (field === 'thinking' || field === 'fallback') return found[field] ?? null
  return found[field as 'name' | 'recipe' | 'done_means' | 'board']
}

export const workflows_row: Row = {
  kind: 'workflow', order: 'oldest first',
  read: async (world) => (await listed(world))?.workflows.map(({ id, name, recipe }) =>
    ({ id, place: '', text: `${name} ${recipe}` })) ?? [],
}

const fields = [
  'name', 'recipe', 'done_means', 'board', 'times', 'on', 'thinking', 'fallback',
] as const
const words = (text: unknown) => typeof text === 'string' ? text.trim() : unsure

// One that names no agent gets the first that has the model.
const whole = (thinking: unknown) =>
  typeof (thinking as Partial<Thinking> | null | undefined)?.agent === 'string' &&
  (thinking as Partial<Thinking>).effort !== undefined

// No more of it is kept than what it is made of.
const kept_of = (thinking: unknown) => {
  if (thinking === null) return null
  const { agent, model, effort } = thinking as Thinking
  return { agent, model, effort }
}

function values({ json, bound, url }: Asked) {
  const { name, recipe, done_means, schedule, scheduled, thinking, fallback } = json
  const board = bound ? url.searchParams.get('session') : json.board
  const held: Partial<Record<typeof fields[number], unknown>> = {
    ...(json.action === 'add' && typeof board === 'string' && { board }),
    ...(name !== undefined && { name: clean(name) }),
    ...(recipe !== undefined && { recipe: words(recipe) }),
    ...(done_means !== undefined && { done_means: clean(done_means) }),
    ...(typeof scheduled === 'boolean' && { on: scheduled }),
    // One that is the new first model is dropped.
    ...(thinking !== undefined && {
      thinking: whole(thinking) ? kept_of(thinking) : unsure, fallback: unsure,
    }),
    ...(fallback !== undefined && {
      fallback: fallback === null || whole(fallback) ? kept_of(fallback) : unsure,
    }),
  }
  if (typeof schedule === 'object' && schedule !== null) {
    held.times = times(schedule)
    held.on ??= (schedule as Partial<Schedule>).on ?? true
  }
  return held
}

function left(asked: Asked, id: string, board?: string): Left[] {
  return Object.entries(values(asked)).map(([field, value]) =>
    ({ name: `workflow ${id} ${field}`, value, read, ...(board !== undefined && { board }) }))
}

function sets(_: World, asked: Asked): Left[] {
  const { action, id } = asked.json
  if (typeof id !== 'string') return []
  if (action === 'change') return left(asked, id)
  if (action !== 'remove') return []
  return fields.map((field) => ({ name: `workflow ${id} ${field}`, value: undefined, read }))
}

function makes(world: World, asked: Asked, answer: Json): Left[] {
  // The promise of a Play includes the workflow itself. Register its board with the ordinary
  // write ledger so omitting both workflow and run is not mistaken for a deletion. A real
  // removal, including a deletion whose acknowledgement was lost, already updates that ledger.
  const { action, id } = asked.json
  const run = answer.run
  if (action === 'play' && typeof id === 'string' && record(run) &&
      run.workflow === id && typeof run.board === 'string') {
    return [{ name: `workflow ${id} board`, value: run.board, board: run.board, read }]
  }
  const workflow = answer.workflow as Workflow | undefined
  if (action !== 'add' || typeof workflow?.id !== 'string') return []
  row_made(world, workflows_row, workflow.id, asked)
  return left(asked, workflow.id, workflow.board)
}

const versions = new Versions()

function kept(row: Json): Json {
  const schedule = row.schedule as Schedule | null
  return {
    ...row, on: schedule?.on ?? false, times: schedule == null ? null : times(schedule),
    thinking: row.thinking ?? null, fallback: row.fallback ?? null,
  }
}

function receipt(world: World, asked: Asked, answer: Json): void {
  const { action, id, key } = asked.json
  const state = answer.state as Json
  if (Array.isArray(state?.runs)) runs_counted(world, state.runs)
  if (action === 'remove' && typeof id === 'string') removed_workflow(world, id, state)
  // Only an unbound reply lists every board. A successful change advances the version by one.
  const before = asked.bound ? [] :
    versions.before(asked.server, state?.version, state?.workflows, action === 'change')
  if (action === 'play') {
    record_check(world, 'play workflow', { workflow: id, cause: `play:${key}` }, answer.run,
      { rows: state?.runs })
    if (typeof id === 'string' && typeof key === 'string' &&
        !world.slots.away && !world.release_older()) {
      plays_of(world).accepted(world, id, key, answer.run, asked.server, world.clock.elapsed_ms())
    }
    return
  }
  if (action !== 'add' && action !== 'change') return
  const wanted = { ...values(asked), id: action === 'change' ? id : undefined }
  const what = `${action} workflow`
  record_check(world, what, wanted, answer.workflow, { rows: state?.workflows }, kept)
  const was = before.find((row) => row.id === id)
  if (was !== undefined && record(answer.workflow)) {
    untouched_check(world, what, fields, wanted, kept(was), kept(answer.workflow))
  }
}

export const workflow_rules: readonly Rule[] = [{ path: path_workflows, sets, makes, receipt }]

const date_of = (world: World, days: number) =>
  new Date(world.mac.date_ms() + days * 24 * 3600_000).toISOString().slice(0, 10)

// Now and then soon, so that it is due while the run goes on.
function schedule_some(world: World, prng: Prng): Json {
  const now = new Date(world.mac.date_ms())
  const soon = (now.getHours() * 60 + now.getMinutes() + prng.between(1, 90)) % 1440
  const minutes = [...new Set([prng.chance(0.6) ? soon : prng.below(1440),
    ...(prng.chance(0.3) ? [prng.below(1440), prng.below(1440)] : [])])].sort((a, b) => a - b)
  const days = [0, 1, 2, 3, 4, 5, 6].filter(() => prng.chance(0.7))
  const until = prng.chance(0.3) ? date_of(world, prng.between(1, 60)) : null
  return {
    days: days.length === 0 ? [prng.below(7)] : days, minute: minutes[0],
    ...(minutes.length > 1 && { also: minutes.slice(1) }),
    ...(prng.chance(0.3) && { from: date_of(world, prng.between(-3, 1)) }),
    ...(until !== null ? { until } : prng.chance(0.3) && { done: true }),
    ...(prng.chance(0.3) && { on: prng.chance(0.5) }),
  }
}

// They are written, played and stopped in `steps/agents/flows.ts`, which knows what their agents
// are told. Here they get what is left: a name, what done means, and days to begin and end on.
const workflow_named: Step = {
  name: 'a workflow is named and given days', weight: 2, calm: true, makes: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const { workflows = [] } = ((await browser.ask(path_workflows)).json ?? {}) as Partial<State>
    if (workflows.length === 0) return
    const { id, board } = pick(prng, workflows)
    const make = (kind: string, most: number) =>
      world.words(prng, world.mark(kind, world.you, board), most)
    const json = {
      action: 'change', id,
      ...(prng.chance(0.6) && { name: make('workflow name', 60) }),
      ...(prng.chance(0.4) && { done_means: make('workflow words', 120) }),
      ...(prng.chance(0.5) && { schedule: schedule_some(world, prng) }),
    }
    const answer = await browser.ask(path_workflows, { json })
    world.note(`the workflow ${id} is named: ${answer.status} ${answer.json?.code ?? ''}`)
    world.works('name a workflow or give it days', answer)
  },
}

// Which model does it, and which one in its place when that cannot start, each chosen by itself.
const model_chosen: Step = {
  name: 'a workflow is given a model', weight: 1.5, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const { workflows = [] } = ((await browser.ask(path_workflows)).json ?? {}) as Partial<State>
    if (workflows.length === 0) return
    const { id, board, thinking } = pick(prng, workflows)
    const { json } = await browser.ask(`/api/whiteboard/agent/models?session=${board}`)
    const offers = Object.entries((json?.thinkers ?? {}) as Record<string,
      { models: { id: string; efforts?: string[] }[] }>)
    const all = offers.flatMap(([agent, { models }]) => models.map((model) => ({ agent, model })))
    if (all.length === 0) return
    const second = prng.chance(0.4)
    const fit = all.filter(({ agent, model }) => !second ||
      agent !== thinking?.agent || model.id !== thinking.model)
    if (fit.length === 0) return
    const { agent, model: { id: model, efforts } } = pick(prng, fit)
    const effort = efforts !== undefined && prng.chance(0.7) ? pick(prng, efforts) : null
    const chosen = second && prng.chance(0.2) ? null : { agent, model, effort }
    const answer = await browser.ask(path_workflows,
      { json: { action: 'change', id, [second ? 'fallback' : 'thinking']: chosen } })
    world.note(`the workflow ${id} is given ${chosen?.model ?? 'no'} ${
      second ? 'second ' : ''}model: ${answer.status} ${answer.json?.code ?? ''}`)
    world.works('give a workflow a model', answer)
  },
}

// A run is there once for each press or time that began it.
export async function runs_check(world: World): Promise<void> {
  const seen = new Set<string>()
  for (const { workflow, cause, id } of (await listed(world))?.runs ?? []) {
    const key = `${workflow} ${cause}`
    if (seen.has(key)) {
      world.finding('done once, in order', 'workflow: two runs of one cause',
        'A workflow ran twice for one press of Play, or for one time.', `${key} ${id}`)
    }
    seen.add(key)
  }
}

// Those that ended, each with its workflow, as they were told last.
const ended = new WeakMap<World, Map<string, string>>()
// Where as many as are kept were told of since the last look: older ones gave way then, also when
// there are fewer by now.
const crowded = new WeakSet<World>()
export function runs_counted(world: World, runs: readonly unknown[]): void {
  if (runs.length >= runs_max) crowded.add(world)
}

// A run that ended is told of as long as its workflow is there, and while there are not too many.
export async function runs_kept_check(world: World): Promise<void> {
  const state = await listed(world)
  if (state === null) return
  const gave_way = crowded.delete(world)
  if (world.server && !world.release_older() && !world.slots.away && !world.steps_waiting) {
    plays_of(world).read(world, state.workflows, state.runs, world.server,
      read_began_ms(world, path_workflows), gave_way)
  }
  const now = new Map(state.runs.map(({ id, workflow }) => [id, workflow]))
  for (const [id, workflow] of ended.get(world) ?? []) {
    const there = state.workflows.some((one) => one.id === workflow)
    if (now.has(id) || !there || gave_way) continue
    world.finding('what was saved stays saved', 'workflow: a run is gone',
      'A run of a workflow that had ended is not told of any more.', `${workflow} ${id}`)
  }
  const over = state.runs.filter(({ phase }) => phase === 'ended')
  ended.set(world, new Map(over.map(({ id, workflow }) => [id, workflow])))
}

export const workflow_steps: readonly Step[] = [workflow_named, model_chosen]
