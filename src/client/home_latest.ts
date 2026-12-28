// What Home shows of every board at once: the latest answers anywhere, and the boards touched
// last. The Mac is asked, and says when there is more (list_poll.ts), one request at a time, as
// for the list of boards; a hidden page does not ask. Which answers are unread stays this
// device's own knowledge, read from the marks its chats keep.

import { useSyncExternalStore } from 'react'
import { use_visible_visit, use_visit } from './visit'
import { assert } from '../shared/assert'
import { agents_now_valid, type AgentNow } from '../shared/board_agents_now'
import { ask_days_valid, asks_valid, type Ask, type AskDays } from '../shared/board_asks'
import { initial_member } from '../shared/board_member'
import {
  latest_valid,
  path_latest,
  type Latest,
  type LatestEntry,
} from '../shared/board_latest'
import { board_label, type BoardSession } from '../shared/board_session'
import { kept_listen, kept_read, kept_write } from './kept'
import { list_poll, list_read } from './list_poll'
import { about_none, about_valid, type BoardAbout } from '../shared/board_about'
import { news_unread } from './chat_lanes'
import { reads_stored } from './chat_state'

export const carry_on_max = 3
const latest_read = list_read(path_latest, (path, init) => fetch(path, init))
const minute_ms = 60_000
const hour_ms = 60 * minute_ms
const day_ms = 24 * hour_ms

// The last answer that came whole, kept while the app is open, as the to-dos and workflows are:
// Home and a project's page come back showing what they showed, and fill in no later than they
// left. At first it is the one this device kept, or null when it has none.
let latest_kept: HomeNews | null | undefined
let latest_failed = false
let latest_tries = 0
const latest_listeners = new Set<() => void>()

function latest_now(): HomeNews | null {
  if (latest_kept === undefined) latest_kept = kept_read('latest', latest_parse)

  return latest_kept
}

function latest_publish(next: HomeNews): void {
  latest_kept = next
  latest_failed = false
  for (const listener of latest_listeners) listener()
}

function latest_failed_set(failed: boolean): void {
  if (latest_failed === failed) return
  latest_failed = failed
  for (const listener of latest_listeners) listener()
}

function latest_retry(): void {
  latest_tries += 1
  for (const listener of latest_listeners) listener()
}

export function use_latest_read(): { readonly failed: boolean; readonly retry: () => void } {
  const failed = useSyncExternalStore(latest_subscribe, () => latest_failed)
  return { failed, retry: latest_retry }
}

function latest_subscribe(listener: () => void): () => void {
  latest_listeners.add(listener)
  return () => {
    latest_listeners.delete(listener)
  }
}

function latest_forget(): void {
  latest_kept = null
  latest_failed = false
  for (const listener of latest_listeners) listener()
}

kept_listen(latest_forget)

export function use_latest(): HomeNews | null {
  const latest = useSyncExternalStore(latest_subscribe, latest_now)
  const tries = useSyncExternalStore(latest_subscribe, () => latest_tries)
  use_visit(() => list_poll({
    read: latest_read, parse: latest_parse, show: latest_publish, failed: latest_failed_set,
    keep: (text) => kept_write('latest', text),
  }), [tries])
  return latest
}

// Live workspace news only while a drawer or sheet is actually open; ends with the visit or
// the drawer closing so leaving a board never leaves `/api/latest` open.
export function use_latest_while(active: boolean): HomeNews | null {
  const latest = useSyncExternalStore(latest_subscribe, latest_now)
  const tries = useSyncExternalStore(latest_subscribe, () => latest_tries)
  use_visible_visit(() => {
    if (!active) return
    return list_poll({
      read: latest_read, parse: latest_parse, show: latest_publish, failed: latest_failed_set,
      keep: (text) => kept_write('latest', text),
    })
  }, [active, tries])
  return latest
}

// The latest answers, and with them what each agent is doing now and what the person asked of
// each board. A Mac that tells of neither, an older one, has none to show.
export type HomeNews = Latest & {
  readonly agents: readonly AgentNow[]
  readonly asks: readonly Ask[]
  readonly days: readonly AskDays[]
}

