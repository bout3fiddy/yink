// Home quick composer (home_quick_composer.tsx): sticky bottom dock on Home so Nanda can
// pick a board (defaulting to the most recently visited one) and start a chat right away
// with no page setup required.

import { useMemo, useState, type FormEvent } from 'react'
import type { BoardProject } from '../shared/board_project'
import { board_label, type BoardSession } from '../shared/board_session'
import { board_home_hold } from './board_home_open'
import { Button } from './button'
import { draft_empty, draft_save, send_event, send_prepare } from './chat_delivery'
import { chat_open_keep } from './chat_drawer'
import { icon_fold, icon_fold_up, icon_send } from './icons'
import { board_folder_path } from './jump_search'
import type { HomePageVisit } from './page_visits'
import './home_quick_composer.css'

type Props = {
  list: readonly BoardSession[]
  projects: readonly BoardProject[]
  visits: readonly HomePageVisit[]
  onChoose: (id: string) => void
}

function ordered_boards(
  list: readonly BoardSession[],
  visits: readonly HomePageVisit[],
): BoardSession[] {
  const recency = new Map<string, number>()
  for (const visit of visits) {
    const prev = recency.get(visit.board) ?? 0
    if (visit.at_ms > prev) recency.set(visit.board, visit.at_ms)
  }
  return [...list].sort(
    (a, b) =>
      (recency.get(b.id) ?? 0) - (recency.get(a.id) ?? 0) ||
      b.created_at_ms - a.created_at_ms,
  )
}

function BoardPicker({
  boards,
  projects,
  target_id,
  onPick,
}: {
  boards: readonly BoardSession[]
  projects: readonly BoardProject[]
  target_id: string
  onPick: (id: string) => void
}) {
  return (
    <div className="home-composer__picker" role="listbox" aria-label="Choose board">
      {boards.map((board) => {
        const path = board_folder_path(projects, board.id)
        return (
          <Button
            key={board.id}
            kind="row"
            role="option"
            aria-selected={board.id === target_id}
            data-selected={board.id === target_id}
            className="home-composer__board"
            onClick={() => onPick(board.id)}
          >
            <span>{board_label(board)}</span>
            {path !== '' && <span className="home-composer__path">{path}</span>}
          </Button>
        )
      })}
    </div>
  )
}

async function quick_send(board_id: string, trimmed: string, onChoose: (id: string) => void) {
  const request = send_prepare(trimmed)
  const outcome = await send_event(board_id, request).catch(() => null)
  if (!outcome || !outcome.ok) {
    const stores = { local: window.localStorage, tab: window.sessionStorage }
    draft_save(board_id, stores, { ...draft_empty, text: trimmed })
  }
  board_home_hold(board_id)
  chat_open_keep('draw', true)
  onChoose(board_id)
}

export function HomeQuickComposer({ list, projects, visits, onChoose }: Props) {
  const boards = useMemo(() => ordered_boards(list, visits), [list, visits])
  const [picked, picked_set] = useState<string | null>(null)
  const [picker_open, picker_open_set] = useState(false)
  const [text, text_set] = useState('')
  const [sending, sending_set] = useState(false)

  if (boards.length === 0) return null
  const target = boards.find((one) => one.id === picked) ?? boards[0]!
  const target_name = board_label(target)
  const trimmed = text.trim()
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (trimmed === '' || sending) return
    sending_set(true)
    try {
      await quick_send(target.id, trimmed, onChoose)
      text_set('')
      picker_open_set(false)
    } finally {
      sending_set(false)
    }
  }
  return (
    <form className="home-composer" aria-label="Start a chat from Home" onSubmit={submit}>
      <div className="home-composer__bar">
        <Button
          kind="action"
          aria-expanded={picker_open}
          onClick={() => picker_open_set((open) => !open)}
        >
          In {target_name} {picker_open ? icon_fold_up : icon_fold}
        </Button>
        <span className="home-composer__note">No page needed</span>
      </div>
      {picker_open && (
        <BoardPicker
          boards={boards}
          projects={projects}
          target_id={target.id}
          onPick={(id) => {
            picked_set(id)
            picker_open_set(false)
          }}
        />
      )}
      <div className="home-composer__well">
        <input
          type="text"
          className="home-composer__input"
          value={text}
          placeholder={`Start a chat in ${target_name}`}
          aria-label="Start a chat"
          disabled={sending}
          onChange={(event) => text_set(event.target.value)}
        />
        <Button
          kind="send"
          type="submit"
          aria-label="Start chat"
          disabled={trimmed === '' || sending}
        >
          {icon_send}
        </Button>
      </div>
    </form>
  )
}
