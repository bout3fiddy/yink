// The board's chats at the head of the chat, in one line: a pill names the chat open, with the
// other chats here as small discs beside it and a count of their news. Touched, it opens the
// list of every chat on the board, those here now and those whose agents have all left; held,
// it brings up End for the open chat's agent. However many agents there are, the head stays
// one line, so the conversation keeps its room. The parts of the Paper design "Chats, new or
// joined", round 2.

import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { assert } from '../shared/assert'
import { use_agent_status } from './agent_presence'
import { AgentDisc } from './agent_disc'
import { agent_tint } from './agent_color'
import { use_end_hold } from './chat_agents'
import type { Room } from './chat_lanes'
import {
  global_chats_filter,
  type GlobalChatItem,
  type GlobalChatsData,
  type StartBoardOption,
} from './global_chats'
import type { BoardProject } from '../shared/board_project'
import type { BoardSession } from '../shared/board_session'
import { icon_fold, icon_people, icon_plus, icon_search } from './icons'
import { Fold, use_turn } from './motion'
import './chat_rooms.css'
import { Button } from './button'

export const rooms_sheet_id = 'chat-rooms'

// The other chats shown as discs beside the open one's name; the rest are in the list.
const others_shown_max = 3

// A chat is named by its agent here, else by the last agent heard in it.
export const room_name = (room: Room) => room.here ?? room.names.at(-1) ?? room.lane

// The agents heard in a chat, as a list of names is said.
export function room_names(room: Room): string {
  const names = room.here === null ? room.names : [room.here]
  const all = names.length === 0 ? [room.lane] : names
  return all.length === 1 ? all[0]! : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
}

// The people's chat, on a board that has had guests: a chat of the list like any other, which
// no agent hears. Its line, who is here, stands under the head in every chat.
export type PeopleRoom = {
  open: boolean
  choose: (open: boolean) => void
  names: string
  last: string | null
  at_ms: number | null
  unread: number
  line: ReactNode
  thread: ReactNode
  foot: ReactNode
}

// The people's chat has a disc of its own, in the guests' slate: no agent's creature is in it.
export function PeopleDisc() {
  return (
    <span className="chat__disc mp-people-disc" aria-hidden="true">
      {icon_people}
    </span>
  )
}

// The head's pill while the people's chat is open: it opens the list of chats, as the agents'
// pill does.
export function PeopleSwitch({
  news,
  open,
  toggle,
}: {
  news: number
  open: boolean
  toggle: () => void
}) {
  const told = news > 0 ? `, ${news} new in other chats` : ''
  const turned = use_turn<HTMLButtonElement>(open)
  return (
    <button
      ref={turned}
      type="button"
      className="chat__agent chat__switch mp-people-switch"
      aria-label={`People${told}. Chats`}
      aria-expanded={open}
      aria-controls={rooms_sheet_id}
      onClick={toggle}
    >
      {open ? (
        <span className="chat__switch-title">Chats</span>
      ) : (
        <>
          <PeopleDisc />
          <span className="chat__switch-name">People</span>
          {news > 0 && (
            <span className="chat__agent-unread" aria-hidden="true">
              {news > 9 ? '9+' : news}
            </span>
          )}
        </>
      )}
      <span className="chat__switch-caret" aria-hidden="true">
        {icon_fold}
      </span>
    </button>
  )
}

// Quiet pill when the current board has no agents yet, but chats exist on other boards.
export function GlobalChatsSwitch({
  news,
  open,
  toggle,
}: {
  news: number
  open: boolean
  toggle: () => void
}) {
  const told = news > 0 ? `, ${news} new in other chats` : ''
  const turned = use_turn<HTMLButtonElement>(open)
  return (
    <button
      ref={turned}
      type="button"
      className="chat__agent chat__switch chat__switch--empty"
      aria-label={`All chats${told}`}
      aria-expanded={open}
      aria-controls={rooms_sheet_id}
      onClick={toggle}
    >
      {open ? (
        <span className="chat__switch-title">Chats</span>
      ) : (
        <>
          <span className="chat__switch-name">Chats</span>
          {news > 0 && (
            <span className="chat__agent-unread" aria-hidden="true">
              {news > 9 ? '9+' : news}
            </span>
          )}
        </>
      )}
      <span className="chat__switch-caret" aria-hidden="true">
        {icon_fold}
      </span>
    </button>
  )
}

