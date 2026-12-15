// The Workflows tab, on Home (every board's) and on a project's page (its boards'), behind the
// flag `workflows`: a line for each workflow, with its board and where it stands, when it runs
// (by hand, or on its schedule too), its two weeks in bars, Play (or Stop while a run is open),
// and its sheet opened from all the rest of the line. On a phone and an iPad held upright, a
// line says the same over two or three lines, this week's runs on the board's line. A tap on
// the page outside an open sheet puts it away, unless its chat holds words typed there. See
// formal/Workflows.md.

import { useRef, useState, type MouseEvent, type MutableRefObject } from 'react'
import { board_label, type BoardSession } from '../shared/board_session'
import type { Run, Workflow, WorkflowState } from '../shared/workflows'
import type { FeaturesNow } from '../shared/features'
import type { TodoItem } from '../shared/todos'
import { Button } from './button'
import { TodoTabs, use_todo_page, type TodoPageState } from './todo_view'
import { StopButton } from './chat_work'
import { icon_offline, icon_play } from './icons'
import { ask_side_query } from './ask_sheet'
import { use_media } from './use_media'
import {
  count_said,
  run_open,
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

  // A tap on the page outside the sheet: it goes, unless that would lose typed words.
  readonly away: (event: MouseEvent) => void
}

// What a tap lands on that does a thing of its own: a line, Play, a tab, a field.
const pressable =
  'button, a, input, textarea, select, label, [role="button"], [contenteditable], .workflows__row'

// The workflows of a page and the one open on its sheet. Read only while the flag is on.
export function use_workflow_page(enabled: boolean): WorkflowPage {
  const snapshot = use_workflows(enabled)
  const [id, id_set] = useState<string | null>(null)
  const typed = useRef(() => false)
  const found = snapshot.state?.workflows.find((one) => one.id === id) ?? null
  const away = (event: MouseEvent) => {
    if (id === null || !(event.target instanceof Element)) return

    if (event.target.closest(pressable) !== null || typed.current()) return

    id_set(null)
  }
  return {
    enabled,
    snapshot,
    selected: enabled ? found : null,
    open: id_set,
    close: () => id_set(null),
    typed,
    away,
  }
}

// The workflows of the boards a page shows: on Home, all; on a project's page, its boards'.
export function workflows_shown(
  state: WorkflowState | null,
  boards: ReadonlySet<string> | null,
): Workflow[] {
  const all = state?.workflows ?? []
  return boards === null ? [...all] : all.filter((one) => boards.has(one.board))
}

// A page's to-dos and workflows, whose sheets stand in one place: opening one puts away the
// other, and the ask open, as `close_ask` does.
export function use_page_views(
  flags: FeaturesNow | null,
  filter: (items: readonly TodoItem[]) => readonly TodoItem[],
  close_ask: () => void,
) {
  const flow_page = use_workflow_page(flags?.workflows === true)
  const close = () => {
    close_ask()
    flow_page.close()
  }
  const todo = use_todo_page(flags?.todos === true, filter, close, flow_page.enabled)
  const open = (id: string) => {
    close_ask()
    todo.close_detail()
    flow_page.open(id)
  }
  return { todo, flow: { ...flow_page, open } }
}

type TabsProps = { todo: TodoPageState; flow: WorkflowPage; workflows: readonly Workflow[] }

// Overview, To do and Workflows, each where its flag is on; none where neither is.
export function PageTabs({ todo, flow, workflows }: TabsProps) {
  if (!todo.tabs) return null

  return (
    <TodoTabs
      tab={todo.tab}
      count={todo.open_count}
      onTab={todo.set_tab}
      todo={todo.enabled}
      workflows={flow.enabled ? workflows.length : null}
    />
  )
}

type ViewProps = {
  page: WorkflowPage
  workflows: readonly Workflow[]
  boards: readonly BoardSession[]

  // On a project's page each line says what its last run did, not its board.
  project: string | null
}

export function WorkflowsView({ page, workflows, boards, project }: ViewProps) {
  const side = use_media(ask_side_query)
  const { state, loaded, offline } = page.snapshot

  if (offline && state === null) return <WorkflowsOffline onRetry={page.snapshot.retry} />

  if (!loaded || state === null) return null

  if (workflows.length === 0) return <WorkflowsEmpty project={project} />

  const now_ms = Date.now()
  const names = new Map(boards.map((board) => [board.id, board_label(board)]))
  return (
    <section
      className="workflows"
      aria-label="Workflows"
      data-place="workflows"
      data-project={project !== null || undefined}
      data-sheet={(side && page.selected !== null) || undefined}
    >
      <Heads />
      <ul className="workflows__list">
        {workflows.map((workflow) => (
          <WorkflowRow
            key={workflow.id}
            {...{ workflow, state, now_ms, project }}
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
function WorkflowRow({ workflow, state, board, project, now_ms, selected, onOpen }: RowProps) {
  const runs = runs_of(state, workflow.id)
  const stands = standing(runs, now_ms)
  const week = runs_this_week(runs, now_ms)
  const when = when_words(workflow, now_ms)
  const stand_shown = project !== null || stands.kind !== 'done' ? stand_said(stands) : null
  const count = count_said(project === null ? week : runs.length, project !== null)
  const named = [workflow.name, board, stand_said(stands) ?? when, `${runs_said(week)} this week`]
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
            {stand_shown !== null && <StandWords stands={stands} />}
            {stand_shown === null && <span className="workflows__when-inline">{when}</span>}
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

function StandWords({ stands }: { stands: Standing }) {
  const said = stand_said(stands)

  if (said === null) return null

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

// Two weeks of runs, a bar a day, today last: as tall as its runs, rose where one failed.
export function RunBars({ bars }: { bars: readonly Bar[] }) {
  const most = Math.max(1, ...bars.map((bar) => bar.count))
  const total = bars.reduce((sum, bar) => sum + bar.count, 0)
  const failed = bars.filter((bar) => bar.failed).length
  const label =
    `${runs_said(total)} in two weeks` + (failed > 0 ? `, failed on ${failed} of the days` : '')
  return (
    <span className="workflows__bars work__bars" role="img" aria-label={label}>
      {bars.map((bar, day) => (
        <span
          key={day}
          className="work__bar"
          data-today={(bar.today && bar.count > 0) || undefined}
          data-failed={bar.failed || undefined}
          data-none={bar.count === 0 || undefined}
          style={
            bar.count === 0 ? undefined : { height: `${Math.max(25, (bar.count / most) * 100)}%` }
          }
        />
      ))}
    </span>
  )
}

function WorkflowsEmpty({ project }: { project: string | null }) {
  return (
    <section className="todo__lane todo__empty workflows__empty" aria-label="Empty">
      <h2>No workflows yet</h2>
      <p>
        {project === null
          ? 'Ask an agent on a board to make one. It shows up here, ready to run.'
          : `Ask an agent on a board of ${project} to make one. It shows up here, ready to run.`}
      </p>
    </section>
  )
}

function WorkflowsOffline({ onRetry }: { onRetry: () => void }) {
  return (
    <section className="todo__lane todo__offline" aria-label="Offline">
      <h2>
        <span className="todo__offline-icon" aria-hidden="true">
          {icon_offline}
        </span>
        Could not reach your Mac
      </h2>
      <p>Your workflows load again as soon as your Mac reconnects.</p>
      <div>
        <Button kind="action" onClick={onRetry}>
          Retry
        </Button>
      </div>
    </section>
  )
}
