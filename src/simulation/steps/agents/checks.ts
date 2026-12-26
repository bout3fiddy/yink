// What must hold of agents once all has come to rest: every request that was taken has ended and
// is still there, each answer an agent gave stands on the board once, nothing was handed to an
// agent twice as if it were new, and nothing of an agent that has ended still runs.

import { session_file } from '../../agents/by_hand'
import { ahead_ms, ledger_of, type Answer, type Ledger } from '../../agents/ledger'
import type { Program } from '../../outside/program'
import type { Prng } from '../../prng'
import { settled, type Check } from '../../world/run'
import type { World } from '../../world/world'
import { boards_list } from '../boards'
import {
  asked_cause, cut_answer, deaf, hears_gone, refused_cause, request_cause, run_cause,
} from './causes'
import { flows_read, type Flows, type Run } from './flows'
import {
  answerable, asks_left, chat_read, ended, open, question_answered, requests_kept, there, type Chat,
} from './life'
import { result_check } from './outcomes'
import { receivers_rest } from './receivers'

// How long is waited, in all a little more than the time after which Yink itself takes an agent's
// program that says nothing for stuck.
const waits_ms = [500, 3000, 20_000, 60_000, 180_000, 660_000, 300_000, 120_000]
const end_ms_max = 60_000
const orphan_ms_max = 30 * 60_000
const told_ms_max = 30_000
// A run waits for an agent to start, and for one that says nothing to be started again.
const run_ms_max = 2 * 3600_000
const awake_ms = 2 * 60_000
const due_ms_max = 10 * 60_000

type Boards = ReadonlyMap<string, Chat>

async function chats_read(world: World): Promise<Boards> {
  const chats = new Map<string, Chat>()
  for (const { id } of (await boards_list(world.stage)).sessions) {
    const chat = id === 'default' ? null : await chat_read(world.stage, id)
    if (chat !== null) chats.set(id, chat)
  }
  return chats
}

// How many questions in a row are answered at once: an agent may ask before each of its steps.
const questions_max = 300
// How often what is handed to an agent only then is given its time too.
const begun_max = 10
const queue_max = 8

async function rested(world: World, prng: Prng): Promise<Boards> {
  const { handed } = ledger_of(world)
  let [questions, begun, count] = [0, 0, handed.length]
  let chats = await chats_read(world)
  for (let waited = 0; waited < waits_ms.length; waited += 1) {
    while (questions < questions_max && await questions_answered(world, prng, chats)) {
      // It goes on with its work, and is given time for it.
      waited = 0
      questions += 1
      await settled(world, waits_ms[0])
      chats = await chats_read(world)
    }
    const waits = coming_back(ledger_of(world), chats) || [...chats.values()].some((chat) =>
      asks_left(chat).length > 0 ||
      (chat.items ?? []).some((item) => !ended(item) && answerable(world, item, chat)))
    if (!waits && !(await runs_wait(world))) return chats
    await settled(world, waits_ms[waited])
    await receivers_rest(world)
    chats = await chats_read(world)
    if (handed.length > count && begun < begun_max) [waited, begun] = [0, begun + 1]
    count = handed.length
  }
  return chats
}

async function runs_wait(world: World): Promise<boolean> {
  return (await flows_read(world.stage))?.runs.some(({ phase }) => phase !== 'ended') ?? false
}

// Whether the program of an agent runs, and the board has not heard of it: it tries again after a
// while, up to a minute.
function coming_back(ledger: Ledger, chats: Boards): boolean {
  return [...ledger.agents.values()].some((agent) => {
    const { listening = [], members = [] } = chats.get(agent.board) ?? {}
    if (agent.ended_ms !== null || [...agent.hosts].every((host) => host.gone)) return false
    const member = members.find(({ id }) => id === ledger.member(agent))
    return member !== undefined && !listening.includes(member.label)
  })
}

