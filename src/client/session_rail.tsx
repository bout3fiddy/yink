// The list of boards, down the left edge, like the conversations of a chat app: a new board at
// the top, then every board, the one on screen marked. It stays out of the way of the canvas.
// Closed, it is one small button in the corner; open, it lies over the board until a board is
// chosen, the canvas is touched or it is pulled away to the left, and it slides away as it
// came. On a wide screen it can be pinned open beside the board.
//
// Every board is a real link, so a board opens in a tab or window of its own with the usual
// modifier click, and two boards can be watched side by side.

import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from 'react'
import { all_sleeping, BoardAgents, Here, Named } from './agent_presence'
import { assert } from '../shared/assert'
import {
  board_default_id,
  board_draw_path,
  board_label,
  board_name_clean,
  board_unnamed,
  type BoardSession,
} from '../shared/board_session'
import {
  boards_loose,
  boards_within,
  project_boards,
  projects_in,
  type BoardProject,
  type Filing,
} from '../shared/board_project'
import { board_name_length_max, type Role } from '../shared/constants'
import {
  project_create,
  project_move,
  projects_refiled,
  projects_with,
  session_create,
  session_move,
  session_rename,
  type SessionsState,
} from './board_sessions'
import { news_tally } from './chat_lanes'
import { read_key, reads_stored } from './chat_state'
import { use_follow_reads_tick } from './follow_client'
import {
  icon_boards,
  icon_home,
  icon_pin,
  icon_plus,
  icon_project_new,
  icon_settings,
  icon_step_back,
} from './icons'
import { use_name_finish } from './name_finish'
import { NameField, not_renamed, ProjectSection } from './rail_projects'
import { mark_words, RailMark, tally_none, tally_sum, type Tally } from './rail_mark'
import { relist_within, use_rail_drag, type Drag } from './rail_drag'
import type { Held, Place } from './rail_place'
import { board_home_hold } from './board_home_open'
import { BoardActions, menu_keys, use_menu_focus, use_menu_outside } from './board_actions'
import { BoardMenuContext, type BoardMenuItem } from './board_menu'
import { TitleSlotContext } from './title_slot'
import { Fold, use_presence, use_turn } from './motion'
import { pull_listen } from './pull'
import {
  path_home,
  path_settings,
  place_project,
  RailOpenContext,
  type Place as HomePlace,
  type Screen,
} from './home_place'
import { use_media } from './use_media'
import { UpdateOffer, use_update_watch } from './newer_page'
import { UpdateWaiting, use_update_waiting } from './update_data'
import { strip_folds_here } from './top_strip'
import { TopStrip, use_strip } from './top_strip_view'
import { Button } from './button'

type ShellProps = {
  role: Role
  sessions: SessionsState
  active: string | null

  // The name of the board on screen, shown beside the button for the list, after the name of
  // its project when it is in one.
  title: string | null
  project: BoardProject | null

  // The project the list stands in, or null at the top. See `use_stand`.
  stand: string | null
  onStand: (id: string | null) => void
  onChoose: (id: string) => void

  // What fills the screen: a board, or the pen's Home, Settings or a project's page, and going
  // to one of those.
  screen: Screen
  onScreen: (to: HomePlace) => void
  children: ReactNode
}

const rail_id = 'board-rail'
const wide_query = '(min-width: 1200px)'

// Home and Settings are pages of words, not a canvas: the list stands beside them on an iPad
// held either way, until it is folded away; a button at the page's top left brings it back.
// A phone opens it over Home, from that same button.
const roomy_query = '(min-width: 760px)'

// Where the list is: beside the board or page, lying over it, or put away. Home and Settings
// have no canvas to give way to: the list stands beside them on a wide screen, unless `folded`.
// On a narrow one it lies over Home when Home's button opens it, as over a board.
function use_rail_place(
  screen: Screen,
  { pinned, folded }: { pinned: boolean; folded: boolean },
  open: boolean,
  empty: boolean,
) {
  const wide = use_media(wide_query)
  const roomy = use_media(roomy_query)
  const apart = screen !== 'board'
  const narrow = apart && !roomy
  // A list with no board yet is how the first is made, so it cannot stay folded.
  const docked = apart ? roomy && (empty || !folded) : wide && pinned

  // With no board yet, the list stands open to make the first, but over a page of its own.
  const mode = docked ? 'docked' : open ? 'open' : 'closed'
  const layout = empty && !narrow ? 'standing' : mode
  const shown = layout !== 'closed'
  const over = layout === 'open' || layout === 'closed'
  return { wide, apart, narrow, docked, mode, shown, over }
}

// The list lying over a page is put away when the screen goes elsewhere. A phone with no board
// yet opens it over the page, to make the first:
// nothing else on Home can be done. Closed, it stays so.
function use_rail_open(screen: Screen, none: boolean, open_set: (open: boolean) => void) {
  useEffect(() => open_set(false), [screen, open_set])
  useEffect(() => {
    if (none) open_set(true)
  }, [none, open_set])
}

// The list beside Home, a project's page or Settings, folded away or brought back by hand and
// kept so on this device, apart from whether it is pinned beside a board. The page glides to
// its new room only then (`by_hand`): turned to from a board, it stands where it will stay.
function use_rail_fold(role: Role, screen: Screen) {
  const [folded, folded_set] = use_stored_flag(`tldraw-sync.rail-folded.${role}`)
  const [hand, hand_set] = useState<Screen | null>(null)
  useEffect(() => hand_set(null), [screen])
  const fold = (next: boolean) => {
    hand_set(screen)
    folded_set(next)
  }
  return { folded, fold, by_hand: hand === screen }
}

