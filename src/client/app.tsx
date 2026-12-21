// A page is one role, the pen or the stage, on one board at a time. The address names the board,
// so a page can be reloaded, bookmarked, or opened beside another on a different board, and the
// server never has to know which board anyone is looking at. Switching boards changes the
// address and mounts the new board afresh: nothing of one board's canvas carries to the next.

import { board_home_chosen } from './board_home_open'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { LineNotice } from './line_notice'
import { use_turn } from './motion'
import {
  board_draw_path,
  board_label,
  board_page_parse,
  board_stage_path,
  type BoardSession,
} from '../shared/board_session'
import { boards_within, project_of, type BoardProject } from '../shared/board_project'
import type { Role } from '../shared/constants'
import { use_sessions, type SessionsState } from './board_sessions'
import { feature_of_place } from '../shared/features'
import { use_features } from './features_data'
import { held_turn } from './held_fetch'
import { Visit } from './visit'
import { follow_board_chosen, follow_place_chosen, use_follow_sync } from './follow_bindings'
import { HomePage } from './home_page'
import { place_named, place_path, place_project, type Place, type Screen } from './home_place'
import { home_press_give } from './home_press'
import { home_snapshot_install } from './home_snapshot'
import {
  DrawPage,
  GuestBoardPage,
  GuestEndedPage,
  GuestKnockPage,
  home_next_fetch,
  ProjectPage,
  StagePage,
} from './late_pages'
import { Notice } from './notice'
import { JumpSheet } from './jump_sheet'
import { use_stand } from './rail_stand'
import { SessionShell } from './session_rail'
import { SettingsPage } from './settings_page'
import { use_multiplayer_me } from './multiplayer_data'

export function App({ role, initial }: { role: Role; initial: string | null }) {
  const flags = use_features()
  const guest_screen = use_guest_screen(flags)
  if (guest_screen !== null) return guest_screen
  return <OwnerApp role={role} initial={initial} />
}

function OwnerApp({ role, initial }: { role: Role; initial: string | null }) {
  const address = use_address(role, initial)
  const { board, board_set, place, choose, go, follow_board, follow_go } = address
  const flags = use_features()
  const sessions = use_sessions(role)
  const board_ids = sessions.list?.map((one) => one.id) ?? []
  use_follow_sync(role, initial, flags?.follow === true, board_ids, follow_board, follow_go)
  const { standing, stand_set, active } = use_place(role, board, sessions)

  // The pen on no board is at Home, in its Settings or on a project's page. The stage is the
  // Mac's own screen, which always shows a board.
  const apart = role === 'draw' && board === null
  const shown = place_project(place)
  const screen: Screen = !apart ? 'board' : shown === null ? (place as Screen) : 'project'
  const opened = sessions.projects.find((one) => one.id === shown) ?? null
  const session = sessions.list?.find((candidate) => candidate.id === active) ?? null

  // A page which actually had this board open returns to its role's default address. A
  // stale bookmark still explains the missing board; it never silently opens another canvas.
  const last_known = useRef<string | null>(null)
  useEffect(() => {
    const previous = last_known.current
    last_known.current = session === null ? null : board

    if (session !== null || board === null || previous !== board) return

    if (board_page_parse(window.location.pathname)?.id !== board) return

    window.history.replaceState(null, '', role === 'draw' ? '/draw' : '/')
    board_set(null)
  }, [board, role, session])

  use_home_kept(apart, sessions.answered)

  const filed = session === null ? null : project_of(sessions.projects, session.id)
  use_app_title(screen, session, filed, opened)
  // Turned to another page of its own (Home, a project's, Settings), from one of them or
  // from a board, the place stands and the page rises in where the last one stood.
  const turn = use_turn(screen === 'board' ? screen : place)

  const shell = (
    <SessionShell
      role={role}
      sessions={sessions}
      active={active}
      title={session === null ? null : board_label(session)}
      project={filed}
      stand={standing}
      onStand={stand_set}
      onChoose={choose}
      screen={screen}
      onScreen={go}
    >
      {screen === 'board' && board_content(role, active, session, sessions)}
      {screen !== 'board' && <OwnPage {...{ screen, opened, sessions, address, turn }} />}
      <JumpSheet sessions={sessions} active={active} onChoose={choose} />
      <LineNotice lost={screen === 'board' ? null : sessions.failed} />
    </SessionShell>
  )
  return <Visit.Provider value={address.visit}>{shell}</Visit.Provider>
}

