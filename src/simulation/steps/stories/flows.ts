import { ledger_of, workflow_noted } from '../../agents/ledger'
import { pick, pick_weighted } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Json } from '../../world/effects'
import { settled } from '../../world/run'
import type { World } from '../../world/world'
import { chat_read } from '../agents/life'
import { at_rest } from '../requests/sent_again'
import { runs_counted } from '../requests/workflows'
import {
  day_ms, hand_made, hour_ms, minute_ms, time_passes, work_begins, type Hand, type Way,
} from './common'

const path = '/api/workflows'
const rule = 'what the documentation promises'
const most = { flows: 3, times: 12, runs: 50 } as const
const did = { least: 7, most: 13 } as const
const begins_ms = 30_000
const margin_ms = 4000
const leaves_ms = 3 * minute_ms
const days_all = [0, 1, 2, 3, 4, 5, 6] as const

type Times = {
  readonly days: readonly number[]; readonly minutes: readonly number[]
  readonly from: string | null; readonly until: string | null
}
type Flow = {
  readonly id: string; readonly board: string; name: string; recipe: string
  times: Times | null; on: boolean
  readonly ends: boolean; over: boolean
  since_ms: number; said_ms: number
}
type Run = {
  id: string; workflow: string; request_id: string; phase: string; started_at_ms: number
  by: { kind: string }; agent?: string; outcome: { ended_at_ms?: number } | null
}
type Told = {
  workflows: (Json & { id: string; schedule: Json | null })[]; runs: Run[]
}

const two = (value: number) => String(value).padStart(2, '0')
const day_named = (at: Date) => `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`

const within = ({ from, until }: Times, day: string) =>
  (from === null || day >= from) && (until === null || day <= until)

function moments(times: Times, after_ms: number, until_ms: number): number[] {
  const all: number[] = []
  const start = new Date(after_ms)
  for (let ahead = 0; ahead < 400; ahead += 1) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + ahead)
    if (day.getTime() > until_ms) break
    if (!times.days.includes(day.getDay()) || !within(times, day_named(day))) continue
    for (const minute of times.minutes) {
      const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minute)
      if (at.getTime() > after_ms && at.getTime() <= until_ms) all.push(at.getTime())
    }
  }
  return all.sort((one, other) => one - other)
}

const clock_changes = (at_ms: number) =>
  new Date(at_ms - 2 * hour_ms).getTimezoneOffset() !==
    new Date(at_ms + 2 * hour_ms).getTimezoneOffset()

class Flows {
  readonly flows: Flow[] = []

  constructor(readonly world: World, readonly prng: Prng, readonly hand: Hand | null,
    readonly boards: readonly string[]) {}

  now_ms = (): number => this.world.mac.date_ms()

  tell(key: string, words: string, detail: unknown): void {
    if (!this.world.calm || !this.world.serving()) return
    this.world.finding(rule, `workflows: ${key}`, words, JSON.stringify(detail).slice(0, 2000))
  }

  async asks(
    board: string, json: Json,
  ): Promise<{ ok: boolean; status: number; json: Json | null }> {
    const { hand, prng, world } = this
    if (hand !== null && hand.agent.board === board && prng.chance(0.4)) {
      return hand.asks(path, json)
    }
    return world.stage.ask(path, { json })
  }

  async told(): Promise<Told | null> {
    const { ok, json } = await this.world.stage.ask(path)
    if (!ok) return null
    const told = json as unknown as Told
    runs_counted(this.world, told.runs)
    return told
  }
}

function times_some(all: Flows): Times {
  const { prng } = all
  const now = new Date(all.now_ms())
  const soon = now.getHours() * 60 + now.getMinutes()
  const count = prng.chance(0.5) ? 1 : prng.between(2, most.times)
  const step = prng.between(8, 45)
  const minutes = new Set<number>()
  for (let at = 0; at < count; at += 1) {
    minutes.add((soon + (prng.chance(0.7) ? prng.between(1, 4) + at * step : prng.below(1440))) %
      1440)
  }
  const apart = [...minutes].sort((a, b) => a - b).filter((minute, at, sorted) =>
    at === 0 || minute - sorted[at - 1]! >= 7)
  const day = (days: number) => day_named(new Date(all.now_ms() + days * day_ms))
  const some = days_all.filter(() => prng.chance(0.5))
  const first = prng.chance(0.25) ? prng.between(-1, 2) : null
  return {
    days: prng.chance(0.5) || some.length === 0 ? [...days_all] : some, minutes: apart,
    from: first === null ? null : day(first),
    until: prng.chance(0.25) ? day(Math.max(0, first ?? 0) + prng.below(3)) : null,
  }
}