// Where the list is and what moves it: opened, put away, pinned. Beside a page, opening it and
// putting it away fold it; elsewhere it lies over the screen, and put away, it is unpinned.
function use_shell_rail(role: Role, screen: Screen, empty: boolean) {
  const [pinned, pinned_set] = use_stored_flag(`tldraw-sync.rail.${role}`)
  const [open, open_set] = useState(false)
  const { folded, fold, by_hand } = use_rail_fold(role, screen)
  const where = use_rail_place(screen, { pinned, folded }, open, empty)
  const { apart, narrow } = where
  use_rail_open(screen, narrow && empty, open_set)
  const beside = apart && !narrow
  const onOpen = () => (beside ? fold(false) : open_set(true))
  const put_away = () => {
    open_set(false)

    if (beside) fold(true)
    else pinned_set(false)
  }
  const onPin = () => pinned_set(!pinned)
  const onMenu = () => {
    if (!where.docked) open_set(false)
  }
  return { ...where, open, open_set, onOpen, put_away, onPin, onMenu, folding: beside && by_hand }
}

export function SessionShell(props: ShellProps) {
  const { role, sessions, active, title, project, stand, onStand, screen, children } = props
  const [menu, menu_set] = useState<readonly BoardMenuItem[]>([])
  const [slot, slot_set] = useState<HTMLElement | null>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  // Only the computer can say there is none: a list this device kept may be from before the first.
  const empty = sessions.answered && sessions.list?.length === 0
  const list = use_shell_rail(role, screen, empty)
  const { apart, narrow, docked, shown, over, open_set, onOpen, folding } = list
  const strip = use_strip(active, shown, toggle)
  const { close, choose, go, place } =
    use_shell_moves(props, open_set, list.put_away, toggle, strip.fold, shown)
  const shared = { role, sessions, active, stand, onStand, screen }
  const presence = use_presence<HTMLElement>(shown)
  const waiting = use_waiting(sessions, active)
  const places = role === 'draw' && !(empty && sessions.projects.length === 0)
  const dot = role === 'draw' && (screen === 'home' || (places && shown))
  const waits = use_update_waiting(dot)
  use_update_watch()
  const button = { toggle, rail: rail_id, open: list.open, narrow, waiting, onOpen }
  const rail = presence.mounted && (
    <Rail
      node={presence.ref}
      leaving={presence.props}
      places={places}
      shown={shown}
      {...shared}
      docked={docked}
      wide={list.wide}
      over={over}
      unfolded={folding}
      menu={menu}
      onMenu={list.onMenu}
      onChoose={choose}
      onScreen={go}
      onPin={list.onPin}
      onClose={close}
    />
  )
  const shell = (
    <div
      className="shell"
      data-rail={list.mode}
      data-screen={screen}
      data-narrow={narrow || undefined}
      data-folding={folding || undefined}
    >
      <BoardMenuContext.Provider value={menu_set}>
        <TitleSlotContext.Provider value={slot}>
          <RailOpenContext.Provider value={apart && !docked ? button : null}>
            <AgentsKnown sessions={sessions} active={active}>
              <div className="shell__board">{children}</div>
            </AgentsKnown>
          </RailOpenContext.Provider>
        </TitleSlotContext.Provider>
      </BoardMenuContext.Provider>
      <HeadRow
        shown={shown || apart}
        slot={slot_set}
        {...{ role, waiting, toggle, title, project, strip, active }}
        onOpen={onOpen}
        onPlace={place}
      />
      {presence.mounted && over && <RailScrim onClose={close} leaving={presence.props} />}
      {rail}
    </div>
  )
  return <UpdateWaiting.Provider value={waits}>{shell}</UpdateWaiting.Provider>
}

// The shade under a list that lies over the page: a press on it puts the list away.
function RailScrim({ onClose, leaving }: { onClose: () => void; leaving: object }) {
  return <div className="rail-scrim" onPointerDown={onClose} {...leaving} />
}

type KnownProps = { sessions: SessionsState; active: string | null; children: ReactNode }

// What every page knows of the boards' agents from the list: who is there on each board and
// on the one on screen, and the names each board's agents are drawn by.
function AgentsKnown({ sessions, active, children }: KnownProps) {
  return (
    <BoardAgents.Provider value={sessions.presence}>
      <Named.Provider value={sessions.named}>
        <Here.Provider value={active ? sessions.presence[active] : undefined}>
          {children}
        </Here.Provider>
      </Named.Provider>
    </BoardAgents.Provider>
  )
}

