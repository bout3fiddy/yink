// Lose the reply to a real Play, then use the restart that the simulator already makes.
// Remember what was sent before dropping the reply. A completed read before the restart is
// independent evidence of a commit. Never infer one just from a lost connection.

import { workflow_noted } from '../agents/ledger'
import { untroubled } from '../agents/untroubled'
import { pick } from '../outside/chance'
import type { Prng } from '../prng'
import type { World } from '../world/world'
import type { Run } from './agents/flows'
import { boards_list } from './boards'
import { record, type Observer } from './requests/receipts'
import { path_workflows } from './requests/workflows'

type Receipt = Pick<Run, 'id' | 'workflow' | 'cause' | 'request_id'>
type Play = { action: 'play'; id: string; key: string }
type Lost = { readonly server: object; readonly play: Play; readonly run: Receipt }
const pending = new WeakMap<World, Lost>()
const waiting = 'Play retry after a lost reply'

// Prefer a known workflow. With none to replay, make a manual one at the documented limits.
async function workflow(world: World, prng: Prng): Promise<string | null> {
  const { stage } = world
  const { json } = await stage.ask(path_workflows)
  const flows = json?.workflows as { id: string }[] | undefined
  if (!Array.isArray(flows)) return null
  if (flows.length > 0) return pick(prng, flows).id
  const boards = (await boards_list(stage)).sessions.filter(({ id }) => id !== 'default')
  if (!boards.length) return null
  const board = pick(prng, boards).id
  const name = world.mark('workflow name', world.you, board).word.padEnd(60, 'a')
  const mark = world.mark('workflow recipe', world.you, board)
  const recipe = mark.word.padEnd(3000, 'b')
  const answer = await stage.ask(path_workflows, { json: { action: 'add', board, name, recipe } })
  world.works('make a workflow at the name and recipe limits', answer)
  const id = answer.json?.workflow?.id
  if (!answer.ok || typeof id !== 'string') return null
  workflow_noted(world, id, mark.word)
  return id
}

export async function lost_reply(world: World, prng: Prng): Promise<void> {
  const { network, stage, server } = world
  const id = await workflow(world, prng)
  if (!server || !id || network.loses_answer !== null) return
  const well = untroubled(world)
  const play: Play = { action: 'play', id, key: `again-${prng.below(1e9)}` }
  let lost = false
  const drop: NonNullable<typeof world.network.loses_answer> = (from, request) => {
    if (lost || from.owner !== stage.program || request.method !== 'POST' ||
        new URL(request.url).pathname !== path_workflows) return false
    lost = true
    return true
  }
  network.loses_answer = drop
  try {
    const answer = await stage.ask(path_workflows, { json: play })
    if (!lost || answer.status !== 0) return
  } finally {
    if (network.loses_answer === drop) network.loses_answer = null
  }
  const runs = (await stage.ask(path_workflows)).json?.runs
  if (!Array.isArray(runs)) return
  const run = runs.find((one) =>
    one.workflow === play.id && one.cause === `play:${play.key}`)
  if (!well() || !run) return
  pending.set(world, { server, play, run })
  world.not_simulated.add(waiting)
}

export function replay_check(world: Observer, run: Receipt, got: unknown, status: number): void {
  if (status === 0) return
  world.comparison('lost Play reply')
  if (status >= 200 && status < 300 && record(got) && got.id === run.id &&
      got.workflow === run.workflow && got.cause === run.cause &&
      got.request_id === run.request_id) return
  world.finding('a workflow keeps its run', 'workflow: retry after a lost reply',
    'Replaying a committed Play after restart did not return the same run and board request.',
    `Run ${run.id}, status ${status}.`)
}

export async function retry_play(world: World): Promise<void> {
  const one = pending.get(world)
  if (!one || one.server === world.server) return
  pending.delete(world)
  const well = untroubled(world)
  if (!well() || world.release_older()) return
  const { json: state } = await world.stage.ask(path_workflows)
  if (!Array.isArray(state?.workflows) || !Array.isArray(state.runs)) return
  const flow = state.workflows.find(({ id }) => id === one.play.id)
  if (!flow || flow.retired_causes?.includes(one.run.cause)) return
  const answer = await world.stage.ask(path_workflows, { json: one.play })
  if (!well() || !answer.status) return
  world.not_simulated.delete(waiting)
  replay_check(world, one.run, answer.json?.run, answer.status)
}
