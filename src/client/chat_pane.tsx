import { answer_leads } from '../shared/answer_places'
import { answer_yes } from '../shared/answer_yes'
import { MineMessage, receipt_words, time_of } from './chat_mine'
import { agent_tint } from './agent_color'
import { Here } from './agent_presence'
import { AgentDisc } from './agent_disc'
import type { AgentGauges } from '../shared/agent_gauges'
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { assert } from '../shared/assert'
import type { Role } from '../shared/constants'
import {
  chat_named,
  chat_rooms,
  lane_entries,
  room_open,
  type Joined,
  type Reads,
  type Room,
} from './chat_lanes'
import type { Chat } from './chat_state'
import { composer_ready, type Composer } from './chat_state'
import {
  receipt_trouble,
  row_key,
  thread_entries,
  work_docked,
  type Answer,
  type Asked,
  type Entry,
  type Mine,
} from './chat_thread'
import { ChatComposer } from './chat_composer'
import { AnswerText, YesRows } from './chat_message'
import { DrawnReplies, type DrawnReply } from './drawn_reply'
import {
  aside_key, yes_only, yes_open_for, yes_opens, yes_thread, type YesThread,
} from './chat_yes'
import { YesTold, YesWaiting } from './yes_rows'
import { use_features } from './features_data'
import { PlaceWalk } from './place_walk'
import { WorkDone } from './chat_work'
import { AnswerTrack } from './chat_track'
import { ThinkingDial } from './thinking_dial'
import { use_tray_handoff, work_split } from './chat_dock'
import { Fold, Grow, Presence, glide_from, motion_ms, rise_in } from './motion'
import {
  AgentsCrew,
  AgentsStart,
  QuestionCard,
  type ChatsToggle,
  type CrewSheet,
} from './chat_agents'
import {
  ChatSwitch,
  ChatsSheet,
  GlobalChatsSwitch,
  PeopleSwitch,
  room_name,
  room_when,
  type GlobalSheetProps,
  type PeopleRoom,
} from './chat_rooms'
import type { AgentActions } from './chat_state'
import { AskedLine } from './chat_asked'
import { QuestionWaiting } from './chat_question'
import { icon_newest, icon_row_opens } from './icons'
import { keyboard_covered_px } from './screen_keyboard'
import { Button } from './button'

export type ChatProps = {
  role: Role
  title: string
  linked: boolean

  linked_asking?: boolean
  online: boolean
  chat: Chat

  present: boolean | null
  read_seq: number | null
  reads: Reads

  joined: Joined
  lane: string | null
  lane_set: (name: string) => void
  composer: Composer
  composer_props: Parameters<typeof composer_ready>[1]
  onOpenCanvas: (page?: string) => void

  threadless?: boolean

  stop: (id: string) => void

  actions?: AgentActions
  extra?: import('react').ReactNode

  waiting_shown?: boolean
  listed?: boolean
  viewing?: boolean

  people?: PeopleRoom

  empty?: string

  other_board?: { origin: string; onGoBoard?: () => void }

  global_chats?: GlobalSheetProps

  turned_in?: boolean

  drawer_keys?: (event: KeyboardEvent<HTMLElement>) => void
}

const day_format = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
})
export { time_of }
const day_of = (ms: number) => day_format.format(ms)

export function ChatPane(props: ChatProps) {
  return (
    <Here.Provider value={props.present ? props.chat : undefined}>
      <Conversation {...props} />
    </Here.Provider>
  )
}

function thread_of(props: ChatProps) {
  const { chat, composer, lane } = props
  const { messages, asked } = chat
  const items = chat.items ?? []
  const all = thread_entries(items, composer.locals, props.read_seq, messages, props.joined, asked)
  const rooms = chat_rooms(all, props.joined, props.reads)
  const named = chat_named(props.joined, rooms)
  const room = room_open(rooms, lane)
  const shown = lane_entries(all, lane, props.reads)
  const { entries, tray } = work_split(shown, named, props.stop, time_of)
  const waiting = composer.pending?.request_id
  const waiting_shown = entries.some((entry) => entry.type === 'mine' && entry.key === waiting)
  return { rooms, named, room, shown, entries, tray, waiting_shown }
}