export function latest_parse(text: string): HomeNews | null {
  try {
    const value: unknown = JSON.parse(text)

    if (!latest_valid(value)) return null

    const { agents, asks, days } = value as { agents?: unknown; asks?: unknown; days?: unknown }
    return {
      ...value,
      agents: agents_now_valid(agents) ? agents : [],
      asks: asks_valid(asks) ? asks : [],
      days: ask_days_valid(days) ? days : [],
    }
  } catch {
    return null
  }
}

// The boards to carry on with: those touched last that are still listed, a few.
export function carry_on(latest: Latest, list: readonly BoardSession[]): BoardSession[] {
  const boards = latest.boards.flatMap(({ id }) => list.filter((one) => one.id === id))
  assert(boards.length <= list.length, 'only listed boards are carried on with')
  return boards.slice(0, carry_on_max)
}

// What a board is about, as the Mac told it with the board; nothing from an older Mac.
export function board_told(latest: Latest, id: string): BoardAbout {
  const { told } = (latest.boards.find((one) => one.id === id) ?? {}) as { told?: unknown }
  return about_valid(told) ? told : about_none
}

// Whether this device has yet to see an answer, by the marks its chats keep: the same rule
// the list of boards counts by.
export function entry_unread(entry: LatestEntry): boolean {
  return news_unread([[entry.seq, entry.chat]], reads_stored(entry.board)) > 0
}

// How long ago, in as few words as say it: minutes, hours, then the day.
export function ago_words(at_ms: number, now_ms: number): string {
  assert(Number.isFinite(at_ms) && Number.isFinite(now_ms), 'times are numbers')
  const passed = Math.max(0, now_ms - at_ms)

  if (passed < minute_ms) return 'now'
  if (passed < hour_ms) return `${Math.floor(passed / minute_ms)} min`
  if (passed < day_ms) return `${Math.floor(passed / hour_ms)} h`
  if (passed < 2 * day_ms) return 'yesterday'

  return new Date(at_ms).toLocaleDateString([], { day: 'numeric', month: 'short' })
}

// An agent that has finished: idle, with an answer of its that this device has not opened.
export type AgentFinished = { readonly agent: AgentNow; readonly answer: LatestEntry }

// The agents of boards still listed, as Home shows them: those that need the person's
// attention, those that finished, those at work, and the idle apart.
export type AgentsShown = {
  readonly attention: readonly AgentNow[]
  readonly finished: readonly AgentFinished[]
  readonly working: readonly AgentNow[]
  readonly idle: readonly AgentNow[]
}

// Whose an answer is: the agent it names, or, when it names none, the board's first agent's, as
// a request nobody claimed is read for what each agent is doing (board_agents_now.ts).
const answered_by = (entry: LatestEntry, agent: AgentNow) =>
  entry.who === null ? agent.id === initial_member.id : entry.who === agent.name

export function agents_shown(
  agents: readonly AgentNow[],
  entries: readonly LatestEntry[],
  list: readonly BoardSession[],
  unread: (entry: LatestEntry) => boolean = entry_unread,
): AgentsShown {
  const listed = new Set(list.map((one) => one.id))
  const here = agents.filter((agent) => listed.has(agent.board))
  const rest = here.filter((agent) => agent.state === 'idle')

  // The entries come newest first, so each agent's answer is its newest not yet opened.
  const answer = (agent: AgentNow) =>
    entries.find(
      (entry) => entry.board === agent.board && answered_by(entry, agent) && unread(entry),
    )
  const finished = rest
    .map((agent) => ({ agent, answer: answer(agent) }))
    .filter((one): one is AgentFinished => one.answer !== undefined)
    .sort((a, b) => b.answer.at_ms - a.answer.at_ms)
  const shown = {
    attention: here.filter((agent) => agent.state === 'asks'),
    finished,
    working: here.filter((agent) => agent.state === 'working'),
    idle: rest.filter((agent) => !finished.some((one) => one.agent === agent)),
  }
  const count = shown.attention.length + finished.length + shown.working.length
  assert(count + shown.idle.length === here.length, 'each agent is shown once')
  return shown
}

// Where a row is: its board, and the page when one is named.
export function place_words(board: BoardSession | undefined, page_name: string | null): string {
  const parts = [board === undefined ? null : board_label(board), page_name]
  return parts.filter((part) => part !== null).join(', ')
}
