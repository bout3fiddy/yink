// A project's page of work, laid out as Home is: what waits on the person across the project
// and who is at work there, side by side; then a line for each of its boards, with the boards of
// the projects inside it: its latest ask, its two weeks in bars and how many it had done this
// week. The busiest boards come first; the quiet fold into one line at the foot. On a phone the
// columns stand one under the other and a line leaves out its latest ask. Any ask opens as on
// Home.

import { useRef, useState } from 'react'
import type { AgentNow } from '../shared/board_agents_now'
import { ask_days_count, type Ask } from '../shared/board_asks'
import { projects_within, type BoardProject } from '../shared/board_project'
import { board_label, type BoardSession } from '../shared/board_session'
import { PageSheets } from './page_sheets'
import type { SessionsState } from './board_sessions'
import {
  agent_ask,
  ask_latest,
  asks_listed,
  asks_now,
  asks_who,
  asks_with_unread,
  boards_asks,
  boards_in,
  use_ticks,
  type BoardAsks,
} from './home_asks'
import { use_follow_reads_tick } from './follow_client'
import { agents_shown, use_latest } from './home_latest'
import { opens } from './home_rows'
import { AgentCards, AskCards, ColumnHead, DayBars, Discs, use_now } from './home_work'
import { Fold } from './motion'
import { agent_open } from './agent_open'
import { icon_back, icon_row_opens } from './icons'
import './home_page.css'
import { Button } from './button'
import { use_features } from './features_data'
import { todos_for_project, TodoView, use_todo_page } from './todo_view'
import {
  PageTabs,
  TabView,
  use_page_views,
  workflows_shown,
  WorkflowsView,
  type WorkflowPage,
} from './workflow_view'

type Props = {
  // The project, or null when it is not listed, as when it was deleted.
  project: BoardProject | null
  sessions: SessionsState
  onChoose: (id: string) => void
  onHome: () => void
}

type BodyProps = {
  project: BoardProject
  sessions: SessionsState
  latest: ReturnType<typeof use_latest>
  list: readonly BoardSession[]
  boards: readonly BoardSession[]
  asks: readonly Ask[]
  agents: readonly AgentNow[]
  todo: ReturnType<typeof use_todo_page>
  flow: WorkflowPage
  onOpen: (ask: Ask) => void
  onTick: (ask: Ask) => void
  onChoose: (id: string) => void
}

function ProjectBody(props: BodyProps) {
  const { project, sessions, latest, list, boards, asks, agents, todo, flow } = props
  const { busy, quiet } = boards_asks(boards, asks, Date.now())
  const { check } = asks_now(asks)
  const days = new Map((latest?.days ?? []).map((one) => [one.board, one.days]))
  const workflows = workflows_shown(flow.snapshot.state, new Set(boards.map((one) => one.id)))
  const onAgent = (agent: AgentNow) => {
    const ask = agent_ask(agent, asks)
    return ask === null ? agent_open(agent, props.onChoose) : props.onOpen(ask)
  }
  return (
    <>
      <p className="work__sub">
        {boards.length === 1 ? '1 board' : `${boards.length} boards`}
        {agents.length > 0 &&
          `, ${agents.length} ${agents.length === 1 ? 'agent' : 'agents'} working`}
      </p>
      <PageTabs todo={todo} flow={flow} workflows={workflows} />
      <TabView tab={todo.tab}>
        {todo.tab === 'workflows' ? (
          <WorkflowsView
            page={flow}
            workflows={workflows}
            boards={list}
            project={project.name}
            agents={latest?.agents ?? []}
          />
        ) : todo.tab === 'todo' ? (
          <TodoView
            state={todo.snapshot.state}
            loaded={todo.snapshot.loaded}
            offline={todo.snapshot.offline}
            onRetry={todo.snapshot.retry}
            items={todo.items}
            show_project={false}
            empty_place={project.name}
            projects={sessions.projects}
            boards={list}
            selected_id={todo.selected?.id ?? null}
            onOpen={todo.open_item}
          />
        ) : (
          <>
            {latest !== null && (
              <ProjectNow
                {...{ check, agents, list, onAgent }}
                onOpen={props.onOpen}
                onTick={props.onTick}
              />
            )}
            {latest !== null && busy.length > 0 && (
              <Lines busy={busy} asks={asks} days={days} onChoose={props.onChoose} />
            )}
            {latest !== null && quiet.length > 0 && (
              <Quiet rows={quiet} asks={asks} days={days} onChoose={props.onChoose} />
            )}
          </>
        )}
      </TabView>
    </>
  )
}

export function ProjectPage({ project, sessions, onChoose, onHome }: Props) {
  const latest = use_latest()
  use_follow_reads_tick()
  const list = sessions.list ?? []
  const { tick, ticked, untickable } = use_ticks()
  const boards = project === null ? [] : boards_in(project, list, sessions.projects)
  const ids = new Set(boards.map((one) => one.id))
  const project_ids = project ? projects_within(sessions.projects, project.id) : new Set<string>()
  const views = use_page_views(
    use_features(),
    (items) => todos_for_project(items, project_ids, ids),
    `project-${project?.id ?? 'gone'}`,
  )
  const { todo, flow, ask_set: open_set } = views
  const listed = ticked(asks_listed(latest?.asks ?? [], list, flow.enabled))
  const asks = asks_with_unread(listed, latest?.entries ?? [], list).filter((a) => ids.has(a.board))
  const agents = agents_shown(latest?.agents ?? [], latest?.entries ?? [], list).working.filter(
    (agent) => ids.has(agent.board),
  )
  return (
    <>
      <main className="home" aria-label={project?.name ?? 'Project'}>
        <header className="home__top">
          <Button
            kind="disc" className="settings__back" aria-label="Home" title="Home" onClick={onHome}
          >
            {icon_back}
          </Button>
          <h1 className="home__title">{project?.name ?? 'Project'}</h1>
        </header>
        {project === null ? (
          sessions.answered && <p className="home__none">This project is gone.</p>
        ) : (
          <ProjectBody
            {...{ project, sessions, latest, list, boards, asks, agents, todo, flow, onChoose }}
            onOpen={open_set}
            onTick={(ask) => tick(ask, true)}
          />
        )}
      </main>
      {project !== null && (
        <PageSheets
          {...{ views, asks, list, untickable, tick, onChoose }}
          projects={sessions.projects}
          agents={latest?.agents ?? []}
        />
      )}
    </>
  )
}

