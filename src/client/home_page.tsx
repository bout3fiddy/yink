import { useContext, useEffect, useMemo, useRef } from 'react'
import type { Ask } from '../shared/board_asks'
import type { BoardSession } from '../shared/board_session'
import { PageSheets } from './late_pages'
import type { SessionsState } from './board_sessions'
import {
  agent_ask,
  asks_listed,
  asks_now,
  asks_with_unread,
  asks_yes,
  use_ticks,
} from './home_asks'
import { agents_shown, use_latest, use_latest_read } from './home_latest'
import { HomeLines } from './home_lines'
import { agent_open } from './agent_open'
import type { Place } from './home_place'
import { home_page_visits_read, page_visit_open, use_page_visits_revision } from './page_visits'
import { BoardsOpen } from './boards_open'
import { icon_search, icon_settings } from './icons'
import { jump_open } from './jump_open'
import './home_page.css'
import { use_features } from './features_data'
import { use_follow_reads_tick } from './follow_client'
import { UpdateWaiting } from './update_data'
import { Button } from './button'
import { telemetry_home_shown } from './telemetry'
import { LaneOffline, TodoView } from './todo_view'
import { PageTabs, TabView, use_page_views, workflows_shown, WorkflowsView } from './workflow_view'

type Props = {
  sessions: SessionsState
  onChoose: (id: string) => void
  onGo: (to: Place) => void
}

export function HomeOverview(props: {
  scope: 'home' | 'project'
  latest: ReturnType<typeof use_latest>
  list: readonly BoardSession[]
  asks: readonly Ask[]
  onOpen: (ask: Ask) => void
  onChoose: (id: string) => void
  onCheck: (ask: Ask, checked: boolean) => void
}) {
  const { latest, list, asks } = props
  const { failed, retry } = use_latest_read()
  const revision = use_page_visits_revision()
  const visits = useMemo(() => home_page_visits_read(list), [list, revision])

  if (latest === null) {
    if (!failed) return null
    return (
      <LaneOffline
        title="Could not read Home"
        said="Home could not read what your Mac sent. Try again in a moment."
        onRetry={retry}
      />
    )
  }

  return (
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
        const ask = agent_ask(agent, asks)
        return ask === null ? agent_open(agent, props.onChoose) : props.onOpen(ask)
      }}
    />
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
  const shown = ticked(
    asks_listed(
      asks_yes(latest?.asks ?? [], flags?.yes_thumbs === true),
      list,
      flags?.workflows === true,
    ),
  )
  const asks = asks_with_unread(shown, latest?.entries ?? [], list)
  const views = use_page_views(flags, all_todos, 'home')
  const { todo, flow, ask_set: open_set } = views
  const workflows = workflows_shown(flow.snapshot.state, null)
  const overview = {
    latest,
    list,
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
