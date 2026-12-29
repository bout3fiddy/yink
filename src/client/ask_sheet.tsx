// One ask, opened from Home or a project's page: who has it and where, what it is and where it
// stands, the person's own words, then the work as the chat shows it: the agent's line while it
// works, which opens into its steps and can be stopped, and once answered the steps folded over
// the answer. It opens in its agent's chat on the board, and an answer is ticked checked here,
// which puts the sheet away. The request is read from its board's chat, as the chat reads it,
// and read again as it changes while it is open. Behind the `ask_reply` flag, the chat's own
// composer stands at its foot, so the person answers the agent without going to the board.

import {
  useContext,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MouseEvent,
  type ReactNode,
  type SetStateAction,
} from 'react'
import type { Ask } from '../shared/board_asks'
import type { BoardMember } from '../shared/board_member'
import { board_home_hold } from './board_home_open'
import type { ChatItem, ChatResponse } from '../shared/board_chat'
import { chat_of } from '../shared/board_news'
import { board_label, type BoardSession } from '../shared/board_session'
import { BottomSheet } from './bottom_sheet'
import { chat_fetch, event_stop } from './chat_delivery'
import { chat_open_keep } from './chat_drawer'
import { chat_pin_set } from './chat_pin'
import { createPortal } from 'react-dom'
import { answer_yes, yes_repeats, type YesPicks } from '../shared/answer_yes'
import { AnswerText, SlipText, YesRows } from './chat_message'
import { receipt_words } from './chat_mine'
import { yes_chat, yes_only, type YesThread } from './chat_yes'
import { DrawnReplies, type DrawnReply, type DrawnTold } from './drawn_reply'
import { YesTold, YesWaiting } from './yes_rows'
import { page_carry, place_carry } from './place_arrive'
import { PlaceGo, type Go } from './place_context'
import { answer_seen, chat_lane_keep, use_board_chat } from './chat_state'
import { ChatComposer } from './chat_composer'
import { use_features } from './features_data'
import { use_linked } from './use_linked'
import {
  ask_is_message,
  ask_message_seq,
  ask_item_read,
  ask_key,
  state_words,
  took_words,
} from './home_asks'
import { place_words } from './home_latest'
import { BoardAgents, Here } from './agent_presence'
import { Disc } from './home_work'
import { time_of } from './chat_pane'
import { WorkDone } from './chat_work'
import { work_split } from './chat_dock'
import { thread_entries } from './chat_thread'
import { Grow, open_into_view, use_turn } from './motion'
import { icon_back, icon_done, icon_microphone } from './icons'
import { ask_side_query, use_media } from './use_media'
import { take_named, take_words } from '../shared/take'
import { Button } from './button'


type Props = {
  // The ask open, or null when none is.
  ask: Ask | null
  asks: readonly Ask[]
  list: readonly BoardSession[]
  untickable: (ask: Ask) => boolean
  onOpen: (ask: Ask | null) => void
  onTick: (ask: Ask, checked: boolean) => void
  onChoose: (id: string) => void

  // Turned to from another kind of sheet of the page's panel, which stood just there.
  turned?: boolean
}

export function AskSheet(props: Props) {
  const presence = useContext(BoardAgents)
  return (
    <Here.Provider value={props.ask ? presence[props.ask.board] : undefined}>
      <AskPanel {...props} />
    </Here.Provider>
  )
}

