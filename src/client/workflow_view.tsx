// The Workflows tab, on Home (every board's) and on a project's page (its boards'), behind the
// flag `workflows`: a line for each workflow, with its board and where it stands, when it runs
// (by hand, or on its schedule too), its two weeks in bars, Play (or Stop while a run is open),
// and its sheet opened from all the rest of the line. On a phone and an iPad held upright, a
// line says the same over two or three lines, this week's runs on the board's line. A tap on
// the page outside an open sheet puts it away, unless its chat holds words typed there. See
// formal/Workflows.md.

import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import type { AgentNow } from '../shared/board_agents_now'
import type { Ask } from '../shared/board_asks'
import { board_label, type BoardSession } from '../shared/board_session'
import type { Run, Workflow, WorkflowState } from '../shared/workflows'
import type { FeaturesNow } from '../shared/features'
import type { TodoItem } from '../shared/todos'
import { Button } from './button'
import {
  LaneEmpty,
  LaneOffline,
  TodoTabs,
  use_todo_page,
  type PageSheet,
  type PageTab,
  type SheetState,
  type TodoPageState,
} from './todo_view'
import { StopButton } from './chat_work'
import { icon_play } from './icons'
import { StepWords } from './chat_inline'
import { DayBars } from './home_work'
import { use_turn } from './motion'
import { use_update_offered } from './newer_page'
import { reload_when_free } from './kept_page'
import {
  ago_said,
  count_said,
  run_open,
  run_title,
  run_title_agent,
  runs_of,
  runs_said,
  runs_this_week,
  standing,
  two_weeks,
  when_words,
  type Bar,
  type Standing,
} from './workflow_words'
import {
  use_workflows,
  workflow_play,
  workflow_stop,
  type WorkflowsSnapshot,
} from './workflows_data'
import './workflow_view.css'

export type WorkflowPage = {
  readonly enabled: boolean
  readonly snapshot: WorkflowsSnapshot & { readonly retry: () => void }
  readonly selected: Workflow | null
  readonly open: (id: string) => void
  readonly close: () => void

  // Whether the sheet's chat holds words the person typed, as its chat says while it is open.
  readonly typed: MutableRefObject<() => boolean>
}

// What a tap lands on in the page that does a thing of its own: a line, Play, a tab, a field.
const pressable =
  'button, a, input, textarea, select, label, [role="button"], [contenteditable], .workflows__row'

// The workflows of a page and the one open on its sheet, the page's one sheet. Read only while
// the flag is on.
export function use_workflow_page(enabled: boolean, sheet: SheetState): WorkflowPage {
  const snapshot = use_workflows(enabled)
  const typed = useRef(() => false)
  const id = sheet.open?.kind === 'workflow' ? sheet.open.id : null
  const found = snapshot.state?.workflows.find((one) => one.id === id) ?? null
  const close = () => {
    if (sheet.open?.kind === 'workflow') sheet.set(null)
  }
  use_away(enabled && found !== null, typed, close)
  return {
    enabled,
    snapshot,
    selected: enabled ? found : null,
    open: (next) => sheet.set({ kind: 'workflow', id: next }),
    close,
    typed,
  }
}

// While a workflow's sheet is open, a tap anywhere outside it puts it away: on the page where
// nothing is pressed, on the list of boards, Home among it. A line or Play on the page does its
// own thing, and words typed in the sheet's chat keep it. The sheet's own shade says so itself.
function use_away(open: boolean, typed: MutableRefObject<() => boolean>, close: () => void) {
  const closing = useRef(close)
  closing.current = close
  useEffect(() => {
    if (!open) return

    const click = (event: globalThis.MouseEvent) => {
      const at = event.target

      if (!(at instanceof Element) || !at.isConnected) return

      if (at.closest('.bottom-sheet, .bottom-sheet__tint, dialog') !== null) return

      if (at.closest('main') !== null && at.closest(pressable) !== null) return

      if (!typed.current()) closing.current()
    }
    document.addEventListener('click', click)
    return () => document.removeEventListener('click', click)
  }, [open, typed])
}

// The workflows of the boards a page shows: on Home, all; on a project's page, its boards'.
export function workflows_shown(
  state: WorkflowState | null,
  boards: ReadonlySet<string> | null,
): Workflow[] {
  const all = state?.workflows ?? []
  return boards === null ? [...all] : all.filter((one) => boards.has(one.board))
}

// A page's to-dos, workflows and asks, whose sheets are one: opening one puts away whichever
// was open, and so does a change of tab. `place` names the page whose tab is kept.
export function use_page_views(
  flags: FeaturesNow | null,
  filter: (items: readonly TodoItem[]) => readonly TodoItem[],
  place: string,
) {
  const [open, set] = useState<PageSheet>(null)
  const sheet: SheetState = { open, set }
  const flow = use_workflow_page(flags?.workflows === true, sheet)
  const todo = use_todo_page(flags?.todos === true, filter, sheet, flow.enabled, place)
  const ask = open?.kind === 'ask' ? open.ask : null
  const ask_set = (next: Ask | null) => set(next && { kind: 'ask', ask: next })
  return { todo, flow, ask, ask_set }
}