async function questions_answered(world: World, prng: Prng, chats: Boards): Promise<boolean> {
  let some = false
  for (const [board, { items }] of chats) {
    for (const item of items ?? []) {
      if (ended(item) || !open(item)) continue
      await question_answered(world, prng, world.stage, board, item)
      some = true
    }
  }
  return some
}

export const agents_check: Check = async (world, prng) => {
  const ledger = ledger_of(world)
  if (ledger.agents.size === 0 || !world.serving()) return
  ledger.calm_down()
  await receivers_rest(world)
  const chats = await rested(world, prng)
  if (!world.serving()) return
  requests_check(world, ledger, chats)
  // The title an answer begins with stands in the list of what the person asked.
  const { text: titles } = await world.stage.ask('/api/latest')
  for (const answer of ledger.answers) {
    if (!titles.includes(answer.mark.word)) answer_check(world, ledger, answer, chats)
  }
  handed_check(world, ledger)
  await flows_check(world, ledger, chats)
  await programs_check(world, ledger, chats)
}

function requests_check(world: World, ledger: Ledger, chats: Boards): void {
  for (const [board, chat] of chats) {
    const names = (chat.members ?? []).map(({ label }) => label)
    const labels = names.map((name) => name.toLowerCase())
    if (new Set(labels).size < labels.length) {
      const letters = new Set(names).size === names.length ? ', in other letters' : ''
      world.finding('a name shows what it is', `two agents of a board have one name${letters}`,
        'Nobody can tell which of two agents of a board is meant.', `${board} ${names}`)
    }
    const queued = (chat.items ?? []).filter(({ state }) => state === 'queued')
    for (const item of chat.items ?? []) {
      if (ended(item) || !answerable(world, item, chat)) continue
      // A long row is worked off one after the other.
      if (queued.length > queue_max && queued.includes(item)) continue
      if (ledger.told_apart(item.id)) continue
      world.finding('every request ends',
        `never ended: ${item.state}${request_cause(world, board, chat, item)}`,
        `A request to an agent that is there does not end; it is still “${item.state}”.`,
        `${board} ${JSON.stringify(item)}\nlistening ${chat.listening}, asleep ${chat.sleeping}`)
    }
    for (const ask of asks_left(chat)) {
      world.finding('every request ends',
        `never ended between agents: ${ask.state}${asked_cause(world, board, chat, ask.to)}`,
        `What one agent asked of another that is there does not end; it is still “${ask.state}”.`,
        `${board} ${JSON.stringify(ask)}`)
    }
    if ((chat.items ?? []).length + (chat.asked ?? []).length >= requests_kept) continue
    for (const { request_id, outcome, sent_ms } of ledger.requests.filter((r) =>
      r.board === board)) {
      if (outcome !== 'accepted') continue
      if ((chat.items ?? []).some((item) => item.request_id === request_id)) continue
      world.finding('what was saved stays saved', 'a request is gone',
        'A request the board took is no longer in its chat.',
        `${board} ${request_id}, sent at ${sent_ms} ms`)
    }
  }
}