function AskPanel(props: Props) {
  const { ask, asks, list, onOpen } = props
  const asked = ask === null ? null : (asks.find((one) => same(one, ask)) ?? ask)
  const shown = use_shown(asked, use_board_item(asked && { ...asked, by: 'id' }))
  const body = use_sheet_turn(ask === null || shown === null ? null : ask_key(shown.ask))
  const side = use_media(ask_side_query)
  const flags = use_features()
  const reply = flags?.ask_reply === true
  const thumbs = reply && flags.yes_thumbs
  const [yes_at, yes_at_set] = useState<HTMLElement | null>(null)
  const [say, say_set] = useState<DrawnSay | null>(null)
  const [told, told_set] = useState<SheetTold | null>(null)

  if (shown === null) return null

  const { ask: one, read } = shown
  const item = read?.item ?? null
  const answer_told = sheet_told(told, one)
  const rows = thumbs ? yes_place(item?.reply, answer_told, yes_at_set) : null
  const drawn = drawn_place(one, item?.reply, say, answer_told?.drawn ?? null)
  const board = list.find((each) => each.id === one.board)
  const chat_id = one.chat ?? read?.chat ?? null
  const lane = `${one.board} ${one.who ?? ''} ${chat_id ?? ''}`
  // At work as the request was read: as the ask ends its tray stays until the answer is read.
  const at_work = item !== null && item.reply === null && read?.state === 'working'
  const go = board === undefined ? null : go_to_board(props, one.board, list)
  // Where the agent drew for this ask, else where it was asked from.
  const page = item?.canvas_page ?? one.page
  return (
    <div className="ask-sheet">
      <BottomSheet
        name="ask"
        open={ask !== null}
        title={one.title}
        lead={<By ask={one} board={board} onClose={() => onOpen(null)} />}
        line={<StateLine ask={one} hidden={at_work} />}
        close={() => onOpen(null)}
        turned={props.turned}
        foot={
          <AskFoot {...{ all: props, ask, one, item, reply, page, yes_at, say_set, told_set,
            first: read?.response, chat_id, lane }} />
        }
        pull={!side}
      >
        <Grow>
          <div className="ask-sheet__turn" ref={body}>
            {item !== null && <Said item={item} />}
            {item?.question !== undefined && (
              <p className="ask-sheet__question">{item.question.text}</p>
            )}
            {item !== null && at_work && <Work item={item} board={one.board} who={one.who} />}
            <PlaceGo.Provider value={go}>
              {item !== null && at_work && <Drafted item={item} />}
              <YesRows.Provider value={rows}>
                <DrawnReplies.Provider value={drawn}>
                  {item?.reply && <Answered item={item} ended_ms={one.ended_ms ?? one.at_ms} />}
                </DrawnReplies.Provider>
              </YesRows.Provider>
            </PlaceGo.Provider>
          </div>
        </Grow>
        {reply && <Words {...props} ask={one} page={page} />}
      </BottomSheet>
    </div>
  )
}

// Where an answer's questions stand in the sheet: the reply under it, which can send, puts them
// there with their thumbs, and until it does they are read.
type SheetTold = {
  readonly board: string
  readonly key: string
  readonly picks: YesPicks | null
  readonly when: string | null
  readonly drawn: DrawnTold | null
}

const sheet_told = (told: SheetTold | null, ask: Ask): SheetTold | null =>
  told !== null && told.board === ask.board && told.key === answer_key(ask) ? told : null

type AskFootProps = {
  all: Props
  ask: Ask | null
  one: Ask
  item: ChatItem | null
  reply: boolean
  page: string | null
  yes_at: HTMLElement | null
  say_set: (say: DrawnSay | null) => void
  told_set: Dispatch<SetStateAction<SheetTold | null>>
  first: ChatResponse | undefined
  chat_id: string | null
  lane: string
}

function AskFoot(props: AskFootProps) {
  const { all, ask, one, item, reply, page, yes_at, say_set, told_set, first, chat_id, lane } =
    props
  return reply ? (
    <div className="ask-sheet__foot" data-reply="true">
      {ask && (
        <Reply key={lane} {...all} {...{ yes_at, say_set, told_set, first, chat_id }}
          ask={one} claim={item?.claim ?? null} />
      )}
    </div>
  ) : (
    <Foot {...all} ask={one} page={page} />
  )
}

function yes_place(
  text: string | null | undefined,
  told: SheetTold | null,
  at: (element: HTMLElement | null) => void,
) {
  const yes = text ? answer_yes(text) : null

  if (!text || yes === null) return null

  const plain = told !== null && told.drawn === null
  const rows = (
    <div className="ask-sheet__yes">
      <div ref={at} />
      {(told !== null || !yes_repeats(yes, text)) && (
        <YesTold asks={yes.asks} picks={plain ? told.picks : null}
          when={plain ? told.when : null} />
      )}
    </div>
  )
  return { text, rows }
}

// What a visual of the answer may do in the sheet: send its reply by the field under it, while
// that field's chat still waits for one.
type DrawnSay = { readonly key: string; readonly send: NonNullable<DrawnReply['send']> }

