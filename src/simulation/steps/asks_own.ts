// What Home and the list of boards say the person asked. An earlier release counts there what a
// guest or an agent asked too, and later ones leave it out. So before two releases are compared,
// it is taken out of what both say.

import { view_of, type View } from '../world/views'
import type { World } from '../world/world'

type Ask = { id: string; board: string; title?: string | null; seq?: number; chat?: string }
type Latest = { entries?: Ask[]; asks?: Ask[]; days?: { board: string }[] }
type Item = { id: string; guest_name?: string; agent_sent?: true }
type News = Record<string, [number, string][]>

const latest_at = '/api/latest'
const sessions_at = '/api/sessions'

// The number and the chat an answer has on its board, by which each list names it.
const answer_of = (board: string, seq?: number, chat?: string) => `${board} ${seq} ${chat}`

// What others asked, as both releases tell it: a chat says whose a request is, and the title of
// one holds words whose writer is known.
function by_others(world: World, views: readonly View[]): Ask[] {
  const ids = new Set(views.flatMap((view) => [...view]).flatMap(([at, value]) =>
    !at.startsWith('/api/whiteboard/chat') ? []
      : ((value as { items?: Item[] | null } | null)?.items ?? [])
        .filter((item) => item.guest_name !== undefined || item.agent_sent === true)
        .map(({ id }) => id)))
  return views.flatMap((view) => (view.get(latest_at) as Latest | undefined)?.asks ?? [])
    .filter(({ id, title }) => ids.has(id) ||
      world.marks.in(title ?? '').some(({ author }) => author.kind !== 'you'))
}

export function own_asks(world: World, was: View, now: View): readonly [View, View] {
  const others = by_others(world, [was, now])
  if (others.length === 0) return [was, now]
  const ids = new Set(others.map(({ id }) => id))
  const boards = new Set(others.map(({ board }) => board))
  const answers = new Set(others.filter(({ seq }) => seq !== undefined)
    .map(({ board, seq, chat }) => answer_of(board, seq, chat)))
  const lists = (view: View): Lists => {
    const { asks = [], entries = [] } = (view.get(latest_at) ?? {}) as Latest
    const { news = {} } = (view.get(sessions_at) ?? {}) as { news?: News }
    return new Map<string, readonly unknown[]>([
      ['asks', asks.map((one) => ids.has(one.id) ? null : one)],
      ['entries', entries.map((one) =>
        answers.has(answer_of(one.board, one.seq, one.chat)) ? null : one)],
      ...Object.entries(news).map(([board, all]) => [board, all.map((one) =>
        answers.has(answer_of(board, ...one)) ? null : one)] as const),
    ])
  }
  const [before, after] = [lists(was), lists(now)]
  return [own(was, before, after, boards), own(now, after, before, boards)]
}

// Each list by its name, with nothing in the place of what others asked.
type Lists = ReadonlyMap<string, readonly unknown[]>

// A list holds only so many. So one that held some of others' has room for as many more, older
// ones, once they are left out.
function rest_of(name: string, mine: Lists, other: Lists): unknown[] {
  const [kept, there] = [mine, other].map((lists) =>
    (lists.get(name) ?? []).filter((one) => one !== null)) as [unknown[], unknown[]]
  const room = (other.get(name) ?? []).length - there.length
  const more = kept.length - there.length
  return more > 0 && more <= room ? kept.slice(0, there.length) : kept
}

function own(view: View, mine: Lists, other: Lists, boards: ReadonlySet<string>): View {
  const rest = (name: string) => rest_of(name, mine, other)
  return view_of(view, [...view].map(([at, value]) => {
    if (at === latest_at) {
      const latest = value as Latest
      return [at, { ...latest,
        ...(latest.asks !== undefined && { asks: rest('asks') }),
        ...(latest.entries !== undefined && { entries: rest('entries') }),
        // Only how many there were on each day stands there, not which.
        ...(latest.days !== undefined && {
          days: latest.days.filter(({ board }) => !boards.has(board)) }) }]
    }
    const { news } = (value ?? {}) as { news?: News }
    if (at !== sessions_at || news === undefined) return [at, value]
    return [at, { ...value as object,
      news: Object.fromEntries(Object.keys(news).map((board) => [board, rest(board)])) }]
  }))
}
