// Shared tab bar, tab state hook, and to-do list used by both Home (all projects) and each
// Project page (one project and its child boards), keeping both screens consistent.

import { useRef, useState } from 'react'
import type { Ask } from '../shared/board_asks'
import type { BoardProject } from '../shared/board_project'
import { board_label, type BoardSession } from '../shared/board_session'
import {
  days_left_label,
  due_label,
  due_tone,
  today_iso,
  todo_skip_streak_offer,
  todos_sort_open,
  type TodoItem,
  type TodoState,
} from '../shared/todos'
import { Button } from './button'
import { Disc } from './home_work'
import { icon_offline, icon_row_opens, icon_tick } from './icons'
import { Fold, use_relisted } from './motion'
import {
  todo_keep,
  todo_mute_board,
  todo_skip,
  todo_update,
  use_todos,
  type TodosSnapshot,
} from './todos_data'
import './todo_view.css'

export type PageTab = 'overview' | 'todo' | 'workflows'

// The one sheet a page has open: an ask, a to-do or a workflow, or none. Opening one puts away
// the one before, and so does a change of tab: no sheet ever stands under another.
export type PageSheet =
  | { readonly kind: 'ask'; readonly ask: Ask }
  | { readonly kind: 'todo'; readonly id: string }
  | { readonly kind: 'workflow'; readonly id: string }
  | null

export type SheetState = {
  readonly open: PageSheet
  readonly set: (next: PageSheet) => void
}

export type TodoPageState = {
  readonly enabled: boolean

  // Whether the Workflows tab is there, behind its own flag, and whether any tab is.
  readonly workflows: boolean
  readonly tabs: boolean
  readonly tab: PageTab
  readonly snapshot: TodosSnapshot & { readonly retry: () => void }
  readonly items: readonly TodoItem[]
  readonly open_count: number
  readonly selected: TodoItem | null
  readonly set_tab: (next: PageTab) => void
  readonly open_item: (item: TodoItem) => void
  readonly close_detail: () => void
}

const tab_key = (place: string) => `tldraw-sync.page.tab.${place}`
const page_tabs: readonly PageTab[] = ['overview', 'todo', 'workflows']

// The tab a page was left on, on this device, so the app opened again lands where it was.
export function tab_stored(place: string): PageTab {
  try {
    const kept = window.localStorage.getItem(tab_key(place))
    return page_tabs.find((tab) => tab === kept) ?? 'overview'
  } catch {
    return 'overview'
  }
}

function tab_keep(place: string, tab: PageTab): void {
  try {
    window.localStorage.setItem(tab_key(place), tab)
  } catch {
    // Without storage the tab lasts as long as the page.
  }
}

// A page's tabs and its to-dos, the to-do open being the page's one sheet. `place` names the
// page whose tab is kept: Home, or a project.
export function use_todo_page(
  enabled: boolean,
  filter: (items: readonly TodoItem[]) => readonly TodoItem[],
  sheet: SheetState,
  workflows: boolean,
  place: string,
): TodoPageState {
  const snapshot = use_todos(enabled)
  const [tab, tab_set] = useState<PageTab>(() => tab_stored(place))
  const todo_id = sheet.open?.kind === 'todo' ? sheet.open.id : null
  const shown = (tab === 'todo' && enabled) || (tab === 'workflows' && workflows)
  const active_tab: PageTab = shown ? tab : 'overview'
  const items = filter(snapshot.state?.items ?? [])
  const open_count = items.filter((one) => one.status === 'open').length
  const selected =
    enabled && todo_id !== null ? (items.find((one) => one.id === todo_id) ?? null) : null
  return {
    enabled,
    workflows,
    tabs: enabled || workflows,
    tab: active_tab,
    snapshot,
    items,
    open_count,
    selected,
    set_tab: (next) => {
      tab_set(next)
      tab_keep(place, next)
      sheet.set(null)
    },
    open_item: (item) => sheet.set({ kind: 'todo', id: item.id }),
    close_detail: () => {
      if (sheet.open?.kind === 'todo') sheet.set(null)
    },
  }
}

type TabsProps = {
  tab: PageTab
  count: number
  onTab: (tab: PageTab) => void

  // Whether To do is there; and the Workflows tab's count of active workflows, or null when
  // it is not there.
  todo?: boolean
  workflows?: number | null
}