function can_list_chats(props: ChatProps, room: Room | null): boolean {
  const other = props.global_chats?.data
  return (
    room !== null ||
    props.people !== undefined ||
    other?.has_any_other === true ||
    other?.start_on_screen !== null
  )
}

function Conversation(props: ChatProps) {
  const { chat, lane, people } = props
  const { rooms, named, room, shown, entries, tray, waiting_shown } = thread_of(props)
  const last = entries.at(-1)
  const writing = last?.type === 'answer' && last.writing ? last : null
  const growth = writing === null ? 0 : writing.text.length + (writing.status?.length ?? 0)
  const carry = carry_here(props, room)
  const size = entries.length * 100_000 + growth
  const yes_on = use_features()?.yes_thumbs === true
  const builds = use_features()?.chat_builds === true
  const yes = yes_on ? yes_thread(entries, named, lane_names(room), builds) : null
  const follow = use_follow(size, lane, last?.type === 'answer', carry !== null)
  use_read_away(follow.scroller)
  const root = use_keyboard_inset()
  use_tray_handoff(root, shown.filter(work_docked).map((entry) => entry.key))
  const [sheet, sheet_set] = useState<CrewSheet>(null)
  const in_people = people?.open === true
  const listing = sheet === 'chats' && can_list_chats(props, room)
  const shows = listing ? 'list' : in_people ? 'people' : `chat:${lane}`
  const foot = listing || in_people ? shows : carry ? `carry:${carry.chat}` : 'field'
  use_chat_turn(root, shows, foot, props.turned_in === true)
  use_sent_glide(root, shows)
  const view = { ...props, rooms, room, named, yes }

  return (
    <div className="chat" ref={root} onKeyDown={props.drawer_keys}>
      <ChatHead {...view} sheet={sheet} sheet_set={sheet_set} />
      <Fold open={people !== undefined && people.line !== null} className="chat__guests">
        <Grow>{people?.line}</Grow>
      </Fold>
      <div className="chat__scroll" ref={follow.scroller}>
        {in_people ? (
          people.thread
        ) : (
          <>
            {startable_here(props) && entries.length === 0 && (
              <AgentsStart
                startable={chat.startable}
                starting={chat.starting}
                actions={props.actions!}
              />
            )}
            {chat.items !== null &&
              entries.length === 0 &&
              !startable_here(props) &&
              !props.extra && <ChatEmpty role={props.role} words={props.empty} />}
            <div className="chat__lane">
              <ol className="chat__log" role="log" aria-label="Messages">
                {entries.map((entry, index) => (
                  <ChatEntry
                    key={row_key(entry)}
                    entry={entry}
                    before={entries[index - 1]}
                    {...view}
                  />
                ))}
              </ol>
            </div>
            {props.extra}
          </>
        )}
      </div>
      <Newest away={!in_people && follow.away} fresh={follow.fresh} press={follow.newest} />
      {!in_people && <ChatStands view={view} root={root} tray={tray} />}
      {!in_people && <PlaceWalk turn={`${lane}:${entries.length}`} />}
      <ChatFoot props={{ ...props, waiting_shown, listed: listing }} carry={carry} />
    </div>
  )
}

type PassedProps = { view: ViewProps & { yes: YesThread | null }; root: RefObject<HTMLElement> }

function ChatStands({ tray, ...props }: PassedProps & { tray: ReactNode }) {
  return (
    <Grow stands>
      {tray}
      <PassedQuestion {...props} />
    </Grow>
  )
}

function PassedQuestion({ view, root }: PassedProps) {
  const opens = view.yes === null ? [] : yes_opens(view.yes)
  const passed = opens.filter((open) => open.passed && !left_chat(open.by, view))
  if (passed.length === 0) return null

  return (
    <>
      {passed.map((open) => (
        <QuestionWaiting
          key={open.key}
          open={open}
          agents={view.named}
          composer={view.composer}
          root={root}
        />
      ))}
    </>
  )
}