function drawn_place(
  ask: Ask, text: string | null | undefined, say: DrawnSay | null, told: DrawnTold | null,
): DrawnReply | null {
  if (!text) return null

  const key = answer_key(ask)
  const send = say?.key === key ? say.send : null
  const at = send ? 'waits' : told !== null ? 'told' : 'closed'
  return { text, key, session: ask.board, at, told, send }
}

type Shown = { ask: Ask; read: SheetItem | null | undefined }

// What the sheet shows: the ask open, and its request once read. Turned to another ask while
// it stands open, it goes on showing the one it had until the other's request is read, and
// only then turns to it: it is never empty between the two. Put away, it keeps the last.
function use_shown(asked: Ask | null, read: SheetItem | null | undefined): Shown | null {
  const shown = useRef<Shown | null>(null)
  const open = useRef(false)
  const was = shown.current
  const reading = asked !== null && was !== null && !same(asked, was.ask) && read === undefined
  const held = open.current && reading && Boolean(was?.read)
  open.current = asked !== null

  if (asked !== null && !held) shown.current = { ask: asked, read }

  return shown.current
}

// How often what a sheet shows has turned to another while it stood open (another ask, to-do or
// workflow, or another kind of sheet: whatever `on` names), and whether what it shows now came
// so. Opened afresh, it did not: `on` is null while the sheet is put away.
export function use_sheet_turns(on: string | null) {
  const at = useRef({ on, turns: 0, turned: false })
  const { on: was, turns } = at.current

  if (was !== on) {
    const turned = was !== null && on !== null
    at.current = { on, turns: turned ? turns + 1 : turns, turned }
  }

  return at.current
}

// Turned to another of what it shows while it stands open, the sheet stands and what the
// returned ref holds rises in, as the chat's words do turning to another chat; opened afresh it
// comes in as a sheet does, and nothing rises.
export function use_sheet_turn(on: string | null) {
  return use_turn(use_sheet_turns(on).turns)
}

// A comment in the answer names a place on the board, and there is no canvas here: a press puts
// the sheet away, opens the board with its chat closed, and the board goes to the place.
function go_to_board({ onOpen, onChoose }: Props, own: string, list: Props['list']): Go {
  return (place) => {
    const board = place.board ?? own

    if (!list.some((each) => each.id === board)) return 'no_board'

    onOpen(null)
    chat_open_keep('draw', false)
    place_carry(board, place)
    board_home_hold(board)
    onChoose(board)
    return 'went'
  }
}

const same = (a: Ask, b: Ask) => a.board === b.board && a.id === b.id

const no_steps: readonly never[] = []

// While the agent works: the chat's own tray, as the chat shows it above its composer, with
// this one request in it: what the agent is doing now, who and how many steps, the caret that
// opens its steps, and Stop. The same code the chat runs, from the request as the chat reads it:
// an ask's, a workflow run's, or what was sent from a workflow's sheet.
type WorkProps = { item: ChatItem; board: string; who: string | null }

export function Work({ item, board, who }: WorkProps) {
  const entries = thread_entries([item], [], null)
  const agents = who === null ? [] : [who]
  const stop = (id: string) => void event_stop(board, id).catch(() => false)
  return (
    <div className="ask-sheet__work" onClickCapture={follow_open}>
      {work_split(entries, agents, stop, time_of).tray}
    </div>
  )
}

// What the agent has written so far, while it works.
export function Drafted({ item }: { item: ChatItem }) {
  if (!item.draft) return null

  return (
    <div className="ask-sheet__answer">
      <AnswerText text={item.draft} />
    </div>
  )
}

// Once answered: its steps folded to a count, which opens, over the answer, as the chat has it.
export function Answered({ item, ended_ms }: { item: ChatItem; ended_ms: number }) {
  if (!item.reply) return null

  return (
    <div className="ask-sheet__answer">
      <WorkDone
        steps={item.steps ?? no_steps}
        ended_ms={item.answered_at_ms ?? ended_ms}
        time_of={time_of}
      />
      <AnswerText text={item.reply} />
    </div>
  )
}

// What the row opens stays in sight, as a project opened in the list of boards does: the steps
// opened under the panel's edge and the person scrolled for them. A press on a shut caret or
// count follows the row's foot into view while it grows.
function follow_open(event: MouseEvent<HTMLDivElement>) {
  const press = (event.target as Element).closest('[aria-expanded="false"]')
  const row = press?.closest<HTMLElement>('.chat__task')

  if (row) open_into_view(row)
}

