// A piece of work for an agent is done once with nothing wrong, and its moments are counted: each
// job of the board, of the agent's programs and of the command. Then it is done again and again,
// on new things, and at one moment of each something else happens (moment_events.ts). Whatever it
// was: each request ends once and is told alike everywhere, its answer is its own, nobody goes on
// for one that is gone, and the same is done again without trouble.

import { command_judged, command_start } from '../../agents/command_checks'
import { command_made } from '../../agents/commands'
import { uuid_v7 } from '../../agents/commands_canvas'
import { ledger_of, workflow_noted, workflow_played } from '../../agents/ledger'
import { pick, shuffled } from '../../outside/chance'
import type { Owner } from '../../outside/clock'
import { Program } from '../../outside/program'
import type { Prng } from '../../prng'
import { settled, waited } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { board_made } from '../boards'
import { cut_answer, request_cause, run_cause } from './causes'
import { flows_read, type Run } from './flows'
import {
  agent_start, board_some, chat_read, ended, free, open, question_answered, request_noted,
  staffed, there, whiteboard, type Chat, type Item,
} from './life'
import { ais_of, events, fits, hosts_of, type Work } from './moment_events'
import { handed_unsure } from './receivers'
import { all_rests, awake, given_of } from './terminal'
import { asked } from './turn_ends'

const tries_max = 10
// So much a step may take, as a number of jobs: no time of a real clock may decide anything.
const jobs_most = 10_000
const rest_ms_max = 20 * 60_000
const left_ms_max = 60_000
const told_ms = 5000

type Begins = (work: Work) => Promise<void>

async function asks(work: Work): Promise<void> {
  const id = await asked(work.world, work.prng, work.board)
  if (id !== null) work.requests.push(id)
}

async function talks(work: Work): Promise<void> {
  const { world, prng, board } = work
  const { stage } = world
  const sound = Buffer.alloc(prng.between(12, 3000), prng.below(256))
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).copy(sound)
  const request_id = uuid_v7(prng, stage.computer.date_ms())
  const mark = world.mark('request', stage.person, board)
  const told = request_noted(world, { board, request_id, mark, sound })
  const answer = await stage.ask(`${whiteboard}event/voice?session=${board}`, { json: {
    kind: 'sketch_notify', request_id, include_sketch: false, text: mark.word,
    voice: { session: board, type: 'audio/webm', seconds: prng.between(1, 100),
      audio: sound.toString('base64') },
  } })
  told(answer)
  if (answer.ok) work.requests.push(answer.json?.id as string)
}

async function plays(work: Work): Promise<void> {
  const { world, prng, board, runs } = work
  const mark = world.mark('workflow recipe', world.you, board)
  const name = world.mark('workflow name', world.you, board)
  const route = '/api/workflows'
  const { json } = await world.stage.ask(route, { json: {
    action: 'add', board, name: name.word, recipe: world.words(prng, mark, 200) } })
  const id = (json?.workflow as { id: string } | undefined)?.id
  if (id === undefined) return
  workflow_noted(world, id, mark.word)
  const key = `play-${prng.below(1e9)}`
  const played = await world.stage.ask(route, { json: { action: 'play', id, key } })
  const run = (played.json?.run as Run | undefined)?.id
  workflow_played(world, id, key, run)
  if (run !== undefined) runs.push(run)
}

async function commands(work: Work): Promise<void> {
  const { world, prng, board } = work
  const { who, given } = given_of(world, prng, board, null)
  for (let left = 6; left > 0; left -= 1) {
    const made = await command_made(given)
    if (made === null || made.leaves === undefined || made.dry === true) continue
    const child = work.command = command_start(who, made)
    return void command_judged(world, made, child)
  }
}

const works: ReadonlyMap<string, Begins> = new Map<string, Begins>([
  ['a request', asks],
  ['a request and another', async (work) => {
    await asks(work)
    await settled(work.world, work.prng.between(0, 500))
    await asks(work)
  }],
  ['a recording', talks],
  ['a run of a workflow', plays],
  ['a command', commands],
  ['an agent that comes', async (work) => {
    await events.get('the person starts another agent')!(work)
    await asks(work)
  }],
])

const work_new = (world: World, prng: Prng, board: string): Work => ({
  world, prng, board, requests: [], runs: [], command: null, stopped: new Set(), left: new Set(),
})

