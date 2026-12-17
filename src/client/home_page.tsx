// Home: where the pen opens, on no board. Now, what is at work and what waits on the person
// across every board; then the boards touched last, each with what it is about, to carry on
// with; then each project, its week drawn as squares to scale. Any ask opens to where it stands.
// Beside the list of boards on a wide screen; on a narrow one the list opens over it from the
// button at its top left, where a board keeps its own.

import { useContext, useEffect, useRef } from 'react'
import type { Ask } from '../shared/board_asks'
import type { BoardSession } from '../shared/board_session'
import { PageSheets } from './late_pages'
import type { SessionsState } from './board_sessions'
import { agent_ask, asks_listed, asks_now, asks_with_unread, use_ticks } from './home_asks'
import { agents_shown, use_latest } from './home_latest'
import { HomeLines } from './home_lines'
import { RailOpenContext, type Place } from './home_place'
import { BoardsWaiting, boards_label } from './session_rail'
import { icon_boards, icon_packs, icon_settings } from './icons'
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

function HomeOverview(props: {
  latest: ReturnType<typeof use_latest>
  list: readonly BoardSession[]
  agents: ReturnType<typeof agents_shown>
  asks: readonly Ask[]
  onOpen: (ask: Ask) => void
  onChoose: (id: string) => void
  onCheck: (ask: Ask, checked: boolean) => void
}) {
  const { latest, list, agents, asks } = props

  if (latest === null) return null

  return (
    <HomeLines
      waiting={asks_now(asks).check}
      working={agents.working}
      list={list}
      onAsk={props.onOpen}
      onCheck={props.onCheck}
      onAgent={(agent) => {
        const ask = agent_ask(agent, asks)
        return ask === null ? props.onChoose(agent.board) : props.onOpen(ask)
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
  const agents = agents_shown(latest?.agents ?? [], latest?.entries ?? [], list)
  const { tick, ticked, untickable } = use_ticks()
  const flags = use_features()
  const shown = ticked(asks_listed(latest?.asks ?? [], list, flags?.workflows === true))
  const asks = asks_with_unread(shown, latest?.entries ?? [], list)
  const views = use_page_views(flags, all_todos, 'home')
  const { todo, flow, ask_set: open_set } = views
  const workflows = workflows_shown(flow.snapshot.state, null)
  const overview = { latest, list, agents, asks }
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
            <HomeOverview {...overview} onOpen={open_set} onChoose={onChoose} onCheck={tick} />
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
  const flags = use_features()
  return (
    <header className="home__top">
      <BoardsOpen />
      <h1 className="home__title">Home</h1>
      {flags?.packs === true && (
        <Button
          kind="disc"
          className="home__settings"
          aria-label="Packs"
          title="Packs"
          onClick={() => onGo('packs')}
        >
          {icon_packs}
        </Button>
      )}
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
