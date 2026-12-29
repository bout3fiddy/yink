// What the person asked of each board, as Home tracks it: every request of theirs is an ask,
// named in a few words, that moves from Working to To check to Done. An ask is read from the
// request as the board keeps it, so the tracker and the chat never disagree. The person's own
// ticks are the one thing added (`BoardEvent.checked_at_ms`). A board keeps only its last 64
// requests, so each ask that ends is also kept as an `AskKept`, a line with no words or answer,
// and Home counts weeks past them (asks.state, board_asks_kept.ts).

import { assert } from './assert'
import { title_length_max, title_saved, title_valid } from './agent_marks'
import { member_id_valid, member_label_valid } from './board_member'
import { answers_latest, type Joined } from './board_news'
import { yes_asks_max, yes_text_valid } from './answer_yes'
import { answer_asks } from './drawn_asks'
import { board_id_pattern, text_shows_words } from './board_session'
import { board_sessions_count_max } from './constants'
import { page_name_clean, page_name_saved, page_name_stored_valid } from './page_name'
import { page_id_pattern, take_words, takes_named } from './take'
import {
  carried_message, event_state_terminal, turn_valid, type BoardEvent, type Turn,
} from './whiteboard'
import { workflow_id_pattern } from './workflows'

// Working: an agent has it. Attention: the agent asks the person something on it. Check: it is
// answered and waits for the person to look. Done: looked at, stopped, or carried on by the
// next ask, which a board that still holds both shows as that ask is (`carried_follow`).
export const ask_states = ['working', 'attention', 'check', 'done'] as const
export type AskState = (typeof ask_states)[number]

export type Ask = {
  readonly turn?: Turn
  readonly board: string
  readonly id: string
  readonly title: string
  readonly state: AskState
  readonly who: string | null
  readonly who_id?: string
  readonly page: string | null
  readonly page_name: string | null
  readonly at_ms: number
  readonly ended_ms: number | null

  // Its answer's place among the board's latest answers and the chat it is in, as a device
  // keeps what it has read (board_news.ts): a tick marks it read there too. Null when older.
  readonly seq: number | null
  readonly chat: string | null

  // A workflow's run, named by its workflow: Home leaves it out while workflows are off.
  readonly workflow?: true

  // Its answer ends with questions for a thumb (answer_yes.ts): the first, how many there are,
  // and whether it is the only one and a plain yes answers it. Only while it waits.
  readonly yes?: AskYes
}

// Whether an ask waits for a thumb: its answer asks something and has not been checked.
export const ask_wants_yes = (ask: Ask) => ask.yes !== undefined && ask.state === 'check'

export type AskYes = { readonly text: string; readonly count: number; readonly plain: boolean }

// A week of asks is what Home counts; one still open, or waiting to be checked, stays however
// old it is.
export const asks_week_ms = 7 * 24 * 60 * 60_000

// Home is sent this many asks at most, the newest: a screenful of cards and a week of squares.
export const asks_max = 160

// Answers given before asks could be ticked count as checked: nobody could tick them.
export const asks_tracked_from_ms = Date.UTC(2026, 11, 10, 14)

const title_words_max = 8
const ask_title_strip =
  /[\s\x00-\x1f\x7f-\x9f\u2028\u2029\p{Bidi_Control}\u{e0000}-\u{e007f}\p{Cs}]+/gu

// The few words an ask goes by: the agent's title, else the opening of what the person said:
// what was heard of it, else their words, never a take's line.
export function ask_title(
  event: Pick<BoardEvent, 'title' | 'heard' | 'takes_heard' | 'text'>,
): string {
  assert(event.title === undefined || title_valid(event.title), 'a kept title is a title')

  if (event.title !== undefined && text_shows_words(event.title)) return event.title

  const text = event.text ?? ''
  const said = event.heard ??
    event.takes_heard ??
    (takes_named(text).length > 0 ? take_words(text) : text)
  const words = (said ?? '')
    .replace(ask_title_strip, ' ')
    .trim()
    .split(' ')
    .filter((word) => text_shows_words(word))

  if (words.length === 0) return 'A drawing'

  let title = words.slice(0, title_words_max).join(' ')

  if (Array.from(title).length > title_length_max - 1) {
    title = Array.from(title).slice(0, title_length_max - 1).join('').trimEnd()
  }

  const cut = words.length > title_words_max || title.length < words.join(' ').length
  const named = cut ? `${title.replace(/[,.;:!?]+$/u, '')}…` : title
  assert(title_valid(named), 'an ask is named in a short line')
  return named
}

