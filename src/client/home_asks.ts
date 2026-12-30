import { useCallback, useState } from 'react'
import { assert } from '../shared/assert'
import type { AgentNow } from '../shared/board_agents_now'
import {
  ask_message_prefix,
  ask_wants_yes,
  asks_week_ms,
  type Ask,
  type AskState,
} from '../shared/board_asks'
import { boards_within, project_boards, type BoardProject } from '../shared/board_project'
import type { BoardSession } from '../shared/board_session'
import type { AskedItem, ChatItem, ChatResponse } from '../shared/board_chat'
import type { LatestEntry } from '../shared/board_latest'
import { event_check } from './chat_delivery'
import { answer_seen } from './chat_state'
import { entry_unread } from './home_latest'

const day_ms = 24 * 60 * 60_000

export const state_words: Readonly<Record<AskState, string>> = {
  working: 'Working',
  attention: 'Needs attention',
  check: 'To check',
  done: 'Done',
}

export const ask_key = (ask: Pick<Ask, 'board' | 'id'>) => `${ask.board} ${ask.id}`

const message_prefix = ask_message_prefix

export const ask_is_message = (ask: Pick<Ask, 'id'>): boolean => ask.id.startsWith(message_prefix)

export function ask_message_seq(ask: Pick<Ask, 'id'>): number | null {
  if (!ask_is_message(ask)) return null

  const seq = Number(ask.id.slice(message_prefix.length))
  return Number.isSafeInteger(seq) && seq > 0 ? seq : null
}

export function asks_with_unread(
  asks: readonly Ask[],
  entries: readonly LatestEntry[],
  list: readonly Pick<BoardSession, 'id'>[],
  unread: (entry: LatestEntry) => boolean = entry_unread,
): Ask[] {
  const listed = new Set(list.map((one) => one.id))
  const covered = new Set(
    asks.filter((ask) => ask.seq !== null).map((ask) => `${ask.board} ${ask.seq}`),
  )
  const extra: Ask[] = []

  for (const entry of entries) {
    if (!listed.has(entry.board)) continue
    if (covered.has(`${entry.board} ${entry.seq}`)) continue
    if (!unread(entry)) continue

    extra.push({
      board: entry.board,
      id: `${message_prefix}${entry.seq}`,
      title: entry.text === '' ? 'New message' : entry.text,
      state: 'check',
      who: entry.who,
      page: entry.page,
      page_name: entry.page_name,
      at_ms: entry.at_ms,
      ended_ms: entry.at_ms,
      seq: entry.seq,
      chat: entry.chat,
    })
  }

  if (extra.length === 0) return [...asks]

  return [...asks, ...extra].sort((a, b) => (b.ended_ms ?? b.at_ms) - (a.ended_ms ?? a.at_ms))
}

export function asks_listed(
  asks: readonly Ask[],
  list: readonly BoardSession[],
  workflows: boolean,
): Ask[] {
  const listed = new Set(list.map((one) => one.id))
  return asks.filter((ask) => listed.has(ask.board) && (workflows || ask.workflow !== true))
}

export const asks_yes = (asks: readonly Ask[], on: boolean): readonly Ask[] =>
  on
    ? asks
    : asks
        .filter((ask) => !(ask_is_message(ask) && ask.yes !== undefined))
        .map(({ yes: _, ...ask }) => ask)

export function ask_answer_key(ask: Pick<Ask, 'id'>): string {
  const seq = ask_message_seq(ask)
  return seq === null ? `${ask.id}:answer` : `agent:${seq}`
}

export const ask_checkable = (ask: Ask): boolean =>
  ask.state === 'check' && !(ask_is_message(ask) && ask.yes !== undefined)

function work_key(ask: Ask): string {
  return ask.turn ? `${ask.board} turn ${ask.turn.id}` : `${ask.board} agent ${ask.who}`
}

export function asks_at_work(asks: readonly Ask[]): Ask[] {
  const open = (ask: Ask) => ask.state === 'working' || ask.state === 'attention'
  const first = new Map<string, Ask>()

  for (const ask of asks) {
    if (!open(ask) || ask.who === null) continue

    const key = work_key(ask)
    const was = first.get(key)
    const rank = (one: Ask) => (one.state === 'attention' ? 1 : 0)
    const ahead =
      was === undefined ||
      rank(ask) > rank(was) ||
      (rank(ask) === rank(was) && ask.at_ms > was.at_ms)

    if (ahead) first.set(key, ask)
  }

  const kept = asks.filter(
    (ask) => !open(ask) || ask.who === null || first.get(work_key(ask)) === ask,
  )
  assert(kept.length <= asks.length, 'asks are only folded')
  assert(kept.every((ask) => asks.includes(ask)), 'no ask is made')
  return kept
}

