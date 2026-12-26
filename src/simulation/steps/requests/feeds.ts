// Numbers on a board that change by themselves: the person's own program writes them to a file,
// and every page that shows them asks for them, as does a command. Whoever asks is told what the
// file holds then, and a page that is open comes to show it.

import type { FeedBatchResponse, FeedQueryResult } from '../../../shared/data_feed'
import { pick } from '../../outside/chance'
import type { Prng } from '../../prng'
import type { Answer } from '../../world/browser'
import { key_of } from '../../world/findings'
import { waited } from '../../world/run'
import type { Step } from '../../world/step'
import type { World } from '../../world/world'
import { yours } from '../boards'
import { Dashboard, questions_ask, type Told } from './dashboard'
import { feed_held, feed_looked, feeds_of, numbers_change, type Feed } from './feed_files'
import { answers_of, question_some, rows_same, type Question, type Rows } from './feed_sql'

// Those of a program that is not there, to be asked for as well.
const nowhere = 'not-there-yet'
const dashboards_max = 3
// A page comes to show a change by itself in this time, also after its way was gone.
const shown_ms_max = 40_000
const right = 'a dashboard shows its numbers'

const dashboards_known = new WeakMap<World, Dashboard[]>()
function dashboards_of(world: World): Dashboard[] {
  const all = (dashboards_known.get(world) ?? []).filter(({ open }) => open)
  dashboards_known.set(world, all)
  return all
}

const questions = (prng: Prng, feed: Feed | null, most: number): Question[] =>
  Array.from({ length: prng.between(1, most) }, () => question_some(prng, feed?.kind))

const rows_of = (told: Told | undefined, place: number): Rows => {
  const one = told?.[`q${place}`]
  return one?.ok ? one.rows : null
}

// Every answer is of one state the file was in while it was asked for.
function answer_look(
  world: World, feed: Feed | null, asked_ms: number, sent: readonly Question[], got: Answer,
): void {
  if (!got.ok) return
  if (feed !== null) feed_looked(world, feed)
  const told = (got.json as FeedBatchResponse | null)?.results
  const now_ms = world.clock.elapsed_ms()
  const held = feed === null ? [null] : feed_held(feed, asked_ms, now_ms)
  // It could not be read then: another program had it to itself.
  const busy = feed !== null && feed.busy_until_ms >= asked_ms
  const all = held.map((bytes) => answers_of(bytes, sent))
  const fits = (rows: Rows, place: number) => {
    const own = rows_of(told, place)
    return rows_same(own, rows) || (own === null && busy)
  }
  if (all.some((rows) => rows.every(fits))) return
  // Told of the state that fits best: the others were there before or after.
  const best = all.reduce((most, rows) =>
    rows.filter(fits).length > most.filter(fits).length ? rows : most)
  const at = best.findIndex((one, place) => !fits(one, place))
  const expected = best[at]!
  not_so(world, sent[at]!, told?.[`q${at}`], expected)
}

function not_so(world: World, sent: Question, got: Told[string] | undefined, expected: Rows) {
  const detail = `${JSON.stringify(sent)}\nanswered: ${JSON.stringify(got)?.slice(0, 600)}\n` +
    `the file has: ${JSON.stringify(expected)?.slice(0, 600)}`
  if (got?.ok === false) {
    world.finding(right, `a question is refused: ${key_of(got.error)}`,
      'A question that SQLite answers is refused.', detail)
    return
  }
  world.finding(right, 'an answer is not what the file holds',
    'Numbers are given that are not those of the file.', detail)
}

const named = (world: World, prng: Prng): { name: string; feed: Feed | null } => {
  const feeds = feeds_of(world)
  if (feeds.length === 0 || prng.chance(0.05)) return { name: nowhere, feed: null }
  const feed = pick(prng, feeds)
  return { name: feed.name, feed }
}

const changed: Step = {
  name: 'the numbers of a dashboard change', weight: 4, calm: true,
  run: async (world, prng) => {
    const feed = await numbers_change(world, prng)
    if (feed === null || !world.calm) return
    const some = questions(prng, feed, 4)
    const told = (from_ms: number, sent: readonly Question[], got: Answer) => {
      world.works('answer a question about numbers', got)
      answer_look(world, feed, from_ms, sent, got)
    }
    await questions_ask(world, world.stage, feed.name, some, told)
  },
}