// The answer may arrive in the sheet before Home knows it ended. Take its place and chat
// from the same response as the words. Reading leaves the person's Checked action separate.
// `state` is the ask's as it was read in.
type SheetItem = {
  board: string
  item: ChatItem
  chat: string | null
  response: ChatResponse
  state: string | null
}

function use_answer_seen(shown: SheetItem | null) {
  useEffect(() => {
    if (!shown?.item.reply || shown.item.answer_seq === null) return

    const { board, chat } = shown
    const seq = shown.item.answer_seq
    const seen = () => answer_seen(board, seq, chat)

    if (!document.hidden) return seen()

    document.addEventListener('visibilitychange', seen, { once: true })
    return () => document.removeEventListener('visibilitychange', seen)
  }, [shown])
}

// The request as its board's chat has it, once read: undefined until then, and null when the
// board has no such request, or no agent to chat with now. It is found by its id, as an ask
// names it, or by its request id, as a workflow's run or a message sent from a sheet names it.
// Until it is answered the board is asked to hold each question until the chat changes, so its
// steps arrive as the chat's do. Read again as its state changes, it stays as it was until
// the new read arrives: the sheet never goes blank between the two.
export type ItemAsked = {
  readonly board: string
  readonly id: string
  readonly by: 'id' | 'request'

  // Read again from the start when this changes, as an ask's state does.
  readonly state: string | null
}

function item_found(chat: ChatResponse, asked: ItemAsked): ChatItem | null | undefined {
  if (asked.by === 'id') return ask_item_read(chat, asked.id)

  if (chat.items === null) return undefined

  return chat.items.find((one) => one.request_id === asked.id) ?? null
}

export function use_board_item(asked: ItemAsked | null): SheetItem | null | undefined {
  const [loaded, loaded_set] = useState<{ of: string; item: SheetItem | null } | null>(null)
  const board = asked?.board ?? null
  const id = asked?.id ?? null
  const by = asked?.by ?? 'id'
  const state = asked?.state ?? null
  const of = `${board} ${by} ${id}`
  useEffect(() => {
    if (board === null || id === null) return

    const gone = new AbortController()
    const of = `${board} ${by} ${id}`
    const show = (item: SheetItem | null, kept = false) =>
      loaded_set((was) => (kept && was?.of === of ? was : { of, item }))
    void item_follow({ board, id, by, state }, gone.signal, show)
    return () => gone.abort()
  }, [board, id, by, state])
  const shown = id !== null && loaded?.of === of ? loaded.item : undefined
  use_answer_seen(by === 'id' ? (shown ?? null) : null)
  return shown
}

// `kept`: what is shown of the same request stays, if anything is.
type ItemShow = (item: SheetItem | null, kept?: boolean) => void

// A test may answer the reads, and end the waits.
type ItemReads = { read: typeof chat_fetch; wait: (ms: number) => Promise<void> }

const item_reads: ItemReads = {
  read: chat_fetch,
  wait: (ms) => new Promise((done) => window.setTimeout(done, ms)),
}

export async function item_follow(
  asked: ItemAsked, gone: AbortSignal, show: ItemShow, { read, wait } = item_reads,
) {
  const { board } = asked
  let since: number | null = null
  for (let round = 0; round < item_rounds_max && !gone.aborted; round++) {
    const began_ms = performance.now()
    const chat: Awaited<ReturnType<typeof chat_fetch>> = await read(board, since, gone).catch(
      () => null,
    )

    if (gone.aborted) return

    if (chat === null || 'denied' in chat) {
      // No agent to chat with there: there is nothing to read.
      if (since === null && chat !== null) return show(null)

      // Not answered, as when a phone comes back before its line does: the sheet opens on what
      // it has, and asks again until it is.
      if (since === null) show(null, true)
      await wait(item_retry_ms)
      continue
    }

    const found = item_found(chat, asked)

    // Nothing new. A board with no room to hold the question says so at once: the next waits.
    if (found === undefined) {
      const left_ms = item_retry_ms - (performance.now() - began_ms)
      if (left_ms > 0) await wait(left_ms)
      continue
    }

    const chat_id = found && chat_of(chat.members ?? [], found.claim, found.text)

    if (found !== null || asked.by === 'id') {
      show(found && { board, item: found, chat: chat_id, response: chat, state: asked.state })
    }

    // An ask that is not there is gone; a request not there yet may come.
    if ((found === null && asked.by === 'id') || found?.reply) return

    since = chat.changes_count
  }
}