export type Now = { readonly working: readonly Ask[]; readonly check: readonly Ask[] }

function check_latest(asks: readonly Ask[]): Ask[] {
  const best = new Map<string, Ask>()
  const time = (one: Ask) => one.ended_ms ?? one.at_ms
  const rank = (one: Ask) => (one.state === 'attention' ? 2 : ask_wants_yes(one) ? 1 : 0)

  for (const ask of asks) {
    if (ask.who === null) continue

    const key = `${ask.board} ${ask.who}`
    const was = best.get(key)
    const ahead =
      was === undefined ||
      rank(ask) > rank(was) ||
      (rank(ask) === rank(was) &&
        (time(ask) > time(was) ||
          (time(ask) === time(was) && (ask.seq ?? -1) > (was.seq ?? -1))))

    if (ahead) best.set(key, ask)
  }

  const kept = asks.filter(
    (ask) =>
      ask.who === null || ask_wants_yes(ask) || best.get(`${ask.board} ${ask.who}`) === ask,
  )
  assert(kept.length <= asks.length, 'to-check entries are only folded')
  return kept
}

export function asks_now(asks_all: readonly Ask[]): Now {
  const asks = asks_at_work(asks_all)
  const check = check_latest([
    ...asks.filter((ask) => ask.state === 'attention'),
    ...asks.filter((ask) => ask.state === 'check'),
  ])
  const now = {
    working: asks.filter((ask) => ask.state === 'working'),
    check,
  }
  assert(now.working.length + now.check.length <= asks.length, 'each ask is shown once')
  return now
}

export function asks_who(asks: readonly Ask[]) {
  const agents = new Map<string, { board: string; who: string }>()
  for (const { board, who } of asks) {
    if (who !== null) agents.set(`${board} ${who}`, { board, who })
  }
  return [...agents.values()]
}

export function boards_in(
  project: BoardProject,
  list: readonly BoardSession[],
  projects: readonly BoardProject[],
): BoardSession[] {
  const ids = boards_within(projects, project.id)
  const boards = ids.flatMap((id) => list.filter((one) => one.id === id))
  assert(boards.length <= ids.length, 'only listed boards')
  assert(project_boards(project, list).every((one) => boards.includes(one)), 'its own are in')
  return boards
}

const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long' })
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })

export function day_words(at_ms: number, now_ms: number): string {
  assert(Number.isFinite(at_ms) && Number.isFinite(now_ms), 'times are numbers')
  const midnight = new Date(now_ms).setHours(0, 0, 0, 0)

  if (at_ms >= midnight) return 'today'
  if (at_ms >= midnight - day_ms) return 'yesterday'
  if (at_ms >= midnight - 6 * day_ms) return weekday.format(at_ms)

  return date.format(at_ms)
}

export function took_words(from_ms: number, to_ms: number): string {
  const minutes = Math.max(0, Math.floor((to_ms - from_ms) / 60_000))

  if (minutes < 1) return 'in under a minute'
  if (minutes < 60) return `in ${minutes} min`
  if (minutes < 24 * 60) return `in ${Math.round(minutes / 60)} h`

  return `in ${Math.round(minutes / (24 * 60))} days`
}

export type BoardAsks = {
  readonly board: BoardSession
  readonly working: readonly Ask[]
  readonly check: readonly Ask[]
  readonly done: readonly Ask[]
}

export function boards_asks(
  boards: readonly BoardSession[],
  asks: readonly Ask[],
  now_ms: number,
): { readonly busy: readonly BoardAsks[]; readonly quiet: readonly BoardAsks[] } {
  const rows = boards.map((board) => {
    const mine = asks.filter((ask) => ask.board === board.id)
    const { working, check } = asks_now(mine)
    const week = (ask: Ask) => now_ms - (ask.ended_ms ?? ask.at_ms) <= asks_week_ms
    const done = mine.filter((ask) => ask.state === 'done' && week(ask))
    return { board, working, check, done }
  })
  const open = (row: BoardAsks) => row.working.length + row.check.length
  const busy = rows
    .filter((row) => open(row) + row.done.length > 0)
    .sort((a, b) => open(b) - open(a) || b.done.length - a.done.length)
  const quiet = rows.filter((row) => !busy.includes(row))
  assert(busy.length + quiet.length === boards.length, 'each board is shown once')
  return { busy, quiet }
}

