// The board's chat: a column of the person's messages and the agent's answers on the vellum,
// at a reading measure, with the composer at its foot. Each message keeps a receipt of what
// became of it, and an answer that drew on the Agent canvas offers a way there. Words go
// alone unless the person has explicitly attached shapes to the message.
//
// What the agents are doing stands in one place: from when an agent takes a request until its
// answer's first words come, its line stands just above the composer, so the person sees it
// without scrolling. It breathes while the agent thinks and writes out what the agent says it
// is doing; then the answer takes its place in the thread, under the request, and grows there.
// A question the agent asks stays in the thread, where it was asked. A line also stands under
// a recording while it is being heard.

import { MineMessage, time_of } from './chat_mine'
import { agent_tint } from './agent_color'
import { Here } from './agent_presence'
import { AgentDisc } from './agent_disc'
import type { AgentGauges } from '../shared/agent_gauges'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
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
import { row_key, thread_entries, type Answer, type Entry } from './chat_thread'
import { ChatComposer } from './chat_composer'
import { AnswerText } from './chat_message'
import { PlaceWalk } from './place_walk'
import { WorkDone } from './chat_work'
import { AnswerTrack } from './chat_track'
import { ThinkingDial } from './thinking_dial'
import { use_tray_handoff, work_docked, work_split } from './chat_dock'
import { Grow, rise_in } from './motion'
import { AgentsCrew, AgentsStart, QuestionCard, type ChatsToggle } from './chat_agents'
import {
  ChatSwitch,
  ChatsSheet,
  PeopleSwitch,
  room_name,
  room_when,
  type PeopleRoom,
} from './chat_rooms'
import type { AgentActions } from './chat_state'
import { AskedLine } from './chat_asked'
import { icon_newest } from './icons'
import { keyboard_covered_px } from './screen_keyboard'
import { Button } from './button'

export type ChatProps = {
  role: Role
  title: string
  linked: boolean
  online: boolean
  chat: Chat

  // Whether an agent is connected, or null until the board has said.
  present: boolean | null
  read_seq: number | null
  reads: Reads

  // The board's agents now, each with the chat it is in; the chat on screen, on a board with
  // several, and how another is chosen.
  joined: Joined
  lane: string | null
  lane_set: (name: string) => void
  composer: Composer
  composer_props: Parameters<typeof composer_ready>[1]
  onOpenCanvas: (page?: string) => void

  // Stops a request not yet answered.
  stop: (id: string) => void

  // Starts, ends and answers the board's agents. Without it the chat offers none of that.
  actions?: AgentActions
  // What stands after the messages in an agent's chat: a guest's words waiting to be sent on.
  extra?: import('react').ReactNode

  // The thread above the composer shows the message that waits, with its ways on. Where none
  // does, as in an ask's sheet, the composer shows it itself.
  waiting_shown?: boolean

  // The people's chat, on a board with guests: a chat of the list, which no agent hears.
  people?: PeopleRoom

  // One agent's chat alone, as a workflow's Edit panel holds it: what was said with that agent,
  // by its name, and what is for no chat yet since it was opened, such as a message not yet
  // taken; no head, list of chats or agents to start. The panel is its head.
  alone?: Alone
}

export type Alone = { readonly name: string; readonly since_ms: number }