function answer_check(world: World, ledger: Ledger, answer: Answer, chats: Boards): void {
  const { mark, agent, end, ids, at_ms, host_told_ms, program } = answer
  const chat = chats.get(agent.board)
  // The last words of a turn no request began are not shown: an agent is told to `say` them.
  if (chat === undefined || ids.length === 0) return
  const items = chat.items ?? []
  const said = [...items.map(({ reply }) => reply ?? ''),
    ...(chat.messages ?? []).map(({ text }) => text)]
  const asked = items.filter(({ id }) => ids.includes(id))
  const count = said.reduce((sum, text) => sum + text.split(mark.word).length - 1, 0)
  if (said.length > 0) world.comparison('agent answer')
  const about = `${program.name} ${program.pid} said ${mark.word} (${end}) at ${at_ms} ms, for ${
    ids.join(' ')}, on ${agent.board}\n${JSON.stringify(asked).slice(0, 2500)}`
  if (count > 1) {
    world.finding('every request is done once', 'an answer is shown twice',
      'One answer of an agent stands on the board more than once.', about)
  }
  if (count > 0 || end === 'unheard' || JSON.stringify(chat).includes(mark.word)) return
  // Its host had time to tell the board, and the person had not ended or stopped it.
  if (host_told_ms !== null && host_told_ms < told_ms_max) return
  if (agent.ended_ms !== null || ids.some((id) => ledger.told_by_others.has(id))) return
  if (asked.length < ids.length || asked.some(({ stopped }) => stopped)) return
  if (ledger.requests.some(({ id, stopped }) => stopped && ids.includes(id ?? ''))) return
  // The person was asked whether to do it again, as nobody knew what came of it, and decided.
  if (ledger.choices.some((one) => ids.includes(one.id) && one.at_ms >= at_ms &&
    ['Leave it', 'Run again'].includes(one.said))) return
  // Of an error the person is told, in whatever words.
  if (end !== 'answered' && asked.every(({ reply }) => (reply ?? '') !== '')) return
  const cause = ids.map((id) => refused_cause(world, id)).find((one) => one !== '') ??
    cut_answer(answer)
  world.finding('every request is done once', `an answer is not shown${cause}`,
    'What an agent answered is not on the board.', about)
}

function handed_check(world: World, ledger: Ledger): void {
  const before = new Map<string, string>()
  for (const { id, program, at_ms, again } of ledger.handed) {
    const place = `${program.name} ${program.pid} at ${at_ms} ms`
    const first = before.get(id)
    before.set(id, place)
    if (first === undefined || again || program.started_ms < world.older_until_ms) continue
    if (ledger.choices.some((one) => one.id === id && one.said === 'Run again')) continue
    world.finding('every request is done once', 'a request is handed over twice',
      'One request was handed to an agent a second time, as if it were new.',
      `${id}: ${first}, then ${place}`)
  }
}

// The workflows that were to run at a time that is long over.
const overdue = (world: World, { workflows }: Flows) => workflows.filter(({ schedule }) => {
  const { on, due_ms = null, done } = schedule ?? { on: false }
  return on && due_ms !== null && (done?.at_ms ?? null) === null &&
    world.mac.date_ms() - due_ms > due_ms_max
})

// A computer that slept looks for what is due some time after it woke.
async function overdue_check(world: World): Promise<void> {
  await settled(world, awake_ms)
  const flows = await flows_read(world.stage)
  for (const flow of flows === null ? [] : overdue(world, flows)) {
    world.finding('every request is done once', 'a workflow is not run in time',
      'A workflow was to run at a time that is long over, and did not.',
      JSON.stringify(flow).slice(0, 1500))
  }
}

// Each run of a workflow ends, is made once, and does what the workflow said when it was made.
async function flows_check(world: World, ledger: Ledger, chats: Boards): Promise<void> {
  const flows = await flows_read(world.stage)
  if (flows === null) return
  const now_ms = world.mac.date_ms()
  const causes = new Set<string>()
  for (const run of flows.runs) {
    result_check(world, run, chats.get(run.board)?.items?.find((item) =>
      item.request_id === run.request_id))
    const about = JSON.stringify(run).slice(0, 1500)
    const cause = `${run.workflow} ${run.cause}`
    if (causes.has(cause)) {
      world.finding('every request is done once', 'a workflow runs twice for one time',
        'For one time, or one play, a workflow was run twice.', about)
    }
    causes.add(cause)
    if (run.phase === 'ended' || now_ms - run.started_at_ms < run_ms_max) continue
    world.finding('every request ends',
      `a run does not end: ${run.phase}${run_cause(world, chats.get(run.board), run)}`,
      'The run of a workflow neither ends nor says why it does not.', `${about}\n${
        JSON.stringify(chats.get(run.board)?.items?.find((one) =>
          one.request_id === run.request_id) ?? null)}\nthere: ${
        there(chats.get(run.board) ?? null)}`)
  }
  if (overdue(world, flows).length > 0) await overdue_check(world)
  recipes_check(world, ledger, chats, flows.runs)
}