// What the shell does when the list is closed by hand, and when a board or a place is chosen
// from it: in the drawer, choosing hands the screen straight back.
function use_shell_moves(
  { onChoose, onScreen, onStand }: Pick<ShellProps, 'onChoose' | 'onScreen' | 'onStand'>,
  open_set: (open: boolean) => void,
  put_away: () => void,
  toggle: RefObject<HTMLButtonElement>,
  fold: () => void,
  shown: boolean,
) {
  const restore = useRef(false)
  const close = () => {
    restore.current = true
    put_away()
  }
  useLayoutEffect(() => {
    if (shown || !restore.current) return

    restore.current = false
    const frame = window.requestAnimationFrame(() => toggle.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [shown, toggle])
  const choose = useCallback(
    (id: string) => {
      restore.current = false
      onChoose(id)
      open_set(false)
      fold()
    },
    [onChoose, open_set, fold],
  )
  const go = useCallback(
    (to: HomePlace) => {
      restore.current = false
      onScreen(to)
      open_set(false)
      fold()
    },
    [onScreen, open_set, fold],
  )

  // A place the pen's row goes to: a project's page stands the list in it, as its name in the
  // list does.
  const place = useCallback(
    (to: HomePlace) => {
      const within = place_project(to)

      if (within !== null) onStand(within)

      go(to)
    },
    [onStand, go],
  )
  return { close, choose, go, place }
}

type HeadlineProps = {
  role: Role
  active: string | null
  waiting: number
  toggle: RefObject<HTMLButtonElement>
  title: string | null
  project: BoardProject | null
  strip: { open: boolean; unfold: () => void }
  onOpen: () => void
  onPlace: (to: HomePlace) => void
}

type HeadRowProps = HeadlineProps & { shown: boolean; slot: (node: HTMLElement | null) => void }

// The top left: the headline while the list of boards is not shown, and the slot beside it for
// a control of the drawing on show, which folds with the pen's row.
function HeadRow({ shown, slot, ...head }: HeadRowProps) {
  return (
    <div className="headline" data-folded={strip_folds_here(head.role) && !head.strip.open}>
      {!shown && <Headline {...head} />}
      <div className="headline__slot" ref={slot} />
    </div>
  )
}

// The button for the list, and the name of the board on screen. The pen's folds into Menu, and
// opens with Home and its project's page beside the list: see top_strip.ts.
function Headline(props: HeadlineProps) {
  const { role, waiting, toggle, title, project, strip, onOpen, onPlace } = props
  if (strip_folds_here(role)) {
    return (
      <TopStrip
        board={props.active}
        toggle={toggle}
        open={strip.open}
        title={title}
        project={project}
        rail={rail_id}
        onUnfold={strip.unfold}
        onBoards={onOpen}
        onPlace={onPlace}
      />
    )
  }

  return (
    <div className="title">
      <button
        ref={toggle}
        type="button"
        className="rail-toggle"
        aria-expanded={false}
        aria-controls={rail_id}
        aria-label={boards_label(waiting)}
        title="Boards"
        onClick={onOpen}
      >
        {icon_boards}
        <BoardsWaiting count={waiting} />
      </button>
      {title !== null && <Title name={title} project={project?.name ?? null} />}
    </div>
  )
}

// The board's name, after the name of its project when it is in one.
function Title({ name, project }: { name: string; project: string | null }) {
  return (
    <h1 className="title__name">
      {project !== null && <span className="title__project">{project}</span>}
      {name}
    </h1>
  )
}

type RailProps = {
  // The list itself, and what it carries while it leaves.
  node: RefObject<HTMLElement>
  leaving: object
  places: boolean
  shown: boolean
  role: Role
  sessions: SessionsState
  active: string | null
  stand: string | null
  onStand: (id: string | null) => void
  docked: boolean
  wide: boolean
  screen: Screen

  // Lying over the board or page, rather than beside it or standing alone: put away by a
  // press beside it, Escape, or a pull to the left.
  over: boolean

  // Brought back by hand beside a page: the button that did it is gone, so the list has focus.
  unfolded: boolean
  menu: readonly BoardMenuItem[]
  onMenu: () => void
  onChoose: (id: string) => void
  onScreen: (to: HomePlace) => void
  onPin: () => void
  onClose: () => void
}

function Rail(props: RailProps) {
  const { role, sessions, active, stand, onStand, docked, wide, menu, onMenu, onChoose } = props
  const { screen, over, onScreen, node: rail } = props
  const making = use_making(sessions, stand, onChoose)
  const { creating, naming, board_begin, problem, problem_set, name_project } = making
  const empty = sessions.list?.length === 0 && sessions.projects.length === 0
  const apart = screen !== 'board'
  use_rail_focus(rail, props.shown && (!docked || empty || props.unfolded), empty)

  // What the list carries while it leaves, and while it lies over the page to be put away.
  const carried = { ...props.leaving, ...use_rail_away(rail, over, props.onClose) }

  // A board or project held above the list, to go up a level from where it stands.
  const [rising, rising_set] = useState(false)

  return (
    <aside id={rail_id} ref={rail} className="rail" aria-label="Boards" {...carried}>
      {empty ? (
        <RailEmpty
          creating={creating}
          onCreate={() => board_begin(stand)}
          onClose={over ? props.onClose : null}
        />
      ) : (
        <RailHeader
          docked={docked}
          wide={wide && !apart}
          creating={creating}
          projects={sessions.projects}
          stand={stand}
          rising={rising}
          onStand={onStand}
          onBoard={() => board_begin(stand)}
          onProject={making.project_begin}
          onPin={props.onPin}
          onClose={props.onClose}
        />
      )}
      {props.places && <PlaceRow to="home" here={screen === 'home'} onGo={onScreen} />}
      {problem !== null && (
        <p className="rail__problem" role="status">
          {problem}
        </p>
      )}
      <RailList
        role={role}
        sessions={sessions}
        active={active}
        stand={stand}
        menu={menu}
        creating={creating}
        naming={naming}
        onNamed={(name) => void name_project(name)}
        {...making.board}
        onStand={onStand}
        onProject={role === 'draw' ? (id) => onScreen(`project-${id}`) : null}
        onMenu={onMenu}
        onChoose={onChoose}
        onCreate={board_begin}
        onProblem={problem_set}
        onRising={rising_set}
      />
      {props.places && <PlacesUnder screen={screen} onGo={onScreen} />}
    </aside>
  )
}

type Fixed = 'home' | 'settings'

// The place under the boards: how this computer is set up, and Update over it when there is one.
// A dot on Settings says a newer release waits for the Mac.
type PlacesProps = { screen: Screen; onGo: (to: Fixed) => void }

function PlacesUnder({ screen, onGo }: PlacesProps) {
  const waits = useContext(UpdateWaiting)
  return (
    <>
      <UpdateOffer />
      <PlaceRow to="settings" here={screen === 'settings'} waits={waits} onGo={onGo} />
    </>
  )
}

type PlaceProps = { to: Fixed; here: boolean; waits?: boolean; onGo: (to: Fixed) => void }

const places_said = {
  home: { name: 'Home', path: path_home, icon: icon_home },
  settings: { name: 'Settings', path: path_settings, icon: icon_settings },
}

// Home, above the boards, and Settings, under them: each a row as a board's is, and
// a real link, so any opens in a tab of its own.
function PlaceRow({ to, here, waits = false, onGo }: PlaceProps) {
  return (
    <a
      className="rail__place"
      href={places_said[to].path}
      draggable={false}
      aria-current={here ? 'page' : undefined}
      aria-label={waits ? `${places_said[to].name}, an update is out` : undefined}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return

        if (event.altKey) return

        event.preventDefault()
        onGo(to)
      }}
    >
      {places_said[to].icon}
      <span>{places_said[to].name}</span>
      {waits && <span className="update-dot" aria-hidden="true" />}
    </a>
  )
}