type SwitchProps = {
  room: Room
  rooms: readonly Room[]
  named: readonly string[]

  // Whether the open chat's agent is connected; null until the board has said, and false for a
  // chat whose agents have left.
  connected: boolean | null
  working: (room: Room) => boolean
  open: boolean
  toggle: () => void
  end: ((name: string) => void) | undefined

  // Optional total unread across all other chats in the workspace.
  other_unread?: number
}

export function ChatSwitch(props: SwitchProps) {
  const { room, rooms, named, connected, working, open, toggle } = props
  const name = room_name(room)
  const others = rooms.filter((other) => other.lane !== room.lane && other.here !== null)
  const local_news = rooms.reduce((count, other) => count + (other === room ? 0 : other.unread), 0)
  const news = props.other_unread ?? local_news
  const hold = use_end_hold(name, room.here === null ? undefined : props.end)
  const sleeping = use_agent_status(room.here) === 'sleeping'
  const away = connected === false ? ', not connected' : sleeping ? ', sleeping' : ''
  const told = news > 0 ? `, ${news} new in other chats` : ''
  // Turned to the list, or to another chat, it rises in with what the chat shows under it.
  const turned = use_turn<HTMLButtonElement>(`${open}:${room.lane}`)
  assert(others.length < rooms.length, 'the open chat is not among the others')
  return (
    <button
      ref={turned}
      type="button"
      className="chat__agent chat__switch"
      aria-label={`${name}${working(room) ? ', working' : ''}${away}${told}. Chats`}
      aria-expanded={open}
      aria-controls={rooms_sheet_id}
      data-working={working(room)}
      data-present={connected ?? undefined}
      style={agent_tint(name, named)}
      {...hold.props}
      onClick={(event) => hold.tapped(event) && toggle()}
    >
      {open ? (
        <span className="chat__switch-title">Chats</span>
      ) : (
        <SwitchWho name={name} others={others} news={news} named={named} working={working} />
      )}
      <span className="chat__switch-caret" aria-hidden="true">
        {icon_fold}
      </span>
    </button>
  )
}

type WhoProps = {
  name: string
  others: readonly Room[]
  news: number
  named: readonly string[]
  working: (room: Room) => boolean
}

// Closed, the pill names the open chat, with the others here beside it and their news.
function SwitchWho({ name, others, news, named, working }: WhoProps) {
  return (
    <>
      <AgentDisc name={name} agents={named} />
      <span className="chat__switch-name">{name}</span>
      {others.length > 0 && (
        <span className="chat__switch-others" aria-hidden="true">
          {others.slice(0, others_shown_max).map((other) => (
            <span
              key={other.lane}
              data-working={working(other)}
              style={agent_tint(room_name(other), named)}
            >
              <AgentDisc name={room_name(other)} agents={named} />
            </span>
          ))}
        </span>
      )}
      {news > 0 && (
        <span className="chat__agent-unread" aria-hidden="true">
          {news > 9 ? '9+' : news}
        </span>
      )}
    </>
  )
}

export type GlobalSheetProps = {
  readonly chat_board: string
  readonly data: GlobalChatsData
  readonly boards: readonly BoardSession[]
  readonly projects: readonly BoardProject[]
  // Whether the chat turned at once. Another board's is read first, and the list stands until
  // the chat turns to it, which puts the list away.
  readonly choose_chat: (board: string, title: string, lane: string | null) => boolean
}

type SheetProps = {
  rooms: readonly Room[]
  open: Room | null
  people?: PeopleRoom
  choose_people?: () => void
  named: readonly string[]
  connected: (room: Room) => boolean | null
  working: (room: Room) => boolean
  choose: (room: Room) => void
  close: () => void
  when: (ms: number) => string
  global?: GlobalSheetProps
}