// On no board: what a press opens next is fetched once Home is up to date, and Home is kept as
// it looks, for the next opening.
function use_home_kept(apart: boolean, answered: boolean): void {
  // The first screen of the app's own is up.
  useEffect(home_press_give, [])
  useEffect(() => {
    if (!apart) return

    return home_snapshot_install()
  }, [apart])
  useEffect(() => {
    if (!apart || !answered) return

    return home_next_fetch()
  }, [apart, answered])
}

type OwnProps = {
  screen: Exclude<Screen, 'board'>
  opened: BoardProject | null
  sessions: SessionsState
  address: ReturnType<typeof use_address>
  turn: RefObject<HTMLDivElement>
}

// Home, a project's page and Settings: the pages of their own, beside no board, in one
// place, which stands as one turns to another and the page turned to rises in.
function OwnPage({ screen, opened, sessions, address, turn }: OwnProps) {
  const { choose, go } = address
  const home = () => go('home')
  return (
    <div className="page-turn" ref={turn}>
      {screen === 'home' && <HomePage sessions={sessions} onChoose={choose} onGo={go} />}
      {screen === 'project' && (
        <ProjectPage project={opened} sessions={sessions} onChoose={choose} onHome={home} />
      )}
      {screen === 'settings' && <SettingsPage entry={address.settings_entry} onHome={home} />}
    </div>
  )
}

// The tab's title, said plainly: the place, the project a board is in, then the app.
function use_app_title(
  screen: Screen,
  session: BoardSession | null,
  filed: { readonly name: string } | null,
  opened: { readonly name: string } | null,
): void {
  const project = filed?.name ?? null
  const within = project === null ? '' : ` in ${project}`
  const named = session === null ? 'Yink' : `${board_label(session)}${within}, Yink`
  const project_title = opened?.name ?? 'Project'
  const titles = { home: 'Home', settings: 'Settings', project: project_title }
  const title = screen === 'board' ? named : `${titles[screen]}, Yink`
  useEffect(() => {
    window.document.title = title
  }, [title])
}

// Whether the place may be shown. A place of a feature this computer has switched off is not
// there, and its address becomes Home's; until the computer has said, the place waits, empty.
function use_place_open(place: Place, leave: () => void): boolean {
  const flags = use_features()
  const flagged = feature_of_place(place)
  const closed = flagged !== null && flags?.[flagged] === false
  useEffect(() => {
    if (closed) leave()
  }, [closed, leave])
  return flagged === null || flags?.[flagged] === true
}

type Navigation = 'person' | 'follow'

function address_write(source: Navigation, path: string): void {
  if (source === 'person') window.history.pushState(null, '', path)
  else window.history.replaceState(null, '', path)
}

// A board chosen from a list opens on its home: its pages, and what waits there.
function board_chosen(visit: (source: Navigation, id: string) => void, id: string): void {
  visit('person', id)
  board_home_chosen(id)
}

// Where the page is: on a board, or on none, at Home, in Settings or on a project's page. The
// address says it, and back and forward move between them as they do between pages.
function use_address(role: Role, initial: string | null) {
  const [board, set] = useState(initial)
  const [settings_entry, enter] = useState(0)
  const [place, place_set] = useState(() => place_named(window.location.search))
  // Back and Follow may name the same place again. Its open card still owns
  // its first answer. Remember the address even before React renders the turn.
  const [visit, visit_set] = useState(() => new AbortController())
  const here = useRef({ board: initial, place, visit })
  const board_set = useCallback((next: string | null) => {
    const prior = here.current
    const place = next === null ? place_named(window.location.search) : prior.place
    if (next === prior.board && place === prior.place) return
    const visit = new AbortController()
    here.current = { board: next, place, visit }
    prior.visit.abort()
    held_turn(next)
    visit_set(visit)
    set(next)
  }, [])

  // Back and forward move between boards and places as they do between pages.
  useEffect(() => {
    const pop = () => {
      const parsed = board_page_parse(window.location.pathname)

      if (parsed === null || parsed.role !== role) return

      board_set(parsed.id)
      place_set(place_named(window.location.search))
    }
    window.addEventListener('popstate', pop)
    return () => window.removeEventListener('popstate', pop)
  }, [role])

  const board_visit = useCallback(
    (source: Navigation, id: string) => {
      if (id === board) return

      address_write(source, role === 'draw' ? board_draw_path(id) : board_stage_path(id))
      board_set(id)
      if (source === 'person') follow_board_chosen(role, id)
    },
    [board, role, board_set],
  )
  const follow_board = useCallback((id: string) => board_visit('follow', id), [board_visit])
  const choose = useCallback((id: string) => board_chosen(board_visit, id), [board_visit])

  const place_visit = useCallback((source: Navigation, to: Place) => {
    address_write(source, place_path(to, window.location.search))
    board_set(null)
    place_set(to)
    if (source === 'person') {
      if (to === 'settings') enter((previous) => previous + 1)
      follow_place_chosen(to)
    }
  }, [board_set])
  const follow_go = useCallback((to: Place) => place_visit('follow', to), [place_visit])
  const go = useCallback((to: Place) => place_visit('person', to), [place_visit])

  // Home, in place of an address that names nowhere: back does not return to it.
  const leave = useCallback(() => follow_go('home'), [follow_go])

  const open = use_place_open(role === 'draw' && board === null ? place : 'home', leave)
  return {
    board, board_set, place, choose, go, open, follow_board, follow_go, settings_entry,
    visit: visit.signal,
  }
}

