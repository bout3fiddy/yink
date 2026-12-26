// A page opens one board at a time. The address names the board,
// so a page can be reloaded, bookmarked, or opened beside another on a different board, and the
// server never has to know which board anyone is looking at. Switching boards changes the
// address and mounts the new board afresh: nothing of one board's canvas carries to the next.

import { board_home_chosen, board_home_hold } from './board_home_open'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { LineNotice } from './line_notice'
import { use_turn } from './motion'
import {
  board_draw_path,
  board_label,
  board_page_parse,
  type BoardSession,
} from '../shared/board_session'
import { project_of, type BoardProject } from '../shared/board_project'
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
  DrawChatHost,
  DrawPage,
  GuestBoardPage,
  GuestEndedPage,
  GuestKnockPage,
  home_next_fetch,
  ProjectPage,
} from './late_pages'
import { use_chat_open } from './chat_drawer'
import { chat_pin_clear, chat_pin_get, chat_pin_set, use_chat_pin } from './chat_pin'
import type { ChatPin } from './chat_pin'
import { chat_lane_keep } from './chat_state'
import type { ActiveCanvas } from './draw_page'
import type { ChatScope } from './chat_scope'
import { use_media } from './use_media'
import { Notice } from './notice'
import { JumpSheet } from './jump_sheet'
import { use_stand } from './rail_stand'
import { SessionShell } from './session_rail'
import { SettingsPage } from './settings_page'
import { use_multiplayer_me } from './multiplayer_data'

export function App({ initial }: { initial: string | null }) {
  const flags = use_features()
  const guest_screen = use_guest_screen(flags)
  if (guest_screen !== null) return guest_screen
  return <OwnerApp role="draw" initial={initial} />
}

function OwnerApp({ role, initial }: { role: Role; initial: string | null }) {
  const address = use_address(role, initial)
  const { board, board_set, place, choose, go, follow_board, follow_go } = address
  const flags = use_features()
  const sessions = use_sessions(role)
  const board_ids = sessions.list?.map((one) => one.id) ?? []
  use_follow_sync(role, flags?.follow === true, board_ids, follow_board, follow_go)
  const { standing, stand_set, active } = use_place(role, board, sessions)

  const apart = board === null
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

    window.history.replaceState(null, '', '/')
    board_set(null)
  }, [board, role, session])

  use_home_kept(apart, sessions.answered)

  const filed = session === null ? null : project_of(sessions.projects, session.id)
  const board_title = session === null ? null : board_label(session)
  use_app_title(screen, session, filed, opened)
  const turn = use_turn(screen === 'board' ? screen : place)
  const chat = use_app_chat(role, screen, active, board_title, sessions, choose)

  const shell = (
    <SessionShell
      role={role}
      sessions={sessions}
      active={active}
      title={board_title}
      project={filed}
      stand={standing}
      onStand={stand_set}
      onChoose={choose}
      screen={screen}
      onScreen={go}
    >
      <div className="board board--draw" data-linked={chat.linked} data-chat={chat.showing}>
        {screen === 'board' && board_content(active, session, sessions, chat)}
        {screen !== 'board' && <OwnPage {...{ screen, opened, sessions, address, turn }} />}
        {chat.host}
      </div>
      <JumpSheet sessions={sessions} active={active} onChoose={choose} />
      <LineNotice lost={screen === 'board' ? null : sessions.failed} />
    </SessionShell>
  )
  return <Visit.Provider value={address.visit}>{shell}</Visit.Provider>
}

function pinned_title_for(sessions: SessionsState, pinned: ChatPin): string {
  const found = sessions.list?.find((candidate) => candidate.id === pinned.board)
  return found === undefined ? pinned.title : board_label(found)
}