// Every chat of the board (or workspace, when `global` is provided): here now, other boards,
// and earlier. A touch opens one. Open, the list is the chat's whole body: the conversation,
// its field and what stands over them wait unseen below until it is put away, so nothing lies
// across it.
export function ChatsSheet(props: SheetProps) {
  if (props.global !== undefined) return <GlobalChatsSheet {...props} global={props.global} />
  return <LocalChatsSheet {...props} />
}

function GlobalSearchBox({
  query,
  onChange,
}: {
  query: string
  onChange: (next: string) => void
}) {
  const search = useRef<HTMLInputElement>(null)
  return (
    <div className="chat__rooms-search-wrap">
      <div className="chat__rooms-search">
        <span className="chat__rooms-search-icon" aria-hidden="true">
          {icon_search}
        </span>
        <input
          ref={search}
          type="search"
          className="chat__rooms-search-input"
          value={query}
          placeholder="Find a chat or board"
          aria-label="Find a chat or board"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
        />
        {query !== '' && (
          <Button
            kind="close"
            className="chat__rooms-search-clear"
            aria-label="Clear search"
            onClick={() => {
              onChange('')
              search.current?.focus()
            }}
          />
        )}
      </div>
    </div>
  )
}

type GlobalRowRenderers = {
  global_row: (item: GlobalChatItem, show_origin: boolean) => ReactNode
  start_row: (option: StartBoardOption, elsewhere: boolean) => ReactNode
}

function GlobalFilteredLists({
  filtered,
  global_row,
  start_row,
}: GlobalRowRenderers & { filtered: ReturnType<typeof global_chats_filter> }) {
  const empty =
    filtered.active.length === 0 &&
    filtered.earlier.length === 0 &&
    filtered.start_boards.length === 0
  return (
    <>
      {filtered.active.length > 0 && (
        <section className="chat__rooms-part" aria-label="Active">
          <p className="chat__rooms-heading">Active</p>
          <ul className="chat__rooms-list">
            {filtered.active.map((item) => global_row(item, true))}
          </ul>
        </section>
      )}
      {filtered.earlier.length > 0 && (
        <section className="chat__rooms-part" aria-label="Earlier">
          <p className="chat__rooms-heading">Earlier</p>
          <ul className="chat__rooms-list">
            {filtered.earlier.map((item) => global_row(item, true))}
          </ul>
        </section>
      )}
      {filtered.start_boards.length > 0 && (
        <section className="chat__rooms-part" aria-label="Start a chat on">
          <p className="chat__rooms-heading">Start a chat on</p>
          <ul className="chat__rooms-list">
            {filtered.start_boards.map((option) => start_row(option, true))}
          </ul>
        </section>
      )}
      {empty && <p className="chat__rooms-empty">No matching chats or boards.</p>}
    </>
  )
}

function EarlierChatsPart({
  data,
  show_earlier,
  toggle_earlier,
  global_row,
}: {
  data: GlobalChatsData
  show_earlier: boolean
  toggle_earlier: () => void
  global_row: GlobalRowRenderers['global_row']
}) {
  return (
    <section className="chat__rooms-part" aria-label="Earlier chats">
      {data.other_boards.length > 0 ? (
        <Button
          kind="row"
          className="chat__rooms-fold"
          aria-expanded={show_earlier}
          onClick={toggle_earlier}
        >
          <span className="chat__rooms-fold-label">Earlier chats</span>
          <span className="chat__rooms-fold-end">
            <span className="chat__rooms-fold-count">{data.earlier.length}</span>
            <span className="chat__rooms-fold-caret" aria-hidden="true">
              {icon_fold}
            </span>
          </span>
        </Button>
      ) : (
        <p className="chat__rooms-heading">Earlier</p>
      )}
      <Fold open={show_earlier}>
        <ul className="chat__rooms-list">
          {data.earlier.map((item) => global_row(item, !item.on_screen_board))}
        </ul>
      </Fold>
    </section>
  )
}