type EmptyProps = { creating: boolean; onCreate: () => void; onClose: (() => void) | null }

// A list with no board yet: its name, and the press that makes the first. Opened over a page,
// it closes as any list over a page does.
function RailEmpty({ creating, onCreate, onClose }: EmptyProps) {
  return (
    <>
      <header className="rail__header">
        <h2 className="rail__title">Boards</h2>
        {onClose !== null && (
          <Button
            kind="close"
            className="rail__icon"
            aria-label="Close the list of boards"
            title="Close"
            onClick={onClose}
          />
        )}
      </header>
      <Button kind="pill-quiet" className="rail__new" disabled={creating} onClick={onCreate}>
        {icon_plus}
        <span>New board</span>
      </Button>
    </>
  )
}

// Opened as a drawer, the list takes the focus, on the board shown, and Escape gives it back.
// Lying over the board, the list is put away by Escape, or pulled away to the left with a
// finger, unless the finger has lifted a board to move it. What the list itself carries for it.
function use_rail_away(rail: RefObject<HTMLElement>, over: boolean, close: () => void) {
  const closing = useRef(close)
  closing.current = close
  useEffect(() => {
    const element = rail.current

    if (!over || element === null) return

    const held = () => element.querySelector('[data-held]') !== null
    return pull_listen(element, -1, () => closing.current(), held)
  }, [rail, over])
  return {
    'data-pulls': over,
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Escape' && over) close()
    },
  }
}

function use_rail_focus(rail: RefObject<HTMLElement>, focus: boolean, empty: boolean) {
  useEffect(() => {
    if (!focus) return

    const element = rail.current
    const target =
      element?.querySelector<HTMLElement>('[aria-current="page"]') ??
      element?.querySelector<HTMLElement>('.rail__new, .rail__add')
    target?.focus()
  }, [rail, focus, empty])
}

const not_made = (name: string | null) =>
  `${name === null ? 'The board' : `“${name}”`} was not made: the computer did not answer.`

// Making a board, in a project or in none, and making a project where the list stands: what is
// in hand, and what went wrong with the last one.
function use_making(
  sessions: SessionsState,
  stand: string | null,
  onChoose: (id: string) => void,
) {
  const [task, change] = useState<Creation>({ kind: 'idle' })
  const [problem, problem_set] = useState<string | null>(null)
  // How many boards and projects were made here: a field gives way at once to what it named.
  const [made, made_set] = useState(0)
  const naming = task.kind === 'project'
  const board_naming = task.kind === 'board' ? task : null
  const creating = task.kind !== 'idle' && task.phase === 'creating'

  const create = async (project: string | null, name: string | null) => {
    change({ kind: 'board', phase: 'creating', project })
    problem_set(null)
    const outcome = await session_create(project, name)
    change({ kind: 'idle' })

    if (outcome.kind === 'full') return problem_set('There are as many boards as there can be.')

    if (outcome.kind === 'failed') return problem_set(not_made(name))

    const id = outcome.session.id
    made_set((count) => count + 1)
    sessions.merge(outcome.session, true)

    if (project !== null) sessions.file((all) => projects_refiled(all, id, project))

    board_home_hold(id)
    onChoose(id)
  }

  // The field stays, with the name in it, until the project takes its place.
  const name_project = async (name: string | null) => {
    if (!naming || creating) return
    if (name === null) return change({ kind: 'idle' })

    change({ kind: 'project', phase: 'creating' })
    const project = await project_create(name, stand)
    change({ kind: 'idle' })
    problem_set(project === null ? `“${name}” was not made. Check the list and try again.` : null)

    if (project === null) return

    made_set((count) => count + 1)
    sessions.file((all) => projects_with(all, project))
  }

  const board_begin = (project: string | null) => {
    if (!creating) change({ kind: 'board', phase: 'naming', project })
  }

  // Return on an empty field makes a board. Escape or leaving it empty does not.
  const onBoardNamed = (name: string | null, unnamed: boolean) => {
    if (board_naming === null || creating) return
    if (name === null && !unnamed) return change({ kind: 'idle' })

    void create(board_naming.project, name)
  }
  const project_begin = () => {
    if (!creating) change({ kind: 'project', phase: 'naming' })
  }

  const board = { board_naming, onBoardNamed, made }
  const making = { creating, naming, project_begin, problem, problem_set, name_project }
  return { ...making, board_begin, board }
}

type Creation =
  | { kind: 'idle' }
  | { kind: 'project'; phase: 'naming' | 'creating' }
  | { kind: 'board'; phase: 'naming' | 'creating'; project: string | null }

// Where a new board's name is typed: the project it will be in, or null for none.
type BoardNaming = { project: string | null }

type HeaderProps = {
  docked: boolean

  // Whether the list can be kept open beside the board. Beside Home or Settings it stands
  // until it is closed.
  wide: boolean
  creating: boolean

  // The projects, and the one the list stands in, and whether something held above the list
  // would go up from it.
  projects: readonly BoardProject[]
  stand: string | null
  rising: boolean
  onStand: (id: string | null) => void
  onBoard: () => void
  onProject: () => void
  onPin: () => void
  onClose: () => void
}