// Calls `then` at one moment of the work, or only counts them. What it gives ends the count.
function moments_told(work: Work, at: number, then: () => void): () => number {
  const { world, board } = work
  const { clock } = world
  let count = 0
  const own = (owner: Owner | null): boolean => owner instanceof Program &&
    (owner === world.server || owner === work.command || owner.parent === work.command &&
      work.command !== null || owner.options.argv.includes(board) || ais_of(work).includes(owner))
  clock.on_job = (owner) => {
    if (!own(owner)) return
    count += 1
    if (count === at) clock.first(null, then)
  }
  return () => {
    clock.on_job = null
    return count
  }
}

async function runs_own({ world, runs }: Work): Promise<Run[]> {
  if (runs.length === 0) return []
  const all = (await flows_read(world.stage))?.runs ?? []
  return all.filter(({ id }) => runs.includes(id))
}

const request_of = (run: Run, chat: Chat | null): Item | undefined =>
  chat?.items?.find(({ request_id }) => request_id === run.request_id)

// Whether a run or the request it made of an agent goes on.
const goes_on = (run: Run, chat: Chat | null): boolean => {
  const item = request_of(run, chat)
  return run.phase !== 'ended' || item !== undefined && !ended(item)
}

const items_of = ({ requests }: Work, chat: Chat | null): Item[] =>
  (chat?.items ?? []).filter(({ id }) => requests.includes(id))

// An agent that the page shows as gone, with a request in its hands, is ended by the person.
async function gone_ended({ world, board }: Work, chat: Chat, items: Item[]): Promise<void> {
  const holds = new Set(items.filter((item) => !ended(item)).map(({ claim }) => claim?.id))
  for (const { id, label } of chat.members ?? []) {
    if (!holds.has(id) || there(chat).includes(label)) continue
    const { ok } = await world.stage.ask(`${whiteboard}agent/end?session=${board}`,
      { json: { agent: label } })
    if (ok) ledger_of(world).ended(board, id)
  }
}

// Waits until all of it has ended, as a person does who answers what is asked and starts an agent
// where none is left.
async function rests(work: Work): Promise<void> {
  const { world, prng, board } = work
  let alone = 0
  let wait_ms = 100
  for (let all_ms = 0; all_ms < rest_ms_max; all_ms += wait_ms) {
    await waited(world, () => world.serving(), 30_000)
    const chat = await chat_read(world.stage, board)
    const items = items_of(work, chat)
    for (const item of chat?.items ?? []) {
      if (!open(item) || ended(item)) continue
      await question_answered(world, prng, world.stage, board, item)
    }
    const over = chat !== null && items.length === work.requests.length && items.every(ended)
    if (over && work.command?.gone !== false &&
      !(await runs_own(work)).some((run) => goes_on(run, chat))) return
    alone = chat !== null && free(world, chat).length === 0 && !over ? alone + 1 : 0
    // Where Yink says that it does not know what became of one, the person sees to it.
    if (wait_ms > 2000 && !over) await handed_unsure(world, board)
    if (wait_ms > 20_000 && chat !== null) await gone_ended(work, chat, items)
    if (alone === 8) await agent_start(world, prng, world.stage, board)
    wait_ms = Math.min(wait_ms * 1.4, 60_000)
    await settled(world, wait_ms)
  }
}

type Tell = (rule: string, key: string, words: string, detail: string) => void

// Each request ended, with words of its own.
function ended_check(work: Work, chat: Chat, tell: Tell): void {
  const { world, board, stopped } = work
  const { answers } = ledger_of(world)
  const items = items_of(work, chat)
  for (const id of work.requests) if (!items.some((item) => item.id === id)) {
    tell('what was saved stays saved', 'a request is gone',
      'A request the board took is no longer in its chat.', id)
  }
  for (const item of items) {
    const about = JSON.stringify(item).slice(0, 1200)
    if (!ended(item)) {
      const cause = request_cause(world, board, chat, item)
      tell('every request ends', `never ended: ${item.state}${cause}`,
        `A request does not end; it is still “${item.state}”.`,
        `${about}\n${JSON.stringify({ ...chat, items: undefined }).slice(0, 1500)}`)
      continue
    }
    const its = answers.filter(({ ids }) => ids.includes(item.id))
    const said = world.marks.in(item.reply ?? '')
      .filter(({ kind }) => /^agent (answer|error)/.test(kind))
    const others = said.filter((mark) => !its.some((one) => one.mark === mark))
    if (others.length > 0) {
      tell('what is somebody’s stays theirs', 'an answer to something else',
        'A request shows an answer that was given to another one.',
        `${about}\n${others.map(({ word }) => word).join(' ')}`)
    }
    if (item.stopped !== true && `${item.reply ?? ''}${item.status ?? ''}`.trim() === '') {
      tell('it is said what became of it', 'ended without a word',
        'A request ended, and nothing says how.', about)
    }
    if (stopped.has(item.id) && item.stopped !== true && said.length === 0) {
      tell('what was pressed last holds', 'stopped, and not told so',
        'The person stopped a request, and it does not say so.', about)
    }
    // Its host was there to tell the board after each of them.
    const done = its.filter(({ end, ids, host_told_ms }) => end === 'answered' &&
      ids.at(-1) === item.id && (host_told_ms === null || host_told_ms > told_ms))
    if (new Set(done.map(({ mark }) => mark)).size > 1) {
      tell('every request is done once',
        `a request is answered twice${done.map(cut_answer).find((one) => one !== '') ?? ''}`,
        'An agent did the same request a second time.', about)
    }
  }
}