function GlobalDefaultLists({
  data,
  people,
  choose_people,
  when,
  show_earlier,
  toggle_earlier,
  global_row,
  start_row,
}: GlobalRowRenderers & {
  data: GlobalChatsData
  people?: SheetProps['people']
  choose_people?: () => void
  when: (ms: number) => string
  show_earlier: boolean
  toggle_earlier: () => void
}) {
  const local_heading =
    data.other_boards.length > 0 || data.start_on_screen !== null ? 'On this board' : 'Here now'
  return (
    <>
      {people && choose_people && (
        <section className="chat__rooms-part" aria-label="People">
          <p className="chat__rooms-heading">People</p>
          <ul className="chat__rooms-list">
            <li>
              <PeopleRow people={people} when={when} choose={choose_people} />
            </li>
          </ul>
        </section>
      )}
      {(data.on_board.length > 0 || data.start_on_screen !== null) && (
        <section className="chat__rooms-part" aria-label="On this board">
          <p className="chat__rooms-heading">{local_heading}</p>
          <ul className="chat__rooms-list">
            {data.on_board.map((item) => global_row(item, false))}
            {data.start_on_screen !== null && start_row(data.start_on_screen, false)}
          </ul>
        </section>
      )}
      {data.other_boards.length > 0 && (
        <section className="chat__rooms-part" aria-label="Other boards">
          <p className="chat__rooms-heading">Other boards</p>
          <ul className="chat__rooms-list">
            {data.other_boards.map((item) => global_row(item, true))}
          </ul>
        </section>
      )}
      {data.earlier.length > 0 && (
        <EarlierChatsPart
          data={data}
          show_earlier={show_earlier}
          toggle_earlier={toggle_earlier}
          global_row={global_row}
        />
      )}
    </>
  )
}

function make_global_rows(
  chat_board: string,
  choose_chat: GlobalSheetProps['choose_chat'],
  people: SheetProps['people'],
  when: (ms: number) => string,
  close: () => void,
): GlobalRowRenderers {
  return {
    global_row: (item, show_origin) => (
      <li key={item.key}>
        <GlobalRoomRow
          item={item}
          chat_board={chat_board}
          show_origin={show_origin}
          open={people?.open !== true && item.current}
          when={when}
          choose={() => {
            people?.choose(false)
            if (choose_chat(item.board, item.board_title, item.lane)) close()
          }}
        />
      </li>
    ),
    start_row: (option, elsewhere) => (
      <li key={`start:${option.board}`}>
        <StartBoardRow
          option={option}
          elsewhere={elsewhere}
          choose={() => {
            people?.choose(false)
            if (choose_chat(option.board, option.title, null)) close()
          }}
        />
      </li>
    ),
  }
}

function GlobalChatsSheet(props: SheetProps & { global: GlobalSheetProps }) {
  const { close, when, people, global } = props
  const { data, boards, projects, choose_chat, chat_board } = global
  const [query, query_set] = useState('')
  const [earlier_open, earlier_open_set] = useState(
    () => data.earlier.some((item) => item.current) || data.other_boards.length === 0,
  )
  const key_down = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return
    // Clear an active search first; otherwise put the list away and keep the chat open.
    event.stopPropagation()
    if (query !== '') return void query_set('')
    close()
  }
  const show_search = boards.length > 1 || data.other_boards.length > 0 || data.earlier.length > 0
  const searching = query.trim() !== ''
  const filtered = searching ? global_chats_filter(data, boards, projects, query) : null
  const show_earlier = earlier_open || data.earlier.some((item) => item.current)
  const rows = make_global_rows(chat_board, choose_chat, people, when, close)

  return (
    <div
      id={rooms_sheet_id}
      className="chat__sheet chat__rooms"
      role="group"
      aria-label="Chats"
      onKeyDown={key_down}
    >
      {show_search && <GlobalSearchBox query={query} onChange={query_set} />}
      {searching && filtered !== null ? (
        <GlobalFilteredLists filtered={filtered} {...rows} />
      ) : (
        <GlobalDefaultLists
          data={data}
          people={people}
          choose_people={props.choose_people}
          when={when}
          show_earlier={show_earlier}
          toggle_earlier={() => earlier_open_set((was) => !was)}
          {...rows}
        />
      )}
    </div>
  )
}