export function ask_state(event: BoardEvent, tracked_from_ms = asks_tracked_from_ms): AskState {
  assert(
    event.asked === undefined && event.agent_sent !== true && event.guest_name === undefined,
    'only the person asks',
  )

  if (!event_state_terminal(event.state)) {
    return event.question !== undefined && event.question.chosen === undefined
      ? 'attention'
      : 'working'
  }

  const state = kept_state(ask_kept(event), tracked_from_ms)
  assert(event.question === undefined || state === 'done', 'a question is asked while open')
  return state
}

// An ask that has ended, as a board keeps it past its last 64 requests: its name, who had it,
// where and when, and whether it is done without a tick (stopped, or carried on by the next).
export type AskKept = {
  readonly turn?: Turn
  readonly id: string
  readonly title: string
  readonly who: string | null
  readonly who_id?: string
  readonly page: string | null
  readonly page_name: string | null
  readonly at_ms: number
  readonly ended_ms: number
  readonly closed: boolean
  readonly checked_at_ms: number | null
  readonly workflow?: true
  readonly workflow_id?: string
}

// A board keeps this many asks, the newest: years of a busy board's asks.
export const asks_kept_max = 4096

export function ask_kept(event: BoardEvent): AskKept {
  assert(
    event.asked === undefined && event.agent_sent !== true && event.guest_name === undefined,
    'only the person asks',
  )
  assert(event_state_terminal(event.state), 'an ask is kept once it has ended')
  const { who_id: _, ...named } = ask_named(event)
  const kept: AskKept = {
    ...named,
    ...(event.workflow && { workflow_id: event.workflow.id }),
    ended_ms: event.answered_at_ms ?? event.created_at_ms,
    closed:
      event.stopped === true || event.interrupted === true || event.turn?.part === 'stopped' ||
      (event.turn ? event.turn.part === 'carried' : event.message === carried_message),
    checked_at_ms: event.checked_at_ms ?? null,
  }
  assert(ask_kept_valid(kept), 'what is kept is read back')
  return kept
}

// An ask's name, who has it, where and since when, open or ended.
const ask_named = (event: BoardEvent) => ({
  ...(event.turn && { turn: event.turn }),
  ...(event.workflow && { workflow: true as const }),
  id: event.id,
  title: event.workflow ? workflow_title(event.workflow.name) : ask_title(event),
  who: event.claim?.label ?? null,
  ...(event.claim && { who_id: event.claim.id }),
  page: event.page ?? null,
  page_name: event.page === undefined ? null : (event.page_name ?? null),
  at_ms: event.created_at_ms,
})

const workflow_title = (name: string): string => {
  const titled = title_valid(name) && text_shows_words(name) ? name : title_saved(name)
  return titled !== null && text_shows_words(titled) ? titled : 'A drawing'
}

const kept_state = (kept: AskKept, tracked_from_ms: number): AskState =>
  kept.closed || kept.checked_at_ms !== null || kept.ended_ms < tracked_from_ms ? 'done' : 'check'

function ask_yes(event: BoardEvent): { yes?: AskYes } {
  assert(event_state_terminal(event.state), 'an answer asks once it is whole')
  const asks = event.state === 'updated' ? answer_asks(event.message ?? '') : null

  if (asks === null) return {}

  const [first] = asks
  assert(first !== undefined, 'an answer that asks has a question')
  const plain = asks.length === 1 && first.choices === undefined && !first.free
  return { yes: { text: first.text, count: asks.length, plain } }
}

const ask_yes_valid = (value: unknown): value is AskYes => {
  const yes = value as Partial<AskYes> | null
  return (
    !!yes &&
    typeof yes === 'object' &&
    yes_text_valid(yes.text) &&
    count_valid(yes.count) &&
    yes.count >= 1 &&
    yes.count <= yes_asks_max &&
    typeof yes.plain === 'boolean' &&
    (!yes.plain || yes.count === 1)
  )
}