function guest_code_from_url(): string | null {
  const code = new URLSearchParams(window.location.search).get('guest')
  return code !== null && /^[0-9a-f]{32}$/.test(code) ? code : null
}

function guest_mode_hint(): boolean {
  try {
    return window.sessionStorage.getItem('tldraw-sync.guest-mode') === '1'
  } catch {
    return false
  }
}

function use_guest_screen(flags: ReturnType<typeof use_features>) {
  const raw_code = guest_code_from_url()
  const hinted = raw_code !== null || guest_mode_hint()
  const mp_on = flags?.multiplayer === true
  const me = use_multiplayer_me(mp_on && raw_code === null)

  if (flags === null && hinted) return <Notice text="Opening the shared board" />
  if (!mp_on) return null
  if (raw_code !== null) return <GuestKnockPage code={raw_code} />
  if (me.kind === 'loading' && hinted) return <Notice text="Opening the shared board" />
  if (me.kind === 'revoked') return <GuestEndedPage />
  if (me.kind === 'guest') {
    return (
      <GuestBoardPage
        guest={me.guest}
        board_name={me.board_name}
        owner_name={me.owner_name}
      />
    )
  }
  return null
}

// Where the list stands, and the board on screen. Where the list stood as the page opened picks
// the board at the role's own address; going up or into a project later moves the list, never
// the board on screen.
function use_place(role: Role, board: string | null, sessions: SessionsState) {
  const [stand, stand_set] = use_stand(role)
  const [opened_in] = useState(stand)
  const standing = sessions.projects.some((one) => one.id === stand) ? stand : null
  return { standing, stand_set, active: board_shown(role, board, sessions, opened_in) }
}

// The board the address names. At the stage's own address, where the list stood as the page
// opened names it: the first board in that project, or the first board of all. The pen's own
// address names no board: it is Home.
function board_shown(
  role: Role,
  board: string | null,
  sessions: SessionsState,
  opened_in: string | null,
) {
  if (role === 'draw') return board

  const listed = sessions.projects.some((one) => one.id === opened_in)
  const first = listed && opened_in !== null ? boards_within(sessions.projects, opened_in) : []
  return board ?? first[0] ?? sessions.list?.[0]?.id ?? null
}

function board_content(
  role: Role,
  board: string | null,
  session: BoardSession | null,
  sessions: SessionsState,
) {
  // A board missing from the list this device kept may be newer than the list.
  if (sessions.list === null || (session === null && !sessions.answered)) {
    const unheard = sessions.failed ? 'The computer is not answering.' : 'Finding the board…'
    return <Notice text={unheard} />
  }

  if (board === null) return null

  if (session === null) {
    return <Notice text="There is no such board. Open the list of boards to choose one." />
  }

  // Each board is mounted afresh: its sketch, canvas, chat and draft are its own.
  const title = board_label(session)

  if (role === 'draw') {
    return <DrawPage key={board} session={board} title={title} started_ms={session.created_at_ms} />
  }

  return (
    <StagePage
      key={`${board}:${session.created_at_ms}`}
      session={board}
      title={title}
      started_ms={session.created_at_ms}
    />
  )
}
