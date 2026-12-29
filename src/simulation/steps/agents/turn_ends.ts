import type { How } from '../../agents/ai'
import { uuid_v7 } from '../../agents/commands_canvas'
import { ledger_of, type TurnEnd } from '../../agents/ledger'
import { untroubled } from '../../agents/untroubled'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import { settled } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { request_cause } from './causes'
import {
  agent_start, board_some, chat_read, ended, free, looked, open, question_answered,
  request_noted, staffed, whiteboard, type Item,
} from './life'
import { all_rests, awake } from './terminal'

const tries_max = 5
const agents_most = 3
const hows: readonly How[] =
  ['answered', 'nothing', 'failed', 'limit', 'broken', 'dies', 'dies writing']
const phases = ['name', 'first', 'later', 'later', 'two waiting', 'stopped'] as const
type Phase = typeof phases[number]
type Asks = { asks?: { board: string; id: string; state: string }[] }

export async function asked(
  world: World, prng: Prng, board: string, to = '',
): Promise<string | null> {
  const { stage: browser } = world
  const mark = world.mark('request', browser.person, board)
  const request_id = uuid_v7(prng, browser.computer.date_ms())
  const told = request_noted(world, { board, request_id, mark })
  const answer = await browser.ask(`${whiteboard}event/v2?session=${board}`, { json: {
    kind: 'sketch_notify', request_id, text: `${to}${world.words(prng, mark, 200)}`,
    include_sketch: false,
  } })
  told(answer)
  return answer.ok ? answer.json?.id as string : null
}

async function stopped(world: World, prng: Prng, board: string, id: string): Promise<void> {
  await settled(world, prng.between(0, 600))
  for (const one of ledger_of(world).requests) if (one.id === id) one.stopped = true
  await world.stage.ask(`${whiteboard}event/stop?session=${board}`, { json: { id } })
}

export async function outcomes(
  world: World, prng: Prng, board: string, ids: readonly string[],
): Promise<Item[]> {
  let items: Item[] = []
  await looked(world, world.stage, board, (chat) => {
    items = (chat.items ?? []).filter(({ id }) => ids.includes(id))
    for (const item of items) {
      if (open(item)) void question_answered(world, prng, world.stage, board, item)
    }
    return items.length === ids.length && items.every(ended)
  })
  return items
}

function told_check(world: World, about: string, detail: string, items: readonly Item[]): void {
  const { answers } = ledger_of(world)
  for (const item of items) {
    const its = answers.filter(({ ids }) => ids.includes(item.id))
    const said = `${detail}\n${JSON.stringify(item)}\nwritten: ${
      its.map(({ end, mark }) => `${end} ${mark.word}`).join(', ')}`
    if (!ended(item)) {
      world.finding('every request ends', `does not end: ${about}`,
        `A request is still open long after its agent’s turn (${about}).`, said)
    } else if (item.state === 'updated' && item.stopped !== true && its.length > 0 &&
      its.every(({ end, ids }) => /^(failed|limit|broken)$/.test(end) && ids.at(-1) === item.id)) {
      world.finding('it is said what became of it', `an error counts as an answer: ${about}`,
        `An agent’s turn ended badly, and its request counts as answered (${about}).`, said)
    } else if (item.stopped !== true && `${item.reply ?? ''}${item.status ?? ''}`.trim() === '') {
      world.finding('it is said what became of it', `ended without a word: ${about}`,
        `A request ended, and nothing says how (${about}).`, said)
    }
  }
}

async function same_check(
  world: World, board: string, about: string, items: readonly Item[],
): Promise<void> {
  const chat = await chat_read(world.stage, board)
  const { asks = [] } = (await world.stage.ask('/api/latest')).json as Asks ?? {}
  for (const item of items) {
    const now = chat?.items?.find(({ id }) => id === item.id)
    const home = asks.find((one) => one.board === board && one.id === item.id)
    const other = ended(item) && (now !== undefined &&
      (now.state !== item.state || now.reply !== item.reply) ||
      home !== undefined && /working|attention/.test(home.state))
    if (!other) continue
    world.finding('it is said what became of it', `told in two ways: ${about}`,
      `Two places say two things of what became of a request (${about}).`,
      `${JSON.stringify(item)}\n${JSON.stringify(now ?? null)}\n${JSON.stringify(home ?? null)}`)
  }
}

