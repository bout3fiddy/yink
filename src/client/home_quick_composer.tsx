// Home quick composer (home_quick_composer.tsx): the chat composer's blotter well, alone at the
// foot of Home, to start a chat with no page or board to choose first. Until the board router
// chooses for it, the words go to the board this device visited last.

import { useState, type FormEvent } from 'react'
import { board_label, type BoardSession } from '../shared/board_session'
import { board_home_hold } from './board_home_open'
import { Button } from './button'
import { send_event, send_prepare } from './chat_delivery'
import { chat_open_keep } from './chat_drawer'
import { slot_text_append } from './composer_slots'
import { icon_send } from './icons'
import type { HomePageVisit } from './page_visits'
import './home_quick_composer.css'

type Props = {
  list: readonly BoardSession[]
  visits: readonly HomePageVisit[]
  onChoose: (id: string) => void
}

// The board visited last on this device, else the newest made; null with no boards.
export function recent_board(
  list: readonly BoardSession[],
  visits: readonly HomePageVisit[],
): BoardSession | null {
  const recency = new Map<string, number>()
  for (const visit of visits) {
    const prev = recency.get(visit.board) ?? 0
    if (visit.at_ms > prev) recency.set(visit.board, visit.at_ms)
  }
  const rank = (board: BoardSession) => recency.get(board.id) ?? 0
  const newer = (a: BoardSession, b: BoardSession) =>
    rank(a) !== rank(b) ? rank(a) > rank(b) : a.created_at_ms > b.created_at_ms
  let best: BoardSession | null = null
  for (const board of list) {
    if (best === null || newer(board, best)) best = board
  }
  return best
}

export async function quick_send(
  board_id: string,
  trimmed: string,
  onChoose: (id: string) => void,
) {
  const request = send_prepare(trimmed)
  const outcome = await send_event(board_id, request).catch(() => null)
  if (!outcome || !outcome.ok) {
    slot_text_append(board_id, undefined, trimmed)
  }
  board_home_hold(board_id)
  chat_open_keep('draw', true)
  onChoose(board_id)
}

export function HomeQuickComposer({ list, visits, onChoose }: Props) {
  const [text, text_set] = useState('')
  const [sending, sending_set] = useState(false)

  const target = recent_board(list, visits)
  if (target === null) return null

  const trimmed = text.trim()
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (trimmed === '' || sending) return
    sending_set(true)
    try {
      await quick_send(target.id, trimmed, onChoose)
      text_set('')
    } finally {
      sending_set(false)
    }
  }
  return (
    <form className="home-composer" aria-label="Start a chat from Home" onSubmit={submit}>
      <div className="home-composer__well">
        <input
          type="text"
          className="home-composer__input"
          value={text}
          placeholder={`Start a chat in ${board_label(target)}`}
          aria-label="Start a chat"
          autoComplete="off"
          enterKeyHint="send"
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