type TabsProps = { todo: TodoPageState; flow: WorkflowPage; workflows: readonly Workflow[] }

// Overview, To do and Workflows, each where its flag is on; none where neither is.
export function PageTabs({ todo, flow, workflows }: TabsProps) {
  if (!todo.tabs) return null

  return (
    <>
      <TodoTabs
        tab={todo.tab}
        count={todo.open_count}
        onTab={todo.set_tab}
        todo={todo.enabled}
        workflows={flow.enabled ? workflows.length : null}
      />
      {(todo.snapshot.behind || flow.snapshot.behind) && <PageBehind />}
    </>
  )
}

// The computer runs a newer Yink than this page, which cannot read its lists any more. The page
// is changed for the newer one by itself once nobody is at it (kept_page.ts); this is sooner.
function PageBehind() {
  // The list of boards has Update then: one place says it.
  if (use_update_offered()) return null
  return (
    <p className="page-behind" role="status">
      Yink has a newer version
      <Button kind="action" onClick={reload_when_free}>
        Reload
      </Button>
    </p>
  )
}

// What a page shows under its tabs. Turned to another tab, the page stands and what the tab
// shows rises in where the last one stood.
export function TabView({ tab, children }: { tab: PageTab; children: ReactNode }) {
  const turn = use_turn(tab)
  return (
    <div className="home__view" ref={turn}>
      {children}
    </div>
  )
}

type ViewProps = {
  page: WorkflowPage
  workflows: readonly Workflow[]
  boards: readonly BoardSession[]

  // On a project's page each line says what its last run did, not its board.
  project: string | null

  // The agents at work now, across the boards: a running line says what its agent is doing.
  agents: readonly AgentNow[]
}

const offline_said = 'Your workflows load again as soon as your Mac reconnects.'

export function WorkflowsView({ page, workflows, boards, project, agents }: ViewProps) {
  const { state, loaded, offline, problem } = page.snapshot

  if (problem !== null && state === null) {
    return (
      <LaneOffline
        title="Could not read your workflows"
        said={problem}
        onRetry={page.snapshot.retry}
      />
    )
  }

  if (offline && state === null) {
    return <LaneOffline said={offline_said} onRetry={page.snapshot.retry} />
  }

  if (!loaded || state === null) return null

  if (workflows.length === 0) {
    return <LaneEmpty title="No workflows yet" line={empty_said(project)} />
  }

  const now_ms = Date.now()
  const names = new Map(boards.map((board) => [board.id, board_label(board)]))
  return (
    <section
      className="workflows"
      aria-label="Workflows"
      data-place="workflows"
      data-project={project !== null || undefined}
    >
      <Heads />
      <ul className="workflows__list">
        {workflows.map((workflow) => (
          <WorkflowRow
            key={workflow.id}
            {...{ workflow, state, now_ms, project, agents }}
            board={names.get(workflow.board) ?? 'A board'}
            selected={page.selected?.id === workflow.id}
            onOpen={() => page.open(workflow.id)}
          />
        ))}
      </ul>
    </section>
  )
}

// The names over the columns, where there is room for columns.
function Heads() {
  return (
    <div className="workflows__heads">
      <span className="workflows__col" aria-hidden="true" />
      <span className="workflows__col workflows__col-when" aria-hidden="true">
        When
      </span>
      <span className="workflows__col workflows__col-bars" aria-hidden="true">
        Two weeks
      </span>
      <span className="workflows__col-end" aria-hidden="true" />
    </div>
  )
}

type RowProps = {
  agents: readonly AgentNow[]
  workflow: Workflow
  state: WorkflowState
  board: string
  project: string | null
  now_ms: number
  selected: boolean
  onOpen: () => void
}