// Home and a chat read anew say the same.
async function alike_check(work: Work, chat: Chat, tell: Tell): Promise<void> {
  const { world, board } = work
  const again = await chat_read(world.stage, board)
  const { json } = await world.stage.ask('/api/latest')
  const asks = (json?.asks ?? []) as { board: string; id: string; state: string }[]
  for (const item of items_of(work, chat)) {
    const now = again?.items?.find(({ id }) => id === item.id)
    const home = asks.find((one) => one.board === board && one.id === item.id)
    const other = now !== undefined && (now.state !== item.state || now.reply !== item.reply) ||
      home !== undefined && ended(item) === /working|attention/.test(home.state)
    if (!other || !ended(item)) continue
    tell('it is said what became of it', 'told in two ways',
      'Two places say two things of what became of a request.',
      `${JSON.stringify(item)}\n${JSON.stringify(now ?? null)}\n${JSON.stringify(home ?? null)}`)
  }
}

// Who is said to be there is there, and nobody works for one that is gone.
async function left_check(work: Work, tell: Tell): Promise<void> {
  const { world, board, left } = work
  const ledger = ledger_of(world)
  const wrong = async (): Promise<[string, string, string] | null> => {
    const chat = await chat_read(world.stage, board)
    const back = chat?.members?.find(({ id }) => left.has(id))
    if (back !== undefined && there(chat).includes(back.label)) {
      return ['ended, and there', 'An agent the person ended is there again.', back.label]
    }
    const all = hosts_of(work)
    if (chat?.starting !== undefined && all.length === 0) {
      return ['said to start, and gone',
        'An agent is said to be starting, and no program of it is there.', chat.starting]
    }
    const alone = ais_of(work).find((ai) => ai.parent === null &&
      ai.options.argv[0]?.includes('/notes/') !== true)
    if (alone !== undefined) {
      return ['a program goes on alone',
        'The program of an agent goes on, though its host is gone.',
        `${alone.name} ${alone.pid} ${alone.options.argv.join(' ').slice(0, 300)}`]
    }
    for (const agent of ledger.agents.values()) {
      const own = all.filter((host) => agent.hosts.has(host))
      if (own.length > 1) {
        return ['two hosts for one agent', 'Two programs look after one agent.',
          own.map(({ pid }) => pid).join(' ')]
      }
    }
    return null
  }
  if (await wrong() === null) return
  await settled(world, left_ms_max)
  const still = await wrong()
  if (still !== null) tell('nothing stays behind', ...still)
}

// Each run ended, and its request says the same of how.
async function runs_check(work: Work, chat: Chat, tell: Tell): Promise<void> {
  for (const run of await runs_own(work)) {
    const item = request_of(run, chat)
    const about = `${JSON.stringify(run)}\n${JSON.stringify(item ?? null)}`.slice(0, 2400)
    if (run.phase !== 'ended') {
      tell('every request ends',
        `a run does not end: ${run.phase}${run_cause(work.world, chat, run)}`,
        'The run of a workflow neither ends nor says why it does not.', about)
    } else if (work.stopped.has(run.id) && run.outcome?.outcome !== 'stopped') {
      tell('what was pressed last holds', 'a run is stopped, and not told so',
        'The person stopped a run of a workflow, was told that it is, and it went on.', about)
    } else if (item !== undefined) {
      const how = !ended(item) ? 'goes on' : item.stopped === true ? 'stopped'
        : item.state === 'updated' ? 'done' : 'failed'
      if (how !== run.outcome?.outcome) {
        tell('it is said what became of it', `a run ${run.outcome?.outcome}, its request ${how}`,
          'A run of a workflow and its request on the board say two things of how it ended.', about)
      }
    }
  }
}