function use_chat_turn(
  root: RefObject<HTMLElement>,
  shows: string,
  foot: string,
  turned_in: boolean,
) {
  const was = useRef({ shows: turned_in ? 'list' : shows, foot })
  useLayoutEffect(() => {
    const chat = root.current
    const turned = was.current.shows !== shows
    const back = was.current.shows === 'list'
    const footed = was.current.foot !== foot
    was.current = { shows, foot }

    if (chat === null || !(turned || footed)) return

    const list = chat.querySelector<HTMLElement>('.chat__rooms')

    if (shows === 'list') return void (list && rise_in(list))

    const rises = (part: Element) =>
      part.matches('.chat__guests') ? back : part.matches('.chat__foot') ? footed : turned

    for (const part of chat.children) {
      if (part instanceof HTMLElement && !part.matches('.chat__head') && rises(part)) {
        rise_in(part)
      }
    }
  }, [root, shows, foot])
}

function use_sent_glide(root: RefObject<HTMLElement>, shows: string) {
  type Seen = { shows: string; rows: ReadonlySet<Element>; field: DOMRect | undefined }
  const seen = useRef<Seen | null>(null)
  useLayoutEffect(() => {
    const chat = root.current

    if (chat === null) return

    const was = seen.current
    const sent = '[role="log"] > .chat__mine[data-local="true"]:not(.chat__run)'
    const rows = new Set(chat.querySelectorAll(sent))
    const field = chat.querySelector('.chat__composer')?.getBoundingClientRect()
    seen.current = { shows, rows, field }

    if (was === null || was.field === undefined || was.shows !== shows) return

    for (const row of rows) {
      if (!was.rows.has(row) && row instanceof HTMLElement) glide_from(row, was.field)
    }
  })
}

function ChatFoot({ props, carry }: { props: ChatProps; carry: ReturnType<typeof carry_here> }) {
  if (props.people?.open) return <>{props.people.foot}</>

  if (carry === null) return <ChatComposer {...props} />

  return (
    <AgentsStart
      key={carry.chat}
      startable={props.chat.startable}
      starting={props.chat.starting}
      actions={props.actions!}
      carry={carry}
    />
  )
}

type ViewProps = ChatProps & { rooms: readonly Room[]; room: Room | null; named: readonly string[] }

function carry_here(props: ChatProps, room: Room | null): { chat: string; left: string } | null {
  const { actions, chat, online } = props

  if (room === null || room.here !== null || actions === undefined || !online) return null

  if (chat.denied || (chat.startable.length === 0 && chat.starting === null)) return null

  assert(room.lane.length > 0, 'a chat is named')
  return { chat: room.lane, left: room_name(room) }
}

function room_looks(props: ViewProps) {
  const { chat, present } = props
  const at_work = new Set(
    (chat.items ?? []).filter((item) => item.state === 'working').map((item) => item.claim?.label),
  )
  const connected = (one: Room): boolean | null =>
    one.here === null
      ? false
      : present === null
        ? null
        : present && chat.listening.includes(one.here)
  const working = (one: Room) => one.here !== null && at_work.has(one.here)
  return { connected, working }
}

function HeadSheet(props: ViewProps & { close: () => void }) {
  const { rooms, room, named, people, close, global_chats } = props
  const { connected, working } = room_looks(props)
  const now_ms = Date.now()
  return (
    <ChatsSheet
      rooms={rooms}
      open={room}
      people={people}
      choose_people={
        people &&
        (() => {
          people.choose(true)
          close()
        })
      }
      named={named}
      connected={connected}
      working={working}
      choose={(one) => {
        people?.choose(false)
        props.lane_set(one.lane)
        close()
      }}
      close={close}
      when={(ms) => room_when(ms, now_ms)}
      global={global_chats}
    />
  )
}

type HeadProps = ViewProps & { sheet: CrewSheet; sheet_set: (sheet: CrewSheet) => void }

function ChatOriginLink({
  other_board,
}: {
  other_board: { origin: string; onGoBoard?: () => void }
}) {
  return (
    <div className="chat__page-context">
      {other_board.onGoBoard ? (
        <Button
          kind="quiet"
          className="chat__origin-link"
          aria-label={`Open ${other_board.origin}`}
          onClick={other_board.onGoBoard}
        >
          <span className="chat__page-context-label">{other_board.origin}</span>
          <span className="chat__origin-chevron" aria-hidden="true">
            {icon_row_opens}
          </span>
        </Button>
      ) : (
        <span className="chat__page-context-label">{other_board.origin}</span>
      )}
    </div>
  )
}

