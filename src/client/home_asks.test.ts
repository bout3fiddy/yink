import { expect, test } from 'bun:test'
import type { Ask, AskState } from '../shared/board_asks'
import type { BoardProject } from '../shared/board_project'
import type { BoardSession } from '../shared/board_session'
import type { ChatItem, ChatResponse } from '../shared/board_chat'
import type { LatestEntry } from '../shared/board_latest'
import {
  ask_is_message,
  ask_item_read,
  ask_latest,
  asks_at_work,
  asks_now,
  asks_squares,
  asks_who,
  asks_with_unread,
  squares_scaled,
  boards_asks,
  day_words,
  project_rows,
  review_phase,
  tick_refused,
  took_words,
} from './home_asks'

const board_a = '0000000000000001'
const board_b = '0000000000000002'
const board_c = '0000000000000003'
const list: BoardSession[] = [board_a, board_b, board_c].map((id, at) => ({
  id,
  name: `Board ${at + 1}`,
  named_by: null,
  created_at_ms: 0,
}))
const day_ms = 24 * 60 * 60_000
const now_ms = 100 * day_ms
let made = 0

function ask(board: string, state: AskState, at_ms: number): Ask {
  made += 1
  const open = state === 'working' || state === 'attention'
  return {
    board,
    id: `00000000-0000-7000-8000-${made.toString(16).padStart(12, '0')}`,
    title: `Ask ${made}`,
    state,
    who: 'Fern',
    page: null,
    page_name: null,
    at_ms,
    ended_ms: open ? null : at_ms + 1,
    seq: null,
    chat: null,
  }
}

test('a project keeps same-named agents on different boards distinct', () => {
  const first = ask(board_a, 'check', 50)
  const second = ask(board_b, 'done', 40)
  expect(asks_who([first, second, first])).toEqual([
    { board: board_a, who: 'Fern' },
    { board: board_b, who: 'Fern' },
  ])
})

test('now holds the asks at work, and those to check with the ones needing attention first', () => {
  const asks = [
    ask(board_a, 'check', 50),
    ask(board_a, 'working', 40),
    ask(board_b, 'attention', 30),
    ask(board_b, 'done', 20),
  ]
  const now = asks_now(asks)
  expect(now.working.map((one) => one.at_ms)).toEqual([40])
  expect(now.check.map((one) => one.state)).toEqual(['attention', 'check'])
})

test('a line of squares fills as a bar, a square an ask while they fit', () => {
  const asks = [ask(board_a, 'working', 3), ask(board_a, 'done', 2), ask(board_a, 'check', 1)]
  expect(asks_squares(asks, 10)).toEqual(['done', 'check', 'working'])
})

// As the person asked on 2026-12-10: 147 done beside 13 to check read as mostly waiting, when
// every waiting ask had its square and the done ones only what was left of the line.
test('more asks than a line holds are drawn to scale, each state there kept', () => {
  const many = (state: AskState, count: number) =>
    Array.from({ length: count }, (_, at) => ask(board_a, state, at))
  const asks = [...many('done', 147), ...many('check', 13), ...many('working', 3)]
  const squares = asks_squares(asks, 24)
  expect(squares).toHaveLength(24)
  expect(squares.filter((state) => state === 'done')).toHaveLength(21)
  expect(squares.filter((state) => state === 'check')).toHaveLength(2)
  expect(squares.at(-1)).toBe('working')
  expect(squares_scaled([30, 1, 0, 1], 10)).toEqual([8, 1, 0, 1])
  expect(squares_scaled([5, 5, 5, 5], 4)).toEqual([1, 1, 1, 1])

  for (let seed = 1; seed < 200; seed++) {
    const counts = [seed % 7, (seed * 13) % 50, seed % 3, (seed * 7) % 90]
    const shares = squares_scaled(counts, 24)
    const total = counts.reduce((sum, n) => sum + n, 0)
    expect(shares.reduce((sum, n) => sum + n, 0)).toBe(Math.min(total, 24))
  }
})

test('a row for each project at the top holds the boards within it; the rest are apart', () => {
  const top: BoardProject = { id: 'a'.repeat(16), name: 'Top', created_at_ms: 0, boards: [board_a] }
  const inner = { ...top, id: 'b'.repeat(16), name: 'Inner', parent: top.id, boards: [board_b] }
  const asks = [ask(board_b, 'working', 3), ask(board_c, 'done', 2)]
  const rows = project_rows(asks, list, [top, inner], [])
  expect(rows.map((row) => [row.project?.name ?? null, row.boards.map((one) => one.id)])).toEqual([
    ['Top', [board_a, board_b]],
    [null, [board_c]],
  ])
  expect(rows.map((row) => row.asks.length)).toEqual([1, 1])
})