// A held question ends when the chat changes or its time runs out; this many are asked at most
// while one sheet stays open, and after a refusal the next waits a little.
const item_rounds_max = 10_000
const item_retry_ms = 3_000

// Whose it is and where: the agent's disc, "Fern in Board UX, Home Page", and the way out.
function By({ ask, board, onClose }: { ask: Ask; board?: BoardSession; onClose: () => void }) {
  const where = place_words(board, ask.page_name) || 'A board'
  return (
    <SheetBy
      mark={<Disc who={ask.who} board={ask.board} />}
      words={ask.who === null ? where : `${ask.who} in ${where}`}
      onClose={onClose}
    />
  )
}

type ByProps = { mark?: ReactNode; back?: () => void; words: string; onClose: () => void }

// Over a sheet's title: what it is of, a mark before it (an agent's disc, or the way back), and
// the cross that puts the sheet away. An ask's sheet and a workflow's.
export function SheetBy({ mark, back, words, onClose }: ByProps) {
  return (
    <div className="ask-sheet__by">
      {back !== undefined && (
        <Button kind="disc" aria-label="Back" title="Back" onClick={back}>
          {icon_back}
        </Button>
      )}
      {mark}
      <span>{words}</span>
      <Button kind="close" className="ask-sheet__close" aria-label="Close" onClick={onClose} />
    </div>
  )
}

// Where it stands, in its colour, and how long it took. While the agent works its tray says
// so, and the line keeps its room unseen: nothing under it moves as the work turns to the answer.
function StateLine({ ask, hidden }: { ask: Ask; hidden: boolean }) {
  const took =
    ask.ended_ms === null || ask_is_message(ask) ? null : took_words(ask.at_ms, ask.ended_ms)
  return (
    <span
      className="ask-sheet__state"
      data-state={ask.state}
      data-hidden={hidden || undefined}
      aria-hidden={hidden || undefined}
    >
      <b>
        {ask.state === 'working' ? <span className="work__dot" aria-hidden="true" /> : icon_done}
        {state_words[ask.state]}
      </b>
      {took !== null && <span>answered {took}</span>}
    </span>
  )
}

// What the person said, as their chat shows it: spoken, with the microphone beside it, and
// for takes the words typed under them.
function Said({ item }: { item: ChatItem }) {
  // A workflow's run: the workflow asked, not the person. Its name, never its recipe as theirs.
  if (item.workflow !== undefined) {
    return (
      <div className="ask-sheet__said" data-place="workflow-mark">
        <p>Workflow {item.workflow.name}</p>
      </div>
    )
  }

  const recorded = item.voiced !== undefined &&
    item.heard !== undefined &&
    item.heard !== item.takes_heard
  const takes = item.takes_heard ??
    (item.voiced === undefined && item.text !== null && take_named(item.text) !== null
      ? item.heard
      : undefined)

  if (!recorded && takes === undefined && item.text === null) return null

  const typed = item.text !== null && take_named(item.text) !== null ? take_words(item.text) : ''
  return (
    <div className="ask-sheet__said">
      {recorded && <span aria-label="Said">{icon_microphone}</span>}
      {recorded && <p>{item.heard}</p>}
      {takes !== undefined && !recorded && <span aria-label="Said">{icon_microphone}</span>}
      {takes !== undefined && <p>{takes}</p>}
      {!recorded && takes === undefined && <SlipText text={item.text!} />}
      {(recorded || takes !== undefined) && typed !== '' && <p>{typed}</p>}
    </div>
  )
}

// Open in its agent's chat, on the board; and for an answer, ticked checked, which puts the
// sheet away, or the tick taken back.
type FootProps = Props & { ask: Ask; page: string | null }