export function TodoTabs({ tab, count, onTab, todo = true, workflows = null }: TabsProps) {
  return (
    <div className="todo__tabs" role="tablist" aria-label="View">
      <Button
        kind="quiet"
        role="tab"
        aria-selected={tab === 'overview'}
        className="todo__tab"
        onClick={() => onTab('overview')}
      >
        Overview
      </Button>
      {todo && (
        <Button
          kind="quiet"
          role="tab"
          aria-selected={tab === 'todo'}
          className="todo__tab"
          onClick={() => onTab('todo')}
        >
          To do
          {count > 0 && <span className="todo__tab-count">{count}</span>}
        </Button>
      )}
      {workflows !== null && (
        <Button
          kind="quiet"
          role="tab"
          aria-selected={tab === 'workflows'}
          className="todo__tab"
          data-place="workflows-tab"
          onClick={() => onTab('workflows')}
        >
          Workflows
          {workflows > 0 && <span className="todo__tab-count">{workflows}</span>}
        </Button>
      )}
    </div>
  )
}

export function todos_for_project(
  items: readonly TodoItem[],
  project_ids: ReadonlySet<string>,
  board_ids: ReadonlySet<string>,
): TodoItem[] {
  return items.filter(
    (one) =>
      (one.project !== null && project_ids.has(one.project)) ||
      (one.board !== null && board_ids.has(one.board)),
  )
}

type RowProps = {
  item: TodoItem
  today: string
  project_name: string | null
  board_name: string | null
  show_project: boolean
  selected: boolean
  busy: boolean
  onToggle: (item: TodoItem) => void
  onOpen: (item: TodoItem) => void
}

function TodoRow(props: RowProps) {
  const { item, today, project_name, board_name, show_project, selected, busy } = props
  const tone = item.due_date !== null ? due_tone(item.due_date, today) : null
  const label = item.due_date !== null ? due_label(item.due_date, today) : null
  const is_done = item.status === 'done'
  return (
    <li className="todo__row" data-done={is_done || undefined} data-reflow={item.id}>
      <Button
        kind="icon"
        className="todo__tick"
        data-done={is_done || undefined}
        disabled={busy}
        aria-label={is_done ? `Reopen: ${item.title}` : `Done: ${item.title}`}
        title={is_done ? 'Reopen' : 'Done'}
        onClick={() => props.onToggle(item)}
      >
        {icon_tick}
      </Button>
      <Button
        kind="row"
        className="todo__open"
        data-selected={selected || undefined}
        onClick={() => props.onOpen(item)}
      >
        <span className="todo__body">
          <span className="todo__title">{item.title}</span>
          <span className="todo__meta">
            <Disc who={item.who} board={item.board} small />
            {show_project && project_name !== null && (
              <span className="todo__project">{project_name}</span>
            )}
            {board_name !== null ? (
              <span>{board_name}</span>
            ) : item.who === null && (!show_project || project_name === null) ? (
              <span>You</span>
            ) : null}
            {label !== null && (
              <span className="todo__due-inline" data-tone={tone ?? undefined}>
                {label}
              </span>
            )}
          </span>
        </span>
        {label !== null && (
          <span className="todo__due" data-tone={tone ?? undefined}>
            {label}
          </span>
        )}
        <span className="todo__chevron" aria-hidden="true">
          {icon_row_opens}
        </span>
      </Button>
    </li>
  )
}

type SuggestedRowProps = {
  item: TodoItem
  today: string
  now_ms: number
  project_name: string | null
  board_name: string | null
  show_project: boolean
  selected: boolean
  busy: boolean
  onOpen: (item: TodoItem) => void
  onKeep: (item: TodoItem) => void
  onSkip: (item: TodoItem) => void
}

function SuggestedRow(props: SuggestedRowProps) {
  const { item, today, now_ms, project_name, board_name, show_project, selected, busy } = props
  const timing =
    item.due_date !== null
      ? `Due ${due_label(item.due_date, today)}`
      : item.expires_at_ms !== null
        ? days_left_label(item.expires_at_ms, now_ms)
        : null
  return (
    <li className="todo__srow" data-reflow={item.id}>
      <span className="todo__disc-slot">
        <Disc who={item.who} board={item.board} />
      </span>
      <div className="todo__sbody">
        <Button
          kind="row"
          className="todo__open"
          data-selected={selected || undefined}
          onClick={() => props.onOpen(item)}
        >
          <span className="todo__body">
            <span className="todo__title">{item.title}</span>
            <span className="todo__meta">
              {show_project && project_name !== null && (
                <span className="todo__project">{project_name}</span>
              )}
              {board_name !== null && <span>{board_name}</span>}
              {timing !== null && <span>{timing}</span>}
            </span>
          </span>
        </Button>
        <span className="todo__actions">
          <Button kind="action" disabled={busy} onClick={() => props.onKeep(item)}>
            Keep
          </Button>
          <Button kind="quiet" disabled={busy} onClick={() => props.onSkip(item)}>
            Skip
          </Button>
        </span>
      </div>
    </li>
  )
}