// Pinning is offered only where there is room to keep the list beside the board. Standing in
// a project, the list is named for it, and the arrow before the name goes up one level.
function RailHeader(props: HeaderProps) {
  const { docked, wide, projects, stand, rising, onStand, onPin, onClose } = props
  const stood = projects.find((one) => one.id === stand) ?? null
  const up = projects.find((one) => one.id === stood?.parent)?.name ?? null
  const [adding, adding_set] = useState(false)
  const add = useRef<HTMLButtonElement>(null)
  return (
    <>
      <header className="rail__header" data-stood={stood !== null}>
        {stood !== null && (
          <Button
            kind="icon"
            className="rail__icon rail__up"
            data-target={rising || undefined}
            aria-label={`Up to ${up ?? 'all boards'}`}
            title={`Up to ${up ?? 'all boards'}`}
            onClick={() => onStand(stood.parent ?? null)}
          >
            {icon_step_back}
          </Button>
        )}
        <h2 className="rail__title" title={stood?.name}>
          {stood?.name ?? 'Boards'}
        </h2>
        <Button
          kind="disc"
          ref={add}
          className="rail__icon rail__add"
          aria-label="New"
          title="New"
          aria-haspopup="menu"
          aria-expanded={adding}
          onClick={() => adding_set(!adding)}
        >
          {icon_plus}
        </Button>
        {wide && (
          <Button
            kind="disc"
            className="rail__icon"
            aria-pressed={docked}
            aria-label="Keep the list open"
            title="Keep the list open"
            onClick={onPin}
          >
            {icon_pin}
          </Button>
        )}
        <Button
          kind="close"
          className="rail__icon"
          aria-label="Close the list of boards"
          title="Close"
          onClick={onClose}
        />
      </header>
      <Fold open={adding} className="rail__menu-fold">
        <AddMenu {...props} trigger={add} onDone={() => adding_set(false)} />
      </Fold>
    </>
  )
}

type AddProps = HeaderProps & { trigger: RefObject<HTMLButtonElement>; onDone: () => void }

// What the plus makes: a board, where the list stands, or a project there. One press for the
// two, so the header holds one button for making and not a row and a button.
function AddMenu({ creating, trigger, onBoard, onProject, onDone }: AddProps) {
  const menu = useRef<HTMLDivElement>(null)
  use_menu_focus(menu, true)
  use_menu_outside(menu, trigger, onDone)

  const dismiss = () => {
    onDone()
    trigger.current?.focus()
  }

  return (
    <div
      role="menu"
      className="rail__menu"
      aria-label="New"
      ref={menu}
      onKeyDown={(event) => menu_keys(event, dismiss)}
    >
      <Button
        kind="row"
        role="menuitem"
        tabIndex={-1}
        disabled={creating}
        onClick={() => {
          onDone()
          onBoard()
        }}
      >
        {icon_plus} New board
      </Button>
      <Button
        kind="row"
        role="menuitem"
        tabIndex={-1}
        onClick={() => {
          onDone()
          onProject()
        }}
      >
        {icon_project_new} New project
      </Button>
    </div>
  )
}

type ListProps = {
  role: Role
  sessions: SessionsState
  active: string | null
  stand: string | null
  menu: readonly BoardMenuItem[]
  creating: boolean

  // Whether a new project is being named: its field stands where the project will.
  naming: boolean
  onNamed: (name: string | null) => void

  // Where a new board is being named, if one is: its field stands where the board will.
  board_naming: BoardNaming | null
  onBoardNamed: (name: string | null, unnamed: boolean) => void

  // How many boards and projects were made here, each taking its field's place at once.
  made: number
  onStand: (id: string | null) => void

  // A project's name touched opens its page, on the pen; the stage has no such pages.
  onProject: ((id: string) => void) | null
  onMenu: () => void
  onChoose: (id: string) => void
  onCreate: (project: string) => void
  onProblem: (text: string | null) => void
  onRising: (rising: boolean) => void
}

// Each project under its heading, with the projects inside it under theirs, then the boards in
// none. Standing in a project, the list is only what is in it: its projects, then its boards.
// A new project is named at the top, where it will stand. While a board or project is held, the
// list shows it where it would go if let go now. One row's menu is open at most.
function RailList(props: ListProps) {
  const { sessions, active, stand } = props

  // A heading the person folded or unfolded stays as they left it for this visit. Otherwise
  // the project holding the board on screen is open, and so is one with nothing in it yet, and
  // standing in a project, so are the projects directly in it: they are what the person went to.
  const [folds, folds_set] = useState<Readonly<Record<string, boolean>>>({})
  const tally = use_tally(sessions, active)
  const listed: Filing = {
    projects: sessions.projects,
    loose: boards_loose(sessions.projects, sessions.list ?? [], sessions.arranged).map((b) => b.id),
  }

  // Whether a project is open, as the list stands now, whatever is held.
  const opened = (project: BoardProject): boolean => {
    const within = boards_within(listed.projects, project.id)
    const empty = within.length === 0 && projects_in(listed.projects, project.id).length === 0
    const shown = empty || (stand !== null && project.parent === stand)
    return folds[project.id] ?? (shown || (active !== null && within.includes(active)))
  }

  const fold = (id: string, open: boolean) => folds_set((all) => ({ ...all, [id]: open }))
  const menu = use_row_menu()
  const { nav_set, drag } = use_list_drag(props, listed, opened, fold, menu.set)
  const nav_ref = use_stand_turn(stand, drag !== null, nav_set)
  const { list } = sessions
  const { naming, board_field } = name_fields(props)

  if (list === null || (list.length === 0 && listed.projects.length === 0)) {
    return (
      <>
        {naming}
        {board_field(stand)}
        <RailStatus sessions={sessions} />
      </>
    )
  }

  const filing = drag?.filing ?? listed
  const { projects } = filing
  const stood = projects.find((project) => project.id === stand) ?? null
  const loose = stood === null ? filing.loose.flatMap((id) => list.filter((s) => s.id === id)) : []
  const own = stood === null ? loose : project_boards(stood, list)
  const headed = stood === null && projects.length > 0
  const row = rail_row(props, tally, drag?.held ?? null, menu)
  const parts = { props, list, filing, listed, drag, opened, fold, tally, row, menu, board_field }
  const section = rail_section(parts)
  return (
    <nav
      className="rail__nav"
      ref={nav_ref}
      aria-label={stood === null ? 'All boards' : `In ${stood.name}`}
      data-holding={drag !== null || undefined}
    >
      {naming}
      {projects_in(projects, stood?.id ?? null).map(section)}
      {headed && loose.length > 0 && (
        <h3 className="rail__loose" data-loose="true">
          In no project
        </h3>
      )}
      {board_field(stood?.id ?? null)}
      <BoardRows boards={own} headed={headed} row={row} />
    </nav>
  )
}

