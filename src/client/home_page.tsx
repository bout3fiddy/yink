// Home: where the pen opens, on no board. Two sentences on how things stand, then what waits on
// the person across every board and who is at work, as lines (home_lines.tsx). Any line opens
// its ask's sheet; an answer swipes to be checked. Boards and projects open from the list.
// Beside the list of boards on a wide screen; on a narrow one the list opens over it from the
// button at its top left, where a board keeps its own.

import { useContext, useEffect, useMemo, useRef } from 'react'
import type { Ask } from '../shared/board_asks'
import type { BoardSession } from '../shared/board_session'
import { PageSheets } from './late_pages'
import type { SessionsState } from './board_sessions'
import { agent_ask, asks_listed, asks_now, asks_with_unread, use_ticks } from './home_asks'
import { agents_shown, use_latest } from './home_latest'
import { HomeLines } from './home_lines'
import { HomeQuickComposer, type RouteThread } from './home_quick_composer'
import { agent_open } from './agent_open'
import { RailOpenContext, type Place } from './home_place'
import { home_page_visits_read, page_visit_open } from './page_visits'
import { BoardsWaiting, boards_label } from './session_rail'
import { icon_boards, icon_search, icon_settings } from './icons'
import { jump_open } from './jump_open'
import './home_page.css'
import { use_features } from './features_data'
import { use_follow_reads_tick } from './follow_client'
import { UpdateWaiting } from './update_data'
import { Button } from './button'
import { telemetry_home_shown } from './telemetry'
import { TodoView } from './todo_view'
import { PageTabs, TabView, use_page_views, workflows_shown, WorkflowsView } from './workflow_view'

type Props = {
  sessions: SessionsState
  onChoose: (id: string) => void
  onGo: (to: Place) => void
}

function board_abouts(latest: ReturnType<typeof use_latest>): Record<string, string> {
  const map: Record<string, string> = {}
  for (const one of latest?.boards ?? []) {
    const told = (one as { told?: { about?: unknown } }).told
    if (typeof told?.about === 'string' && told.about !== '') map[one.id] = told.about
  }
  return map
}

function active_threads(latest: ReturnType<typeof use_latest>): RouteThread[] {
  if (!latest) return []
  const by_chat = new Map<string, string[]>()
  const asks = [...latest.asks].sort((a, b) => (b.at_ms ?? 0) - (a.at_ms ?? 0))
  for (const ask of asks) {
    const chat = (ask as { chat?: string }).chat
    const title = ask.title?.trim()
    if (!chat || !title) continue
    const key = `${ask.board}:${chat}`
    const list = by_chat.get(key) ?? []
    if (!list.includes(title) && list.length < 3) {
      list.push(title)
      by_chat.set(key, list)
    }
  }
  return latest.agents.map((a) => ({
    board_id: a.board,
    chat_id: a.id,
    agent_name: a.name,
    state: a.state,
    page: a.page ?? null,
    page_name: a.page_name ?? null,
    titles: by_chat.get(`${a.board}:${a.id}`) ?? [],
  }))
}

// Home and a project's Overview differ only in which boards they cover and whether
// opening them counts as a visit to Home.
export function HomeOverview(props: {
  scope: 'home' | 'project'
  latest: ReturnType<typeof use_latest>
  list: readonly BoardSession[]
  projects?: SessionsState['projects']
  sheet_open?: boolean
  asks: readonly Ask[]
  onOpen: (ask: Ask) => void
  onChoose: (id: string) => void
  onCheck: (ask: Ask, checked: boolean) => void
}) {
  const { latest, list, projects, sheet_open, asks } = props
  const visits = useMemo(() => home_page_visits_read(list), [list])
  const abouts = useMemo(() => board_abouts(latest), [latest])
  const threads = useMemo(() => active_threads(latest), [latest])

  if (latest === null) return null

  return (
    <>
      <HomeLines
        scope={props.scope}
        waiting={asks_now(asks).check}
        working={agents_shown(latest.agents, latest.entries, list).working}
        list={list}
        visits={visits}
        agents={latest.agents}
        onAsk={props.onOpen}
        onCheck={props.onCheck}
        onVisit={(visit) => page_visit_open(visit.board, visit.page, props.onChoose)}
        onAgent={(agent) => {
          // Working on an ask, its panel opens, as a line that waits does; else the board, on the
          // page the agent last worked on, with its chat open.
          const ask = agent_ask(agent, asks)
          return ask === null ? agent_open(agent, props.onChoose) : props.onOpen(ask)
        }}
      />
      {props.scope === 'home' && !sheet_open && (
        <HomeQuickComposer
          list={list}
          projects={projects ?? []}
          abouts={abouts}
          threads={threads}
          visits={visits}
          onChoose={props.onChoose}
        />
      )}
    </>
  )
}

