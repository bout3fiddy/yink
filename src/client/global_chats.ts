// Workspace-wide chat list (global_chats.ts): gathers every active and recent earlier chat across
// all boards from data the client already holds (local rooms for the open chat board, plus
// `use_latest` and `use_sessions` for every other board). Pure and bounded so the global Chats
// dropdown and its search filter stay instant with zero extra polling.

import { assert } from '../shared/assert'
import type { AgentNow } from '../shared/board_agents_now'
import type { LatestEntry } from '../shared/board_latest'
import { project_of, type BoardProject } from '../shared/board_project'
import { board_label, type BoardSession } from '../shared/board_session'
import type { BoardPresence } from './agent_presence'
import { news_unread, type Reads, type Room } from './chat_lanes'
import { room_name } from './chat_rooms'

export type GlobalChatItem = {
  readonly key: string
  readonly board: string
  readonly board_title: string
  readonly origin: string
  readonly project_words: string
  readonly lane: string
  readonly names: readonly string[]
  readonly name: string
  readonly active: boolean
  readonly connected: boolean | null
  readonly working: boolean
  readonly asking: boolean
  readonly sleeping: boolean
  readonly last: string | null
  readonly at_ms: number | null
  readonly unread: number
  readonly current: boolean
  readonly on_screen_board: boolean
  readonly named: readonly string[]
}

export type StartBoardOption = {
  readonly board: string
  readonly title: string
  readonly project_words: string
}

export type GlobalChatsData = {
  readonly on_board: readonly GlobalChatItem[]
  readonly other_boards: readonly GlobalChatItem[]
  readonly earlier: readonly GlobalChatItem[]
  readonly other_unread: number
  readonly has_any_other: boolean
  readonly start_on_screen: StartBoardOption | null
}

export type GlobalChatsFiltered = {
  readonly active: readonly GlobalChatItem[]
  readonly earlier: readonly GlobalChatItem[]
  readonly start_boards: readonly StartBoardOption[]
}

export type GlobalChatsInput = {
  // The board currently shown on the canvas (null on Home / project page / Settings).
  readonly screen_board: string | null
  // The board the open chat drawer is currently connected to.
  readonly chat_board: string
  // Local rooms and open lane for `chat_board`.
  readonly local_rooms: readonly Room[]
  readonly local_named: readonly string[]
  readonly open_lane: string | null
  readonly local_connected: (room: Room) => boolean | null
  readonly local_working: (room: Room) => boolean
  readonly local_asking: (room: Room) => boolean
  readonly local_sleeping: (room: Room) => boolean
  // Workspace state from sessions and latest.
  readonly boards: readonly BoardSession[]
  readonly projects: readonly BoardProject[]
  readonly agents: readonly AgentNow[]
  readonly entries: readonly LatestEntry[]
  readonly presence: BoardPresence
  readonly named_by_board: Readonly<Record<string, readonly string[]>>
  readonly reads_for: (board: string) => Reads
}

const project_depth_max = 16
const start_boards_max = 6

function project_chain(projects: readonly BoardProject[], board_id: string): BoardProject[] {
  const by_id = new Map(projects.map((project) => [project.id, project]))
  const chain: BoardProject[] = []
  let current = project_of(projects, board_id)

  while (current !== null && chain.length < project_depth_max) {
    chain.push(current)
    current = current.parent ? (by_id.get(current.parent) ?? null) : null
  }

  return chain
}

// Plain-words project path from innermost outward, e.g. "Tech in Yink dev".
export function board_project_words(projects: readonly BoardProject[], board_id: string): string {
  const chain = project_chain(projects, board_id)
  if (chain.length === 0) return ''
  if (chain.length === 1) return chain[0]!.name
  return `${chain[0]!.name} in ${chain[1]!.name}`
}

// Plain-words origin for a chat row: just the board name when unique, or "<Board> in <Project>"
// when two boards share a name (e.g. "Architecture in Symbiote" vs "Architecture in Yink dev").
export function board_origin_label(
  board_id: string,
  boards: readonly BoardSession[],
  projects: readonly BoardProject[],
): string {
  const board = boards.find((one) => one.id === board_id)
  const title = board === undefined ? 'Scratch pad' : board_label(board)
  const lower = title.toLowerCase()
  const siblings = boards.filter((one) => board_label(one).toLowerCase() === lower)

  if (siblings.length <= 1) return title

  const chain = project_chain(projects, board_id)
  if (chain.length === 0) return title

  const top = chain.at(-1)!.name
  const top_unique = siblings.every(
    (other) => other.id === board_id || project_chain(projects, other.id).at(-1)?.name !== top,
  )
  return `${title} in ${top_unique ? top : chain[0]!.name}`
}

function agent_chat(agent: AgentNow): string {
  return agent.chat ?? agent.id
}

function local_room_chat(input: GlobalChatsInput, room: Room): string {
  if (room.here === null) return room.lane
  const agent = input.agents.find(
    (one) => one.board === input.chat_board && one.name === room.here,
  )
  return agent === undefined ? room.lane : agent_chat(agent)
}