// Gone into a project or back up, the list stands and its rows rise in, as a chat's words do
// turning to another chat. Risen a level while a board is held, its rows glide there instead.
function use_stand_turn(
  stand: string | null,
  dragging: boolean,
  nav_set: (nav: HTMLElement | null) => void,
) {
  const turns = useRef({ stand, count: 0 })

  if (turns.current.stand !== stand) {
    turns.current = { stand, count: turns.current.count + (dragging ? 0 : 1) }
  }

  const turn = use_turn<HTMLElement>(turns.current.count) as MutableRefObject<HTMLElement | null>
  return useCallback(
    (nav: HTMLElement | null) => {
      nav_set(nav)
      turn.current = nav
    },
    [nav_set, turn],
  )
}

// A name's field folds open where what it names will stand, and back as it is let go; once
// that is made, it stands there in the field's place. The two fields can be side by side, so
// each has its own key: under one, the list lost the project's field and it stayed open.
function name_fields(props: ListProps) {
  const naming = (
    <Fold key={`project ${props.made}`} open={props.naming}>
      <ProjectNaming onNamed={props.onNamed} />
    </Fold>
  )
  const board_field = (project: string | null) => (
    <Fold key={`board ${props.made}`} open={props.board_naming?.project === project}>
      <BoardNamingField onNamed={props.onBoardNamed} />
    </Fold>
  )
  return { naming, board_field }
}

type NamingProps = { onNamed: (name: string | null, unnamed: boolean) => void }

// A new board's name, typed where the board will stand. Return on it empty makes the board
// unnamed, shown by the name the field offers.
function BoardNamingField({ onNamed }: NamingProps) {
  return (
    <div className="rail__naming">
      <NameField
        initial=""
        label="Board name"
        placeholder={board_unnamed}
        onDone={(name) => onNamed(name, false)}
        onEmpty={() => onNamed(null, true)}
      />
    </div>
  )
}

// A new project's name, typed where the project will stand: at the top of the projects.
function ProjectNaming({ onNamed }: { onNamed: (name: string | null) => void }) {
  return (
    <div className="rail__naming">
      <NameField initial="" label="Project name" placeholder="Name this project" onDone={onNamed} />
    </div>
  )
}

type RowMenu = {
  // Whether the menu of `held` is open, and opening or closing it. Closing one that is not
  // open leaves the open one be.
  open(held: Held): boolean
  open_set(held: Held, open: boolean): void

  // Opens the menu of `held`, closing any other, or with null closes it.
  set(held: Held | null): void
}

// The one row whose menu is open, if any.
function use_row_menu(): RowMenu {
  const [shown, shown_set] = useState<Held | null>(null)
  const same = (one: Held | null, other: Held) => one?.kind === other.kind && one.id === other.id
  return {
    open: (held) => same(shown, held),
    open_set: (held, open) => shown_set((now) => (open ? held : same(now, held) ? null : now)),
    set: shown_set,
  }
}

// The list's own element, once on the page, and a board or project held in it, if any.
function use_list_drag(
  props: ListProps,
  listed: Filing,
  opened: (project: BoardProject) => boolean,
  fold: (id: string, open: boolean) => void,
  menu: (held: Held | null) => void,
) {
  const { stand, onRising } = props
  const [nav, nav_set] = useState<HTMLElement | null>(null)
  const drag = use_rail_drag(nav, {
    filing: listed,
    stand,
    folded: (id) => listed.projects.some((project) => project.id === id && !opened(project)),
    unfold: (id) => fold(id, true),
    rise: () => props.onStand(listed.projects.find((one) => one.id === stand)?.parent ?? null),
    place: (held, from, to, next) => void rail_place(props, held, from, to, next),
    menu,
  })
  const rising = drag?.rising ?? false
  useEffect(() => onRising(rising), [onRising, rising])
  return { nav_set, drag }
}

type SectionParts = {
  props: ListProps
  list: readonly BoardSession[]

  // The filing shown, with what is held where it would go, and the filing as it is listed.
  filing: Filing
  listed: Filing
  drag: Drag | null
  opened(project: BoardProject): boolean
  fold(id: string, open: boolean): void
  tally(id: string): Tally
  row(session: BoardSession): ReactNode
  menu: RowMenu

  // A new board's field, where it is named in that project.
  board_field(project: string | null): ReactNode
}