// Home said 7 working on a project's row while its page said 2 agents working: Thistle and
// Juniper had each been sent more messages while they worked, and each message was counted.
test('an agent sent more messages while it works counts as one at work, as its page says', () => {
  const by = (who: string | null, state: AskState, at_ms: number, board = board_a): Ask => ({
    ...ask(board, state, at_ms),
    who,
  })
  const thistle = [
    by('Thistle', 'working', 10),
    by('Thistle', 'working', 11),
    by('Thistle', 'working', 12),
    by('Thistle', 'working', 13),
  ]
  const juniper = [
    by('Juniper', 'working', 20),
    by('Juniper', 'attention', 21),
    by('Juniper', 'working', 22),
  ]
  const elsewhere = by('Thistle', 'working', 30, board_b)
  const waiting = [by(null, 'working', 40), by(null, 'working', 41)]
  const done = [by('Thistle', 'done', 5), by('Thistle', 'check', 6)]
  const asks = [...thistle, ...juniper, elsewhere, ...waiting, ...done]
  const boards = [board_a, board_b]
  const top: BoardProject = { id: 'a'.repeat(16), name: 'Top', created_at_ms: 0, boards }
  const [row] = project_rows(asks, list, [top], [board_c])
  const at_work = (some: readonly Ask[]) =>
    some.filter((one) => one.state === 'working' || one.state === 'attention')
  // Thistle on each board, Juniper asking something, and the two no agent has taken yet.
  expect(at_work(row!.asks)).toEqual([thistle[3]!, juniper[1]!, elsewhere, ...waiting])
  expect(row!.asks.filter((one) => !at_work([one]).length)).toEqual(done)
  const now = asks_now(asks)
  expect(now.working).toEqual([thistle[3]!, elsewhere, ...waiting])
  expect(now.check).toEqual([juniper[1]!, done[1]!])
  const { busy } = boards_asks(list, asks, 100)
  expect(busy.map((one) => one.working.length)).toEqual([3, 1])
  expect(asks_at_work(asks_at_work(asks))).toEqual(asks_at_work(asks))
})

test('a project’s boards come busiest first, and the quiet apart', () => {
  const asks = [
    ask(board_b, 'working', now_ms - 10),
    ask(board_b, 'check', now_ms - 20),
    ask(board_a, 'done', now_ms - 30),
    ask(board_c, 'done', now_ms - 8 * day_ms),
  ]
  const { busy, quiet } = boards_asks(list, asks, now_ms)
  expect(busy.map((row) => [row.board.id, row.working.length, row.check.length, row.done.length]))
    .toEqual([
      [board_b, 1, 1, 0],
      [board_a, 0, 0, 1],
    ])
  expect(quiet.map((row) => row.board.id)).toEqual([board_c])
})

test('a board’s latest ask is its newest, wherever it stands', () => {
  const asks = [ask(board_a, 'done', 30), ask(board_b, 'working', 45), ask(board_a, 'check', 20)]
  expect(ask_latest(asks, board_a)?.at_ms).toBe(30)
  expect(ask_latest(asks, board_b)?.at_ms).toBe(45)
  expect(ask_latest(asks, 'elsewhere')).toBeNull()
})

test('times are said in few words', () => {
  const noon = new Date(2026, 11, 10, 12).getTime()
  expect(day_words(noon - 60_000, noon)).toBe('today')
  expect(day_words(noon - day_ms, noon)).toBe('yesterday')
  expect(day_words(noon - 3 * day_ms, noon)).toBe('Monday')
  expect(day_words(noon - 20 * day_ms, noon)).toBe('20 Nov')
  expect(took_words(0, 30_000)).toBe('in under a minute')
  expect(took_words(0, 14 * 60_000)).toBe('in 14 min')
  expect(took_words(0, 3 * 60 * 60_000)).toBe('in 3 h')
})

// The open sheet went blank on the iPad (2026-12-11): a held question answered with nothing new
// was read as the request gone.
test('an open ask keeps its request when the chat has nothing new', () => {
  const item = { id: 'a', reply: null } as unknown as ChatItem
  const chat = (items: readonly ChatItem[] | null) =>
    ({ session: 's', changes_count: 3, answers_count: 0, items, listening: [] }) as ChatResponse
  expect(ask_item_read(chat(null), 'a')).toBeUndefined()
  expect(ask_item_read(chat([item]), 'a')).toBe(item)
  expect(ask_item_read(chat([]), 'a')).toBeNull()
})