function kept_ask(board: string, kept: AskKept, tracked_from_ms: number): Ask {
  assert(board_id_pattern.test(board), 'asks are of a board')
  assert(ask_kept_valid(kept), 'a kept ask was checked when read')
  const { closed: _, checked_at_ms: __, workflow_id: _wid, ...rest } = kept
  const page_name = rest.page_name === null ? null : page_name_saved(rest.page_name)
  assert(page_name === null || page_name_clean(page_name) === page_name, 'a shown name is clean')
  return {
    board, ...rest, page_name, state: kept_state(kept, tracked_from_ms), seq: null, chat: null,
  }
}

// One board's asks Home is told of: those open or waiting to be checked, and the rest of the
// week's, newest first. A request the board still holds is read from it, and one it has let go
// from what it kept.
export function board_asks(
  board: string,
  events: readonly BoardEvent[],
  kept: readonly AskKept[],
  joined: Joined,
  now_ms: number,
  tracked_from_ms = asks_tracked_from_ms,
): readonly Ask[] {
  assert(board_id_pattern.test(board), 'asks are of a board')
  assert(kept.length <= asks_kept_max, 'a board keeps a bounded history')
  const persons = events.filter(
    (event) =>
      event.asked === undefined && event.agent_sent !== true && event.guest_name === undefined,
  )
  const held = new Set(persons.map((event) => event.id))
  const answers = new Map(answers_latest(persons, [], joined).map((one) => [one.request!.id, one]))
  const live = persons.map((event): Ask => {
    const answer = answers.get(event.id)
    const read = { seq: answer?.seq ?? null, chat: answer?.chat ?? null }

    if (event_state_terminal(event.state)) {
      return {
        ...kept_ask(board, ask_kept(event), tracked_from_ms),
        ...(event.claim && { who_id: event.claim.id }),
        ...read,
        ...ask_yes(event),
      }
    }

    const state = ask_state(event, tracked_from_ms)
    return { board, ...ask_named(event), state, ended_ms: null, ...read }
  })
  const past = kept
    .filter((one) => !held.has(one.id))
    .map((one) => kept_ask(board, one, tracked_from_ms))
  const carried = new Set(
    persons
      .filter(
        (event) =>
          event.workflow === undefined && !event.turn && event.message === carried_message,
      )
      .map((one) => one.id),
  )
  const asks = carried_follow(gone_on_from([...live, ...past]), carried)
    .filter((ask) => ask_shown(ask, now_ms))
    .sort((a, b) => b.at_ms - a.at_ms)
  assert(asks.length <= events.length + kept.length, 'every ask is a request')
  assert(asks.every(ask_valid), 'an ask made here is one a page accepts')
  return asks
}

// Whether Home still tells of an ask: one open or waiting to be checked however old, and one
// done for a week after it ended. Only the clock moves an ask out of this, never back in.
export function ask_shown(ask: Ask, now_ms: number): boolean {
  assert(Number.isSafeInteger(now_ms), 'an ask is looked at at a time')
  assert(ask.ended_ms === null || ask.ended_ms >= 0, 'an ask ended at a time or not yet')
  return ask.state !== 'done' || now_ms - (ask.ended_ms ?? ask.at_ms) <= asks_week_ms
}

const same_agent = (one: Pick<Ask, 'who' | 'who_id'>, other: Pick<Ask, 'who' | 'who_id'>) =>
  one.who_id !== undefined && other.who_id !== undefined
    ? one.who_id === other.who_id
    : one.who === other.who