const opened: Step = {
  name: 'a dashboard is opened', weight: 1.5,
  run: (world, prng) => {
    const { name, feed } = named(world, prng)
    const all = dashboards_of(world)
    if (all.length >= dashboards_max) all[0]!.close()
    const made = new Dashboard(world, yours(world, prng), name,
      questions(prng, feed, prng.chance(0.1) ? 60 : 6),
      (...answer) => answer_look(world, feed, ...answer))
    all.push(made)
    world.note(`a dashboard of ${name} is open on ${made.browser.computer.host.name}`)
    world.clock.after(prng.between(5000, 20 * 60_000), null, () => made.close())
  },
}

// By a command, or by a page that shows them once.
const asked: Step = {
  name: 'numbers are asked for', weight: 1.5, calm: true,
  run: async (world, prng) => {
    const { name, feed } = named(world, prng)
    if (prng.chance(0.4)) return void await command_agrees(world, prng, name, feed)
    await questions_ask(world, yours(world, prng), name, questions(prng, feed, 48),
      (...answer) => answer_look(world, feed, ...answer))
  },
}

// A question by a command gets what a page gets.
async function command_agrees(world: World, prng: Prng, name: string, feed: Feed | null) {
  const one = question_some(prng, feed?.kind)
  const asked_ms = world.clock.elapsed_ms()
  // A long one is written to a file first.
  const file = prng.chance(0.3) ? `${world.mac.home}/question.sql` : null
  if (file !== null) world.mac.files.make_file(file, one.sql)
  const { json } = await world.command(['feed-query', '--feed', name,
    ...(file === null ? ['--sql', one.sql] : ['--file', file]),
    '--params', JSON.stringify(one.params), '--json'])
  // One that did not end well says nothing here.
  if (json === null) return
  const rows = json.rows as Rows | undefined
  const result = rows ? { ok: true, rows } : { ok: false, error: json.message }
  answer_look(world, feed, asked_ms, [one],
    { ok: true, json: { results: { q0: result } } } as unknown as Answer)
}

// A page that is open shows what one opened now is told, or does so soon.
async function dashboards_check(world: World): Promise<void> {
  for (const one of dashboards_of(world)) {
    // A device that was removed is told nothing more.
    if (one.browser !== world.stage && !world.paired.has(one.browser)) continue
    const now = new Map<Question, FeedQueryResult | undefined>()
    for (const question of one.questions) {
      const told = await questions_ask(world, world.stage, one.feed, [question], () => {})
      now.set(question, told?.q0)
    }
    // Once the file is gone, a page leaves the numbers it had.
    const shows = () => !one.open || one.questions.every((question) =>
      !now.get(question)?.ok || Bun.deepEquals(one.shown.get(question), now.get(question)))
    if (await waited(world, shows, shown_ms_max)) continue
    const cause = one.unanswered ? ', after a question that had no answer' : ''
    world.finding(right, `a dashboard shows old numbers${cause}`,
      'A page that shows numbers does not come to show those that are in the file now.',
      one.questions.map((question) => JSON.stringify({ question,
        shown: one.shown.get(question), now: now.get(question) }).slice(0, 700)).join('\n'))
  }
}

// The files are the person's: Yink has none of them changed or taken away.
export async function feeds_check(world: World, prng: Prng): Promise<void> {
  if (world.trouble.damaged !== null) return
  const feeds = feeds_of(world)
  if (feeds.length === 0) return
  await waited(world, () => feeds.every(({ busy_until_ms }) =>
    busy_until_ms <= world.clock.elapsed_ms()), 90_000)
  await dashboards_check(world)
  for (const feed of feeds) {
    const some = questions(prng, feed, 3)
    await questions_ask(world, world.stage, feed.name, some,
      (...answer) => answer_look(world, feed, ...answer))
  }
  await command_agrees(world, prng, feeds[0]!.name, feeds[0]!)
}

export const feed_steps: readonly Step[] = [changed, opened, asked]
