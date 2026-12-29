import { assert } from '../shared/assert'
import { address_join, address_set, addressed_to } from '../shared/addressed'
import {
  lane_chat,
  lane_named,
  lane_of,
  news_answers_max,
  news_asks,
  type BoardNews,
  type Joined,
} from '../shared/board_news'
import { member_chat } from '../shared/board_member'
import type { Entry } from './chat_thread'

export { lane_chat, lane_named, lane_of, type Joined }

export type Room = {
  readonly lane: string
  readonly here: string | null
  readonly names: readonly string[]
  readonly last: string | null
  readonly at_ms: number | null
  readonly unread: number
}

export function chat_rooms(entries: readonly Entry[], joined: Joined, reads: Reads): Room[] {
  const unread = lanes_unread(entries, reads)
  const heard = new Map<string, { names: string[]; last: Entry | null }>()

  for (const who of joined) heard.set(who.label, { names: [], last: null })

  for (const entry of entries) {
    if (entry.lane === null) continue

    const room = heard.get(entry.lane) ?? { names: [], last: null }
    const name =
      entry.type === 'answer'
        ? entry.author
        : entry.type === 'asked'
          ? entry.visiting
            ? entry.to
            : entry.by
          : entry.claim ?? null

    if (name !== undefined && name !== null && !room.names.includes(name)) room.names.push(name)

    heard.set(entry.lane, { names: room.names, last: entry })
  }

  const here = new Set(joined.map((who) => who.label))
  const rooms = [...heard].map(([lane, { names, last }]): Room => {
    const present = here.has(lane) ? lane : null
    return {
      lane,
      here: present,
      names: present === null || names.includes(present) ? names : [...names, present],
      last: last === null ? null : entry_words(last),
      at_ms: last?.at_ms ?? null,
      unread: unread.get(lane) ?? 0,
    }
  })
  const earlier = rooms
    .filter((room) => room.here === null)
    .sort((a, b) => (b.at_ms ?? 0) - (a.at_ms ?? 0))
  const listed = [...rooms.filter((room) => room.here !== null), ...earlier]
  assert(new Set(listed.map((room) => room.lane)).size === listed.length, 'one room a chat')
  return listed
}