// An answer the person has gone on from, by asking the same agent again after it came, has
// been read: nothing is left to check, ticked or not. Only the last answer of each agent waits.
function gone_on_from(asks: readonly Ask[]): readonly Ask[] {
  const by_id = new Map<string, number>()
  const by_name = new Map<string, number>()
  const legacy = new Map<string, number>()

  for (const ask of asks) {
    if (ask.workflow === true) continue
    const name = ask.who ?? ''
    by_name.set(name, Math.max(by_name.get(name) ?? 0, ask.at_ms))
    if (ask.who_id === undefined) {
      legacy.set(name, Math.max(legacy.get(name) ?? 0, ask.at_ms))
    } else {
      by_id.set(ask.who_id, Math.max(by_id.get(ask.who_id) ?? 0, ask.at_ms))
    }
  }

  const read = asks.map((ask): Ask => {
    const at =
      ask.who_id === undefined
        ? (by_name.get(ask.who ?? '') ?? 0)
        : Math.max(by_id.get(ask.who_id) ?? 0, legacy.get(ask.who ?? '') ?? 0)
    return ask.state === 'check' && ask.ended_ms! < at ? { ...ask, state: 'done' } : ask
  })
  assert(read.length === asks.length, 'every ask stays')
  assert(read.every((ask, i) => ask.state === asks[i]!.state || ask.state === 'done'), 'only done')
  return read
}

// An ask carried on by the person's next message was answered under that one: it waits to be
// checked while that answer does, and is done with it. Nobody has looked at it by being carried.
// The next-message heuristic is needed only for requests stored before turn IDs.
function carried_follow(asks: readonly Ask[], carried: ReadonlySet<string>): readonly Ask[] {
  const answers = new Map<string, Ask>()
  for (const ask of asks) {
    if (ask.turn?.part === 'answer') answers.set(ask.turn.id, ask)
  }
  const carrier = (ask: Ask) =>
    asks
      .filter(
        (one) =>
          one.workflow !== true &&
          same_agent(one, ask) &&
          one.at_ms > ask.at_ms &&
          !carried.has(one.id),
      )
      .reduce<Ask | null>((first, one) => (first && first.at_ms <= one.at_ms ? first : one), null)
  const followed = asks.map((ask): Ask => {
    const by = ask.turn?.part === 'carried'
      ? answers.get(ask.turn.id)
      : carried.has(ask.id) && ask.ended_ms !== null ? carrier(ask) : null
    return by && by.ended_ms !== null ? { ...ask, state: by.state } : ask
  })
  assert(followed.length === asks.length, 'every ask stays')
  assert(followed.every(ask_valid), 'a carried ask ended, as the one that carried it did')
  return followed
}

// How many asks a board was given on each of the last two weeks' days, oldest first: Home draws
// a bar for each. `starts_ms` are the days' starts as the person's clock has them, and the
// next day's, ascending.
export const ask_days_count = 14

export function asks_by_day(
  events: readonly BoardEvent[],
  kept: readonly AskKept[],
  starts_ms: readonly number[],
): number[] {
  return asks_by_day_of(ask_times(events, kept), starts_ms)
}

// When each of the person's asks was sent: those the board holds, and those it has let go of.
export function ask_times(events: readonly BoardEvent[], kept: readonly AskKept[]): number[] {
  assert(kept.length <= asks_kept_max, 'a board keeps a bounded history')
  const persons = events.filter(
    (event) =>
      event.asked === undefined && event.agent_sent !== true && event.guest_name === undefined,
  )
  const held = new Set(persons.map((event) => event.id))
  const times = [
    ...persons.map((event) => event.created_at_ms),
    ...kept.filter((one) => !held.has(one.id)).map((one) => one.at_ms),
  ]
  assert(times.length <= events.length + kept.length, 'each ask is timed once')
  return times
}

// The asks sent at these times, counted by the day they were sent on.
export function asks_by_day_of(times: readonly number[], starts_ms: readonly number[]): number[] {
  assert(starts_ms.length === ask_days_count + 1, 'each day has its start and end')
  assert(starts_ms.every((at, i) => i === 0 || at > starts_ms[i - 1]!), 'days follow each other')
  const days = new Array<number>(ask_days_count).fill(0)

  for (const at_ms of times) {
    const day = starts_ms.findIndex((start, i) => i > 0 && at_ms < start) - 1

    if (at_ms >= starts_ms[0]! && day >= 0) days[day]! += 1
  }

  assert(days.reduce((sum, n) => sum + n, 0) <= times.length, 'each ask is counted once')
  return days
}

