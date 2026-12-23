// To-do detail sheet: reuses BottomSheet inside .ask-sheet (460px side panel on iPad wide,
// over dimmed page on iPad upright, full-height square bottom sheet on phone) and the plain
// list rows of Settings.

import { useEffect, useRef, useState } from 'react'
import type { BoardProject } from '../shared/board_project'
import { board_label, type BoardSession } from '../shared/board_session'
import { due_label, due_tone, today_iso, type TodoItem } from '../shared/todos'
import { use_sheet_turn } from './ask_sheet'
import { board_home_hold } from './board_home_open'
import { BottomSheet } from './bottom_sheet'
import { Button } from './button'
import { chat_open_keep } from './chat_drawer'
import { chat_pin_clear, chat_pin_get } from './chat_pin'
import { AnswerText } from './chat_message'
import { chat_lane_keep } from './chat_state'
import { ConfirmDelete } from './confirm_delete'
import { Disc } from './home_work'
import { icon_done, icon_row_opens } from './icons'
import { Fold } from './motion'
import {
  todo_delete,
  todo_keep,
  todo_mute_board,
  todo_skip,
  todo_update,
} from './todos_data'
import { ask_side_query, use_media } from './use_media'
import { use_one_write } from './one_write'
import './settings_page.css'
import './todo_view.css'

type SaveAction = (fn: () => Promise<{ ok: boolean; message?: string }>, close?: boolean) => void