type NowProps = {
  check: readonly Ask[]
  agents: readonly AgentNow[]
  list: readonly BoardSession[]
  onOpen: (ask: Ask) => void
  onAgent: (agent: AgentNow) => void
  onTick: (ask: Ask) => void
}

// What waits on the person across the project, each with its tick, and who is at work there,
// side by side as on Home; one under the other on a phone.
function ProjectNow({ check: asked, agents: at_work, list, onOpen, onAgent, onTick }: NowProps) {
  const columns = useRef<HTMLDivElement>(null)
  const { check, agents } = use_now(asked, at_work, columns)
  return (
    <div className="work__now" ref={columns}>
      <section className="work__column" aria-label="To check">
        <ColumnHead tone="check" count={check.length} />
        <AskCards
          asks={check}
          list={list}
          none="Nothing to check"
          onOpen={onOpen}
          onTick={onTick}
        />
      </section>
      <section className="work__column" aria-label="Working">
        <ColumnHead tone="working" count={agents.length} />
        <AgentCards agents={agents} list={list} none="Nobody at work" onOpen={onAgent} />
      </section>
    </div>
  )
}

type LinesProps = {
  busy: readonly BoardAsks[]
  asks: readonly Ask[]
  days: ReadonlyMap<string, readonly number[]>
  onChoose: (id: string) => void
}

// The busy boards, a line each under heads.
function Lines({ busy, asks, days, onChoose }: LinesProps) {
  return (
    <section className="work__boards" aria-label="Boards">
      <div className="work__line work__line-heads">
        <h3 className="work__column-head">Boards</h3>
        <span className="work__line-latest" aria-hidden="true">
          Latest ask
        </span>
        <span aria-hidden="true">Two weeks</span>
        <span aria-hidden="true">Done</span>
      </div>
      <ul className="work__lines">
        {busy.map((row) => (
          <li key={row.board.id}>
            <Line
              row={row}
              latest={ask_latest(asks, row.board.id)}
              days={days.get(row.board.id)}
              onChoose={onChoose}
            />
          </li>
        ))}
      </ul>
    </section>
  )
}

type LineProps = {
  row: BoardAsks
  latest: Ask | null

  // Its asks on each of the last two weeks' days; none told is none had.
  days: readonly number[] | undefined
  quiet?: boolean
  onChoose: (id: string) => void
}

// The computer leaves out a board with no asks in two weeks: its days are all empty.
const days_none: readonly number[] = Array.from({ length: ask_days_count }, () => 0)

// One board: who worked there and its name, which opens it; its latest ask, left out on a
// phone; its two weeks in bars; how many it had done this week. A quiet board's line is the
// same, quieter, and names who asked last there, as nobody did this week.
function Line({ row, latest, days, quiet = false, onChoose }: LineProps) {
  const { board, working, check, done } = row
  const now = asks_who([...working, ...check, ...done])
  const who = now.length > 0 || latest === null ? now : asks_who([latest])
  return (
    <a className="work__line" data-quiet={quiet || undefined} {...opens(board.id, onChoose)}>
      <span className="work__board-name">
        <Discs names={who.slice(0, 2)} />
        <span>{board_label(board)}</span>
      </span>
      <span className="work__line-latest">{latest?.title}</span>
      <span>
        <DayBars days={days ?? days_none} />
      </span>
      <span className="work__line-done">
        {done.length}
        <span className="visually-hidden"> done this week</span>
      </span>
    </a>
  )
}

// The boards with nothing open and nothing done this week, folded into one line. Opened, each is
// a board's line as above, quieter: who asked last, its latest ask, its two weeks, none done.
type QuietProps = {
  rows: readonly BoardAsks[]
  asks: readonly Ask[]
  days: ReadonlyMap<string, readonly number[]>
  onChoose: (id: string) => void
}

function Quiet({ rows, asks, days, onChoose }: QuietProps) {
  const [open, open_set] = useState(false)
  return (
    <div className="work__quiet">
      <Button
        kind="quiet"
        className="work__more"
        aria-expanded={open}
        onClick={() => open_set(!open)}
      >
        <span className="home__fold" data-open={open || undefined} aria-hidden="true">
          {icon_row_opens}
        </span>
        {rows.length === 1 ? '1 quiet board' : `${rows.length} quiet boards`}
      </Button>
      <Fold open={open}>
        <ul className="work__lines">
          {rows.map((row) => (
            <li key={row.board.id}>
              <Line
                row={row}
                latest={ask_latest(asks, row.board.id)}
                days={days.get(row.board.id)}
                quiet
                onChoose={onChoose}
              />
            </li>
          ))}
        </ul>
      </Fold>
    </div>
  )
}