function LocalChatsSheet(props: SheetProps) {
  const { rooms, open, named, connected, working, choose, close, when, people } = props
  const key_down = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    close()
  }
  const here = rooms.filter((room) => room.here !== null)
  const earlier = rooms.filter((room) => room.here === null)
  const row = (room: Room) => (
    <li key={room.lane}>
      <RoomRow
        room={room}
        named={named}
        open={people?.open !== true && room.lane === open?.lane}
        connected={connected(room)}
        working={working(room)}
        when={when}
        choose={() => choose(room)}
      />
    </li>
  )
  return (
    <div
      id={rooms_sheet_id}
      className="chat__sheet chat__rooms"
      role="group"
      aria-label="Chats"
      onKeyDown={key_down}
    >
      {people && props.choose_people && (
        <section className="chat__rooms-part" aria-label="People">
          <p className="chat__rooms-heading">People</p>
          <ul className="chat__rooms-list">
            <li>
              <PeopleRow people={people} when={when} choose={props.choose_people} />
            </li>
          </ul>
        </section>
      )}
      {here.length > 0 && (
        <section className="chat__rooms-part" aria-label="Here now">
          <p className="chat__rooms-heading">Here now</p>
          <ul className="chat__rooms-list">{here.map(row)}</ul>
        </section>
      )}
      {earlier.length > 0 && (
        <section className="chat__rooms-part" aria-label="Earlier">
          <p className="chat__rooms-heading">Earlier</p>
          <ul className="chat__rooms-list">{earlier.map(row)}</ul>
        </section>
      )}
    </div>
  )
}

type GlobalRowProps = {
  item: GlobalChatItem
  chat_board: string
  show_origin: boolean
  open: boolean
  when: (ms: number) => string
  choose: () => void
}

function GlobalRoomRow({ item, chat_board, show_origin, open, when, choose }: GlobalRowProps) {
  const news = item.unread > 0 ? `${item.unread} new` : null
  const at = item.at_ms === null ? null : when(item.at_ms)
  const away = item.connected === false && item.active ? ', not connected' : ''
  // The amber badge is not read out: the row says its agent is waiting, after how it is.
  const state = item.sleeping ? ', sleeping' : `${item.working ? ', working' : ''}${away}`
  const said = `${state}${item.asking ? ', waiting for you' : ''}`
  const display_names =
    item.active || item.names.length <= 1
      ? item.name
      : `${item.names.slice(0, -1).join(', ')} and ${item.names.at(-1)}`
  const board = item.board === chat_board ? undefined : item.board
  return (
    <Button
      kind="row"
      className="chat__room"
      aria-current={open || undefined}
      data-present={item.connected ?? undefined}
      data-working={item.working}
      data-other={show_origin || undefined}
      style={agent_tint(item.name, item.named)}
      onClick={choose}
    >
      <AgentDisc name={item.name} agents={item.named} board={board} />
      <span className="chat__room-what">
        <span className="chat__room-head">
          <span className="chat__room-name">{display_names}</span>
          {show_origin && <span className="chat__room-origin">{item.origin}</span>}
        </span>
        {said !== '' && <span className="visually-hidden">{said}</span>}
        {item.last !== null && <span className="chat__room-line">{item.last}</span>}
      </span>
      {(item.asking || news !== null || at !== null) && (
        <span
          className="chat__room-when"
          data-news={news !== null || undefined}
          data-asking={item.asking || undefined}
        >
          {at}
          {item.asking ? (
            <span className="chat__room-asking" aria-hidden="true">
              ?
            </span>
          ) : (
            news !== null && (
              <span className="chat__room-news">
                {item.unread > 9 ? '9+' : item.unread}
                <span className="visually-hidden"> new</span>
              </span>
            )
          )}
        </span>
      )}
    </Button>
  )
}