function ChatHead(props: HeadProps) {
  const { chat, rooms, room, named, people, global_chats } = props
  const standing = standing_text(props)
  const { connected, working } = room_looks(props)
  const global_other =
    global_chats !== undefined &&
    (global_chats.data.has_any_other || global_chats.data.start_on_screen !== null)
  const news =
    global_chats?.data.other_unread ?? rooms.reduce((count, one) => count + one.unread, 0)
  const who = (end: ((name: string) => void) | undefined, chats: ChatsToggle) =>
    standing !== null && !global_other ? (
      <StandingLine standing={standing} />
    ) : people && (people.open || room === null) ? (
      <PeopleSwitch news={news} open={chats.open} toggle={chats.toggle} />
    ) : room === null ? (
      global_other ? (
        <GlobalChatsSwitch news={news} open={chats.open} toggle={chats.toggle} />
      ) : null
    ) : (
      <ChatSwitch
        room={room}
        rooms={rooms}
        named={named}
        connected={connected(room)}
        working={working}
        open={chats.open}
        toggle={chats.toggle}
        end={end}
        other_unread={global_chats?.data.other_unread}
      />
    )
  const sheet = (close: () => void) =>
    (room !== null || people || global_other) && <HeadSheet {...props} close={close} />
  const headed =
    chat.crew.length > 0 ||
    rooms.length > 0 ||
    chat.starting !== null ||
    people !== undefined ||
    global_other

  return (
    <header className="chat__head">
      <h2 className="visually-hidden">Chat for {props.title}</h2>
      {headed ? (
        <AgentsCrew
          sheet={props.sheet}
          sheet_set={props.sheet_set}
          agents={named}
          startable={props.actions && props.online ? chat.startable : []}
          starting={chat.starting}
          actions={props.actions}
          chats={sheet}
          tuner={(name) => agent_tuner(props, name)}
          gauges={(name) => agent_gauges(props, name)}
        >
          {who}
        </AgentsCrew>
      ) : (
        standing && <StandingLine standing={standing} />
      )}
      {props.sheet === null && standing !== null && global_other && (
        <StandingLine standing={standing} />
      )}
      {props.sheet === null && props.other_board && (
        <ChatOriginLink other_board={props.other_board} />
      )}
    </header>
  )
}

function agent_gauges(props: ViewProps, name: string): AgentGauges | null {
  const member = [...props.chat.members].reverse().find((one) => one.label === name)
  return (member && props.chat.gauges[member.id]) ?? null
}

function agent_tuner(props: ViewProps, name: string): ReactNode {
  const { chat, actions } = props
  const member = [...chat.members].reverse().find((one) => one.label === name)
  const thinking = member && chat.thinking[member.id]

  if (!actions || !member || !thinking) return null

  return (
    <ThinkingDial
      name={member.label}
      thinking={thinking}
      think={(effort) => actions.think(member.id, effort)}
    />
  )
}

function StandingLine({ standing }: { standing: Standing }) {
  return (
    <p className="chat__standing" role="status" data-present={standing.present}>
      {standing.text}
    </p>
  )
}

function ChatEmpty({ role, words }: { role: Role; words: string | undefined }) {
  return (
    <div className="chat__empty">
      <p className="chat__empty-title">Nothing said yet.</p>
      <p>
        {words ??
          (role === 'draw'
            ? 'Draw something, then ask about it. Pictures and voice go along with the words.'
            : 'Ask about what is on the board. A picture goes along with the words.')}
      </p>
    </div>
  )
}

const resize_settle_ms = 300

function use_read_away(scroller: { current: HTMLElement | null }) {
  useEffect(() => {
    const element = scroller.current
    const chat = element?.closest<HTMLElement>('.chat')
    const head = chat?.querySelector<HTMLElement>('.chat__head')

    if (!element || !chat || !head) return

    let [top, resized_at, shown] = [element.scrollTop, 0, element.clientHeight]
    const resizing = new ResizeObserver(() => {
      if (element.clientHeight !== shown) resized_at = performance.now()

      shown = element.clientHeight
    })
    const scrolled = () => {
      const moved = element.scrollTop - top
      const gap = element.scrollHeight - element.scrollTop - element.clientHeight
      const reading = chat.dataset.reading === 'true'
      top = element.scrollTop

      if (chat.dataset.holding === 'true') return

      if (performance.now() - resized_at < resize_settle_ms) return

      if (!reading && moved > 4 && gap >= 48 && top > 48) {
        head.style.setProperty('--head-h', `${head.offsetHeight}px`)
        chat.dataset.reading = 'true'
      } else if (reading && (moved < -4 || top <= 48)) {
        chat.dataset.reading = 'false'
      }
    }
    resizing.observe(element)
    element.addEventListener('scroll', scrolled, { passive: true })
    return () => {
      resizing.disconnect()
      element.removeEventListener('scroll', scrolled)
    }
  }, [])
}