function entry_matches_chat(entry: LatestEntry, agent: AgentNow, chat: string): boolean {
  return entry.board === agent.board && entry.chat === chat
}

// How near a chat is to the person's eye: its agent waits on them, is at work, is awake, or is
// asleep or gone.
function activity_rank(item: GlobalChatItem): number {
  if (item.asking) return 0
  if (item.connected !== false && item.working) return 1
  return item.sleeping || item.connected === false ? 3 : 2
}

// The most active first, on this board as on the others; among equals, news, then the latest,
// then the order they came in. Agents at work keep that order whatever their latest: it is each
// step they take, and rows that traded places at every step would move from under a finger.
function sort_active(a: GlobalChatItem, b: GlobalChatItem): number {
  const rank = activity_rank(a)
  const latest = rank === 1 ? 0 : (b.at_ms ?? 0) - (a.at_ms ?? 0)
  return (
    rank - activity_rank(b) ||
    Number(b.unread > 0) - Number(a.unread > 0) ||
    latest
  )
}

function sort_earlier(a: GlobalChatItem, b: GlobalChatItem): number {
  return (b.at_ms ?? 0) - (a.at_ms ?? 0) || a.name.localeCompare(b.name)
}

type BuildContext = {
  readonly input: GlobalChatsInput
  readonly board_map: ReadonlyMap<string, BoardSession>
  readonly title_of: (id: string) => string
  readonly active_items: GlobalChatItem[]
  readonly earlier_items: GlobalChatItem[]
  readonly seen_active: Set<string>
}

function collect_local_rooms(ctx: BuildContext): void {
  const { input, title_of, active_items, earlier_items, seen_active } = ctx
  const { screen_board, chat_board, local_rooms, local_named, open_lane, boards, projects } = input
  const chat_title = title_of(chat_board)
  const chat_origin = board_origin_label(chat_board, boards, projects)
  const chat_project = board_project_words(projects, chat_board)

  for (const room of local_rooms) {
    const name = room_name(room)
    const active = room.here !== null
    const chat = local_room_chat(input, room)
    const item: GlobalChatItem = {
      key: `${chat_board}:${chat}`,
      board: chat_board,
      board_title: chat_title,
      origin: chat_origin,
      project_words: chat_project,
      lane: room.lane,
      names: room.names,
      name,
      active,
      connected: input.local_connected(room),
      working: input.local_working(room),
      asking: input.local_asking(room),
      sleeping: input.local_sleeping(room),
      last: room.last,
      at_ms: room.at_ms,
      unread: room.unread,
      current: room.lane === open_lane,
      on_screen_board: screen_board !== null && chat_board === screen_board,
      named: local_named,
    }
    if (active) {
      active_items.push(item)
      seen_active.add(item.key)
    } else {
      earlier_items.push(item)
    }
  }
}

function collect_other_active(ctx: BuildContext): void {
  const { input, board_map, title_of, active_items, seen_active } = ctx
  const { screen_board, chat_board, boards, projects, agents, entries, presence } = input
  const { named_by_board, reads_for } = input

  for (const agent of agents) {
    if (agent.board === chat_board || !board_map.has(agent.board)) continue

    const chat = agent_chat(agent)
    const key = `${agent.board}:${chat}`
    if (seen_active.has(key)) continue
    seen_active.add(key)

    const matching = entries.filter((entry) => entry_matches_chat(entry, agent, chat))
    const newest = matching[0] ?? null
    const unread = news_unread(
      matching.map((entry) => [entry.seq, entry.chat] as const),
      reads_for(agent.board),
    )
    const sleeping = presence[agent.board]?.sleeping?.includes(agent.name) === true
    const named = named_by_board[agent.board] ?? [agent.name]
    const at_ms =
      agent.step_ms > 0
        ? Math.max(agent.step_ms, newest?.at_ms ?? 0)
        : agent.since_ms > 0
          ? Math.max(agent.since_ms, newest?.at_ms ?? 0)
          : (newest?.at_ms ?? null)

    active_items.push({
      key,
      board: agent.board,
      board_title: title_of(agent.board),
      origin: board_origin_label(agent.board, boards, projects),
      project_words: board_project_words(projects, agent.board),
      lane: chat,
      names: [agent.name],
      name: agent.name,
      active: true,
      connected: true,
      working: agent.state === 'working',
      asking: agent.state === 'asks',
      sleeping,
      last: agent.text !== '' ? agent.text : (newest?.text ?? null),
      at_ms,
      unread,
      current: false,
      on_screen_board: screen_board !== null && agent.board === screen_board,
      named: named.includes(agent.name) ? named : [...named, agent.name],
    })
  }
}