async function hindered(world: World, board: string, items: readonly Item[]): Promise<boolean> {
  const left = items.find((item) => !ended(item))
  const chat = left === undefined ? null : await chat_read(world.stage, board)
  const cause = chat === null ? '' : request_cause(world, board, chat, left!)
  if (cause === '') return false
  world.works(`answer what is asked${cause}`,
    { ok: false, status: 0, text: JSON.stringify(left) })
  return true
}

async function phase_begins(
  world: World, prng: Prng, board: string, wanted: Phase, end: TurnEnd,
): Promise<Phase> {
  const { stage } = world
  const { turn_ends } = ledger_of(world)
  const here = free(world, await chat_read(stage, board)).length
  const starts = here === 0 || /name|first/.test(wanted) && here < agents_most
  if (!starts) {
    turn_ends.push(end)
    return /name|first/.test(wanted) ? 'later' : wanted
  }
  if (wanted === 'name') turn_ends.push(end)
  await agent_start(world, prng, stage, board)
  await staffed(world, stage, board)
  if (wanted !== 'name') turn_ends.push(end)
  return wanted
}

async function nobody_can(world: World, board: string): Promise<boolean> {
  const chat = await chat_read(world.stage, board)
  return chat !== null && free(world, chat).length === 0 && (chat.startable ?? []).length === 0
}

async function end_tried(world: World, prng: Prng, board: string): Promise<boolean> {
  const ledger = ledger_of(world)
  ledger.calm_down()
  const quiet = untroubled(world)
  const [step, calm] = [world.step, world.calm]
  const well = () => quiet() && world.step === step && world.calm === calm
  const end: TurnEnd = { board, how: pick(prng, hows), ids: null }
  const phase = await phase_begins(world, prng, board, pick(prng, phases), end)
  if (await nobody_can(world, board)) {
    ledger.turn_ends.length = 0
    return false
  }
  const ids: string[] = []
  for (let left = phase === 'two waiting' ? 2 : 1; left > 0; left -= 1) {
    const id = await asked(world, prng, board)
    if (id !== null) ids.push(id)
  }
  if (phase === 'stopped' && ids.length > 0) await stopped(world, prng, board, ids[0]!)
  const items = await outcomes(world, prng, board, ids)
  ledger.turn_ends.length = 0
  if (!world.serving() || !well()) return false
  if (await hindered(world, board, items)) return false
  const about = `${end.how}, ${phase}`
  world.note(`a turn ends: ${about}, ${items.map(({ state }) => state).join(' ')}`)
  told_check(world, about, `${end.ids?.join(' ') ?? 'no turn ended so'}`, items)
  await same_check(world, board, about, items)
  const next = await asked(world, prng, board)
  const [last] = next === null ? [] : await outcomes(world, prng, board, [next])
  if (last !== undefined && await hindered(world, board, [last])) return false
  if (well() && next !== null && last?.state !== 'updated') {
    world.finding('the rest keeps working', `the next is not answered: after ${about}`,
      `After a turn of an agent ended (${about}), the next request is not answered.`,
      `${JSON.stringify(last ?? next)}`)
  }
  return true
}

async function ends_tried(world: World, prng: Prng): Promise<void> {
  if (!world.serving()) return
  await awake(world)
  const board = await board_some(world, prng, world.stage)
  if (board === null) return
  await all_rests(world, prng, board)
  for (let count = 0; count < tries_max; count += 1) {
    if (!(await end_tried(world, prng, board))) return
  }
}

export const turn_end_steps: readonly Step[] = [
  { name: 'turns of an agent end in every way', weight: 2.5, calm: true, run: ends_tried },
]