type SuggestedTrayProps = {
  suggested: readonly TodoItem[]
  quiet_boards: readonly string[]
  today: string
  now_ms: number
  project_by_id: ReadonlyMap<string, string>
  board_by_id: ReadonlyMap<string, string>
  show_project: boolean
  selected_id: string | null
  busy_id: string | null
  onOpen: (item: TodoItem) => void
  onKeep: (item: TodoItem) => void
  onSkip: (item: TodoItem) => void
  onDismissQuiet: (board_id: string) => void
}

function SuggestedTray(props: SuggestedTrayProps) {
  const { suggested, quiet_boards, board_by_id, project_by_id } = props
  if (suggested.length === 0 && quiet_boards.length === 0) return null
  return (
    <section className="todo__suggested" aria-label="Suggested">
      <div className="todo__section-head">
        <h2 className="todo__section-title">
          Suggested
          {suggested.length > 0 && <span className="todo__section-count">{suggested.length}</span>}
        </h2>
        <span className="todo__section-note">Clears in 7 days</span>
      </div>
      {quiet_boards.map((board_id) => (
        <div key={board_id} className="todo__quiet-offer">
          <span>Mute suggestions from {board_by_id.get(board_id)}?</span>
          <span className="todo__actions">
            <Button kind="action" onClick={() => void todo_mute_board(board_id, true)}>
              Mute
            </Button>
            <Button kind="quiet" onClick={() => props.onDismissQuiet(board_id)}>
              Keep on
            </Button>
          </span>
        </div>
      ))}
      {suggested.length > 0 && (
        <ul className="todo__list">
          {suggested.map((item) => (
            <SuggestedRow
              key={item.id}
              item={item}
              today={props.today}
              now_ms={props.now_ms}
              project_name={
                item.project !== null ? (project_by_id.get(item.project) ?? null) : null
              }
              board_name={item.board !== null ? (board_by_id.get(item.board) ?? null) : null}
              show_project={props.show_project}
              selected={props.selected_id === item.id}
              busy={props.busy_id === item.id}
              onOpen={props.onOpen}
              onKeep={props.onKeep}
              onSkip={props.onSkip}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

function quiet_boards_list(
  state: TodoState | null,
  dismissed: ReadonlySet<string>,
  board_by_id: ReadonlyMap<string, string>,
): string[] {
  if (state === null) return []
  return Object.entries(state.skip_streaks)
    .filter(
      ([board_id, streak]) =>
        streak >= todo_skip_streak_offer &&
        !state.muted_boards.includes(board_id) &&
        !dismissed.has(board_id) &&
        board_by_id.has(board_id),
    )
    .map(([board_id]) => board_id)
}

type ViewProps = {
  state: TodoState | null
  loaded: boolean
  offline: boolean
  problem: string | null
  onRetry: () => void
  items: readonly TodoItem[]
  show_project: boolean
  empty_place: string | null
  projects: readonly BoardProject[]
  boards: readonly BoardSession[]
  selected_id: string | null
  onOpen: (item: TodoItem) => void
}

// The Mac out of reach, said where the list would be, with Retry: the to-dos' and the
// workflows' alike.
export function LaneOffline({
  title = 'Could not reach your Mac',
  said,
  onRetry,
}: {
  title?: string
  said: string
  onRetry: () => void
}) {
  return (
    <section className="todo__lane todo__offline" aria-label="Offline">
      <h2>
        <span className="todo__offline-icon" aria-hidden="true">
          {icon_offline}
        </span>
        {title}
      </h2>
      <p>{said}</p>
      <div>
        <Button kind="action" onClick={onRetry}>
          Retry
        </Button>
      </div>
    </section>
  )
}

// An empty list: a heading, and a line saying how what goes here comes.
export function LaneEmpty({ title, line }: { title: string; line: string }) {
  return (
    <section className="todo__lane todo__empty" aria-label="Empty">
      <h2>{title}</h2>
      <p>{line}</p>
    </section>
  )
}

function TodoEmpty({ place }: { place: string | null }) {
  const line =
    place !== null
      ? `When an agent in ${place} leaves something for you to do, it shows up here.`
      : 'When an agent leaves something for you to do, it shows up here.'
  return <LaneEmpty title="Nothing to do" line={line} />
}

function DoneSection(props: {
  count: number
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  if (props.count === 0) return null
  return (
    <div className="todo__done">
      <Button
        kind="quiet"
        className="work__more"
        aria-expanded={props.open}
        onClick={props.onToggle}
      >
        <span className="home__fold" data-open={props.open || undefined} aria-hidden="true">
          {icon_row_opens}
        </span>
        {props.count} completed
      </Button>
      <Fold open={props.open}>{props.children}</Fold>
    </div>
  )
}

function partition_todos(items: readonly TodoItem[]) {
  const open = todos_sort_open(items.filter((one) => one.status === 'open'))
  const suggested = items
    .filter((one) => one.status === 'suggested')
    .sort((a, b) => b.created_at_ms - a.created_at_ms)
  const done = items
    .filter((one) => one.status === 'done')
    .sort((a, b) => (b.done_at_ms ?? b.updated_at_ms) - (a.done_at_ms ?? a.updated_at_ms))
  return { open, suggested, done }
}

// Where each to-do stands: in its list, and its place there.
function todos_order(items: readonly TodoItem[]): string {
  const { open, suggested, done } = partition_todos(items)
  return [open, suggested, done].map((some) => some.map((one) => one.id).join(' ')).join(' | ')
}

const offline_said = 'Your list loads again as soon as your Mac reconnects.'

function lane_offline(props: ViewProps) {
  if (props.state !== null) return null
  if (props.problem !== null) {
    return (
      <LaneOffline
        title="Could not read your to-dos"
        said={props.problem}
        onRetry={props.onRetry}
      />
    )
  }
  return props.offline ? <LaneOffline said={offline_said} onRetry={props.onRetry} /> : null
}

export function TodoView(props: ViewProps) {
  const { state, loaded, show_project, empty_place } = props
  const [done_open, done_open_set] = useState(false)
  const [busy_id, busy_id_set] = useState<string | null>(null)
  const [dismissed, dismissed_set] = useState<ReadonlySet<string>>(new Set())
  // Ticked, kept or skipped, a to-do goes from its place and the rest glide to theirs.
  const lane = useRef<HTMLDivElement>(null)
  const items = use_relisted(props.items, todos_order(props.items), lane)

  const offline_lane = lane_offline(props)
  if (offline_lane !== null) return offline_lane

  if (!loaded && state === null) return null

  const today = today_iso()
  const now_ms = Date.now()
  const project_by_id = new Map(props.projects.map((p) => [p.id, p.name]))
  const board_by_id = new Map(props.boards.map((b) => [b.id, board_label(b)]))
  const { open, suggested, done } = partition_todos(items)
  const quiet_boards = quiet_boards_list(state, dismissed, board_by_id)
  if (open.length === 0 && suggested.length === 0 && done.length === 0) {
    return <TodoEmpty place={empty_place} />
  }

  const run_item = async (id: string, fn: () => Promise<unknown>) => {
    busy_id_set(id)
    await fn()
    busy_id_set(null)
  }
  const row_for = (item: TodoItem) => (
    <TodoRow
      key={item.id}
      {...{ item, today, show_project }}
      project_name={item.project !== null ? (project_by_id.get(item.project) ?? null) : null}
      board_name={item.board !== null ? (board_by_id.get(item.board) ?? null) : null}
      selected={props.selected_id === item.id}
      busy={busy_id === item.id}
      onToggle={(one) =>
        void run_item(one.id, () =>
          todo_update({ id: one.id, status: one.status === 'done' ? 'open' : 'done' }),
        )
      }
      onOpen={props.onOpen}
    />
  )

  return (
    <div className="todo__lane" ref={lane}>
      {open.length > 0 && (
        <section aria-label="To do">
          <ul className="todo__list">{open.map(row_for)}</ul>
        </section>
      )}
      {open.length === 0 && suggested.length > 0 && <p className="home__none">Nothing open yet</p>}
      <SuggestedTray
        {...{ suggested, quiet_boards, today, now_ms, project_by_id, board_by_id, show_project }}
        selected_id={props.selected_id}
        busy_id={busy_id}
        onOpen={props.onOpen}
        onKeep={(item) => void run_item(item.id, () => todo_keep(item.id))}
        onSkip={(item) => void run_item(item.id, () => todo_skip(item.id))}
        onDismissQuiet={(id) => dismissed_set((prev) => new Set([...prev, id]))}
      />
      <DoneSection count={done.length} open={done_open} onToggle={() => done_open_set(!done_open)}>
        <ul className="todo__list">{done.map(row_for)}</ul>
      </DoneSection>
    </div>
  )
}