function collect_other_earlier(ctx: BuildContext): void {
  const { input, board_map, title_of, earlier_items, seen_active } = ctx
  const { screen_board, chat_board, boards, projects, entries, named_by_board } = input
  const grouped = new Map<string, { chat: string; entries: LatestEntry[] }>()

  for (const entry of entries) {
    if (entry.board === chat_board || !board_map.has(entry.board) || entry.who === null) continue

    const chat = entry.chat ?? entry.who
    const key = `${entry.board}:${chat}`
    if (seen_active.has(key)) continue

    const group = grouped.get(key)
    if (group === undefined) grouped.set(key, { chat, entries: [entry] })
    else group.entries.push(entry)
  }

  for (const [key, group] of grouped) {
    const newest = group.entries[0]!
    const names = [...new Set(group.entries.map((entry) => entry.who!).reverse())]
    const named = [...(named_by_board[newest.board] ?? [])]
    for (const name of names) if (!named.includes(name)) named.push(name)
    earlier_items.push({
      key,
      board: newest.board,
      board_title: title_of(newest.board),
      origin: board_origin_label(newest.board, boards, projects),
      project_words: board_project_words(projects, newest.board),
      lane: group.chat,
      names,
      name: names.at(-1) ?? newest.who!,
      active: false,
      connected: false,
      working: false,
      asking: false,
      sleeping: false,
      last: newest.text !== '' ? newest.text : null,
      at_ms: newest.at_ms,
      unread: 0,
      current: false,
      on_screen_board: screen_board !== null && newest.board === screen_board,
      named,
    })
  }
}

export function global_chats_build(input: GlobalChatsInput): GlobalChatsData {
  const { screen_board, chat_board, boards, projects } = input
  const board_map = new Map(boards.map((board) => [board.id, board]))
  const title_of = (id: string) => {
    const found = board_map.get(id)
    return found === undefined ? 'Scratch pad' : board_label(found)
  }
  const ctx: BuildContext = {
    input,
    board_map,
    title_of,
    active_items: [],
    earlier_items: [],
    seen_active: new Set<string>(),
  }
  collect_local_rooms(ctx)
  collect_other_active(ctx)
  collect_other_earlier(ctx)

  const active = [...ctx.active_items].sort(sort_active)
  const on_board = active.filter((item) => item.on_screen_board)
  const other_boards = active.filter((item) => !item.on_screen_board)
  const earlier = [...ctx.earlier_items].sort(sort_earlier)
  const other_unread = [...on_board, ...other_boards].reduce(
    (sum, item) => sum + (item.current ? 0 : item.unread),
    0,
  )
  const has_any_other = other_boards.length > 0 || earlier.some((item) => item.board !== chat_board)

  // If the person is on a board that has no active chats while chatting with another board,
  // offer a direct row under "On this board" so they can switch to this board in one tap.
  const start_on_screen =
    screen_board !== null &&
    screen_board !== chat_board &&
    on_board.length === 0 &&
    board_map.has(screen_board)
      ? {
          board: screen_board,
          title: title_of(screen_board),
          project_words: board_project_words(projects, screen_board),
        }
      : null

  assert(on_board.every((item) => item.active), 'on_board lists active chats')
  return { on_board, other_boards, earlier, other_unread, has_any_other, start_on_screen }
}

function match_score(haystack: string, needle: string): number {
  const lower = haystack.toLowerCase()
  if (lower === needle) return 100
  if (lower.startsWith(needle)) return 80
  if (lower.split(/[\s/\-_]+/).some((word) => word.startsWith(needle))) return 60
  if (lower.includes(needle)) return 40
  return 0
}

function item_score(item: GlobalChatItem, needle: string): number {
  return Math.max(
    match_score(item.name, needle) * 3,
    match_score(item.board_title, needle) * 2,
    match_score(item.origin, needle) * 2,
    match_score(item.project_words, needle) * 2,
    item.last === null ? 0 : match_score(item.last, needle),
  )
}

export function global_chats_filter(
  data: GlobalChatsData,
  boards: readonly BoardSession[],
  projects: readonly BoardProject[],
  query: string,
): GlobalChatsFiltered {
  const needle = query.trim().toLowerCase()
  if (needle === '') {
    return {
      active: [...data.on_board, ...data.other_boards],
      earlier: data.earlier,
      start_boards: [],
    }
  }

  const all_active = [...data.on_board, ...data.other_boards]
  const active = all_active
    .map((item) => ({ item, score: item_score(item, needle) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || sort_active(a.item, b.item))
    .map((row) => row.item)

  const earlier = data.earlier
    .map((item) => ({ item, score: item_score(item, needle) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || sort_earlier(a.item, b.item))
    .map((row) => row.item)

  const active_boards = new Set(active.map((item) => item.board))
  const start_boards = boards
    .map((board) => {
      const title = board_label(board)
      const project_words = board_project_words(projects, board.id)
      const score = Math.max(match_score(title, needle) * 2, match_score(project_words, needle))
      return {
        option: { board: board.id, title, project_words },
        score,
        has_active: active_boards.has(board.id),
      }
    })
    .filter((row) => row.score > 0 && !row.has_active)
    .sort((a, b) => b.score - a.score || a.option.title.localeCompare(b.option.title))
    .slice(0, start_boards_max)
    .map((row) => row.option)

  return { active, earlier, start_boards }
}
