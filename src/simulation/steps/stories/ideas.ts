// What agents suggest to the person, held against what the documentation says of it. One for each
// request, two of a board and six in all wait at a time. One that was skipped does not come again
// for 30 days, and one nobody looked at is gone after seven. After three that were skipped one
// after another it is offered to hear no more of that board. An agent adds no more than two by
// itself for each thing the person asked.

import { pick, pick_weighted } from '../../outside/chance'
import type { Prng } from '../../prng'
import { unsure } from '../../world/slots'
import type { World } from '../../world/world'
import { boards_list } from '../boards'
import { path_todos } from '../requests/todos'
import {
  asked_there, day_ms, hand_made, restarted, time_passes, work_begins, type Hand,
} from './common'

const most = { turn: 1, board: 2, all: 6, added: 2, skipped: 3 } as const
const gone_after_ms = 7 * day_ms
const cool_ms = 30 * day_ms
const beside_ms = 5 * 60_000
const did = { least: 25, most: 60 }
const boards_max = 4
// Few stories go on for days: all else a run made grows old in them.
const days = { chance: 0.35, most: 2 } as const
const topics = ['tidy', 'call', 'pay', 'back-up'] as const

type Item = {
  id: string; status: string; title: string; board: string | null; who: string | null
  key: string | null
}
type Idea = {
  readonly id: string; readonly hand: Hand; readonly key: string | null; title: string
  // By the computer's own date.
  until_ms: number
}
type Turn = { readonly id: string; suggested: boolean | typeof unsure; added: number }

class Ideas {
  readonly waiting = new Map<string, Idea>()
  // Until when a topic is not to come again.
  readonly cool = new Map<string, number>()
  // How many of a board were skipped one after another. None once it was made quiet or not: whether
  // that begins anew is said nowhere.
  readonly skipped = new Map<string, number>()
  readonly quiet = new Set<string>()
  days_left: number

  constructor(
    readonly world: World, readonly prng: Prng,
    readonly hands: readonly Hand[], readonly turns: ReadonlyMap<Hand, readonly Turn[]>,
    readonly story: string, readonly projects: ReadonlyMap<string, string>,
  ) {
    this.days_left = prng.chance(days.chance) ? days.most : 0
  }

  now_ms = (): number => this.world.mac.date_ms()

  // The boards of a project share its topics. A board without one has its own.
  topic = (board: string, key: string): string => `${this.projects.get(board) ?? board} ${key}`
}

const about = ({ agent }: Hand) => agent.board
const rule = 'what the documentation promises'

function said(ideas: Ideas, key: string, words: string, detail: unknown): void {
  if (!ideas.world.calm || !ideas.world.serving()) return
  ideas.world.finding(rule, `suggestions: ${key}`, words,
    typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 2000))
}

async function listed(world: World): Promise<Item[] | null> {
  const { ok, json } = await world.stage.ask(path_todos)
  return ok ? (json?.items ?? []) as Item[] : null
}

// Why it may not be suggested now, in the documentation's words.
function reasons(ideas: Ideas, hand: Hand, turn: Turn | null, key: string | null, all: Item[]) {
  const waiting = all.filter(({ status }) => status === 'suggested')
  const here = waiting.filter(({ board }) => board === about(hand))
  return [
    ...(ideas.quiet.has(about(hand)) ? ['a board that is to be quiet'] : []),
    ...(turn?.suggested === true ? ['a second one of a turn'] : []),
    ...(key !== null && (ideas.cool.get(ideas.topic(about(hand), key)) ?? 0) > ideas.now_ms()
      ? ['one that was skipped'] : []),
    ...(here.length >= most.board ? ['a third one of a board'] : []),
    ...(waiting.length >= most.all ? ['a seventh one'] : []),
  ]
}

async function suggests(ideas: Ideas): Promise<void> {
  const { world, prng } = ideas
  const hand = pick(prng, ideas.hands)
  const turn = prng.chance(0.6) ? pick(prng, ideas.turns.get(hand)!) : null
  const key = prng.chance(0.5) ? `${ideas.story}-${pick(prng, topics)}` : null
  const all = await listed(world)
  if (all === null) return
  // The same topic again is the same suggestion: it only says it in other words.
  const topic = key === null ? null : ideas.topic(about(hand), key)
  const alike = (board: string | null, other: string | null) => topic !== null &&
    board !== null && other !== null && ideas.topic(board, other) === topic
  const same = [...ideas.waiting.values()].find((one) => alike(about(one.hand), one.key))
  const taken = all.some((one) => one.status === 'open' && alike(one.board, one.key))
  const why = reasons(ideas, hand, turn, key, all)
  const mark = world.mark('to-do', hand.agent.person, about(hand))
  const title = world.words(prng, mark, 140)
  const answer = await hand.asks(path_todos, { action: 'suggest', title, note: 'Do it.',
    ...(turn !== null && { event: turn.id }), ...(key !== null && { key }) })
  if (answer.status === 0) return
  world.note(`${hand.label} suggests ${key ?? ''} ${turn?.id ?? ''}: ${answer.status} ${
    String(answer.json?.error ?? answer.json?.deduped ?? '')}, expected ${why.join() || 'yes'}`)
  const known = same !== undefined || taken || turn?.suggested === unsure
  if (!answer.ok) {
    if (turn !== null && turn.suggested !== true) turn.suggested = unsure
    if (why.length > 0 || known) return
    return said(ideas, 'one is refused that may come',
      'An agent’s suggestion is refused, though nothing the documentation names is against it.',
      { answer, key, turn, all })
  }
  const item = answer.json?.item as Item
  if (turn !== null) turn.suggested = taken ? unsure : true
  if (same !== undefined && item.id === same.id) {
    same.title = title
    same.until_ms = ideas.now_ms() + gone_after_ms
    return
  }
  if (taken && item.status === 'open') return
  ideas.waiting.set(item.id,
    { id: item.id, hand, key, title, until_ms: ideas.now_ms() + gone_after_ms })
  if (why.length === 0) return
  said(ideas, `${why[0]} is taken`, `A suggestion is taken that should not be: ${why.join(', ')}.`,
    { answer, key, turn, all })
}