function use_foot(props: FootProps) {
  const { ask, list, page, untickable, onTick, onOpen } = props
  const ticked = untickable(ask)
  const open = () => {
    const board = list.find((each) => each.id === ask.board)
    const title = board === undefined ? 'Scratch pad' : board_label(board)
    onOpen(null)

    if (ask.chat !== null) chat_lane_keep(ask.board, ask.chat)
    else if (ask.who !== null) chat_lane_keep(ask.board, ask.who)

    // Keep the ask's page ready if the person taps the chat's board link, without leaving
    // Home or the project page behind the drawer.
    page_carry(ask.board, page)
    chat_pin_set(ask.board, title, true)
    chat_open_keep('draw', true)
  }
  const tick = () => {
    onTick(ask, !ticked)

    if (!ticked) onOpen(null)
  }
  return { open, tick, ticked, checkable: ask.state === 'check' || ticked }
}

function Foot(props: FootProps) {
  const { open, tick, ticked, checkable } = use_foot(props)
  return (
    <div className="ask-sheet__foot">
      <Button kind="pill-quiet" className="ask-sheet__pill" onClick={open}>
        Open in chat
      </Button>
      {checkable && (
        <Button kind="pill" className="ask-sheet__pill" aria-pressed={ticked} onClick={tick}>
          {icon_done}
          Checked
        </Button>
      )}
    </div>
  )
}

// With the reply, the same two are words after what the sheet says, under the answer they are
// about, and only the composer stands at its foot, as in the chat: a short screen keeps its
// room for the ask, where the steps opened under the words.
function Words(props: FootProps) {
  const { open, tick, ticked, checkable } = use_foot(props)
  return (
    <div className="ask-sheet__words">
      <Button kind="quiet" onClick={open}>
        Open in chat
      </Button>
      {checkable && (
        <Button kind="action" aria-pressed={ticked} onClick={tick}>
          {icon_done}
          Checked
        </Button>
      )}
    </div>
  )
}

// Words for the ask's agent, in the chat's own composer, from its board's own chat: the draft
// is the one that chat keeps, and what is sent goes as the chat sends it, to this agent. Sent
// while it works, the words steer it; after its answer, they are a new ask, and the sheet turns
// to it once Home has it. It reads the board's chat only while the sheet is open, not as it goes
// down. The chat is turned to the agent before it is read, as Open in chat
// turns it; with the agent gone from the board, nothing is sent to another in its place. An ask
// no agent has taken yet is answered as its chat would send it, to the board's one agent; on a
// board of several, there is no telling which, and the chat is the place for it.
type ReplyProps = Props & { ask: Ask; first?: ChatResponse } & {
  claim: BoardMember | null
  yes_at: HTMLElement | null
  say_set: (say: DrawnSay | null) => void
  told_set: Dispatch<SetStateAction<SheetTold | null>>
  chat_id: string | null
}

function Reply({
  ask,
  claim,
  asks,
  onOpen,
  first,
  yes_at,
  say_set,
  told_set,
  chat_id,
}: ReplyProps) {
  const { who, who_id } = ask
  const lane_name = chat_id ?? who
  useState(() => lane_name !== null && chat_lane_keep(ask.board, lane_name))
  const linked = use_linked(ask.board)
  const chat = { session: ask.board, linked, online: true, editor: null, viewing: false }
  const talk = use_board_chat({ ...chat, first }, 'sheet')
  const only = talk.joined.length === 1 ? talk.joined[0]!.label : null
  const to = talk.lane ?? only
  // The ask's words go to the agent the chat says has it now, told apart by its id, so a new
  // agent of the same name does not take them; gone from the chat, no reply goes there. An ask
  // no agent has taken yet is answered as its chat would send it, to the board's one agent.
  const held = claim ?? (who === null ? null : { id: who_id ?? '', label: who })
  const talker = held?.label ?? null
  const gone =
    held !== null &&
    !talk.joined.some((one) => (held.id === '' ? one.label === held.label : one.id === held.id))
  const lone = held === null && only !== null && to === only
  use_turn_to_sent(talk, ask.board, asks, onOpen, only !== null)
  const yes = talk.chat.items === null ? null : yes_chat(talk.chat, talk.composer.locals, talk.lane)
  use_told(ask, yes, told_set)
  use_say(talk.composer.say, ask, yes?.open ?? null, say_set, (held !== null && !gone) || lone)

  if (talk.chat.items === null) return null

  // The sheet already knows whose reply it is. Let a person discard a
  // waiting message even if status stalls. A new send still needs the link.
  if (!linked && !talk.composer.pending) return null

  if (who === null && (only === null || to !== only)) return null

  if (gone) {
    return (
      <p className="ask-sheet__gone" role="status">
        {talker} has left this chat
      </p>
    )
  }

  const { composer } = talk
  const open = yes === null ? null : yes.open
  const waits = open !== null && open.key === answer_key(ask)
  return (
    <>
      {yes_at !== null &&
        waits &&
        open.drawn === undefined &&
        createPortal(<YesWaiting session={ask.board} open={open} send={composer.yes} />, yes_at)}
      <ChatComposer
        role="draw"
        title=""
        linked={linked}
        online
        threadless
        {...talk}
        onOpenCanvas={no_canvas}
      />
    </>
  )
}

