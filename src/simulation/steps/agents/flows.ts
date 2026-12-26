// Workflows as the person has them from the board's page: added, changed, given times to run at,
// played, stopped and taken away. What runs is checked in checks.ts.

import { ledger_of, workflow_noted, workflow_played } from '../../agents/ledger'
import { untroubled } from '../../agents/untroubled'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Browser } from '../../world/browser'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { yours } from '../boards'
import { run_cause } from './causes'
import { board_rests, board_some, chat_read } from './life'

export type Run = {
  id: string; workflow: string; cause: string; board: string; phase: string; request_id: string
  started_at_ms: number; agent?: string | null
  outcome: { outcome: string; output?: string | null; steps?: unknown[] } | null
}
export type Flow = {
  id: string; name: string; board: string; recipe: string
  schedule?: { on: boolean; due_ms: number | null; done?: { at_ms: number | null } } | null
}
export type Flows = { workflows: Flow[]; runs: Run[] }

const route = '/api/workflows'
const run_ms_max = 10 * 60_000

export async function flows_read(browser: Browser): Promise<Flows | null> {
  const { ok, json } = await browser.ask(route)
  return ok && Array.isArray(json?.workflows) && Array.isArray(json?.runs)
    ? json as unknown as Flows : null
}

// Most often in some minutes, so that it runs while the run goes on. The times of a day are in
// order, as the page gives them.
function times(world: World, prng: Prng) {
  const now = new Date(world.mac.date_ms() + prng.between(1, 90) * 60_000)
  const soon = now.getHours() * 60 + now.getMinutes()
  const later = prng.chance(0.3) ? [0, 7, 90] : [0]
  const [minute, ...also] = later.map((more) => (soon + more) % 1440).sort((a, b) => a - b)
  const days = pick(prng, [[0, 1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5], [now.getDay()]])
  return { days, minute, ...(also.length > 0 && { also }), from: null, until: null,
    on: prng.chance(0.9) }
}

async function added(world: World, prng: Prng, browser: Browser): Promise<Flow | null> {
  const board = await board_some(world, prng, browser)
  if (board === null) return null
  const mark = world.mark('workflow recipe', world.you, board)
  const name = world.mark('workflow name', world.you, board)
  const answer = await browser.ask(route, { json: {
    action: 'add', board, name: name.word, recipe: world.words(prng, mark, 2900),
    ...(prng.chance(0.5) && { schedule: times(world, prng) }),
  } })
  const flow = answer.json?.workflow as Flow | undefined
  world.works('add a workflow', answer)
  if (flow !== undefined) workflow_noted(world, flow.id, mark.word)
  return flow ?? null
}

async function flow_some(world: World, prng: Prng, browser: Browser): Promise<Flow | null> {
  const { workflows } = await flows_read(browser) ?? { workflows: [] }
  // A list holds so many.
  const full = workflows.length > 20
  if (full || (workflows.length > 0 && prng.chance(0.8))) return pick(prng, workflows)
  return added(world, prng, browser)
}

// Waits for the end of a run. Its request is made once an agent is there, which may ask before it
// does something.
export async function run_rests(
  world: World, prng: Prng, browser: Browser, run: Run,
): Promise<Run> {
  let now = run
  for (let wait_ms = 500; now.phase !== 'ended' && wait_ms < run_ms_max; wait_ms *= 1.5) {
    await settled(world, wait_ms)
    await board_rests(world, prng, browser, run.board, 'answer what a workflow asks')
    now = (await flows_read(browser))?.runs.find(({ id }) => id === run.id) ?? now
  }
  return now
}

const played: Step = {
  name: 'a workflow is played', weight: 4, calm: true,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const flow = await flow_some(world, prng, browser)
    if (flow === null) return
    const key = `play-${prng.below(1e9)}`
    // Tapped twice, or sent again as no answer came.
    const taps = world.calm || prng.chance(0.7) ? 1 : 2
    const answers = await Promise.all(Array.from({ length: taps }, () =>
      browser.ask(route, { json: { action: 'play', id: flow.id, key } })))
    for (const { status, json, text } of answers) {
      const run = json?.run as Run | undefined
      world.note(`${flow.id} is played: ${status} ${run?.id ?? text.slice(0, 80)}`)
      workflow_played(world, flow.id, key, run?.id)
    }
    const run = answers[0]!.json?.run as Run | undefined
    if (!world.calm || run === undefined) return
    const well = untroubled(world)
    const now = await run_rests(world, prng, browser, run)
    if (!well()) return
    const ok = now.phase === 'ended'
    const chat = ok ? null : await chat_read(browser, now.board)
    const cause = ok ? '' : run_cause(world, chat ?? undefined, now)
    world.works(`run a workflow${cause}`, { ok, status: answers[0]!.status,
      text: JSON.stringify(now).slice(0, 1500) })
  },
}

const changed: Step = {
  name: 'a workflow is changed', weight: 3,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const flow = await flow_some(world, prng, browser)
    if (flow === null) return
    const what = pick(prng, ['recipe', 'recipe', 'times', 'times', 'switch', 'remove'] as const)
    const mark = world.mark('workflow recipe', world.you, flow.board)
    const asked = {
      recipe: () => ({ action: 'change', recipe: world.words(prng, mark, 2900) }),
      times: () => ({ action: 'change', schedule: times(world, prng) }),
      switch: () => ({ action: 'change', scheduled: prng.chance(0.6) }),
      remove: () => ({ action: 'remove' }),
    }[what]()
    const answer = await browser.ask(route, { json: { id: flow.id, ...asked } })
    world.note(`${flow.id} is changed, ${what}: ${answer.status}`)
    if (!answer.ok) return
    if (what === 'recipe') workflow_noted(world, flow.id, mark.word)
    if (what === 'remove') workflow_noted(world, flow.id, null)
  },
}

const stopped: Step = {
  name: 'a run is stopped', weight: 1,
  run: async (world, prng) => {
    const browser = yours(world, prng)
    const runs = (await flows_read(browser))?.runs.filter(({ phase }) => phase !== 'ended') ?? []
    if (runs.length === 0) return
    const run = pick(prng, runs)
    const answer = await browser.ask(route, { json: { action: 'stop', run: run.id } })
    world.note(`the run ${run.id} is stopped: ${answer.status}`)
    if (answer.ok) ledger_of(world).runs_stopped.add(run.request_id)
  },
}

export const flow_steps: readonly Step[] = [played, changed, stopped]