export function ask_latest(asks: readonly Ask[], board: string): Ask | null {
  const newer = (newest: Ask | null, ask: Ask) =>
    ask.board === board && (newest === null || ask.at_ms > newest.at_ms) ? ask : newest
  const latest = asks.reduce<Ask | null>(newer, null)
  assert(latest === null || latest.board === board, 'the newest ask is on the board')
  return latest
}

type Tick = { readonly checked: boolean }
type Ticks = ReadonlyMap<string, Tick>

export function tick_refused(ticks: Ticks, key: string, refused: Tick): Ticks {
  if (ticks.get(key) !== refused) return ticks

  const next = new Map(ticks)
  next.delete(key)
  return next
}

export function review_phase(ask: Ask, tick: Tick | undefined) {
  if (ask.state === 'attention') return 'attention'
  if (ask.state === 'working' || tick === undefined) return 'server'

  return tick.checked === (ask.state === 'done') ? 'confirmed' : 'optimistic'
}

export function use_ticks() {
  const [ticks, ticks_set] = useState<Ticks>(new Map())
  const tick = useCallback((ask: Ask, checked: boolean) => {
    assert(ask.ended_ms !== null, 'only an ended ask is ticked')

    if (checked && ask.seq !== null) answer_seen(ask.board, ask.seq, ask.chat)

    if (ask_is_message(ask)) return

    const key = ask_key(ask)
    const intent = { checked }
    ticks_set((now) => new Map(now).set(key, intent))

    void event_check(ask.board, ask.id, checked)
      .catch(() => false)
      .then((done) => {
        if (!done) ticks_set((now) => tick_refused(now, key, intent))
      })
  }, [])

  const ticked = useCallback(
    (asks: readonly Ask[]): Ask[] =>
      asks.map((ask) => {
        const intent = ticks.get(ask_key(ask))

        if (review_phase(ask, intent) !== 'optimistic') return ask

        return { ...ask, state: intent?.checked ? 'done' : 'check' }
      }),
    [ticks],
  )
  const untickable = useCallback(
    (ask: Ask) => ask.state === 'done' && ticks.get(ask_key(ask))?.checked === true,
    [ticks],
  )
  return { tick, ticked, untickable }
}

export function agent_ask(agent: AgentNow, asks: readonly Ask[]): Ask | null {
  const open = asks.filter((ask) => ask.board === agent.board && ask.ended_ms === null)
  const mine = (ask: Ask) =>
    ask.who_id === undefined ? ask.who === agent.name : ask.who_id === agent.id
  const held = open.find((ask) => ask.at_ms === agent.since_ms && mine(ask))
  const unnamed = open.find(
    (ask) => ask.at_ms === agent.since_ms && ask.who_id === undefined && ask.who === null,
  )
  return held ?? unnamed ?? open.find(mine) ?? null
}

function aside_message(aside: AskedItem) {
  assert(aside.reply !== null, 'an answer counted was given')
  const created_at_ms = aside.answered_at_ms ?? aside.created_at_ms
  return { text: aside.reply, created_at_ms, answer_seq: null, author: undefined }
}

export function ask_item_read(chat: ChatResponse, id: string): ChatItem | null | undefined {
  if (chat.items === null) return undefined

  const seq = ask_message_seq({ id })
  if (seq !== null) {
    const said = (chat.messages ?? []).find((one) => one.answer_seq === seq)
    const aside = chat.asked?.find((one) => one.answer_seq === seq)
    const message = said ?? (aside && aside_message(aside))
    if (message === undefined) return null

    return {
      id,
      kind: 'sketch_notify',
      request_id: id,
      state: 'updated',
      text: null,
      include_sketch: false,
      selected_count: 0,
      sketch_hash: null,
      shapes_count: 0,
      created_at_ms: message.created_at_ms,
      answered_at_ms: message.created_at_ms,
      answer_seq: message.answer_seq,
      ...(message.author && { claim: message.author }),
      status: null,
      reply: message.text,
      canvas_revision: null,
    }
  }

  return chat.items.find((one) => one.id === id) ?? null
}