// Opening a board from the chat, on its page: for its own chat, or for a place in it pressed in
// another board's, which stays open.
function use_chat_leaves(onChoose: (id: string) => void) {
  const on_go_place = useCallback(
    (target_board: string) => {
      board_home_hold(target_board)
      onChoose(target_board)
    },
    [onChoose],
  )
  const on_go_board = useCallback(
    (target_board: string) => {
      chat_pin_clear()
      on_go_place(target_board)
    },
    [on_go_place],
  )
  return { on_go_board, on_go_place }
}

// Persistent chat state at the app shell so an open chat stays mounted and never reloads
// across boards, Home, project pages, or Settings.
function use_app_chat(
  role: Role,
  screen: Screen,
  board: string | null,
  board_title: string | null,
  sessions: SessionsState,
  onChoose: (id: string) => void,
) {
  const [canvas, canvas_set] = useState<ActiveCanvas | null>(null)
  const [scope, scope_set] = useState<ChatScope | null>(null)
  const [chat_open, chat_open_raw] = use_chat_open(role, board ?? undefined)
  const pinned = use_chat_pin()
  const set_open = useCallback(
    (open: boolean) => {
      if (!open) chat_pin_clear()
      else if (board !== null && board_title !== null && chat_pin_get() === null) {
        chat_pin_set(board, board_title)
      }
      chat_open_raw(open)
    },
    [chat_open_raw, board, board_title],
  )
  const on_board = screen === 'board' && board !== null && board_title !== null
  useEffect(() => {
    if (!on_board || board === null || board_title === null) return
    if (chat_open && pinned === null) chat_pin_set(board, board_title)
    else if (pinned?.on_own === true) chat_pin_set(pinned.board, pinned.title, false)
  }, [on_board, chat_open, board, board_title, pinned])

  const chat_session = chat_open && pinned !== null ? pinned.board : board
  const chat_title = chat_open && pinned !== null ? pinned_title_for(sessions, pinned) : board_title
  // On a phone, hide a board's chat on Home, project pages, and Settings unless opened there.
  const narrow = use_media('(max-width: 720px)')
  const showing =
    on_board ? chat_open : (!narrow || pinned?.on_own === true) && chat_open && pinned !== null
  const linked = board !== null && canvas?.session === board ? canvas.linked : false
  const on_select_chat = useCallback(
    (target_board: string, target_title: string, target_lane: string | null) => {
      if (target_lane !== null) chat_lane_keep(target_board, target_lane)
      chat_pin_set(target_board, target_title, !on_board)
    },
    [on_board],
  )
  const leaves = use_chat_leaves(onChoose)
  const mounted = (on_board || (chat_open && pinned !== null)) && chat_session !== null
  const host = mounted ? (
    <DrawChatHost
      board_session={on_board ? board : null}
      board_title={on_board ? board_title : null}
      chat_session={chat_session}
      chat_title={chat_title ?? 'Scratch pad'}
      chat_open={showing}
      set_open={set_open}
      on_select_chat={on_select_chat}
      {...leaves}
      sessions={sessions}
      canvas={canvas}
      onScope={scope_set}
    />
  ) : null
  return { chat_open: showing, set_open, scope, canvas_set, linked, showing, host }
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

      address_write(source, board_draw_path(id))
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

  const open = use_place_open(board === null ? place : 'home', leave)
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
  const board = board_page_parse(window.location.pathname)?.id ?? null
  const me = use_multiplayer_me(mp_on && raw_code === null, board)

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

// A project changes the list beside Home, never the board named by the address.
function use_place(role: Role, board: string | null, sessions: SessionsState) {
  const [stand, stand_set] = use_stand(role)
  const standing = sessions.projects.some((one) => one.id === stand) ? stand : null
  return { standing, stand_set, active: board }
}

function board_content(
  board: string | null,
  session: BoardSession | null,
  sessions: SessionsState,
  chat: ReturnType<typeof use_app_chat>,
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

  const title = board_label(session)
  return (
    <DrawPage
      session={board}
      title={title}
      started_ms={session.created_at_ms}
      chat_open={chat.chat_open}
      set_open={chat.set_open}
      shared_scope={chat.scope}
      onCanvas={chat.canvas_set}
    />
  )
}