// One workflow: the whole line opens its sheet, its rounded corners too, and Play or Stop stands
// over its end. When it
// runs has a column where Home is wide; narrower, it goes on the board's line, or under it where
// the line says how the workflow stands, and this week's runs go on the board's line too.
function WorkflowRow(props: RowProps) {
  const { workflow, state, board, project, now_ms, selected, onOpen } = props
  const runs = runs_of(state, workflow.id)
  const doing = run_doing(run_open(runs), props.agents)
  const stands = standing(runs, now_ms)
  const done = stands.kind === 'done' ? done_said(runs, now_ms) : null
  const week = runs_this_week(runs, now_ms)
  const when = when_words(workflow, now_ms)
  const stand_shown = project !== null || stands.kind !== 'done' ? stand_said(stands) : null
  const count = count_said(project === null ? week : runs.length, project !== null)
  const stand_label =
    done?.agent === true ? `Its agent said: ${done.title} ${done.ago}` : stand_said(stands)
  const named = [workflow.name, board, stand_label ?? when, `${runs_said(week)} this week`]
  return (
    <li
      className="workflows__row"
      data-selected={selected || undefined}
      data-stand={stand_shown !== null || undefined}
      onClick={(event) => event.target === event.currentTarget && onOpen()}
    >
      <Button
        kind="row"
        className="workflows__open"
        aria-label={named.join(', ')}
        data-selected={selected || undefined}
        onClick={onOpen}
      >
        <span className="workflows__body">
          <span className="workflows__name">{workflow.name}</span>
          <span className="workflows__meta">
            {project === null && <span className="workflows__board">{board}</span>}
            {stand_shown !== null && <StandWords stands={stands} doing={doing} done={done} />}
            <span className="workflows__when-inline">{when}</span>
            {week > 0 && <span className="workflows__week">{runs_said(week)} this week</span>}
          </span>
        </span>
        <span className="workflows__when">{when}</span>
        <RunBars bars={two_weeks(runs, now_ms)} />
        <span className="workflows__count">{count}</span>
      </Button>
      <PlayOrStop workflow={workflow} open={run_open(runs)} />
    </li>
  )
}

const stand_said = (stands: Standing): string | null =>
  stands.kind === 'running' ? 'Running' : stands.kind === 'none' ? null : stands.words

type Done = { readonly title: string; readonly ago: string; readonly agent: boolean }

function done_said(runs: readonly Run[], now_ms: number): Done | null {
  const last = runs.find((run) => run.outcome !== null)

  if (last?.outcome == null) return null

  return {
    title: run_title(last),
    ago: ago_said(last.outcome.ended_at_ms, now_ms),
    agent: run_title_agent(last),
  }
}

// What a running line says: its agent and that agent's latest line, as Home's card says it.
type Doing = { name: string; text: string } | null

function run_doing(open: Run | null, agents: readonly AgentNow[]): Doing {
  if (open?.agent === undefined) return null

  const now = agents.find((one) => one.board === open.board && one.name === open.agent)
  return { name: open.agent, text: now?.text ?? '' }
}

function StandWords({
  stands,
  doing,
  done,
}: {
  stands: Standing
  doing: Doing
  done: Done | null
}) {
  const said = stand_said(stands)

  if (said === null) return null

  if (stands.kind === 'done' && done !== null) {
    return (
      <span className="workflows__stand" data-stand="done">
        {done.agent ? (
          <span className="chat-text">
            <span className="chat-text__paragraph">{done.title}</span>
          </span>
        ) : (
          done.title
        )}
        {` ${done.ago}`}
      </span>
    )
  }

  if (stands.kind === 'running' && doing !== null) {
    return (
      <span className="workflows__stand" data-stand="running">
        <span className="work__dot" aria-hidden="true" />
        <span className="workflows__agent">{doing.name}</span>
        <span className="workflows__doing">
          <StepWords text={doing.text === '' ? 'Starting' : doing.text} />
        </span>
      </span>
    )
  }

  return (
    <span className="workflows__stand" data-stand={stands.kind}>
      {stands.kind === 'running' && <span className="work__dot" aria-hidden="true" />}
      {said}
    </span>
  )
}

// Play, or Stop while a run is open. Play takes a fresh key each press: one press, one run.
export function PlayOrStop({ workflow, open }: { workflow: Workflow; open: Run | null }) {
  const [busy, busy_set] = useState(false)

  if (open !== null) {
    return (
      <span className="workflows__play">
        <StopButton
          key={open.id}
          edged
          label={`Stop ${workflow.name}`}
          stop={() => void workflow_stop(open.id)}
        />
      </span>
    )
  }

  const play = async () => {
    busy_set(true)
    await workflow_play(workflow.id)
    busy_set(false)
  }
  return (
    <span className="workflows__play">
      <Button
        kind="play-edged"
        aria-label={`Run ${workflow.name}`}
        title="Run"
        aria-busy={busy}
        disabled={busy}
        onClick={() => void play()}
      >
        {icon_play}
      </Button>
    </span>
  )
}

// Two weeks of runs, a bar a day, today last, as Home draws a board's asks: rose where one failed.
export function RunBars({ bars }: { bars: readonly Bar[] }) {
  const total = bars.reduce((sum, bar) => sum + bar.count, 0)
  const failed = bars.filter((bar) => bar.failed).length
  const label =
    `${runs_said(total)} in two weeks` + (failed > 0 ? `, failed on ${failed} of the days` : '')
  return (
    <DayBars
      className="workflows__bars"
      days={bars.map((bar) => bar.count)}
      failed={bars.map((bar) => bar.failed)}
      label={label}
    />
  )
}

const empty_said = (project: string | null) =>
  project === null
    ? 'Ask an agent on a board to make one. It shows up here, ready to run.'
    : `Ask an agent on a board of ${project} to make one. It shows up here, ready to run.`