const as_asked = ({ days, minutes: [minute, ...also], from, until }: Times, on: boolean): Json =>
  ({ days, minute, ...(also.length > 0 && { also }), from, until, on })

async function made(all: Flows): Promise<void> {
  const { world, prng, flows, boards } = all
  if (flows.length >= most.flows) return changed(all)
  const board = pick(prng, boards)
  const mark = world.mark('workflow recipe', world.you, board)
  const name = world.mark('workflow name', world.you, board).word
  const recipe = world.words(prng, mark, 600)
  const ends = prng.chance(0.3)
  const times = { ...times_some(all), ...(ends && { until: null }) }
  const on = prng.chance(0.85)
  const now_ms = all.now_ms()
  const { ok, json } = await all.asks(board, { action: 'add', board, name, recipe,
    schedule: { ...as_asked(times, on), ...(ends && { done: true }) } })
  const id = (json?.workflow as { id?: string } | undefined)?.id
  if (!ok || id === undefined) return
  workflow_noted(world, id, mark.word)
  flows.push({ id, board, name, recipe, times, on, ends, over: false, since_ms: now_ms,
    said_ms: now_ms })
}

async function changed(all: Flows): Promise<void> {
  const { world, prng, flows } = all
  if (flows.length === 0) return
  const flow = pick(prng, flows)
  const what = pick(prng, ['words', 'times', 'switch', 'switch'] as const)
  const mark = world.mark('workflow recipe', world.you, flow.board)
  const recipe = world.words(prng, mark, 600)
  const times = { ...times_some(all), ...(flow.ends && { until: null }) }
  const now_ms = all.now_ms()
  const json = what === 'words' ? { recipe } : what === 'switch' ? { scheduled: !flow.on }
    : { schedule: { ...as_asked(times, flow.on), ...(flow.ends && { done: true }) } }
  const answer = await all.asks(flow.board, { action: 'change', id: flow.id, ...json })
  if (answer.status === 0) return void flows.splice(flows.indexOf(flow), 1)
  if (!answer.ok) {
    return all.tell(`one cannot be changed: ${what}`,
      'A workflow that is there cannot be changed.', { flow, json, answer: answer.json })
  }
  if (what === 'words') {
    workflow_noted(world, flow.id, mark.word)
    Object.assign(flow, { recipe, said_ms: now_ms })
    return
  }
  if (what === 'times') return void Object.assign(flow, { times, since_ms: now_ms, over: false })
  Object.assign(flow, { on: !flow.on, since_ms: now_ms, over: flow.over && flow.on })
}

async function played(all: Flows): Promise<void> {
  const { prng, flows } = all
  const open = new Set((await all.told())?.runs.filter(({ phase }) => phase !== 'ended')
    .map(({ workflow }) => workflow))
  const free = flows.filter(({ id }) => !open.has(id))
  if (free.length === 0) return
  const flow = pick(prng, free)
  const json = { action: 'play', id: flow.id, key: `story-${prng.below(1e9)}` }
  const first = await all.asks(flow.board, json)
  const again = await all.asks(flow.board, json)
  if (first.status === 0 || again.status === 0) return
  const [run, same] = [first, again].map((one) => (one.json?.run as Run | undefined)?.id)
  if (first.ok && run !== undefined && (!again.ok || run === same)) return
  all.tell(first.ok ? 'one key, two runs' : 'one cannot be played', first.ok
    ? 'A workflow played twice with the same key ran twice.'
    : `A workflow cannot be played${flow.over ? ' after it was done' : ''}.`,
    { flow, first: first.json, again: again.json })
}

async function finished(all: Flows): Promise<void> {
  const flow = all.flows.find(({ ends, over, on }) => ends && !over && on)
  if (flow === undefined) return
  const why = 'All of it is done'
  const { ok } = await all.asks(flow.board, { action: 'done', id: flow.id, why })
  if (ok) flow.over = true
}