// A project under its heading, with the projects and boards in it. A held project is shown
// folded, and the held one in a folded project shows under its name, where it latched.
function rail_section(parts: SectionParts) {
  const { props, list, filing, listed, drag, opened, fold, tally, row, menu, board_field } = parts
  const { projects } = filing
  const holds = (kind: Held['kind'], id: string) => drag?.held.kind === kind && drag.held.id === id
  const section = (project: BoardProject): ReactNode => {
    const within = boards_within(projects, project.id)
    const inner = projects_in(projects, project.id)
    const before = listed.projects.find((one) => one.id === project.id)
    const open = !holds('project', project.id) && (before === undefined || opened(before))
    const board = project.boards.find((id) => holds('board', id))
    const held_project = inner.find((one) => holds('project', one.id))
    const own: Held = { kind: 'project', id: project.id }
    const carried =
      board !== undefined ? (
        <BoardRows boards={list.filter((one) => one.id === board)} row={row} />
      ) : held_project !== undefined ? (
        section(held_project)
      ) : null
    return (
      <ProjectSection
        key={project.id}
        role={props.role}
        project={project}
        open={open}
        count={within.length}
        empty={within.length === 0 && inner.length === 0}
        tally={tally_sum(within.map(tally))}
        working={within.some((id) => props.sessions.working.includes(id))}
        held={holds('project', project.id)}
        target={drag?.target === project.id}
        carried={carried}
        sessions={props.sessions}
        creating={props.creating}
        naming={props.board_naming?.project === project.id}
        menu_open={menu.open(own)}
        onMenuOpen={(shown) => menu.open_set(own, shown)}
        onToggle={() => fold(project.id, !open)}
        onStand={() => {
          props.onStand(project.id)
          props.onProject?.(project.id)
        }}
        onCreate={() => props.onCreate(project.id)}
        onProblem={props.onProblem}
      >
        {inner.map(section)}
        {board_field(project.id)}
        <BoardRows boards={project_boards(project, list)} row={row} />
      </ProjectSection>
    )
  }
  return section
}

// Keeps a board or project put in another place by hand: the page shows it there at once, and
// the next list from the board has the last word.
async function rail_place(props: ListProps, held: Held, from: Place, to: Place, next: Filing) {
  const kept =
    held.kind === 'board'
      ? session_move(held.id, to.to, from.to, to.index)
      : project_move(held.id, to.to, from.to, to.index).then((project) => project !== null)
  props.sessions.place(next, kept)
  props.onProblem((await kept) ? null : 'Not moved. Check the list and try again.')
}

type RowsProps = {
  boards: readonly BoardSession[]

  // Under a heading of its own, so set in from the rail's edge like a project's boards.
  headed?: boolean
  row(session: BoardSession): ReactNode
}

// One list of boards: a project's, or the boards in none.
function BoardRows({ boards, headed, row }: RowsProps) {
  return (
    <ul className="rail__list" data-headed={headed}>
      {boards.map(row)}
    </ul>
  )
}

// What the list says while it has no boards to show: loading, not answered, or none yet.
function RailStatus({ sessions }: { sessions: SessionsState }) {
  if (sessions.list !== null) return <p className="rail__problem">No boards yet.</p>

  const text = sessions.failed ? 'The computer is not answering.' : 'Loading the boards'
  return (
    <p className="rail__problem" role="status">
      {text}
    </p>
  )
}

// What waits on a board, as this device knows it: answers unread and questions waiting. The
// board on screen has its own count of answers on Chat, kept as they arrive, and none here; a
// question waits there as anywhere. What another tab reads is read.
function use_tally(sessions: SessionsState, active: string | null): (id: string) => Tally {
  const [, read_set] = useState(0)
  use_follow_reads_tick()
  useEffect(() => {
    const heard = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(read_key(''))) read_set((count) => count + 1)
    }
    window.addEventListener('storage', heard)
    return () => window.removeEventListener('storage', heard)
  }, [])
  return (id) => {
    const news = sessions.news[id]

    if (news === undefined) return tally_none

    const tally = news_tally(news, reads_stored(id))

    if (id !== active) return tally

    return { marks: tally.marks.filter((kind) => kind === 'question'), more: false }
  }
}

// One board's row.
function rail_row(
  props: ListProps,
  tally: (id: string) => Tally,
  held: Held | null,
  row_menu: RowMenu,
) {
  const { role, sessions, active, menu, onMenu, onChoose } = props
  return (session: BoardSession) => {
    const own: Held = { kind: 'board', id: session.id }
    return (
      <RailItem
        key={session.id}
        role={role}
        session={session}
        active={session.id === active}
        held={held?.kind === 'board' && held.id === session.id}
        tally={tally(session.id)}
        working={sessions.working.includes(session.id)}
        listening={sessions.listening.includes(session.id)}
        sleeping={all_sleeping(sessions.presence[session.id])}
        menu={session.id === active ? menu : none}
        menu_open={row_menu.open(own)}
        onMenuOpen={(open) => row_menu.open_set(own, open)}
        onMenu={onMenu}
        onChoose={onChoose}
        onRenamed={sessions.merge}
        onRemoved={sessions.remove}
      />
    )
  }
}

type ItemProps = {
  role: Role
  session: BoardSession
  active: boolean

  // Held, to be put in another place.
  held: boolean
  tally: Tally
  working: boolean

  // An agent is there, at work or waiting for words.
  listening: boolean
  sleeping: boolean

  // The board on screen's own actions, and whether the row's menu is open.
  menu: readonly BoardMenuItem[]
  menu_open: boolean
  onMenuOpen: (open: boolean) => void
  onMenu: () => void
  onChoose: (id: string) => void
  onRenamed: (session: BoardSession) => void
  onRemoved: (id: string) => void
}

const none: readonly BoardMenuItem[] = []