function entry_words(entry: Entry): string | null {
  const line = (entry.text ?? '')
    .split('\n')
    .map((part) => part.replace(/^[#>*\-\s]+|[*_`]/gu, '').trim())
    .find((part) => part !== '')
  return line === undefined ? null : line.replace(/^@\S+\s*/u, '')
}

export function chat_named(joined: Joined, rooms: readonly Room[]): string[] {
  const here = joined.map((who) => who.label)
  const named: string[] = []
  const name = (one: string) => named.includes(one) || named.push(one)

  for (const who of joined) {
    const carried = who.chat === undefined ? undefined : rooms.find((r) => r.lane === who.label)

    for (const one of carried?.names ?? []) if (!here.includes(one)) name(one)

    name(who.label)
  }

  for (const room of rooms) for (const one of room.names) name(one)

  assert(named.length >= joined.length, 'every agent here is drawn')
  return named
}

export function lane_open(
  rooms: readonly Room[],
  joined: Joined,
  chosen: string | null,
  named = false,
): string | null {
  if (rooms.length < (named ? 1 : 2)) return null

  const carried = joined.find((who) => member_chat(who) === chosen)?.label ?? chosen
  return rooms.some((room) => room.lane === carried) ? carried : rooms[0]!.lane
}

export const room_open = (rooms: readonly Room[], lane: string | null): Room | null =>
  lane === null
    ? (rooms.length === 1 ? rooms[0]! : null)
    : (rooms.find((room) => room.lane === lane) ?? null)

export type Reads = {
  readonly all: number | null
  readonly lanes: Readonly<Record<string, number>>
}

export const reads_none: Reads = { all: null, lanes: {} }

const lane_mark = (lanes: Readonly<Record<string, number>>, key: string): number =>
  Object.hasOwn(lanes, key) ? lanes[key]! : 0

export function reads_advanced(
  reads: Reads,
  answers_count: number,
  viewing: boolean,
  chat: string | null,
): Reads {
  assert(Number.isSafeInteger(answers_count) && answers_count >= 0, 'answers are counted')

  if (reads.all === null) return { all: answers_count, lanes: {} }

  if (!viewing || reads.all >= answers_count) return reads

  if (chat === null) return { ...reads, all: answers_count }

  if (lane_mark(reads.lanes, chat) >= answers_count) return reads

  const lanes: Record<string, number> = Object.assign(Object.create(null), reads.lanes)
  lanes[chat] = answers_count
  return { ...reads, lanes }
}

export function reads_compact(
  reads: Reads,
  entries: readonly Entry[],
  joined: Joined,
  answers_count: number,
): Reads {
  assert(Number.isSafeInteger(answers_count) && answers_count >= 0, 'answers are counted')

  if (reads.all === null) return reads

  const by_lane = reads_by_lane(reads, joined)
  let oldest_unread: number | null = null

  for (const entry of entries) {
    if (entry.type === 'answer' && answer_news(entry, by_lane) && entry.seq !== undefined) {
      oldest_unread = oldest_unread === null ? entry.seq : Math.min(oldest_unread, entry.seq)
    }
  }

  const floor = oldest_unread === null ? answers_count : oldest_unread - 1
  const next_all = Math.max(reads.all, floor)
  const kept = Object.entries(reads.lanes).filter(([, mark]) => mark > next_all)
  const unchanged = next_all === reads.all && kept.length === Object.keys(reads.lanes).length
  if (unchanged) return reads
  const lanes: Record<string, number> = Object.create(null)
  for (const [key, mark] of kept) lanes[key] = mark
  return { all: next_all, lanes }
}

export function reads_by_chat(reads: Reads, joined: Joined): Reads {
  const lanes: Record<string, number> = Object.create(null)

  for (const [key, mark] of Object.entries(reads.lanes)) {
    const chat = lane_chat(joined, key)
    lanes[chat] = Math.max(lane_mark(lanes, chat), mark)
  }

  const moved = Object.keys(reads.lanes).some((key) => !Object.hasOwn(lanes, key))
  assert(Object.keys(lanes).length <= Object.keys(reads.lanes).length, 'marks only merge')
  return moved ? { ...reads, lanes } : reads
}

export function reads_by_lane(reads: Reads, joined: Joined): Reads {
  const lanes: Record<string, number> = Object.create(null)

  for (const [chat, mark] of Object.entries(reads.lanes)) {
    const lane = lane_named(joined, chat)
    lanes[lane] = Math.max(lane_mark(lanes, lane), mark)
  }

  return { ...reads, lanes }
}

function read_mark(reads: Reads, lane: string | null): number {
  const marks = lane === null ? Object.values(reads.lanes) : [lane_mark(reads.lanes, lane)]
  return Math.max(reads.all ?? 0, ...marks)
}

const answer_news = (entry: Entry, reads: Reads): boolean =>
  entry.type === 'answer' &&
  entry.unread &&
  entry.seq !== undefined &&
  entry.seq > read_mark(reads, entry.lane)

export function lane_entries(
  entries: readonly Entry[],
  lane: string | null,
  reads: Reads,
): Entry[] {
  const shown = entries
    .filter((entry) => lane === null || entry.lane === null || entry.lane === lane)
    .map((entry) =>
      entry.type === 'answer' && entry.unread && !answer_news(entry, reads)
        ? { ...entry, unread: false }
        : entry,
    )
  assert(shown.length <= entries.length, 'a lane adds no lines')
  return shown
}

export function lanes_unread(entries: readonly Entry[], reads: Reads): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()

  for (const entry of entries) {
    if (entry.lane !== null && answer_news(entry, reads)) {
      counts.set(entry.lane, (counts.get(entry.lane) ?? 0) + 1)
    }
  }

  return counts
}

export const unread_total = (entries: readonly Entry[], reads: Reads): number =>
  entries.filter((entry) => answer_news(entry, reads)).length

export function news_unread(news: BoardNews, reads: Reads): number {
  return news_tally(news, reads).marks.filter((kind) => kind === 'answer').length
}

export type Tally = { readonly marks: readonly ('answer' | 'question')[]; readonly more: boolean }

export function news_tally(news: BoardNews, reads: Reads): Tally {
  const fresh = (line: BoardNews[number]) =>
    news_asks(line) || (reads.all !== null && line[0] > read_mark(reads, line[1]))
  const marks = news
    .filter(fresh)
    .map((line): Tally['marks'][number] => (news_asks(line) ? 'question' : 'answer'))
    .reverse()
  const answers = marks.filter((kind) => kind === 'answer').length
  assert(marks.length <= news.length, 'only the news sent is counted')
  return { marks, more: answers === news_answers_max }
}

export function lane_addressed(text: string, agents: readonly string[], lane: string | null) {
  if (lane === null || !agents.includes(lane) || addressed_to(text, agents) !== null) return text

  return address_join(lane, text, agents)
}

export function lane_words(text: string, names: readonly string[], lane_names: readonly string[]) {
  const named = addressed_to(text, names)

  if (named === null || !lane_names.includes(named)) return text

  return address_set(text, names, null)
}