async function removed(all: Flows): Promise<void> {
  const { flows, prng, world } = all
  if (flows.length < 2) return
  const flow = pick(prng, flows)
  const answer = await all.asks(flow.board, { action: 'remove', id: flow.id })
  if (answer.status === 0 || answer.ok) flows.splice(flows.indexOf(flow), 1)
  if (!answer.ok) return
  workflow_noted(world, flow.id, null)
  const told = await all.told()
  const left = told?.workflows.some(({ id }) => id === flow.id) ||
    told?.runs.some(({ workflow, phase }) => workflow === flow.id && phase === 'ended')
  if (left) all.tell('one that was deleted is there', 'A workflow, or a run of it, is told of ' +
    'after it was deleted.', flow)
}

async function none_just_due(all: Flows): Promise<void> {
  const { world, flows } = all
  for (let left = 5; left > 0; left -= 1) {
    const now_ms = all.now_ms()
    const due = flows.some(({ times }) =>
      times !== null && moments(times, now_ms - begins_ms - margin_ms, now_ms).length > 0)
    if (!due) return
    await settled(world, begins_ms + margin_ms)
  }
}

async function goes_on(all: Flows): Promise<void> {
  const { world, prng, flows } = all
  await none_just_due(all)
  const way = pick_weighted<Way>(prng, [['awake', 5], ['asleep', 2.5], ['off', 1.5]])
  const now_ms = all.now_ms()
  const next = flows.filter(({ on, over }) => on && !over).flatMap(({ times }) =>
    times === null ? [] : moments(times, now_ms, now_ms + 8 * day_ms).slice(0, 4))
  const long = way === 'awake' ? prng.between(10, 180) * minute_ms
    : prng.between(1, prng.chance(0.3) ? 60 : 8) * hour_ms
  const at_ms = next.length > 0 && prng.chance(0.75) ? pick(prng, next) - now_ms : long
  const ms = (way === 'awake' ? Math.min(at_ms, 4 * hour_ms) : at_ms) + prng.between(70, 400) * 1000
  const up_ms = await time_passes(world, ms, way)
  await none_just_due(all)
  const told = await all.told()
  if (told === null) return
  for (const flow of flows) runs_held(all, flow, told.runs, now_ms, up_ms, way)
  await agents_held(all, told.runs)
}

function runs_held(
  all: Flows, flow: Flow, runs: readonly Run[], from_ms: number, up_ms: number, way: Way,
): void {
  if (runs.length >= most.runs || flow.times === null) return
  const now_ms = all.now_ms()
  const own = runs.filter(({ workflow }) => workflow === flow.id)
  const begun = own.filter(({ by, started_at_ms }) =>
    by.kind === 'schedule' && started_at_ms > from_ms).map(({ started_at_ms }) => started_at_ms)
    .sort((one, other) => one - other)
  const runs_on = flow.on && !flow.over
  const due = runs_on ? moments(flow.times, Math.max(from_ms, flow.since_ms), now_ms) : []
  const about = { way, from_ms, up_ms, now_ms, due, begun, flow }
  if (due.some(clock_changes)) return
  const day = day_named(new Date(up_ms))
  const missed = way !== 'awake' && due.some((at_ms) => at_ms <= up_ms)
  const wanted = [...(missed && within(flow.times, day) ? [up_ms] : []),
    ...due.filter((at_ms) => way === 'awake' || at_ms > up_ms)]
  const rest = [...begun]
  for (const at_ms of wanted) {
    const found = rest.findIndex((begun_ms) =>
      begun_ms >= at_ms - margin_ms && begun_ms <= at_ms + begins_ms + margin_ms)
    if (found >= 0) {
      rest.splice(found, 1)
      continue
    }
    const open = own.some(({ started_at_ms, outcome }) => started_at_ms <= at_ms + begins_ms &&
      (outcome?.ended_at_ms ?? Infinity) >= at_ms - margin_ms)
    if (open) continue
    const [first] = moments({ ...flow.times, from: null }, Math.max(from_ms, flow.since_ms), now_ms)
    const began = first !== due[0] ? ', as its first day came' : ''
    return all.tell(at_ms === up_ms ? `a time that was missed is not made up for${began}`
      : 'one does not run in time', 'A workflow does not run at its time, or half a minute later.',
    { at_ms, ...about })
  }
  if (rest.length === 0) return
  const why = flow.over ? ', it is done' : !flow.on ? ', it is switched off'
    : due.length === 0 ? ', at no time of its' : ''
  all.tell(`one runs too often${why}`,
    `A workflow ran more often than its times say${why}.`, { rest, ...about })
}