function use_told(
  ask: Ask, yes: YesThread | null, told_set: Dispatch<SetStateAction<SheetTold | null>>,
) {
  const key = answer_key(ask)
  const told = yes === null ? undefined : yes.told.get(key)
  const alone =
    told !== undefined && yes !== null && yes_only(told.by, yes.rest.get(told.by.key))
  const time = told === undefined ? null : `You, ${receipt_words(told.by)}`
  const next: SheetTold | null = told === undefined || time === null
    ? null
    : {
        board: ask.board,
        key,
        picks: told.picks,
        when: alone ? time : null,
        drawn: told.drawn ? { ...told.drawn, when: time } : null,
      }
  useEffect(() => {
    told_set((was) => (same_told(was, next) ? was : next))
  })
  useEffect(() => () => told_set(null), [told_set])
}

function same_told(a: SheetTold | null, b: SheetTold | null): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  if (a.board !== b.board || a.key !== b.key || a.when !== b.when) return false
  if (a.drawn?.ask !== b.drawn?.ask || a.drawn?.said !== b.drawn?.said) return false
  if (a.drawn?.when !== b.drawn?.when) return false
  const [one, two] = [a.picks, b.picks]
  if (one === two) return true
  if (one === null || two === null) return false
  return one.length === two.length && one.every((pick, at) => pick === two[at])
}

// Lends the answer above the field its Send, while its visual's questions wait.
function use_say(
  say: NonNullable<DrawnReply['send']>,
  ask: Ask,
  open: YesThread['open'],
  say_set: (say: DrawnSay | null) => void,
  present: boolean,
) {
  const builds = use_features()?.chat_builds === true
  const latest = useRef(say)
  latest.current = say
  const key = answer_key(ask)
  const waits =
    present && builds && open !== null && open.key === key && open.drawn !== undefined
  useEffect(() => {
    say_set(waits ? { key, send: (question, said) => latest.current(question, said) } : null)
    return () => say_set(null)
  }, [waits, key, say_set])
}

const no_canvas = () => undefined

// The key the chat's thread gives this ask's answer (chat_thread.ts).
const answer_key = (ask: Ask) => {
  const seq = ask_message_seq(ask)
  return seq === null ? `${ask.id}:answer` : `agent:${seq}`
}

type SheetTarget = { phase: 'visible' } | { phase: 'retargeting'; request: string }

// Once a message sent from the sheet is a request its board's chat holds, and Home lists it as
// an ask that can be answered in turn, the sheet turns to that ask: one an agent has taken, or
// any on a board of one agent.
function use_turn_to_sent(
  talk: ReturnType<typeof use_board_chat>,
  board: string,
  asks: readonly Ask[],
  onOpen: (ask: Ask | null) => void,
  alone: boolean,
) {
  const target = useRef<SheetTarget>({ phase: 'visible' })
  const pending = talk.composer.pending?.request_id ?? null
  const { items } = talk.chat
  useEffect(() => {
    if (pending !== null) target.current = { phase: 'retargeting', request: pending }
  }, [pending])
  useEffect(() => {
    const sent = target.current
    if (sent.phase === 'visible' || items === null) return
    const item = items.find((one) => one.request_id === sent.request)
    const next = asks.find((one) => one.board === board && one.id === item?.id)

    if (item === undefined || next === undefined || (next.who === null && !alone)) return

    target.current = { phase: 'visible' }
    onOpen(next)
  }, [items, asks, board, onOpen, alone])
}
