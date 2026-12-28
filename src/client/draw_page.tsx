// The iPad edits the shared scene. Camera and drawing view choices are local to this screen.
import { BoardPages, page_opening_install } from './board_pages_view'
import { DataFeedProvider } from './data_feed'
import { LiveProvider } from './live_board'
import { DataNavOverlay } from './data_widgets'
import { SketchLayer } from './sketch_layer'
import { BoardScripts } from './board_scripts'
import { ScriptsLayer } from './scripts_layer'
import { use_steady_online } from './steady_online'
import { useRef } from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { DefaultSizeStyle, useValue, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { AgentMarks } from './agent_marks'
import { AgentMarksLayer } from './agent_marks_layer'
import { use_canvas_open } from './canvas_open'
import { page_carry, place_carry, use_place_arrive } from './place_arrive'
import { PlaceGo, type Go } from './place_context'
import { chat_lowered, PlaceWash, use_place_go } from './place_go'
import { local_editor, use_board_store } from './board_store'
import { BoardPair } from './board_pair'
import { hidden_frames_install } from './hidden_frames'
import { exports_start } from './stage_mount'
import { OpenFailure, StageOpening, StagePreview, use_stage_preview } from './stage_preview'
import { ChatButton, ChatDrawer, chat_drawer_id, drawer_keys } from './chat_drawer'
import { use_chat_ahead } from './chat_ahead'
import { ChatPane } from './chat_pane'
import { chat_named, chat_rooms, type Room } from './chat_lanes'
import { chat_start_follow, reads_stored, use_board_chat, type StartsOn } from './chat_state'
import { thread_entries } from './chat_thread'
import { board_origin_label, global_chats_build } from './global_chats'
import type { SessionsState } from './board_sessions'
import { board_default_id, board_label } from '../shared/board_session'
import { use_latest_while } from './home_latest'
import { request_page } from './page_in_front'
import { Lasso, LassoTool } from './lasso'
import { LassoLayer } from './lasso_layer'
import { use_linked, use_linked_known } from './use_linked'
import { native_history_install, revert_request } from './native_history'
import { native_ink_scope_install } from './native_ink_scope'
import { NativeViewChoice, NativeViews } from './native_view_choice'
import { Notice, use_notice } from './notice'
import { Presence } from './motion'
import { canvas_paper_install } from './canvas_paper'
import { canvas_pictures_install, picture_paste } from './canvas_pictures'
import { eraser_ink_first_install } from './eraser_ink_first'
import { removal_repaint_install } from './removal_repaint'
import { icon_invite, icon_offline } from './icons'
import { use_line_blocked } from './line_notice'
import { Downloads } from './download_sheet'
import { finger_board_install } from './finger_board'
import { pencil_seen, pencil_watch_install, touch_screen } from './finger'
import { pencil_chat_boundary, pencil_contact_install } from './pencil_contact'
import { pencil_tools } from './pencil_selection'
import { Surface } from './surface'
import { view_render_expect, view_render_install } from './view_render_batches'
import { view_keep_install } from './view_keep'
import { canvas_middle_install } from './canvas_middle'
import { after_paint } from './after_paint'
import { pen_ink_set, pointer_tool, ToolStrip } from './tool_strip'
import { ChatScopeHost, TalkBoard, TalkMarks, TalkStrip, type TalkBoardValue } from './talk_board'
import { TakeWatch, TakeWatched } from './talk_watch'
import { TalkTake } from './talk_take'
import { TalkThreads } from './talk_threads'
import type { ChatScope } from './chat_scope'
import { use_auto_board, use_auto_chat, use_chat_scope } from './use_auto_send'
import { UndoLog } from './undo_log'
import { UndoLogPanel, use_undo_log } from './undo_log_panel'
import { follow_page_turned } from './follow_bindings'
import { page_holds } from './page_hold'
import { page_turned_by_hand } from './agent_open'
import { BoardHome } from './board_home'
import { board_home_close, board_home_set, use_board_home } from './board_home_open'
import { use_media } from './use_media'
import { use_follow_page } from './follow_page'
import { use_features } from './features_data'
import { use_board_menu } from './board_menu'
import { use_board_multiplayer } from './multiplayer_data'
import { GuestAsks, GuestsStone, InviteSheet, people_room } from './multiplayer_owner'
import type { PeopleRoom } from './chat_rooms'

// Hidden local tabs still answer agent image requests. Install only once, when
// the canvas module arrives, leaving Home's initial bundle free of the editor.
if (local_editor) hidden_frames_install()

export type ActiveCanvas = {
  session: string
  ready: boolean
  editor: Editor | null
  linked: boolean
  online: boolean
  marks: AgentMarks
  talk_board: TalkBoardValue
  extra?: (agents: readonly string[]) => import('react').ReactNode
  people?: PeopleRoom
  open_canvas: (page?: string) => void
}

type DrawProps = {
  session: string
  title: string
  started_ms: number | null
  chat_open: boolean
  set_open: (open: boolean) => void
  shared_scope: ChatScope | null
  onCanvas: (next: ActiveCanvas | null) => void
}

// The board canvas, keyed by board so switching boards replaces only the canvas while the
// app-level chat stays mounted across boards, Home, and project pages.
export function DrawPage(props: DrawProps) {
  return <DrawBoard key={`board:${props.session}`} {...props} />
}

export type DrawChatHostProps = {
  board_session: string | null
  board_title: string | null
  chat_session: string
  chat_title: string
  chat_open: boolean
  set_open: (open: boolean) => void
  on_select_chat: (board: string, title: string, lane: string | null) => void
  on_go_board: (board: string) => void
  on_go_place: (board: string) => void
  sessions: SessionsState
  canvas: ActiveCanvas | null
  onScope: (scope: ChatScope | null) => void
}

export function DrawChatHost(props: DrawChatHostProps) {
  const {
    board_session,
    chat_session,
    chat_title,
    chat_open,
    set_open,
    on_select_chat,
    on_go_board,
    on_go_place,
    sessions,
  } = props
  const chat_scope = use_chat_scope(chat_session)
  const same_board = board_session !== null && chat_session === board_session
  const { onScope } = props
  useEffect(() => {
    onScope(same_board ? chat_scope : null)
  }, [onScope, same_board, chat_scope])
  useEffect(() => () => onScope(null), [onScope])
  const ready_canvas = same_board && props.canvas?.session === chat_session ? props.canvas : null
  const active =
    board_session !== null && props.canvas?.session === board_session ? props.canvas : null
  const board_ready = active?.ready ?? false
  const { ahead, select } = use_chat_ahead(chat_session, chat_open, on_select_chat)
  const chat_linked = use_linked_known(chat_session) ?? ahead?.linked ?? null
  const [slot, slot_set] = useState<HTMLElement | null>(null)
  const turned_in = use_turned_in(chat_session, chat_open)
  const viewing_page = !same_board && active?.editor ? request_page(active.editor) : undefined
  const viewing_context =
    !same_board && board_session !== null
      ? { board: board_session, ...(viewing_page !== undefined && { page: viewing_page }) }
      : undefined
  const chat = {
    session: chat_session,
    linked: chat_linked === true,
    linked_asking: chat_linked === null,
    first: ahead?.chat ?? undefined,
    online: same_board ? (ready_canvas?.online ?? true) : true,
    editor: ready_canvas?.editor ?? null,
    viewing: chat_open,
    viewing_context,
  }
  const boards = sessions.list ?? []
  const origin = board_origin_label(chat_session, boards, sessions.projects)
  const other_board = !same_board
    ? { origin, onGoBoard: () => on_go_board(chat_session) }
    : undefined
  return (
    <TalkBoard.Provider value={ready_canvas?.talk_board ?? null}>
      <ChatScopeHost.Provider value={chat_scope}>
        <DrawChat
          key={`chat:${chat_session}`}
          chat={chat}
          board_session={board_session}
          board_ready={board_ready}
          canvas={ready_canvas}
          shown_editor={active?.editor ?? null}
          title={chat_title}
          other_board={other_board}
          sessions={sessions}
          onSelectChat={select}
          onGoPlace={on_go_place}
          setOpen={set_open}
          slot={slot}
          turned_in={turned_in}
        />
        <ChatDrawer role="draw" open={chat_open} onClose={() => set_open(false)} slot={slot_set} />
      </ChatScopeHost.Provider></TalkBoard.Provider>
  )
}

// Whether the open chat has just turned to another board's: the drawer stands, and what it
// holds rises in.
function use_turned_in(session: string, open: boolean): boolean {
  const was = useRef({ session, open })
  useEffect(() => void (was.current = { session, open }), [session, open])
  return open && was.current.open && was.current.session !== session
}

type BoardProps = DrawProps

function DrawBoard(props: BoardProps) {
  const [problem, fail] = useState('')
  return problem ? <OpenFailure text={problem} /> : <DrawSession {...props} fail={fail} />
}

function use_report_canvas(onCanvas: BoardProps['onCanvas'], value: ActiveCanvas) {
  const {
    session, ready, editor, linked, online, marks, talk_board, extra, people, open_canvas,
  } = value
  useEffect(() => {
    onCanvas({
      session, ready, editor, linked, online, marks, talk_board, extra, people, open_canvas,
    })
  }, [
    onCanvas, session, ready, editor, linked, online, marks, talk_board, extra, people, open_canvas,
  ])
  useEffect(() => () => onCanvas(null), [onCanvas])
}

type SessionProps = BoardProps & { fail: (s: string) => void }
function DrawSession(props: SessionProps) {
  const { session, title, started_ms, chat_open, set_open, shared_scope, onCanvas, fail } = props
  const board = use_board_store('draw', session)
  const linked = use_linked(session)
  const [editor, editor_set] = useState<Editor | null>(null)
  const synced = board.status === 'synced-remote'
  const online = use_steady_online(synced && board.connectionStatus !== 'offline') && synced
  const blocked = use_line_blocked() !== null
  use_follow_page(session, editor)
  const [notice, notice_show] = use_notice()
  const { views, log, lasso, marks, scripts } = use_draw_stores(session)
  const preview = use_exports(session, editor, views, online, fail)
  const logging = use_undo_log(log, editor, online)
  const mount = use_draw_mount(session, started_ms, views, notice_show, editor_set, log)
  const { take, talk_board } = use_board_talk(
    session, editor, chat_open, notice_show, set_open, shared_scope,
  )
  const open_canvas = use_canvas_open(session, editor, chat_open, set_open)
  const mp = use_draw_multiplayer(session, title)
  use_place_from_home(session, editor, notice_show)
  const ready = board.status !== 'loading' && board.status !== 'error'
  use_report_canvas(onCanvas, {
    session, ready, editor, linked, online, marks, talk_board,
    extra: mp.chat_extra, people: mp.people, open_canvas,
  })
  if (board.status === 'loading') return <StageOpening url={preview} failed={fail} />
  if (board.status === 'error') {
    return <Notice text="The board is not answering. Start it on your computer, then reload." />
  }
  view_render_expect(board.store, views)

  const pages = { session, title, started_ms }
  const paste = async () => { if (editor) await picture_paste(editor, session, notice_show) }
  const lasso_press = () => { if (editor) lasso.toggle(editor) }
  return (
    <TalkBoard.Provider value={talk_board}>
      <DataFeedProvider editor={editor} session={session}>
        <LiveProvider editor={editor} key={session}>
          <DrawSurface
            session={session}
            notice={notice_show}
            store={board.store}
            editor={editor}
            mount={mount}
            paste={paste}
            lasso_press={lasso_press}
            lasso={lasso}
            take={take}
            marks={marks}
            scripts={scripts}
            views={views}
          />
        </LiveProvider>
      </DataFeedProvider>
      <Presence show={preview !== ''}>{preview && <StagePreview url={preview} />}</Presence>
      {editor && <BoardPlaces {...pages} editor={editor} onChat={set_open} />}
      {editor && <Downloads key={session} editor={editor} session={session} />}
      <Presence show={notice !== ''}><Notice floating text={notice} /></Presence>
      {logging && <UndoLogPanel log={log} />}
      {mp.overlay}
      <Presence show={!linked && !online && !blocked}>{lost_notice}</Presence>
    </TalkBoard.Provider>
  )
}

// A comment pressed in an answer on Home: this board goes to its place, and the other devices
// follow to the page.
function use_place_from_home(
  session: string,
  editor: Editor | null,
  notice_show: (text: string) => void,
) {
  use_place_arrive(
    session,
    editor,
    (arrived) => follow_page_turned(session, arrived),
    () => notice_show('That is not on the board now'),
  )
}

type PlacesProps = {
  editor: Editor
  session: string
  title: string
  started_ms: number | null
  onChat: (open: boolean) => void
}

// The board's home, from its name in the top strip, and the box of its files and pages, which
// the home opens on its files.
function BoardPlaces({ editor, session, title, started_ms, onChat }: PlacesProps) {
  const [files_asked, files_asked_set] = useState(false)
  const files_answered = useCallback(() => files_asked_set(false), [])
  const onTurn = () => page_turned(session, editor)
  const pages = { editor, session, title, started_ms, onTurn }
  return (
    <>
      <BoardPages {...pages} stone={local_editor} asked={files_asked} onAsked={files_answered} />
      <BoardHome
        editor={editor}
        session={session}
        title={title}
        onChat={() => onChat(true)}
        onFiles={() => files_asked_set(true)}
      />
    </>
  )
}

// A page turned to here by hand: the other devices follow, and the chat turns to its agent.
function page_turned(session: string, editor: Editor) {
  follow_page_turned(session, editor)
  page_turned_by_hand(session, editor.getCurrentPageId())
}

const draw_tools = [...pencil_tools, LassoTool]

function DrawSurface(props: {
  session: string
  notice: (message: string) => void
  store: Parameters<typeof Surface>[0]['store']
  editor: Editor | null
  mount: Parameters<typeof Surface>[0]['onMount']
  paste: () => Promise<void>
  lasso_press: () => void
  lasso: Lasso
  take: TalkTake
  marks: AgentMarks
  scripts: BoardScripts
  views: NativeViewChoice
}) {
  const features = use_features()
  const { store, editor, mount, paste, lasso_press, lasso, take, marks, scripts, views } = props
  useEffect(() => {
    lasso.incomplete = features?.sketches ? props.notice : undefined
    return () => { lasso.incomplete = undefined }
  }, [lasso, features, props.notice])
  return (
    <Surface
      store={store}
      initial_tool="draw"
      onMount={mount}
      visibility={scripts.visibility}
      tools={draw_tools}
    >
      {editor && <ToolStrip paste={paste} lasso={lasso_press} />}
      {editor && <LassoLayer lasso={lasso} take={take} />}
      {editor && <TalkMarks take={take} />}
      {editor && <TalkThreads take={take} />}
      <TalkStrip take={take} />
      {local_editor && <RemoteTake session={props.session} take={take} />}
      <AgentMarksLayer store={marks} />
      <PlaceWash />
      <ScriptsLayer store={scripts} />
      {features?.sketches && <SketchLayer store={scripts} session={props.session} />}
      <DataNavOverlay />
      <NativeViews choice={views} />
    </Surface>
  )
}

function use_draw_stores(session: string) {
  const views = useMemo(() => new NativeViewChoice(), [session])
  const log = useMemo(() => new UndoLog(), [session])
  const lasso = useMemo(() => new Lasso(), [session])
  useEffect(() => () => lasso.dispose(), [lasso])
  const marks = useMemo(() => new AgentMarks(session), [session])
  const scripts = useMemo(() => new BoardScripts(session, 'draw', views), [session, views])
  return { views, log, lasso, marks, scripts }
}

// What the chat and the canvas share on this board: one scope, its take and optional auto-send.
function use_board_talk(
  session: string,
  editor: Editor | null,
  chat_open: boolean,
  notice_show: (text: string) => void,
  chat_open_set: (open: boolean) => void,
  shared_scope: ChatScope | null,
): { take: TalkTake; talk_board: TalkBoardValue } {
  const own_scope = use_chat_scope(shared_scope === null ? session : null)
  const scope = shared_scope ?? own_scope
  const take = use_talk_take(session, scope, notice_show, chat_open_set)
  const auto = use_auto_board(scope, editor, take)
  const talk_board = useMemo<TalkBoardValue>(
    () => ({ session, editor, take, chat_open, auto, scope }),
    [session, editor, take, chat_open, auto, scope],
  )
  return { take, talk_board }
}

// This page's talk while sketching: one take at a time, ended when the page lets go of the
// board, and its troubles said where the canvas says its own.
function use_talk_take(
  session: string,
  scope: ChatScope | null,
  notice_show: (text: string) => void,
  chat_open_set: (open: boolean) => void,
): TalkTake {
  const take = useMemo(() => new TalkTake(session), [session])
  const trouble = useValue('talk trouble', () => take.trouble.get(), [take])
  // The lasso's takes are left out: several are marked one after another, the canvas in sight.
  const newest = useValue(
    'talk newest',
    () => take.held.get().filter((held) => held.mode === 'sketch').at(-1)?.id ?? null,
    [take],
  )
  useEffect(() => {
    take.bind_scope(scope)
  }, [take, scope])
  useEffect(() => () => take.dispose(), [take])
  useEffect(() => page_holds(take.unsent), [take])

  // A stopped take is a draft in the chat: the chat opens on the pen's, to be sent or thrown away.
  useEffect(() => {
    if (newest !== null && !take.sends_itself) chat_open_set(true)
  }, [take, newest, chat_open_set])
  useEffect(() => {
    if (trouble === '') return

    // Said once: the same trouble again is said again.
    notice_show(trouble)
    take.trouble.set('')
  }, [take, trouble, notice_show])
  return take
}

type DrawChatProps = {
  chat: Parameters<typeof use_board_chat>[0]
  board_session: string | null
  board_ready: boolean
  canvas: ActiveCanvas | null
  title: string
  other_board?: { origin: string; onGoBoard?: () => void }
  sessions: SessionsState
  // The canvas on screen, whichever board the chat is of.
  shown_editor: Editor | null
  onSelectChat: (board: string, title: string, lane: string | null) => void
  onGoPlace: (board: string) => void
  setOpen: (open: boolean) => void

  // The drawer, which stands as the chat in it turns to another board's.
  slot: HTMLElement | null
  turned_in: boolean
}

function local_room_signals(talk: ReturnType<typeof use_board_chat>) {
  const items = talk.chat.items ?? []
  const all = thread_entries(
    items,
    talk.composer.locals,
    talk.read_seq,
    talk.chat.messages,
    talk.joined,
    talk.chat.asked,
  )
  const rooms = chat_rooms(all, talk.joined, talk.reads)
  const named = chat_named(talk.joined, rooms)
  const at_work = new Set(
    items.filter((item) => item.state === 'working').map((item) => item.claim?.label),
  )
  const asking = new Set(
    items
      .filter(
        (item) =>
          item.state === 'working' &&
          item.question !== undefined &&
          item.question.chosen === undefined,
      )
      .map((item) => item.claim?.label),
  )
  const sleeping = new Set(talk.chat.sleeping ?? [])
  return {
    rooms,
    named,
    local_connected: (one: Room) =>
      one.here === null
        ? false
        : talk.present === null
          ? null
          : talk.present && talk.chat.listening.includes(one.here),
    local_working: (one: Room) => one.here !== null && at_work.has(one.here),
    local_asking: (one: Room) => one.here !== null && asking.has(one.here),
    local_sleeping: (one: Room) => one.here !== null && sleeping.has(one.here),
  }
}

function use_draw_global_chats(
  props: DrawChatProps,
  talk: ReturnType<typeof use_board_chat>,
) {
  const { board_session, chat, sessions, onSelectChat } = props
  const latest = use_latest_while(chat.viewing)
  const { rooms, named, local_connected, local_working, local_asking, local_sleeping } =
    local_room_signals(talk)
  const boards = sessions.list ?? []
  const data = global_chats_build({
    screen_board: board_session,
    chat_board: chat.session,
    local_rooms: rooms,
    local_named: named,
    open_lane: talk.lane,
    local_connected,
    local_working,
    local_asking,
    local_sleeping,
    boards,
    projects: sessions.projects,
    agents: latest?.agents ?? [],
    entries: latest?.entries ?? [],
    presence: sessions.presence,
    named_by_board: sessions.named,
    reads_for: reads_stored,
  })
  return {
    chat_board: chat.session,
    data,
    boards,
    projects: sessions.projects,
    choose_chat: (target_board: string, target_title: string, target_lane: string | null) => {
      if (target_board === chat.session && target_lane !== null) {
        talk.lane_set(target_lane)
        return true
      }
      onSelectChat(target_board, target_title, target_lane)
      return target_board === chat.session
    },
  }
}

function use_draw_chat_toggle(
  board_session: string | null,
  viewing: boolean,
  setOpen: (open: boolean) => void,
) {
  const narrow = use_media('(max-width: 720px)')
  const home = use_board_home(board_session)
  // On a phone, the board's home hides the chat drawer (board_home.css), so the chat button
  // shows closed there and one tap closes the home and reveals the chat.
  const chat_hidden = narrow && home
  const chat_shown = viewing && !chat_hidden
  const toggle_chat = useCallback(() => {
    if (chat_hidden) {
      board_home_set(null)
      setOpen(true)
      return
    }
    setOpen(!viewing)
  }, [chat_hidden, viewing, setOpen])
  return { chat_shown, toggle_chat }
}

// Beside another board's chat, a new agent starts on the board on screen, and its chat opens.
function use_starts_on(props: DrawChatProps): StartsOn | undefined {
  const { board_session: board, chat, sessions, onSelectChat } = props
  const found = sessions.list?.find((one) => one.id === board)
  const title = found === undefined ? null : board_label(found)
  const latest = useRef({ presence: sessions.presence, onSelectChat })
  latest.current = { presence: sessions.presence, onSelectChat }
  const elsewhere = board !== chat.session && board !== board_default_id
  return useMemo(() => {
    if (board === null || title === null || !elsewhere) return undefined

    const opened = () => {
      const here = latest.current.presence[board]
      chat_start_follow(board, [...(here?.listening ?? []), ...(here?.sleeping ?? [])])
      latest.current.onSelectChat(board, title, null)
    }
    return { board, title, opened }
  }, [board, title, elsewhere])
}

// Where a place pressed in the chat is gone to: on the canvas in sight when its board is there,
// else its board is opened with the place carried to it, the chat still beside it.
function use_chat_place_go(props: DrawChatProps, close: () => void, reveal: () => void): Go {
  const { board_session: shown, shown_editor, chat, sessions, onGoPlace } = props
  const here = use_place_go(shown ?? chat.session, shown_editor, chat.viewing, close, reveal)
  const boards = sessions.list
  return useCallback(
    (place) => {
      const board = place.board ?? chat.session

      if (board === shown && shown_editor !== null) return here(place)

      if (boards !== null && !boards.some((each) => each.id === board)) return 'no_board'

      chat_lowered(() => {
        place_carry(board, place)
        onGoPlace(board)
      })
      return 'went'
    },
    [chat.session, shown, shown_editor, here, boards, onGoPlace],
  )
}

// Show on canvas where the chat's own board is not on screen: it is opened at the page drawn
// on, the chat still beside it, as a place in the chat is.
function canvas_go({ chat, onGoPlace }: DrawChatProps, page?: string): void {
  chat_lowered(() => {
    page_carry(chat.session, page ?? null, true)
    onGoPlace(chat.session)
  })
}

function DrawChat(props: DrawChatProps) {
  const { chat, board_session, board_ready, canvas, title, other_board, setOpen, slot } = props
  // Only as it takes the place of the chat before it, not each time it is opened again.
  const [turned, turned_set] = useState(props.turned_in)
  useEffect(() => turned_set(false), [])
  const starts_on = use_starts_on(props)
  const talk = use_board_chat({ ...chat, starts_on }, 'board')
  const global_chats = use_draw_global_chats(props, talk)
  use_auto_chat(
    canvas?.talk_board.auto ?? null,
    { ...talk, linked: chat.linked, online: chat.online },
  )
  useEffect(() => {
    if (canvas) canvas.marks.read(talk.chat.items, talk.chat.messages, talk.chat.agents ?? [])
  }, [canvas, talk.chat])
  useLayoutEffect(() => {
    if (!chat.editor || !chat.viewing) return

    const board = chat.editor.getContainer().closest<HTMLElement>('.board')
    assert(board !== null, 'the editing surface belongs to a board')
    const drawer = board.querySelector<HTMLElement>(`#${chat_drawer_id}`)
    assert(drawer !== null, 'the open drawer belongs to the drawing board')
    return pencil_chat_boundary(chat.editor, drawer, board)
  }, [chat.editor, chat.viewing])
  const close = useCallback(() => setOpen(false), [setOpen])
  // The chat can sit beside Board Home. Reveal the drawing for both kinds of canvas link.
  const reveal = useCallback(
    () => { if (board_session !== null) board_home_close(board_session) },
    [board_session],
  )
  const go = use_chat_place_go(props, close, reveal)
  const { chat_shown, toggle_chat } = use_draw_chat_toggle(board_session, chat.viewing, setOpen)
  return (
    <PlaceGo.Provider value={go}>
      {(board_ready || chat.viewing) && (
        <div className="corner">
          {local_editor && board_ready && board_session !== null && (
            <BoardPair session={board_session} />
          )}
          <ChatButton open={chat_shown} {...talk} onToggle={toggle_chat} />
        </div>
      )}
      {slot && createPortal(
        <ChatPane
          role="draw"
          title={title}
          turned_in={turned}
          drawer_keys={drawer_keys(close)}
          linked={chat.linked}
          linked_asking={chat.linked_asking}
          online={chat.online}
          {...talk}
          other_board={other_board}
          global_chats={global_chats}
          extra={canvas?.extra?.(talk.chat.crew)}
          people={canvas?.people}
          onOpenCanvas={(page) => {
            if (canvas === null) return canvas_go(props, page)
            reveal()
            canvas.open_canvas(page)
          }}
        />,
        slot,
      )}
    </PlaceGo.Provider>
  )
}

const lost_text = 'Lost the computer. Keep drawing: strokes sync when it is back.'
const lost_notice = <Notice floating icon={icon_offline} text={lost_text} />

// Guests, on a board whose multiplayer is on: the menu's Invite, the invite, a guest's
// words for an agent in the agent's chat, the people's chat in the list of chats, and, while the
// chat is put away, who is at the door or here, at the top of the board.
function use_draw_multiplayer(session: string, title: string) {
  const flags = use_features()
  const mp_on = flags?.multiplayer === true
  const mp = use_board_multiplayer(session, mp_on)
  const [invite_open, invite_open_set] = useState(false)
  const [people_open, people_open_set] = useState(false)
  const [seen, seen_set] = useState(0)
  const heard = mp.state.messages.filter((message) => message.author_kind === 'guest').length
  useEffect(() => {
    if (people_open) seen_set(heard)
  }, [people_open, heard])
  const menu = useMemo(() => {
    const invite = { icon: icon_invite, label: 'Invite', disabled: false }
    return mp_on ? [{ ...invite, run: () => invite_open_set(true) }] : []
  }, [mp_on])
  use_board_menu(menu)
  const admit = useCallback((id: string) => void mp.admit(id), [mp.admit])
  const chat_extra = useMemo(() => {
    if (!mp_on) return undefined
    const asking = mp.state.drafts.some((draft) => draft.state === 'pending')
    return (agents: readonly string[]) =>
      asking ? (
        <GuestAsks drafts={mp.state.drafts} agents={agents} onDecide={mp.decide_draft} />
      ) : null
  }, [mp_on, mp.state.drafts, mp.decide_draft])
  const people = useMemo(() => {
    if (!mp_on) return undefined
    return people_room({
      messages: mp.state.messages,
      guests: mp.state.guests,
      knocks: mp.state.knocks,
      open: people_open,
      choose: people_open_set,
      seen,
      onManage: () => invite_open_set(true),
      onAdmit: admit,
      onPost: mp.post_people,
    })
  }, [
    mp_on, mp.state.messages, mp.state.guests, mp.state.knocks,
    people_open, seen, admit, mp.post_people,
  ])
  if (!mp_on) return { chat_extra: undefined, people: undefined, overlay: null }

  const { guests, knocks } = mp.state
  const overlay = (
    <>
      <GuestsStone guests={guests} knocks={knocks} onOpen={() => invite_open_set(true)} />
      {invite_open && (
        <InviteSheet
          board_title={title}
          invite={mp.invite}
          knocks={knocks}
          guests={guests}
          error={mp.error}
          onCreate={() => void mp.invite_create()}
          onAdmit={admit}
          onDeny={(id) => void mp.deny(id)}
          onKick={(id) => void mp.kick(id)}
          onEndRoom={() => void mp.end_room()}
          onClose={() => invite_open_set(false)}
        />
      )}
    </>
  )
  return { chat_extra, people, overlay }
}

function use_draw_mount(
  session: string,
  started_ms: number | null,
  views: NativeViewChoice,
  notice_show: (text: string) => void,
  editor_set: (editor: Editor | null) => void,
  log: UndoLog,
) {
  return useCallback(
    (editor: Editor) => {
      editor.user.updateUserPreferences({ colorScheme: 'light', isDynamicSizeMode: true })
      pen_ink_set(editor)
      editor.setStyleForNextShapes(DefaultSizeStyle, 's')
      editor.updateInstanceState({ isPenMode: touch_screen() && pencil_seen() })
      const stop_paper = canvas_paper_install(editor)
      const revert = revert_request(session)
      const stop_contact = pencil_contact_install(editor)
      const stop_finger = finger_board_install(editor)
      const stop_pencil = pencil_watch_install(editor, notice_show)
      const unbatch = view_render_install(editor, views)
      const unscope = native_ink_scope_install(editor, views)
      const uninstall = native_history_install(editor, revert, notice_show, log)
      const stop_repaint = removal_repaint_install(editor)
      const stop_pictures = canvas_pictures_install(editor, session, notice_show)
      const stop_eraser = eraser_ink_first_install(editor)
      // The page this device was on comes to the front before its camera is taken up.
      const stop_page = page_opening_install(editor, session, started_ms)
      const stop_view = view_keep_install(editor, session)
      const stop_middle = canvas_middle_install(editor)

      // A board opens with nothing held, so a finger that only meant to move around draws
      // nothing: the person's phone scribbled where they had meant to move the board. The pen
      // is put down once the board is on screen, as entering the pointer lays out every shape
      // on the page, the views not shown too, and would hold up the first paint.
      const stop_held = after_paint(() => {
        if (editor.isIn('draw.idle')) editor.setCurrentTool(pointer_tool)
      })

      // The strip's reactive availability checks must subscribe to the shared history.
      editor_set(editor)
      return () => {
        stop_held()
        stop_paper()
        stop_middle()
        stop_view()
        stop_page()
        stop_eraser()
        stop_pictures()
        stop_repaint()
        uninstall()
        unscope()
        unbatch()
        stop_contact()
        stop_finger()
        stop_pencil()
        editor_set(null)
      }
    },
    [session, started_ms, views, notice_show, editor_set, log],
  )
}

function RemoteTake({ session, take }: { session: string; take: TalkTake }) {
  const watch = useMemo(() => new TakeWatch(session), [session])
  const idle = useValue('not recording', () => take.phase.get() === 'idle', [take])
  return idle ? <TakeWatched watch={watch} /> : null
}

function use_exports(
  session: string, editor: Editor | null, views: NativeViewChoice,
  online: boolean, fail: (reason: string) => void,
) {
  const hash = useRef<string>()
  const retry = useRef<() => void>(() => undefined)
  const preview = use_stage_preview(session, editor, hash, fail, local_editor)
  useEffect(() => {
    if (local_editor && editor) return exports_start(editor, session, views, hash.current, retry)
  }, [editor, session, views])
  useEffect(() => {
    if (online) retry.current()
  }, [online])
  return preview
}