function RailItem(props: ItemProps) {
  const { session, active, held, listening, menu, menu_open } = props
  const { onMenu, onMenuOpen, onRenamed, onRemoved } = props
  const link = useRef<HTMLAnchorElement>(null)
  const [editing, editing_set] = useState(false)
  const [problem, problem_set] = useState<string | null>(null)
  const marks = { 'data-active': active, 'data-board': session.id, 'data-held': held || undefined }
  const renamed = (outcome: Renamed) => {
    editing_set(false)
    const failed = typeof outcome === 'string'
    problem_set(failed ? not_renamed(outcome) : null)

    if (outcome !== null && !failed) onRenamed(outcome)

    window.requestAnimationFrame(() => {
      if (document.activeElement === document.body) link.current?.focus()
    })
  }

  // Renamed, the row stands and only its name turns into the field: its menu folds away as
  // it does on every other pick, and nothing under it moves.
  return (
    <li className="rail__item" {...(editing ? {} : marks)}>
      <BoardActions
        session={session}
        extra={menu}
        open={menu_open}
        link={link}
        onOpen={onMenuOpen}
        onExtra={onMenu}
        onRename={() => editing_set(true)}
        onRemove={(id) => relist_within(link.current, () => onRemoved(id))}
        onError={() => problem_set('Not deleted. Try again.')}
      >
        {editing ? (
          <RenameField session={session} onDone={renamed} />
        ) : (
          <>
            {listening && (
              <span
                className="rail__listening"
                data-testid="rail-listening"
                data-sleeping={props.sleeping || undefined}
              />
            )}
            <BoardLink {...props} link={link} />
          </>
        )}
      </BoardActions>
      {problem !== null && (
        <p className="rail__problem rail__problem--board" role="status">
          {problem}
        </p>
      )}
    </li>
  )
}

type LinkProps = ItemProps & { link: RefObject<HTMLAnchorElement> }

// The board's name, as its link. Its menu is its second thing, asked for by hand: see rail_drag.
function BoardLink(props: LinkProps) {
  const { session, active, tally, working, listening, link, onChoose } = props
  const href = board_draw_path(session.id)
  return (
    <a
      ref={link}
      className="rail__link"
      href={href}
      draggable={false}
      aria-current={active ? 'page' : undefined}
      aria-description="Hold for actions"
      aria-keyshortcuts="Shift+F10"
      onClick={(event) => {
        // A plain click switches here; a modifier click opens the board in its own tab.
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return

        if (event.altKey) return

        event.preventDefault()
        onChoose(session.id)
      }}
    >
      <span className="rail__name">{board_label(session)}</span>
      <RailMark tally={tally} working={working} />
      {session.name === null && session.id !== board_default_id && (
        <span className="rail__meta">{created_text(session.created_at_ms)}</span>
      )}
      <span className="visually-hidden">
        {mark_words({ tally, working, listening, sleeping: props.sleeping })}
      </span>
    </a>
  )
}

// The board as it is named now, or the name that could not be kept.
type Renamed = BoardSession | string | null

// Enter or leaving the field saves; Escape, or a name left empty or unchanged, keeps the old.
function RenameField({ session, onDone }: { session: BoardSession; onDone: (r: Renamed) => void }) {
  const [draft, draft_set] = useState(session.name ?? '')
  const finish = use_name_finish(async (save) => {
    const name = save ? board_name_clean(draft, board_name_length_max) : null

    if (name === null || name === session.name) return onDone(null)

    const outcome = await session_rename(session.id, name)
    assert(outcome.kind === 'failed' || outcome.session.id === session.id, 'renamed in place')
    onDone(outcome.kind === 'renamed' ? outcome.session : name)
  })

  return (
    <form
      className="rail__rename-form"
      onSubmit={(event) => {
        event.preventDefault()
        void finish(true)
      }}
    >
      <input
        className="rail__input"
        aria-label="Board name"
        value={draft}
        maxLength={board_name_length_max}
        autoFocus
        enterKeyHint="done"
        placeholder="Name this board"
        onChange={(event) => draft_set(event.target.value)}
        onBlur={() => void finish(true)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return

          event.stopPropagation()
          void finish(false)
        }}
      />
    </form>
  )
}

// When an unnamed board was made, which is what tells unnamed boards apart.
function created_text(created_at_ms: number): string {
  const created = new Date(created_at_ms)
  const today = new Date().toDateString() === created.toDateString()
  const time = created.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

  if (today) return `Today, ${time}`

  return `${created.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`
}

// A choice this device remembers, like the view.
function use_stored_flag(key: string): [boolean, (value: boolean) => void] {
  const [value, value_set] = useState(() => {
    try {
      return window.localStorage.getItem(key) === 'true'
    } catch {
      return false
    }
  })
  const store = useCallback(
    (next: boolean) => {
      value_set(next)

      try {
        window.localStorage.setItem(key, String(next))
      } catch {
        // Private browsing may refuse storage; the choice still holds for this visit.
      }
    },
    [key],
  )
  return [value, store]
}

// What waits unread behind the button for the list, over every other board.
function use_waiting(sessions: SessionsState, active: string | null): number {
  const tally = use_tally(sessions, active)
  const answers = (id: string) => tally(id).marks.filter((kind) => kind === 'answer').length
  return (sessions.list ?? []).reduce((sum, board) => sum + answers(board.id), 0)
}

// Its count at the button's corner, so the person sees from any page that an answer waits.
export function BoardsWaiting({ count }: { count: number }) {
  if (count === 0) return null
  return (
    <span className="boards-waiting" data-testid="boards-waiting" aria-hidden="true">
      {count > 99 ? '99+' : count}
    </span>
  )
}

export function boards_label(waiting: number): string {
  return waiting === 0 ? 'Boards' : `Boards, ${waiting} unread`
}