async function judged(work: Work, about: string): Promise<boolean> {
  const { world, board } = work
  let well = true
  const tell: Tell = (rule, key, words, detail) => {
    well = false
    world.finding(rule as Parameters<World['finding']>[0], key, words, `${about}\n${detail}`)
  }
  await waited(world, () => world.serving(), 30_000)
  const chat = await chat_read(world.stage, board)
  if (chat === null) return world.boards.has(board)
  ended_check(work, chat, tell)
  await runs_check(work, chat, tell)
  await alike_check(work, chat, tell)
  await left_check(work, tell)
  return well
}

// Which pairs of a work and an event a run has tried.
const tried_of = new WeakMap<World, Set<string>>()

function event_next(work: Work, name: string): string {
  const tried = tried_of.get(work.world) ?? new Set<string>()
  tried_of.set(work.world, tried)
  const all = shuffled(work.prng, [...events.keys()])
  const some = all.find((one) => !tried.has(`${name}, ${one}`) &&
    fits(one, { ...work, command: name === 'a command' ? work.world.server : null,
      runs: name === 'a run of a workflow' ? ['one'] : [] })) ?? all[0]!
  tried.add(`${name}, ${some}`)
  return some
}

async function done_once(
  world: World, prng: Prng, board: string, name: string, at: number, event: string | null,
): Promise<{ well: boolean; count: number }> {
  if (free(world, await chat_read(world.stage, board)).length === 0) {
    await agent_start(world, prng, world.stage, board)
    await staffed(world, world.stage, board)
  }
  const ledger = ledger_of(world)
  const work = work_new(world, prng, board)
  const others: Promise<unknown>[] = []
  const ends = moments_told(work, at, () => {
    if (event !== null) others.push(Promise.resolve(events.get(event)!(work)))
  })
  await works.get(name)!(work)
  await rests(work)
  const count = ends()
  await Promise.all(others)
  if (others.length > 0) await rests(work)
  ledger.turn_ends.length = 0
  const about = event === null ? `${name}, once more` : `${name}, and at moment ${at}: ${event}`
  world.note(`${about}: ${others.length > 0 || event === null ? 'done' : 'over before'}, ${
    count} moments`)
  return { well: await judged(work, about), count }
}

async function moments_tried(world: World, prng: Prng): Promise<void> {
  // What an earlier release does wrong can no longer be put right there.
  if (!world.calm || !world.serving() || world.release_older()) return
  await awake(world)
  if (await board_some(world, prng, world.stage) === null) await board_made.run(world, prng)
  const board = await board_some(world, prng, world.stage)
  if (board === null) return
  await all_rests(world, prng, board)
  const { clock } = world
  world.much_went_on = true
  const jobs = clock.jobs_count
  // Where no agent is set up on the computer, a request waits for one, as it should.
  const agents = ((await chat_read(world.stage, board))?.startable ?? []).length > 0
  const name = agents ? pick(prng, [...works.keys()]) : 'a command'
  const first = await done_once(world, prng, board, name, 0, null)
  // What hinders it with nothing wrong is told of already.
  if (!first.well || first.count === 0) return
  const all = Math.min(tries_max, first.count)
  const places = shuffled(prng, Array.from({ length: all }, (_, at) => at))
  let most = first.count
  world.disturbed = true
  try {
    for (const place of places) {
      if (clock.jobs_count - jobs > jobs_most) return
      const at = 1 + Math.floor((place + prng.fraction()) * most / all)
      const event = event_next(work_new(world, prng, board), name)
      const { well, count } = await done_once(world, prng, board, name, at, event)
      if (!well) return
      // One that was over before is as long as the next may be.
      if (count < at) most = Math.max(1, count)
    }
    // What was cut short stands in nobody's way.
    await done_once(world, prng, board, name, 0, null)
  } finally {
    world.disturbed = false
    clock.on_job = null
  }
}

export const moment_steps: readonly Step[] = [
  { name: 'something happens at a moment of a work', weight: 0.5, calm: 3, much: true,
    run: moments_tried },
]