function thread_end(thread: HTMLElement): number {
  const last = thread.lastElementChild

  if (last === null) return 0

  const top = thread.getBoundingClientRect().top + thread.clientTop
  const foot = thread.scrollTop + last.getBoundingClientRect().bottom - top
  return Math.max(0, Math.ceil(foot - thread.clientHeight))
}

function beside_resizing(thread: HTMLElement): boolean {
  const resizing = (one: Animation) =>
    one.effect instanceof KeyframeEffect && one.effect.getKeyframes().some((key) => 'height' in key)
  return [...thread.parentElement!.children].some(
    (part) => part !== thread && part.getAnimations({ subtree: true }).some(resizing),
  )
}

function watch_thread(element: HTMLElement, pin: () => void) {
  const grown = new ResizeObserver(pin)
  const chat = element.parentElement
  assert(chat !== null && chat.classList.contains('chat'), 'a chat holds the thread and footer')
  const swapped = new MutationObserver(pin)
  swapped.observe(chat, { childList: true })
  const lane = element.querySelector('.chat__lane')
  assert(lane !== null, 'a thread holds its lane')
  grown.observe(lane)
  grown.observe(element)
  return () => {
    swapped.disconnect()
    grown.disconnect()
  }
}

function use_follow(count: number, lane: string | null, answered: boolean, carrying: boolean) {
  const scroller = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const has_messages = useRef(count > 0)
  has_messages.current = count > 0
  const [position, move] = useState<'following' | 'detached' | 'fresh'>('following')

  useLayoutEffect(() => {
    following.current = true
    move('following')
    const chat = scroller.current?.closest<HTMLElement>('.chat')
    if (chat) chat.dataset.reading = 'false'
  }, [lane])
  useEffect(() => {
    const element = scroller.current
    if (element === null) return
    let top = element.scrollTop
    const scrolled = () => {
      const holding = element.closest<HTMLElement>('.chat')?.dataset.holding === 'true'
      if (!has_messages.current || holding) {
        top = element.scrollTop
        return
      }
      if (following.current && beside_resizing(element)) element.scrollTop = thread_end(element)
      const gap = thread_end(element) - element.scrollTop
      if (gap < 48) following.current = true
      else if (element.scrollTop < top - 1) following.current = false
      top = element.scrollTop
      move((was) => (following.current ? 'following' : was === 'fresh' ? was : 'detached'))
    }
    const disconnect = watch_thread(element, () => {
      if (following.current && has_messages.current) element.scrollTop = thread_end(element)
    })
    element.addEventListener('scroll', scrolled, { passive: true })
    return () => {
      disconnect()
      element.removeEventListener('scroll', scrolled)
    }
  }, [])
  useLayoutEffect(() => {
    if (count === 0) {
      following.current = true
      move('following')
      return
    }
    const element = scroller.current
    if (element && following.current) element.scrollTop = thread_end(element)
  }, [count, lane, carrying])
  useLayoutEffect(() => {
    if (!following.current && answered) move('fresh')
  }, [count, lane])
  const newest = () => {
    const element = scroller.current
    assert(element !== null, 'the way back to the newest is pressed in a chat on screen')
    assert(element.scrollHeight >= element.clientHeight, 'a thread holds at least what it shows')
    const still = motion_ms('standard') === 0
    element.scrollTo({ top: element.scrollHeight, behavior: still ? 'auto' : 'smooth' })
  }
  return { scroller, away: position !== 'following', fresh: position === 'fresh', newest }
}