// What a run is told to do, apart from what else its agent is told of the board.
const recipe_told = /^[^\n]+\n\nRun the workflow [^\n]*\n\n([^]*?)(?:\n\nThe board now|$)/

function recipes_check(world: World, ledger: Ledger, chats: Boards, runs: readonly Run[]): void {
  // A run is given its words as it is decided on; its request is made once an agent is there.
  const decided = new Map(runs.map((run) => [run.request_id, run.started_at_ms] as const))
  const asked = new Map([...chats.values()].flatMap(({ items }) => items ?? []).map((item) =>
    [item.id, decided.get(item.request_id ?? '')] as const))
  for (const { id, text, at_ms } of ledger.handed) {
    const date_ms = asked.get(id)
    const recipe = recipe_told.exec(text)?.[1]
    if (date_ms === undefined || recipe === undefined) continue
    // Decided on after it was handed over: the clock was another one then.
    if (date_ms - ahead_ms(world) > at_ms) continue
    for (const [flow, said] of ledger.recipes) {
      const at = said.findIndex(({ word }) => word !== null && recipe.includes(word))
      const next = said[at + 1]
      if (at < 0 || next === undefined || next.date_ms > date_ms) continue
      // Which came first cannot be told by the date when it was set meanwhile.
      if (next.ahead_ms !== ahead_ms(world)) continue
      world.finding('what you approved is what runs',
        next.word === null ? 'a workflow runs that was taken away' : 'an old recipe runs',
        next.word === null ? 'A run was begun of a workflow that had been taken away.'
          : 'A run does what its workflow said before it was changed.',
        `${flow}: ${said[at]!.word} was replaced ${date_ms - next.date_ms} ms before the run`)
    }
  }
}

// What an agent in a terminal started for itself, and is to end when that agent is gone.
const for_somebody = /^(yink whiteboard-(listen|next)|hears)$/

// The programs of agents that have ended, or whose board is gone.
function programs_left(world: World, ledger: Ledger, chats: Boards): Program[] {
  const now_ms = world.clock.elapsed_ms()
  return [...ledger.agents.values()].flatMap((agent) => {
    if (agent.ended_ms === null && chats.has(agent.board)) return []
    // One whose host was killed learns of it when it next says something.
    const orphans_too = now_ms - (agent.ended_ms ?? 0) > orphan_ms_max
    // What somebody began in a terminal is theirs to end.
    const by_hand = ({ options }: Program) => options.argv[0] === session_file
    return [...world.mac.programs.values()].filter((program) => agent.hosts.has(program) ||
      (ledger.ais.has(program) && world.person_of(program) === agent.person &&
        !by_hand(program) && (program.parent !== null || orphans_too)))
  })
}

async function programs_check(world: World, ledger: Ledger, chats: Boards): Promise<void> {
  const helpers = [...world.mac.programs.values()].filter(({ name }) => for_somebody.test(name))
  const does = ({ options }: Program) => options.argv.join(' ')
  // One that does the same for an agent that is still there cannot be told from that one's.
  const alone = helpers.filter((program) => program.parent === null &&
    !helpers.some((one) => one.parent !== null && does(one) === does(program)))
  const left = [...programs_left(world, ledger, chats), ...alone]
  if (left.length === 0) return
  // Told to end, some take a while.
  await settled(world, end_ms_max)
  const still = left.filter((program) => !program.gone)
  if (still.length === 0) return
  const why = hears_gone(world) ? deaf : ''
  world.finding('nothing stays behind', `left running: ${still[0]!.name}${why}`,
    'A program of an agent that has ended, or whose board is gone, still runs a minute later.',
    still.map(({ name, pid, options }) => `${name} ${pid} ${options.argv.join(' ').slice(0, 300)}`)
      .join('\n'))
}