test('Home folds only the messages echoed into the same turn', () => {
  const first = ask(board_a, 'working', 10)
  const turn = { id: first.id, part: 'active' } as const
  const next = { ...ask(board_a, 'attention', 11), turn }
  const queued = ask(board_a, 'working', 12)
  expect(asks_at_work([queued, next, { ...first, turn }])).toEqual([queued, next])
})

test('a late refusal cannot erase a later tick even if both taps chose checked', () => {
  const stale = { checked: true }
  const last = { checked: true }
  const ticks = new Map([['a', last], ['b', stale]])
  expect(tick_refused(ticks, 'a', stale)).toBe(ticks)
  expect([...tick_refused(ticks, 'a', last)]).toEqual([['b', stale]])
})

test('an optimistic review defers to a question and to the confirmed answer', () => {
  const intent = { checked: true }
  const answer = ask(board_a, 'check', 1)
  expect(review_phase(answer, undefined)).toBe('server')
  expect(review_phase(answer, intent)).toBe('optimistic')
  expect(review_phase({ ...answer, state: 'done' }, intent)).toBe('confirmed')
  expect(review_phase(ask(board_a, 'attention', 1), intent)).toBe('attention')
  expect(review_phase(ask(board_a, 'working', 1), intent)).toBe('server')
})

test('to check shows only the latest entry per agent, with attention first', () => {
  const by = (who: string | null, state: AskState, at_ms: number, board = board_a): Ask => ({
    ...ask(board, state, at_ms),
    who,
  })
  const fern_old = by('Fern', 'check', 10)
  const fern_new = by('Fern', 'check', 30)
  const fern_other_board = by('Fern', 'check', 20, board_b)
  const moss_answer = by('Moss', 'check', 40)
  const moss_question = by('Moss', 'attention', 25)
  const nameless_a = by(null, 'check', 15)
  const nameless_b = by(null, 'check', 16)

  const now = asks_now([
    fern_new,
    moss_answer,
    moss_question,
    fern_other_board,
    nameless_b,
    nameless_a,
    fern_old,
  ])
  expect(now.check).toEqual([moss_question, fern_new, fern_other_board, nameless_b, nameless_a])
})

test('unread agent messages join to check without duplicating asks and fold per agent', () => {
  const fern_ask: Ask = { ...ask(board_a, 'check', 10), who: 'Fern', seq: 3, chat: 'm-1' }
  const moss_done: Ask = { ...ask(board_a, 'done', 20), who: 'Moss', seq: 4, chat: 'm-2' }
  const entry = (
    board: string, seq: number, chat: string, who: string, text: string, at_ms: number,
  ): LatestEntry => ({ board, seq, chat, who, text, page: null, page_name: null, at_ms })
  const entries: LatestEntry[] = [
    // Unread standalone say from Fern newer than Fern's unchecked ask.
    entry(board_a, 5, 'm-1', 'Fern', 'Finished drawing', 50),
    // Already covered by moss_done (checked): must not reappear.
    entry(board_a, 4, 'm-2', 'Moss', 'Checked answer', 20),
    // Unread standalone say from Birch on board_b.
    entry(board_b, 2, 'm-3', 'Birch', 'Ready for review', 40),
    // Already read standalone say: must not appear.
    entry(board_b, 1, 'm-4', 'Alder', 'Old note', 5),
  ]

  const unread = (one: LatestEntry) => one.seq !== 1
  const combined = asks_with_unread([fern_ask, moss_done], entries, list, unread)
  const now = asks_now(combined)
  // Fern's newer unread say replaces Fern's older ask; Birch appears; Moss and Alder do not.
  expect(now.check.map((one) => [one.who, one.title, ask_is_message(one)])).toEqual([
    ['Fern', 'Finished drawing', true],
    ['Birch', 'Ready for review', true],
  ])

  const chat = {
    session: board_a,
    changes_count: 5,
    answers_count: 5,
    items: [],
    messages: [{ text: 'Finished drawing', created_at_ms: 50, answer_seq: 5 }],
    listening: [],
  } as ChatResponse
  const loaded = ask_item_read(chat, 'say:5')
  expect(loaded?.reply).toBe('Finished drawing')
  expect(loaded?.answer_seq).toBe(5)
  expect(ask_item_read(chat, 'say:99')).toBeNull()
})