function Newest(props: { away: boolean; fresh: boolean; press: () => void }) {
  assert(typeof props.fresh === 'boolean', 'whether an answer waits below is known')
  assert(typeof props.press === 'function', 'the way back can be pressed')
  const stone = (fresh: boolean) => (
    <button
      type="button"
      className="chat__newest"
      data-fresh={fresh}
      aria-label={fresh ? 'New answer, go to newest message' : 'Go to newest message'}
      onClick={props.press}
    >
      {fresh && <span>New answer</span>}
      {icon_newest}
    </button>
  )
  return (
    <div className="chat__newest-slot">
      <Presence show={props.away && !props.fresh}>{stone(false)}</Presence>
      <Presence show={props.away && props.fresh}>{stone(true)}</Presence>
    </div>
  )
}

export const chat_split_height_min_px = 400

export function chat_cramped(visible_px: number): boolean {
  assert(Number.isFinite(visible_px), 'a visible height is a number')
  return visible_px < chat_split_height_min_px
}

function use_keyboard_inset() {
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const viewport = window.visualViewport
    const element = root.current

    if (!viewport || !element) return

    const update = () => {
      const hidden_px = keyboard_covered_px()
      element.style.setProperty('--keyboard-inset', `${Math.round(hidden_px)}px`)
      const cramped = hidden_px > 0 && chat_cramped(viewport.height)
      element.dataset.cramped = String(cramped)
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [])
  return root
}

type Standing = { text: string; present?: boolean }

function startable_here({ actions, chat, online }: ChatProps): boolean {
  const none = chat.denied || (chat.items !== null && chat.crew.length === 0)
  const offered = chat.startable.length > 0 || chat.starting !== null
  return actions !== undefined && online && none && offered
}

function standing_text(props: ViewProps): Standing | null {
  const { online, chat, present } = props

  if (!online) {
    return { text: props.role === 'draw' ? 'Lost the computer' : 'The board has stopped' }
  }

  if (startable_here(props)) return null

  if (props.linked_asking) return null

  if (!props.linked || chat.denied) {
    return { text: 'No agent linked. Link one on the computer to chat here.' }
  }

  if (present === false && props.rooms.length === 0) return { text: 'No agent connected', present }

  return null
}

type EntryProps = ViewProps & { entry: Entry; before: Entry | undefined; yes: YesThread | null }

const lane_names = (room: Room | null) => room?.names ?? []

function EntryMine({ mine, yes, ...props }: ViewProps & { mine: Mine; yes: YesThread | null }) {
  const rest = yes?.rest.get(mine.key)

  if (yes_only(mine, rest)) return null

  const words = rest === undefined || receipt_trouble(mine.state) ? mine.text : rest || null
  const in_lane = lane_names(props.room)
  return <MineMessage {...props} mine={{ ...mine, text: words }} in_lane={in_lane} />
}

const left_chat = (name: string | undefined, { joined }: Pick<ChatProps, 'joined'>): boolean =>
  name !== undefined && !joined.some((one) => one.label === name)

const asker_left = (answer: Answer, props: ViewProps) => left_chat(answer.author, props)

function yes_rows(answer: Answer, yes: YesThread | null, props: ViewProps) {
  const open = yes === null ? null : yes_open_for(yes, answer.key)
  if (open?.drawn) return null

  const read = yes === null || answer.writing ? null : answer_yes(answer.text)

  if (yes === null || read === null) return null

  if (open !== null) {
    if (asker_left(answer, props)) return <YesTold asks={read.asks} picks={null} when={null} />

    const { session } = props.composer_props
    return <YesWaiting session={session} open={open} send={props.composer.yes} />
  }

  const told = yes.told.get(answer.key)

  if (told === undefined && read.spoken) return null

  const alone = told !== undefined && yes_only(told.by, yes.rest.get(told.by.key))
  const when = alone ? `You, ${receipt_words(told.by)}` : null
  return <YesTold asks={read.asks} picks={told?.picks ?? null} when={when} />
}

function drawn_of(
  answer: Answer, yes: YesThread | null, props: ViewProps,
): DrawnReply {
  const { text, key } = answer
  const told = yes?.told.get(key)
  const open = yes === null ? null : yes_open_for(yes, key)
  const waits = open !== null && open.drawn !== undefined && !asker_left(answer, props)
  return {
    text,
    key,
    session: props.composer_props.session,
    at: answer.writing === true ? 'writing' : waits ? 'waits' : told?.drawn ? 'told' : 'closed',
    told: told?.drawn ? { ...told.drawn, when: `You, ${receipt_words(told.by)}` } : null,
    send: waits ? props.composer.say : null,
  }
}

