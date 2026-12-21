// Home quick composer (home_quick_composer.tsx): the chat composer's blotter well, alone at the
// foot of Home, to start a chat with no page or board to choose first. On submit, POST /api/route
// picks the matching board locally; if unsure, a quiet inline row offers the top choices, and if
// the router is away, it falls back to the board this device visited last.

import { useEffect, useState, type FormEvent } from 'react'
import { board_label, type BoardSession } from '../shared/board_session'
import { board_home_hold } from './board_home_open'
import { Button } from './button'
import { send_event, send_prepare } from './chat_delivery'
import { chat_open_keep } from './chat_drawer'
import { slot_text_append } from './composer_slots'
import { icon_send } from './icons'
import type { HomePageVisit } from './page_visits'
import './home_quick_composer.css'

type RouteProject = {
  id: string
  name: string
  parent?: string | null
  boards: readonly string[]
}

type Props = {
  list: readonly BoardSession[]
  projects?: readonly RouteProject[]
  abouts?: Readonly<Record<string, string>>
  visits: readonly HomePageVisit[]
  onChoose: (id: string) => void
}

type RouteBoard = { id: string; name: string; path: string; about: string }
type RouteAlt = { board_id: string | null; board_name: string; prob: number }
type RouteReply = {
  action: 'route' | 'clarify' | 'new_board'
  board_id: string | null
  alternatives?: readonly RouteAlt[]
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

function project_paths(projects: readonly RouteProject[]): Map<string, string> {
  const by_id = new Map(projects.map((p) => [p.id, p]))
  const path_of = (id: string | null): string => {
    const parts: string[] = []
    const seen = new Set<string>()
    let cur = id
    while (cur && by_id.has(cur) && !seen.has(cur)) {
      seen.add(cur)
      const node = by_id.get(cur)!
      if (node.name) parts.push(node.name)
      cur = node.parent ?? null
    }
    return parts.reverse().join(' / ')
  }
  const by_board = new Map<string, string>()
  for (const p of projects) {
    const full = path_of(p.id)
    for (const bid of p.boards) by_board.set(bid, full)
  }
  return by_board
}

function route_catalog(
  list: readonly BoardSession[],
  projects: readonly RouteProject[],
  abouts: Readonly<Record<string, string>>,
): RouteBoard[] {
  const paths = project_paths(projects)
  return list.map((b) => ({
    id: b.id,
    name: board_label(b),
    path: paths.get(b.id) ?? '',
    about: abouts[b.id] ?? '',
  }))
}

async function route_ask(query: string, boards: readonly RouteBoard[]): Promise<RouteReply | null> {
  try {
    const res = await fetch('/api/route', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, boards }),
    })
    if (!res.ok) return null
    return (await res.json()) as RouteReply
  } catch {
    return null
  }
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

function clarify_picks(
  reply: RouteReply,
  list: readonly BoardSession[],
  fallback: BoardSession,
): BoardSession[] {
  const by_id = new Map(list.map((b) => [b.id, b]))
  const picks: BoardSession[] = []
  for (const alt of reply.alternatives ?? []) {
    if (!alt.board_id) continue
    const found = by_id.get(alt.board_id)
    if (found && !picks.some((p) => p.id === found.id)) picks.push(found)
  }
  if (!picks.some((p) => p.id === fallback.id)) picks.push(fallback)
  return picks.slice(0, 3)
}

function ClarifyPicks(props: {
  picks: readonly BoardSession[]
  sending: boolean
  onPick: (board_id: string) => void
}) {
  return (
    <div className="home-composer__picks" role="group" aria-label="Choose a board">
      <span className="home-composer__picks-label">Send to</span>
      {props.picks.map((board) => (
        <Button
          key={board.id}
          kind="quiet"
          disabled={props.sending}
          onClick={() => props.onPick(board.id)}
        >
          {board_label(board)}
        </Button>
      ))}
    </div>
  )
}

async function route_resolve(
  trimmed: string,
  list: readonly BoardSession[],
  projects: readonly RouteProject[],
  abouts: Readonly<Record<string, string>>,
  fallback: BoardSession,
): Promise<{ board_id: string } | { picks: BoardSession[] }> {
  if (list.length <= 1) return { board_id: fallback.id }
  const reply = await route_ask(trimmed, route_catalog(list, projects, abouts))
  if (reply && reply.action === 'route' && reply.board_id) {
    if (list.some((b) => b.id === reply.board_id)) return { board_id: reply.board_id }
  }
  if (reply && (reply.action === 'clarify' || reply.action === 'new_board')) {
    return { picks: clarify_picks(reply, list, fallback) }
  }
  return { board_id: fallback.id }
}

export function HomeQuickComposer({ list, projects = [], abouts = {}, visits, onChoose }: Props) {
  const [text, text_set] = useState('')
  const [sending, sending_set] = useState(false)
  const [picks, picks_set] = useState<BoardSession[] | null>(null)

  useEffect(() => {
    if (list.length > 1) void fetch('/api/route').catch(() => {})
  }, [list.length > 1])

  const fallback = recent_board(list, visits)
  if (fallback === null) return null

  const trimmed = text.trim()
  const send_to = async (board_id: string) => {
    sending_set(true)
    try {
      await quick_send(board_id, trimmed, onChoose)
      text_set('')
      picks_set(null)
    } finally {
      sending_set(false)
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (trimmed === '' || sending) return
    sending_set(true)
    const outcome = await route_resolve(trimmed, list, projects, abouts, fallback)
    if ('picks' in outcome) {
      picks_set(outcome.picks)
      sending_set(false)
      return
    }
    await send_to(outcome.board_id)
  }

  return (
    <form className="home-composer" aria-label="Start a chat from Home" onSubmit={submit}>
      {picks && picks.length > 0 && (
        <ClarifyPicks picks={picks} sending={sending} onPick={(id) => void send_to(id)} />
      )}
      <div className="home-composer__well">
        <input
          type="text"
          className="home-composer__input"
          value={text}
          placeholder={`Start a chat in ${board_label(fallback)}`}
          aria-label="Start a chat"
          autoComplete="off"
          enterKeyHint="send"
          disabled={sending}
          onChange={(event) => {
            text_set(event.target.value)
            if (picks !== null) picks_set(null)
          }}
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