const all_todos = <T,>(items: T) => items

export function HomePage({ sessions, onChoose, onGo }: Props) {
  const latest = use_latest()
  use_home_timed(latest !== null)
  use_follow_reads_tick()
  const list = sessions.list ?? []
  const { tick, ticked, untickable } = use_ticks()
  const flags = use_features()
  const shown = ticked(asks_listed(latest?.asks ?? [], list, flags?.workflows === true))
  const asks = asks_with_unread(shown, latest?.entries ?? [], list)
  const views = use_page_views(flags, all_todos, 'home')
  const { todo, flow, ask_set: open_set } = views
  const workflows = workflows_shown(flow.snapshot.state, null)
  const overview = {
    latest,
    list,
    projects: sessions.projects,
    sheet_open: views.ask !== null,
    asks,
    onOpen: open_set,
    onChoose,
    onCheck: tick,
  }
  return (
    <>
      <main className="home" aria-label="Home">
        <HomeTop onGo={onGo} />
        <PageTabs todo={todo} flow={flow} workflows={workflows} />
        <TabView tab={todo.tab}>
          {todo.tab === 'workflows' ? (
            <WorkflowsView
              page={flow}
              workflows={workflows}
              boards={list}
              project={null}
              agents={latest?.agents ?? []}
            />
          ) : todo.tab === 'todo' ? (
            <TodoView
              {...todo.snapshot}
              onRetry={todo.snapshot.retry}
              items={todo.items}
              show_project={true}
              empty_place={null}
              projects={sessions.projects}
              boards={list}
              selected_id={todo.selected?.id ?? null}
              onOpen={todo.open_item}
            />
          ) : (
            <HomeOverview scope="home" {...overview} />
          )}
        </TabView>
      </main>
      <PageSheets
        {...{ views, asks, list, untickable, tick, onChoose }}
        projects={sessions.projects}
        agents={latest?.agents ?? []}
      />
    </>
  )
}

// How long Home takes to show its data, told once each time it is opened (telemetry.ts).
function use_home_timed(shown: boolean): void {
  const opened_ms = useRef(performance.now())
  useEffect(() => {
    if (shown) telemetry_home_shown(opened_ms.current)
  }, [shown])
}

function HomeTop({ onGo }: { onGo: (to: Place) => void }) {
  const waits = useContext(UpdateWaiting)
  return (
    <header className="home__top">
      <BoardsOpen />
      <h1 className="home__title">Home</h1>
      <Button kind="disc" aria-label="Jump" title="Jump (⌘K)" onClick={jump_open}>
        {icon_search}
      </Button>
      <Button
        kind="disc"
        className="home__settings"
        aria-label={waits ? 'Settings, an update is out' : 'Settings'}
        title="Settings"
        onClick={() => onGo('settings')}
      >
        {icon_settings}
        {waits && <span className="update-dot" aria-hidden="true" />}
      </Button>
    </header>
  )
}

// The list of boards, on a phone: the button a board has at its top left, at Home's.
function BoardsOpen() {
  const opener = useContext(RailOpenContext)

  if (opener === null) return null

  return (
    <Button
      kind="disc"
      ref={opener.toggle}
      className="home__boards"
      aria-label={boards_label(opener.waiting)}
      title="Boards"
      aria-expanded={opener.open}
      aria-controls={opener.rail}
      onClick={opener.onOpen}
    >
      {icon_boards}
      <BoardsWaiting count={opener.waiting} />
    </Button>
  )
}