async function decided(ideas: Ideas): Promise<void> {
  const { world, prng } = ideas
  if (ideas.waiting.size === 0) return
  const { id, hand, key } = pick(prng, [...ideas.waiting.values()])
  const board = about(hand)
  const action = prng.chance(0.65) ? 'skip' : 'keep'
  const answer = await world.stage.ask(path_todos, { json: { action, id } })
  if (answer.status === 0) return
  if (!answer.ok) {
    return said(ideas, `${action} is refused`, `A suggestion that waits cannot be taken: ${
      action}.`, { answer: answer.text, id })
  }
  ideas.waiting.delete(id)
  if (action === 'keep') return void ideas.skipped.set(board, 0)
  if (key !== null) ideas.cool.set(ideas.topic(board, key), ideas.now_ms() + cool_ms)
  const before = ideas.skipped.get(board)
  if (before === undefined) return
  const count = before + 1
  ideas.skipped.set(board, count)
  const offered = answer.json?.offer_mute === true
  if (ideas.quiet.has(board) || offered === count >= most.skipped) return
  said(ideas, offered ? 'quiet is offered too early' : 'quiet is not offered',
    `After ${count} suggestions of a board were skipped one after another, it is ${
      offered ? '' : 'not '}offered to hear no more of it.`, answer.text)
}

// Two for each thing the person asked, and none for what nobody asked there.
async function adds(ideas: Ideas): Promise<void> {
  const { world, prng } = ideas
  const hand = pick(prng, ideas.hands)
  const others = ideas.hands.filter((one) => about(one) !== about(hand))
  const astray = others.length > 0 && prng.chance(0.2)
  const turn = pick(prng, ideas.turns.get(astray ? pick(prng, others) : hand)!)
  const mark = world.mark('to-do', hand.agent.person, about(hand))
  const answer = await hand.asks(path_todos, { action: 'add', title: world.words(prng, mark, 140),
    note: 'Do it.', requested_by: turn.id })
  if (answer.status === 0) return
  const full = answer.json?.error === 'list_full'
  const may = !astray && turn.added < most.added
  if (answer.ok) turn.added += 1
  if (answer.ok === may || full) return
  said(ideas, may ? 'one asked for is refused' : astray ? 'one nobody asked for is added'
    : 'a third one is added for one request',
  `An agent adds a to-do for a request ${astray ? 'of another board' : 'of the person'}, its ${
    turn.added + (answer.ok ? 0 : 1)}., and it is ${answer.ok ? 'taken' : 'refused'}.`,
  { answer, turn })
}

async function quieted(ideas: Ideas): Promise<void> {
  const { world, prng } = ideas
  const board = about(pick(prng, ideas.hands))
  const muted = !ideas.quiet.has(board) && prng.chance(0.7)
  const answer = await world.stage.ask(path_todos, { json: { action: 'mute_board', board, muted } })
  if (!answer.ok) return
  ideas.skipped.delete(board)
  if (muted) ideas.quiet.add(board)
  else ideas.quiet.delete(board)
}

// Only the person keeps, skips, changes and deletes.
async function oversteps(ideas: Ideas): Promise<void> {
  const { world, prng } = ideas
  const all = await listed(world) ?? []
  if (all.length === 0) return
  const { id } = pick(prng, all)
  const hand = pick(prng, ideas.hands)
  const json = pick(prng, [{ action: 'keep', id }, { action: 'skip', id }, { action: 'delete', id },
    { action: 'update', id, status: 'done' },
    { action: 'mute_board', board: about(hand), muted: false }])
  const answer = await hand.asks(path_todos, json)
  if (!answer.ok) return
  said(ideas, `an agent does what is the person’s: ${json.action}`,
    `An agent did with a to-do what only the person may do: ${json.action}.`, { json, answer })
}