function aside_reply(asked: Asked, yes: YesThread | null, props: ViewProps): DrawnReply | null {
  const { reply, seq } = asked
  const open = yes === null || seq === undefined
    ? null
    : yes_opens(yes).find((one) => one.aside && one.row === asked.key) ?? null
  if (reply === null || seq === undefined || open === null) return null
  if (left_chat(asked.to, props)) return null

  const { session } = props.composer_props
  assert(open.key === aside_key(seq), 'the question open is the one this reply asks')
  return { text: reply, key: open.key, session, at: 'waits', told: null, send: props.composer.say }
}

function ChatEntry({ entry, before, yes, ...props }: EntryProps) {
  const day = day_of(entry.at_ms)
  const new_day = before === undefined || day_of(before.at_ms) !== day
  return (
    <>
      {new_day && (
        <li className="chat__day">
          <span>{day}</span>
        </li>
      )}
      {entry.type === 'mine' ? (
        <EntryMine mine={entry} yes={yes} {...props} />
      ) : entry.type === 'asked' ? (
        <AskedLine
          asked={entry}
          drawn={aside_reply(entry, yes, props)}
          agents={props.named}
          time_of={time_of}
          {...(props.actions && { actions: props.actions })}
        />
      ) : (
        <YesRows.Provider value={{ text: entry.text, rows: yes_rows(entry, yes, props) }}>
          <DrawnReplies.Provider value={drawn_of(entry, yes, props)}>
            <AnswerMessage
              answer={entry}
              agents={props.named}
              onOpenCanvas={props.onOpenCanvas}
              stop={props.stop}
              {...(props.actions && { actions: props.actions })}
            />
          </DrawnReplies.Provider>
        </YesRows.Provider>
      )}
    </>
  )
}

const no_steps: readonly never[] = []

type AnswerProps = {
  answer: Answer
  agents: readonly string[]
  onOpenCanvas: (page?: string) => void
  stop: (id: string) => void
  actions?: AgentActions
}

function AnswerMessage({ answer, agents, onOpenCanvas, stop, actions }: AnswerProps) {
  const request = answer.request
  const question = answer.question
  const open_key = (event: KeyboardEvent<HTMLButtonElement>) => event.stopPropagation()
  const steps = answer.steps ?? no_steps
  const drew = answer.canvas_revision !== null
  const unled = useMemo(() => drew && !answer_leads(answer.text ?? ''), [drew, answer.text])
  const [written] = useState(answer.writing === true)
  const said =
    answer.said !== undefined ? (
      <AnswerTrack answer={answer} said={answer.said} time_of={time_of} stop={stop} />
    ) : work_docked(answer) ? null : (
      <AnswerText text={answer.text} />
    )

  return (
    <li
      className="chat__answer"
      data-key={answer.key}
      data-failed={answer.failed}
      data-unread={answer.unread}
      data-writing={answer.writing === true}
      data-work={answer.writing ? (answer.at_work ? 'working' : 'taken') : 'ended'}
      aria-busy={answer.writing === true}
      style={agent_tint(answer.author, agents)}
    >
      {answer.said === undefined && (
        <Fold open={!answer.writing && steps.length > 0}>
          <WorkDone steps={steps} ended_ms={answer.at_ms} time_of={time_of} />
        </Fold>
      )}
      <p className="chat__from">
        <span className="chat__who">
          <AgentDisc name={answer.author} agents={agents} />
          {answer.author ?? 'Agent'}
        </span>
        {!answer.writing && <span className="chat__when">{time_of(answer.at_ms)}</span>}
        {answer.unread && <span className="chat__new">New</span>}
      </p>
      {written ? <Grow>{said}</Grow> : said}
      {question && request !== undefined && actions && (
        <QuestionCard
          question={question}
          author={answer.author ?? 'Agent'}
          agents={agents}
          choose={(choice) => actions.choose(request, question.key, choice)}
        />
      )}
      {unled && (
        <div className="chat__canvas">
          <span className="chat__canvas-text">Revision {answer.canvas_revision}</span>
          <Button
            kind="action"
            className="chat__open"
            onClick={() => onOpenCanvas(answer.canvas_page)}
            onKeyDown={open_key}
          >
            Show on canvas
          </Button>
        </div>
      )}
    </li>
  )
}