// A board to start a chat on. Found by a search it says its project, on a phone too; on this
// board it is one line there, as the chats beside it are.
function StartBoardRow({
  option,
  elsewhere,
  choose,
}: {
  option: StartBoardOption
  elsewhere: boolean
  choose: () => void
}) {
  return (
    <Button
      kind="row"
      className="chat__room chat__room--start"
      data-other={elsewhere || undefined}
      onClick={choose}
    >
      <span className="chat__room-start-disc" aria-hidden="true">
        {icon_plus}
      </span>
      <span className="chat__room-what">
        <span className="chat__room-name">{option.title}</span>
        {option.project_words !== '' && (
          <span className="chat__room-line">{option.project_words}</span>
        )}
      </span>
    </Button>
  )
}

type RowProps = {
  room: Room
  named: readonly string[]
  open: boolean
  connected: boolean | null
  working: boolean
  when: (ms: number) => string
  choose: () => void
}

// One chat: who is in it, its latest words, and its news or when it last spoke. Its agent at
// work turns a ring round its creature, as on the chip.
function RoomRow({ room, named, open, connected, working, when, choose }: RowProps) {
  const name = room_name(room)
  const news = room.unread > 0 ? `${room.unread} new` : null
  const at = room.at_ms === null ? null : when(room.at_ms)
  const away = connected === false && room.here !== null ? ', not connected' : ''
  const sleeping = use_agent_status(room.here) === 'sleeping'
  const said = sleeping ? ', sleeping' : `${working ? ', working' : ''}${away}`
  return (
    <Button
      kind="row"
      className="chat__room"
      aria-current={open || undefined}
      data-present={connected ?? undefined}
      data-working={working}
      style={agent_tint(name, named)}
      onClick={choose}
    >
      <AgentDisc name={name} agents={named} />
      <span className="chat__room-what">
        <span className="chat__room-name">{room_names(room)}</span>
        {said !== '' && <span className="visually-hidden">{said}</span>}
        {room.last !== null && <span className="chat__room-line">{room.last}</span>}
      </span>
      {(news !== null || at !== null) && (
        <span className="chat__room-when" data-news={news !== null}>
          {at}
          {news !== null && (
            <span className="chat__room-news">
              {room.unread > 9 ? '9+' : room.unread}
              <span className="visually-hidden"> new</span>
            </span>
          )}
        </span>
      )}
    </Button>
  )
}

// The people's chat in the list: who is in it, its latest words, and its news.
function PeopleRow(props: {
  people: PeopleRoom
  when: (ms: number) => string
  choose: () => void
}) {
  const { people, when, choose } = props
  const at = people.at_ms === null ? null : when(people.at_ms)
  const news = people.unread > 0
  return (
    <Button
      kind="row"
      className="chat__room"
      aria-current={people.open || undefined}
      onClick={choose}
    >
      <PeopleDisc />
      <span className="chat__room-what">
        <span className="chat__room-name">{people.names}</span>
        <span className="chat__room-line">{people.last ?? 'No agent hears this chat'}</span>
      </span>
      {(news || at !== null) && (
        <span className="chat__room-when" data-news={news}>
          {at}
          {news && (
            <span className="chat__room-news">
              {people.unread > 9 ? '9+' : people.unread}
              <span className="visually-hidden"> new</span>
            </span>
          )}
        </span>
      )}
    </Button>
  )
}

// When a chat last spoke, as the list says it: the hour today, else the day.
export function room_when(ms: number, now_ms: number): string {
  const day = (at: number) => new Date(at).toDateString()
  const then = new Date(ms)

  if (day(ms) === day(now_ms)) return hour_format.format(then)

  if (day(ms) === day(now_ms - 86_400_000)) return 'Yesterday'

  if (now_ms - ms < 6 * 86_400_000) return weekday_format.format(then)

  return date_format.format(then)
}

const hour_format = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const weekday_format = new Intl.DateTimeFormat('en-GB', { weekday: 'short' })
const date_format = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