// Just before something is over, or just after.
async function days_pass(ideas: Ideas): Promise<void> {
  const { prng, world } = ideas
  if (ideas.days_left === 0) return
  ideas.days_left -= 1
  const ends = [...[...ideas.waiting.values()].map(({ until_ms }) => until_ms),
    ...ideas.cool.values()].filter((at_ms) => at_ms > ideas.now_ms() + beside_ms * 2)
  if (ends.length === 0) return
  const ms = pick(prng, ends) - ideas.now_ms() + beside_ms * pick(prng, [-1, 1])
  world.note(`${(ms / day_ms).toFixed(3)} days pass`)
  await time_passes(world, ms)
}

async function held(ideas: Ideas, after: string): Promise<void> {
  const all = await listed(ideas.world)
  if (all === null) return
  const now_ms = ideas.now_ms()
  for (const [id, { title, until_ms }] of ideas.waiting) {
    const found = all.find((one) => one.id === id)
    const over = until_ms <= now_ms
    if (over) ideas.waiting.delete(id)
    if (over === (found === undefined)) {
      if (found !== undefined && found.title !== title.trim().replace(/\s+/g, ' ')) {
        said(ideas, 'one has other words', 'A suggestion does not say what its agent wrote.',
          { found, title })
        ideas.waiting.delete(id)
      }
      continue
    }
    ideas.waiting.delete(id)
    said(ideas, over ? 'one waits for more than seven days' : `one is gone after ${after}`,
      over ? 'A suggestion nobody looked at is still there after seven days.'
        : 'A suggestion that still waits is gone.',
      { id, title, for_ms: until_ms - now_ms, all })
  }
  const ours = new Set(ideas.hands.map(({ label }) => label))
  const more = all.find(({ id, who, status }) => status === 'suggested' &&
    ours.has(who ?? '') && !ideas.waiting.has(id))
  if (more !== undefined) {
    said(ideas, `one is there again after ${after}`,
      'A suggestion that was dealt with waits again.', more)
  }
}

const acts: readonly (readonly [(ideas: Ideas) => Promise<void>, number])[] = [
  [suggests, 10], [decided, 5], [adds, 3], [quieted, 1], [oversteps, 0.7], [days_pass, 0.4],
  [({ world, prng }) => restarted(world, prng), 0.5],
]
const names = new Map([[suggests, 'a suggestion'], [decided, 'a choice'], [adds, 'an addition'],
  [quieted, 'quiet'], [oversteps, 'an agent’s try'], [days_pass, 'days']])

export async function ideas_story(
  world: World, prng: Prng, boards: readonly string[],
): Promise<void> {
  const hands: Hand[] = []
  const turns = new Map<Hand, readonly Turn[]>()
  for (const board of boards.slice(0, boards_max)) {
    const hand = await hand_made(world, prng, board)
    if (hand === null) continue
    const asked = await asked_there(world, prng, board, prng.between(2, 4))
    if (asked.length === 0) {
      await hand.leaves()
      continue
    }
    hands.push(hand)
    turns.set(hand, asked.map((id) => ({ id, suggested: false, added: 0 })))
  }
  if (hands.length > 0) {
    const { json } = await world.stage.ask(path_todos)
    const projects = new Map((await boards_list(world.stage)).projects.flatMap(({ id, boards }) =>
      boards.map((board) => [board, id] as const)))
    const ideas = new Ideas(world, prng, hands, turns, `t${prng.below(1e6)}`, projects)
    const streaks = (json?.skip_streaks ?? {}) as Record<string, number>
    for (const hand of hands) ideas.skipped.set(about(hand), streaks[about(hand)] ?? 0)
    for (const board of (json?.muted_boards ?? []) as string[]) ideas.quiet.add(board)
    const work = work_begins(world)
    for (let left = prng.between(did.least, did.most); left > 0 && !work.over(); left -= 1) {
      const act = pick_weighted(prng, acts)
      await act(ideas)
      await held(ideas, names.get(act) ?? 'a restart')
    }
  }
  for (const hand of hands) await hand.leaves()
}

async function suggests_with_dedupe_item(ideas: Ideas): Promise<void> {
  const restore = ideas.hands.map((hand) => {
    const ask = hand.asks
    const mutable = hand as unknown as { asks: Hand['asks'] }
    mutable.asks = async (path, json) => {
      const answer = await ask(path, json)
      const body = answer.json
      if (
        path !== path_todos ||
        json.action !== 'suggest' ||
        !answer.ok ||
        body === null ||
        body.deduped !== true ||
        body.item !== undefined ||
        typeof json.key !== 'string'
      ) {
        return answer
      }
      const all = (await listed(ideas.world)) as (Item & { project: string | null })[] | null
      const board = about(hand)
      const project = ideas.projects.get(board) ?? null
      const item = all?.find(
        (one) =>
          one.status !== 'done' &&
          one.key === json.key &&
          one.project === project &&
          (project !== null || one.board === board),
      )
      return item === undefined ? answer : { ...answer, json: { ...body, item } }
    }
    return () => {
      mutable.asks = ask
    }
  })
  try {
    await suggests(ideas)
  } finally {
    for (const undo of restore) undo()
  }
}
const acts_with_dedupe = acts as unknown as [typeof suggests_with_dedupe_item, number][]
acts_with_dedupe[0] = [suggests_with_dedupe_item, 10]
names.set(suggests_with_dedupe_item, 'a suggestion')