// What the chat on screen holds: its lane's, or one agent's chat alone.
function entries_shown(all: readonly Entry[], lane: string | null, { alone, reads }: ChatProps) {
  if (alone === undefined) return lane_entries(all, lane, reads)

  const { name, since_ms } = alone
  return lane_entries(all, name, reads).filter(
    (entry) => entry.lane === name || (entry.lane === null && entry.at_ms >= since_ms),
  )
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

function Conversation(props: ChatProps) {
  const { chat, composer, lane } = props
  const items = chat.items ?? []
  const { messages, asked } = chat
  const all = thread_entries(items, composer.locals, props.read_seq, messages, props.joined, asked)
  const rooms = chat_rooms(all, props.joined, props.reads)
  const named = chat_named(props.joined, rooms)
  const room = room_open(rooms, lane)
  const shown = entries_shown(all, lane, props)
  const { entries, tray } = work_split(shown, named, props.stop, time_of)
  const waiting = composer.pending?.request_id
  const waiting_shown = entries.some((entry) => entry.type === 'mine' && entry.key === waiting)
  // An answer being written grows in place: the newest words are kept in sight too.
  const last = entries.at(-1)
  const writing = last?.type === 'answer' && last.writing ? last : null
  const growth = writing === null ? 0 : writing.text.length + (writing.status?.length ?? 0)
  const carry = props.alone === undefined ? carry_here(props, room) : null
  const size = entries.length * 100_000 + growth
  const follow = use_follow(size, lane, last?.type === 'answer', carry !== null)
  use_read_away(follow.scroller)
  const root = use_keyboard_inset()
  use_tray_handoff(root, shown.filter(work_docked).map((entry) => entry.key))
  const turned = use_turn(lane)
  const view = { ...props, rooms, room, named }
  const people = props.people
  const in_people = people?.open === true

  return (
    <div className="chat" ref={root}>
      {props.alone === undefined && <ChatHead {...view} />}
      {people?.line}
      <div className="chat__scroll" ref={follow.scroller}>
        {in_people ? (
          people.thread
        ) : (
          <>
            {entries.length === 0 && <ChatNone {...props} />}
            <div className="chat__lane" ref={turned}>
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
      {!in_people && follow.away && <Newest fresh={follow.fresh} press={follow.newest} />}
      {!in_people && <Grow stands>{tray}</Grow>}
      {!in_people && <PlaceWalk turn={`${lane}:${entries.length}`} />}
      <ChatFoot props={{ ...props, waiting_shown }} carry={carry} />
    </div>
  )
}

// What stands under a chat: the people's well, an agent to start that carries the chat on, or
// the composer.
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

// Turned to another chat, what it holds comes in from a little below rather than at once.
function use_turn(lane: string | null) {
  const shown = useRef<HTMLDivElement>(null)
  const was = useRef(lane)
  useLayoutEffect(() => {
    const turned = was.current !== lane
    was.current = lane

    if (turned && shown.current !== null) rise_in(shown.current)
  }, [lane])
  return shown
}

// The chat as it is read: its chats, the one open, and the names its agents are drawn by.
type ViewProps = ChatProps & { rooms: readonly Room[]; room: Room | null; named: readonly string[] }

// An earlier chat, whose agents have all left, is carried on where its field would be, when an
// agent set up on the Mac can be added to it. Elsewhere the field stays.
function carry_here(props: ChatProps, room: Room | null): { chat: string; left: string } | null {
  const { actions, chat, online } = props

  if (room === null || room.here !== null || actions === undefined || !online) return null

  if (chat.denied || (chat.startable.length === 0 && chat.starting === null)) return null

  assert(room.lane.length > 0, 'a chat is named')
  return { chat: room.lane, left: room_name(room) }
}

// How a chat shows in the head and the list: whether its agent is connected, and at work.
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

// The list of chats the head's pill opens, the people's chat first when there is one.
function HeadSheet(props: ViewProps & { close: () => void }) {
  const { rooms, room, named, people, close } = props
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
    />
  )
}

// Who is here, and the say over them, in one line: the open chat in a pill that opens the list
// of chats, and the plus that starts an agent in a new one. What stands in the way of chatting
// is said there instead.
function ChatHead(props: ViewProps) {
  const { chat, rooms, room, named, people } = props
  const standing = standing_text(props)
  const { connected, working } = room_looks(props)
  const news = rooms.reduce((count, one) => count + one.unread, 0)
  const who = (end: ((name: string) => void) | undefined, chats: ChatsToggle) =>
    standing !== null ? (
      <StandingLine standing={standing} />
    ) : people && (people.open || room === null) ? (
      <PeopleSwitch news={news} open={chats.open} toggle={chats.toggle} />
    ) : room === null ? null : (
      <ChatSwitch
        room={room}
        rooms={rooms}
        named={named}
        connected={connected(room)}
        working={working}
        open={chats.open}
        toggle={chats.toggle}
        end={end}
      />
    )
  const sheet = (close: () => void) =>
    (room !== null || people) && <HeadSheet {...props} close={close} />
  const headed =
    chat.crew.length > 0 || rooms.length > 0 || chat.starting !== null || people !== undefined

  return (
    <header className="chat__head">
      <h2 className="visually-hidden">Chat for {props.title}</h2>
      {headed ? (
        <AgentsCrew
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
    </header>
  )
}

// How much an agent has left, where its board says, for the sheet its held name brings up.
function agent_gauges(props: ViewProps, name: string): AgentGauges | null {
  const member = [...props.chat.members].reverse().find((one) => one.label === name)
  return (member && props.chat.gauges[member.id]) ?? null
}

// How hard an agent thinks, where the person may change it while it works: on the sheet its
// held name brings up, over End.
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

// What stands in the way of chatting, in words.
function StandingLine({ standing }: { standing: Standing }) {
  return (
    <p className="chat__standing" role="status" data-present={standing.present}>
      {standing.text}
    </p>
  )
}

// A chat with nothing in it yet says so, and what a first message can carry from this screen.
// A chat with nothing said in it: an agent to start, where none is here, else a line.
function ChatNone(props: ChatProps) {
  const { chat, actions, alone } = props
  const start = alone === undefined && startable_here(props)

  if (start) {
    return <AgentsStart startable={chat.startable} starting={chat.starting} actions={actions!} />
  }

  if (chat.items === null || props.extra) return null

  return <ChatEmpty role={props.role} alone={alone !== undefined} />
}

function ChatEmpty({ role, alone }: { role: Role; alone: boolean }) {
  if (alone) {
    return (
      <div className="chat__empty">
        <p className="chat__empty-title">Nothing said yet.</p>
      </div>
    )
  }

  return (
    <div className="chat__empty">
      <p className="chat__empty-title">Nothing said yet.</p>
      <p>
        {role === 'draw'
          ? 'Draw something, then ask about it. Pictures and voice go along with the words.'
          : 'Ask about what is on the board. A picture goes along with the words.'}
      </p>
    </div>
  )
}

// A phone's chat pulled up gives its head row back to the messages while they are read down, and
// shows it again at the first move up. Words arriving at the newest never move it: those are
// followed from the foot, where the reader is not reading down. The head giving its room, or the
// sheet rising, resizes the thread, and what that moves is not reading.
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

      if (performance.now() - resized_at < 300) return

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

function watch_thread(element: HTMLElement, pin: () => void) {
  const grown = new ResizeObserver(pin)
  // WebKit can clamp the thread while a footer is out of the tree. Equal
  // final heights produce no resize. Restore the bottom before the queued
  // scroll event misidentifies that clamp as the reader moving up.
  const chat = element.parentElement
  assert(chat !== null && chat.classList.contains('chat'), 'a chat holds the thread and footer')
  const swapped = new MutationObserver(pin)
  swapped.observe(chat, { childList: true })
  const lane = element.querySelector('.chat__lane')
  assert(lane !== null, 'a thread holds its lane')
  grown.observe(lane)
  // The tray can rise after the question's last line is already in
  // place. Follow the new bottom as the space for the thread shrinks.
  grown.observe(element)
  return () => {
    swapped.disconnect()
    grown.disconnect()
  }
}

// Keeps the newest message in sight as messages arrive, unless the reader has scrolled back.
// Then it says the reader is away from the newest, whether an answer has come in below since,
// and how to go back there.
function use_follow(count: number, lane: string | null, answered: boolean, carrying: boolean) {
  const scroller = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const [position, move] = useState<'following' | 'detached' | 'fresh'>('following')

  // Another conversation is read from its newest words, wherever the last one was left.
  useLayoutEffect(() => {
    following.current = true
    move('following')
    const chat = scroller.current?.closest<HTMLElement>('.chat')

    if (chat) chat.dataset.reading = 'false'
  }, [lane])
  useEffect(() => {
    const element = scroller.current

    if (element === null) return

    // Only the reader's own move up the thread stops the following. Words that grow under
    // the last line are followed: an answer set in its type after it arrives, a picture loaded.
    let top = element.scrollTop
    const scrolled = () => {
      const gap = element.scrollHeight - element.scrollTop - element.clientHeight

      if (gap < 48) following.current = true
      else if (element.scrollTop < top - 1) following.current = false

      top = element.scrollTop
      if (following.current) move('following')
      else move((was) => was === 'fresh' ? was : 'detached')
    }
    const disconnect = watch_thread(element, () => {
      if (following.current) element.scrollTop = element.scrollHeight
    })
    element.addEventListener('scroll', scrolled, { passive: true })
    return () => {
      disconnect()
      element.removeEventListener('scroll', scrolled)
    }
  }, [])
  // A new conversation, message or carry bar follows in the same commit.
  useLayoutEffect(() => {
    const element = scroller.current
    if (element && following.current) element.scrollTop = element.scrollHeight
  }, [count, lane, carrying])
  useLayoutEffect(() => {
    if (!following.current && answered) move('fresh')
  }, [count, lane])
  const newest = () => {
    const element = scroller.current
    assert(element !== null, 'the way back to the newest is pressed in a chat on screen')
    assert(element.scrollHeight >= element.clientHeight, 'a thread holds at least what it shows')
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    element.scrollTo({ top: element.scrollHeight, behavior: still ? 'auto' : 'smooth' })
  }

  return { scroller, away: position !== 'following', fresh: position === 'fresh', newest }
}

// The way back to the newest message, above the field while the reader is scrolled away from
// it. It says so when an answer has come in below.
function Newest(props: { fresh: boolean; press: () => void }) {
  assert(typeof props.fresh === 'boolean', 'whether an answer waits below is known')
  assert(typeof props.press === 'function', 'the way back can be pressed')
  return (
    <div className="chat__newest-slot">
      <button
        type="button"
        className="chat__newest"
        data-fresh={props.fresh}
        aria-label={props.fresh ? 'New answer, go to newest message' : 'Go to newest message'}
        onClick={props.press}
      >
        {props.fresh && <span>New answer</span>}
        {icon_newest}
      </button>
    </div>
  )
}

// Under this much height left in sight, a chat beside the canvas is too short to read and
// write in: the chat takes the whole width until the keyboard goes.
export const chat_split_height_min_px = 400

// Whether the chat should take the whole width for a keyboard that leaves `visible_px` in sight.
export function chat_cramped(visible_px: number): boolean {
  assert(Number.isFinite(visible_px), 'a visible height is a number')
  return visible_px < chat_split_height_min_px
}

// The part of the screen a keyboard leaves in sight, told to the chat as the inset under it,
// so the composer stays above the keyboard. The page's own size, and every view, stay as
// they were. When too little is left, the chat is marked cramped, and lies over the canvas
// from edge to edge; the canvas keeps its size and camera underneath.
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

// The line at the head of the chat: what stands in the way of chatting, or else whether an agent
// is connected to hear it, which `present` marks. Where several agents have chips, the chips say
// which are connected, and the line speaks only when none is.
type Standing = { text: string; present?: boolean }

// Where no agent is and one set up on the Mac can be started, the chat offers to start it.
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

  if (!props.linked || chat.denied) {
    return { text: 'No agent linked. Link one on the computer to chat here.' }
  }

  // Where there is a chat, its pill says whether its agent is connected.
  if (present === false && props.rooms.length === 0) return { text: 'No agent connected', present }

  return null
}

type EntryProps = ViewProps & { entry: Entry; before: Entry | undefined }

function ChatEntry({ entry, before, ...props }: EntryProps) {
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
        <MineMessage
          mine={entry}
          {...props}
          in_lane={props.lane === null || props.room === null ? [] : props.room.names}
        />
      ) : entry.type === 'asked' ? (
        <AskedLine asked={entry} agents={props.named} time_of={time_of} />
      ) : (
        <AnswerMessage
          answer={entry}
          agents={props.named}
          onOpenCanvas={props.onOpenCanvas}
          stop={props.stop}
          {...(props.actions && { actions: props.actions })}
        />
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
      {!answer.writing && answer.said === undefined && (
        <WorkDone steps={answer.steps ?? no_steps} ended_ms={answer.at_ms} time_of={time_of} />
      )}
      <p className="chat__from">
        <span className="chat__who">
          <AgentDisc name={answer.author} agents={agents} />
          {answer.author ?? 'Agent'}
        </span>
        {!answer.writing && <span className="chat__when">{time_of(answer.at_ms)}</span>}
        {answer.unread && <span className="chat__new">New</span>}
      </p>
      {answer.said !== undefined ? (
        <AnswerTrack answer={answer} said={answer.said} time_of={time_of} stop={stop} />
      ) : work_docked(answer) ? null : (
        <AnswerText text={answer.text} />
      )}
      {question && request !== undefined && actions && (
        <QuestionCard
          question={question}
          author={answer.author ?? 'Agent'}
          agents={agents}
          choose={(choice) => actions.choose(request, question.key, choice)}
        />
      )}
      {answer.canvas_revision !== null && (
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