// Every board's asks together, newest first, as many as are sent: every one open or to check
// before any that is done, so none that waits on the person is left out.
export function asks_merge(asks: readonly Ask[]): readonly Ask[] {
  const newest = [...asks].sort((a, b) => b.at_ms - a.at_ms)
  const waiting = newest.filter((ask) => ask.state !== 'done')
  const done = newest.filter((ask) => ask.state === 'done')
  const kept = new Set([...waiting, ...done].slice(0, asks_max))
  const merged = newest.filter((ask) => kept.has(ask))
  assert(merged.length <= asks.length, 'no ask is made up')
  assert(asks_valid(merged), 'what is sent is what a page accepts')
  return merged
}

const count_valid = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0
const time_valid = count_valid

export const ask_valid = (value: unknown): value is Ask => {
  const ask = value as Partial<Ask> | null
  return (
    !!ask &&
    typeof ask === 'object' &&
    (ask.turn === undefined || turn_valid(ask.turn)) &&
    (ask.workflow === undefined || ask.workflow === true) &&
    (ask.yes === undefined || (ask_yes_valid(ask.yes) && ask.ended_ms !== null)) &&
    typeof ask.board === 'string' &&
    board_id_pattern.test(ask.board) &&
    typeof ask.id === 'string' &&
    /^[0-9a-f-]{36}$/u.test(ask.id) &&
    title_valid(ask.title) &&
    ask_states.includes(ask.state as AskState) &&
    (ask.who === null || member_label_valid(ask.who)) &&
    (ask.who_id === undefined ||
      (member_id_valid(ask.who_id) && ask.who !== null)) &&
    (ask.page === null || (typeof ask.page === 'string' && page_id_pattern.test(ask.page))) &&
    (ask.page_name === null ||
      (ask.page !== null &&
        typeof ask.page_name === 'string' &&
        page_name_clean(ask.page_name) === ask.page_name)) &&
    time_valid(ask.at_ms) &&
    (ask.ended_ms === null || time_valid(ask.ended_ms)) &&
    (ask.ended_ms === null) === (ask.state === 'working' || ask.state === 'attention') &&
    (ask.seq === null || (count_valid(ask.seq) && ask.seq > 0 && ask.ended_ms !== null)) &&
    (ask.chat === null || (typeof ask.chat === 'string' && ask.chat.length > 0 && ask.seq !== null))
  )
}

export const ask_kept_valid = (value: unknown): value is AskKept => {
  const kept = value as Partial<AskKept> | null
  return (
    !!kept &&
    typeof kept === 'object' &&
    Object.keys(kept).length ===
      9 + (kept.turn ? 1 : 0) + (kept.workflow ? 1 : 0) + (kept.who_id !== undefined ? 1 : 0) +
      (kept.workflow_id !== undefined ? 1 : 0) &&
    (kept.workflow_id === undefined || workflow_id_pattern.test(kept.workflow_id)) &&
    (kept.page_name === null ||
      (kept.page !== null &&
        page_name_stored_valid(kept.page_name))) &&
    ask_valid({
      ...kept,
      page_name: null,
      board: 'default',
      state: 'check',
      seq: null,
      chat: null,
      closed: undefined,
      checked_at_ms: undefined,
    }) &&
    time_valid(kept.ended_ms) &&
    typeof kept.closed === 'boolean' &&
    (kept.checked_at_ms === null || time_valid(kept.checked_at_ms))
  )
}

// A board's asks of the last two weeks, a count for each day, sent for boards asked anything.
export type AskDays = { readonly board: string; readonly days: readonly number[] }

export function ask_days_valid(value: unknown): value is readonly AskDays[] {
  if (!Array.isArray(value) || value.length > board_sessions_count_max) return false

  const sound = value.every(
    (one: Partial<AskDays> | null) =>
      !!one &&
      typeof one.board === 'string' &&
      board_id_pattern.test(one.board) &&
      Array.isArray(one.days) &&
      one.days.length === ask_days_count &&
      one.days.every(count_valid),
  )
  return sound && new Set(value.map((one: AskDays) => one.board)).size === value.length
}

// Read by the page from the network: checked whole before any of it is shown.
export function asks_valid(value: unknown): value is readonly Ask[] {
  if (!Array.isArray(value) || value.length > asks_max || !value.every(ask_valid)) return false

  const keys = value.map((ask: Ask) => `${ask.board} ${ask.id}`)
  return new Set(keys).size === keys.length
}