function iso_plus_days(base_iso: string, days: number): string {
  const [y, m, d] = base_iso.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

function DuePicker(props: {
  item: TodoItem
  today: string
  busy: boolean
  onPick: (due_date: string | null) => void
}) {
  const { item, today, busy, onPick } = props
  return (
    <div className="todo-sheet__picker">
      <div className="todo-sheet__quick">
        <Button kind="action" disabled={busy} onClick={() => onPick(today)}>
          Today
        </Button>
        <Button kind="action" disabled={busy} onClick={() => onPick(iso_plus_days(today, 1))}>
          Tomorrow
        </Button>
        <Button kind="action" disabled={busy} onClick={() => onPick(iso_plus_days(today, 7))}>
          Next week
        </Button>
        {item.due_date !== null && (
          <Button kind="quiet" disabled={busy} onClick={() => onPick(null)}>
            Clear
          </Button>
        )}
      </div>
      <input
        type="date"
        className="settings__field"
        aria-label="Due date"
        value={item.due_date ?? ''}
        onChange={(e) => onPick(e.currentTarget.value === '' ? null : e.currentTarget.value)}
      />
    </div>
  )
}

function ProjectPicker(props: {
  selected: string | null
  projects: readonly BoardProject[]
  busy: boolean
  onPick: (project: string | null) => void
}) {
  const { selected, projects, busy, onPick } = props
  return (
    <div className="todo-sheet__picker">
      <Button kind="row" className="settings__row" disabled={busy} onClick={() => onPick(null)}>
        <span className="settings__row-name">None</span>
        {selected === null && (
          <span className="settings__row-end" data-tick="true" aria-hidden="true">
            {icon_done}
          </span>
        )}
      </Button>
      {projects.map((p) => (
        <Button
          key={p.id}
          kind="row"
          className="settings__row"
          disabled={busy}
          onClick={() => onPick(p.id)}
        >
          <span className="settings__row-name">{p.name}</span>
          {selected === p.id && (
            <span className="settings__row-end" data-tick="true" aria-hidden="true">
              {icon_done}
            </span>
          )}
        </Button>
      ))}
    </div>
  )
}

type DetailRowsProps = {
  one: TodoItem
  today: string
  project: BoardProject | undefined
  projects: readonly BoardProject[]
  board: BoardSession | undefined
  muted: boolean
  busy: boolean
  editing: 'due' | 'project' | null
  onEdit: (next: 'due' | 'project' | null) => void
  onRun: SaveAction
  onClose: () => void
  onChooseBoard: (board: string) => void
}

function BoardRows(props: {
  one: TodoItem
  board: BoardSession | undefined
  muted: boolean
  busy: boolean
  onRun: SaveAction
  onClose: () => void
  onChooseBoard: (board: string) => void
}) {
  const { one, board, muted, busy, onRun } = props
  if (one.board === null) return null
  return (
    <>
      {board !== undefined && (
        <li className="todo-sheet__row-wrap">
          <Button
            kind="row"
            className="settings__row"
            onClick={() => {
              props.onClose()
              const pinned = chat_pin_get()
              if (pinned !== null && pinned.board !== one.board) chat_pin_clear()
              chat_open_keep('draw', true)
              if (one.who !== null) chat_lane_keep(one.board!, one.who)
              board_home_hold(one.board!)
              props.onChooseBoard(one.board!)
            }}
          >
            <span className="settings__row-name">Chat</span>
            <span className="settings__row-value todo-sheet__value-action">Open</span>
            <span className="settings__row-end" aria-hidden="true">
              {icon_row_opens}
            </span>
          </Button>
        </li>
      )}
      <li className="todo-sheet__row-wrap">
        <Button
          kind="row"
          className="settings__row"
          disabled={busy}
          onClick={() => onRun(() => todo_mute_board(one.board!, !muted))}
        >
          <span className="settings__row-name">Board suggestions</span>
          <span className="settings__row-value">{muted ? 'Muted' : 'On'}</span>
          <span className="settings__row-end" aria-hidden="true">
            {icon_row_opens}
          </span>
        </Button>
      </li>
    </>
  )
}

function DetailRows(props: DetailRowsProps) {
  const { one, today, project, projects, board, muted, busy, editing, onEdit, onRun } = props
  const tone = one.due_date !== null ? due_tone(one.due_date, today) : null
  const due_text = one.due_date !== null ? due_label(one.due_date, today) : 'None'
  const due_class =
    tone === 'overdue'
      ? 'settings__row-value todo-sheet__value-overdue'
      : tone === 'soon'
        ? 'settings__row-value todo-sheet__value-soon'
        : 'settings__row-value'
  return (
    <ul className="todo-sheet__rows">
      <li className="todo-sheet__row-wrap">
        <Button
          kind="row"
          className="settings__row"
          aria-expanded={editing === 'due'}
          onClick={() => onEdit(editing === 'due' ? null : 'due')}
        >
          <span className="settings__row-name">Due</span>
          <span className={due_class}>{due_text}</span>
          <span className="settings__row-end" aria-hidden="true">
            {icon_row_opens}
          </span>
        </Button>
        <Fold open={editing === 'due'}>
          <DuePicker
            item={one}
            today={today}
            busy={busy}
            onPick={(due_date) => {
              onEdit(null)
              onRun(() => todo_update({ id: one.id, due_date }))
            }}
          />
        </Fold>
      </li>
      <li className="todo-sheet__row-wrap">
        <Button
          kind="row"
          className="settings__row"
          aria-expanded={editing === 'project'}
          onClick={() => onEdit(editing === 'project' ? null : 'project')}
        >
          <span className="settings__row-name">Project</span>
          <span className="settings__row-value">{project?.name ?? 'None'}</span>
          <span className="settings__row-end" aria-hidden="true">
            {icon_row_opens}
          </span>
        </Button>
        <Fold open={editing === 'project'}>
          <ProjectPicker
            selected={one.project}
            projects={projects}
            busy={busy}
            onPick={(next) => {
              onEdit(null)
              onRun(() => todo_update({ id: one.id, project: next }))
            }}
          />
        </Fold>
      </li>
      <BoardRows
        {...{ one, board, muted, busy, onRun }}
        onClose={props.onClose}
        onChooseBoard={props.onChooseBoard}
      />
    </ul>
  )
}

// Delete only asks: the question's own Delete takes the to do away.
function detail_foot(one: TodoItem, busy: boolean, onRun: SaveAction, ask: () => void) {
  if (one.status === 'suggested') {
    return (
      <div className="sheet-foot">
        <Button kind="quiet" disabled={busy} onClick={() => onRun(() => todo_skip(one.id), true)}>
          Skip
        </Button>
        <Button kind="main" disabled={busy} onClick={() => onRun(() => todo_keep(one.id), true)}>
          Keep
        </Button>
      </div>
    )
  }
  const next = one.status === 'done' ? 'open' : 'done'
  return (
    <div className="sheet-foot">
      <Button kind="danger" disabled={busy} onClick={ask}>
        Delete
      </Button>
      <Button
        kind="main"
        disabled={busy}
        onClick={() => onRun(() => todo_update({ id: one.id, status: next }), true)}
      >
        {one.status === 'done' ? 'Reopen' : 'Done'}
      </Button>
    </div>
  )
}

// The sheet asks before a to do is deleted, as the board asks before a board is.
function TodoDeleting(props: { one: TodoItem; onRun: SaveAction; done: () => void }) {
  const { one, onRun, done } = props
  return (
    <ConfirmDelete
      title={`Delete “${one.title}”?`}
      said="This deletes it from your list. It cannot be undone."
      action="Delete"
      onCancel={done}
      onConfirm={() => {
        done()
        onRun(() => todo_delete(one.id), true)
      }}
    />
  )
}

// One change saved at a time, as a workflow's sheet saves: Done's closes the sheet after.
function use_save(id: string | undefined, onClose: () => void) {
  const { busy, error, run } = use_one_write(id)
  const save: SaveAction = (fn, close_after = false) => run(fn, close_after ? onClose : undefined)
  return { busy, error, run: save }
}

type DetailProps = {
  item: TodoItem | null
  projects: readonly BoardProject[]
  boards: readonly BoardSession[]
  muted_boards: readonly string[]
  onClose: () => void
  onChooseBoard: (board: string) => void

  // Turned to from another kind of sheet of the page's panel, which stood just there.
  turned?: boolean
}

export function TodoDetailSheet(props: DetailProps) {
  const { item, projects, boards, muted_boards, onClose, onChooseBoard } = props
  const kept = useRef<TodoItem | null>(item)
  if (item !== null) kept.current = item
  const one = item ?? kept.current
  const body = use_sheet_turn(item?.id ?? null)
  const side = use_media(ask_side_query)
  const [editing, editing_set] = useState<'due' | 'project' | null>(null)
  const [asking, asking_set] = useState(false)
  const { busy, error, run } = use_save(item?.id, onClose)
  useEffect(() => {
    editing_set(null)
    asking_set(false)
  }, [item?.id])
  if (one === null) return null

  const board = one.board === null ? undefined : boards.find((b) => b.id === one.board)
  const project = one.project === null ? undefined : projects.find((p) => p.id === one.project)
  const muted = one.board !== null && muted_boards.includes(one.board)
  const who_line =
    one.who !== null ? (board ? `${one.who} in ${board_label(board)}` : one.who) : 'Added by you'
  const lead = (
    <div className="ask-sheet__by">
      <Disc who={one.who} board={one.board} />
      <span>{who_line}</span>
      <Button kind="close" className="ask-sheet__close" aria-label="Close" onClick={onClose} />
    </div>
  )
  return (
    <>
      <div className="ask-sheet">
        <BottomSheet
          name="todo"
          open={item !== null}
          title={one.title}
          lead={lead}
          line={null}
          close={onClose}
          foot={detail_foot(one, busy, run, () => asking_set(true))}
          pull={!side}
          turned={props.turned}
        >
          <div className="ask-sheet__turn" ref={body}>
            {one.note !== null && (
              <div className="todo-sheet__note">
                <AnswerText text={one.note} />
              </div>
            )}
            <DetailRows
              {...{ one, project, projects, board, muted, busy, editing, onClose, onChooseBoard }}
              today={today_iso()}
              onEdit={editing_set}
              onRun={run}
            />
            {error !== null && (
              <p className="todo__error" role="alert">
                {error}
              </p>
            )}
          </div>
        </BottomSheet>
      </div>
      {asking && item !== null && (
        <TodoDeleting one={item} onRun={run} done={() => asking_set(false)} />
      )}
    </>
  )
}