async function agents_held(all: Flows, runs: readonly Run[]): Promise<void> {
  const { world, flows } = all
  const { handed } = ledger_of(world)
  for (const board of new Set(flows.map((flow) => flow.board))) {
    const chat = await chat_read(world.stage, board)
    if (chat === null) continue
    for (const run of runs) {
      const flow = flows.find(({ id }) => id === run.workflow)
      if (flow?.board !== board) continue
      const item = chat.items?.find(({ request_id }) => request_id === run.request_id)
      if (item === undefined) continue
      const by = new Set(handed.filter(({ id }) => id === item.id).map(({ program }) => program))
      const more = handed.find(({ id, program }) => by.has(program) && id !== item.id)
      const over_ms = all.now_ms() - (run.outcome?.ended_at_ms ?? Infinity)
      const stays = over_ms > leaves_ms && [...by].some((program) => !program.gone)
      if (by.size > 1 || more !== undefined || stays) {
        all.tell(by.size > 1 ? 'two agents are given one run' : more !== undefined
          ? 'the agent of a run takes more than that' : 'the agent of a run does not end',
        'The agent of a run is there for that run alone, and ends with it.',
        { run, also: more?.text.slice(0, 200) })
      }
      const text = item.text ?? ''
      const other = !text.includes(flow.name) || !text.includes(flow.recipe.trim())
      if (other && run.started_at_ms > flow.said_ms + margin_ms) {
        all.tell('a run is told something else', 'A run is not told what its workflow says.',
          { flow, text: text.slice(0, 700) })
      }
    }
  }
}

async function held(all: Flows): Promise<void> {
  const told = await all.told()
  if (told === null) return
  for (const flow of all.flows) {
    const one = told.workflows.find(({ id }) => id === flow.id)
    if (one === undefined) {
      all.tell('one is gone', 'A workflow is not told of any more.', flow)
      continue
    }
    const { days, minute, also = [], from = null, until = null, on, due_ms } = one.schedule ?? {}
    const is = JSON.stringify([one.name, one.recipe, days, [minute, ...also as number[]], from,
      until, on])
    const { name, recipe, times } = flow
    const was = JSON.stringify([name, recipe.trim(), times?.days, times?.minutes, times?.from,
      times?.until, flow.on])
    if (is !== was && !flow.over) {
      all.tell('one is not told as it was given', 'A workflow is told otherwise than it was given.',
        { is, was })
    }
    next_held(all, flow, due_ms as number | undefined)
  }
}

function next_held(all: Flows, flow: Flow, due_ms: number | undefined): void {
  if (flow.times === null || !flow.on || flow.over || due_ms === undefined) return
  const now_ms = all.now_ms()
  const [next] = moments({ ...flow.times, from: null, until: null }, now_ms, now_ms + 9 * day_ms)
  if (next === undefined || clock_changes(next) || next === due_ms) return
  if (due_ms <= now_ms && now_ms - due_ms < begins_ms + margin_ms) return
  all.tell('one is told to run at another time', 'When a workflow runs next is told wrongly.',
    { due_ms, next, now_ms, flow })
}

const acts: readonly (readonly [(all: Flows) => Promise<void>, number])[] = [
  [made, 3], [changed, 2.5], [played, 1], [finished, 0.8], [removed, 0.5], [goes_on, 5],
]

export async function flows_story(
  world: World, prng: Prng, boards: readonly string[],
): Promise<void> {
  const ledger = ledger_of(world)
  ledger.only_answers = true
  const [board] = boards
  const hand = board === undefined || prng.chance(0.4) ? null : await hand_made(world, prng, board)
  const all = new Flows(world, prng, hand, boards)
  await made(all)
  const work = work_begins(world)
  for (let left = prng.between(did.least, did.most); left > 0 && !work.over(); left -= 1) {
    await pick_weighted(prng, acts)(all)
    await held(all)
  }
  const ids = new Set(all.flows.map(({ id }) => id))
  for (const id of ids) {
    await world.stage.ask(path, { json: { action: 'change', id, scheduled: false } })
  }
  await at_rest(world)
  for (const id of ids) {
    await world.stage.ask(path, { json: { action: 'remove', id } })
    workflow_noted(world, id, null)
  }
  await hand?.leaves()
  ledger.only_answers = false
}
