// Home quick composer (home_quick_composer.tsx): the chat composer's blotter well, alone at the
// foot of Home. On submit, POST /api/route runs local Jev-0.8B (threads-first, then boards) and
// escalates to a fast model only when unsure. If truly ambiguous, the router asks one short
// question inline, then hands off to the real board/chat and steps out.

import { useEffect, useState, type FormEvent } from 'react'
import { board_label, type BoardSession } from '../shared/board_session'
import { agent_place_keep } from './agent_open'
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

export type RouteThread = {
  board_id: string
  chat_id: string
  agent_name: string
  state: string
  page: string | null
  page_name: string | null
  titles: readonly string[]
}

type Props = {
  list: readonly BoardSession[]
  projects?: readonly RouteProject[]
  abouts?: Readonly<Record<string, string>>
  threads?: readonly RouteThread[]
  visits: readonly HomePageVisit[]
  onChoose: (id: string) => void
}

type RouteBoard = { id: string; name: string; path: string; about: string }
type RouteAlt = { board_id: string | null; board_name: string; prob: number }
type RouteTurn = { role: 'user' | 'router'; text: string }
type RouteReply = {
  action: 'route' | 'clarify' | 'ask' | 'new_board'
  board_id: string | null
  chat_id?: string | null
  agent_name?: string | null
  page?: string | null
  question?: string | null
  suggested_name?: string | null
  alternatives?: readonly RouteAlt[]
}

type ClarifyState = {
  original: string
  question: string
  suggested_name: string | null
  picks: BoardSession[]
  history: RouteTurn[]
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

async function route_ask(body: {
  query: string
  boards: readonly RouteBoard[]
  threads: readonly RouteThread[]
  history?: readonly RouteTurn[]
}): Promise<RouteReply | null> {
  try {
    const res = await fetch('/api/route', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) return null
    return (await res.json()) as RouteReply
  } catch {
    return null
  }
}

async function create_board(name: string): Promise<string | null> {
  try {
    const res = await fetch('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    })
    if (!res.ok) return null
    const data = (await res.json()) as { session?: { id?: string } }
    return data.session?.id ?? null
  } catch {
    return null
  }
}

export async function quick_send(
  board_id: string,
  trimmed: string,
  onChoose: (id: string) => void,
  target?: { agent_name?: string | null; page?: string | null },
) {
  const agent = target?.agent_name?.trim() || null
  const body = agent && !trimmed.startsWith(`@${agent}`) ? `@${agent} ${trimmed}` : trimmed
  const request = send_prepare(body)
  const outcome = await send_event(board_id, request).catch(() => null)
  if (!outcome || !outcome.ok) {
    slot_text_append(board_id, undefined, body)
  }
  if (agent) {
    agent_place_keep('draw', board_id, target?.page ?? null, agent)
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
  if (picks.length === 0) picks.push(fallback)
  return picks.slice(0, 3)
}

function ClarifyRow(props: {
  clarify: ClarifyState
  sending: boolean
  onPick: (board_id: string) => void
  onCreate: (name: string) => void
  onCancel: () => void
}) {
  const { clarify, sending } = props
  return (
    <div className="home-composer__clarify" role="status" aria-live="polite">
      <p className="home-composer__question">{clarify.question}</p>
      <div className="home-composer__picks" role="group" aria-label="Choose a board">
        {clarify.picks.map((board) => (
          <Button
            key={board.id}
            kind="quiet"
            disabled={sending}
            onClick={() => props.onPick(board.id)}
          >
            {board_label(board)}
          </Button>
        ))}
        {clarify.suggested_name && (
          <Button
            kind="action"
            disabled={sending}
            onClick={() => props.onCreate(clarify.suggested_name!)}
          >
            {`New: ${clarify.suggested_name}`}
          </Button>
        )}
        <Button kind="quiet" disabled={sending} onClick={props.onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

function clarify_from_reply(
  reply: RouteReply,
  original: string,
  trimmed: string,
  history: readonly RouteTurn[] | undefined,
  list: readonly BoardSession[],
  fallback: BoardSession,
): ClarifyState {
  const question =
    reply.question ||
    (reply.action === 'new_board'
      ? 'Start a new board for this, or pick one below?'
      : 'Which board should take this?')
  return {
    original,
    question,
    suggested_name: reply.suggested_name ?? null,
    picks: clarify_picks(reply, list, fallback),
    history: [
      ...(history ?? []),
      { role: 'user', text: trimmed },
      { role: 'router', text: question },
    ],
  }
}

function use_home_composer(props: Props, fallback: BoardSession | null) {
  const { list, projects = [], abouts = {}, threads = [], onChoose } = props
  const [text, text_set] = useState('')
  const [sending, sending_set] = useState(false)
  const [clarify, clarify_set] = useState<ClarifyState | null>(null)

  useEffect(() => {
    if (list.length > 1) void fetch('/api/route').catch(() => {})
  }, [list.length > 1])

  const trimmed = text.trim()
  const handoff = async (
    board_id: string,
    message: string,
    target?: { agent_name?: string | null; page?: string | null },
  ) => {
    sending_set(true)
    try {
      await quick_send(board_id, message, onChoose, target)
      text_set('')
      clarify_set(null)
    } finally {
      sending_set(false)
    }
  }

  const create_and_send = async (name: string) => {
    if (!fallback) return
    const message = clarify?.original ?? trimmed
    sending_set(true)
    const id = await create_board(name)
    await handoff(id ?? fallback.id, message)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!fallback || trimmed === '' || sending) return
    if (list.length <= 1) return void (await handoff(fallback.id, trimmed))
    const original = clarify ? clarify.original : trimmed
    const history = clarify ? clarify.history : undefined
    sending_set(true)
    const reply = await route_ask({
      query: trimmed,
      boards: route_catalog(list, projects, abouts),
      threads,
      history,
    })
    if (reply?.action === 'route' && reply.board_id && list.some((b) => b.id === reply.board_id)) {
      await handoff(reply.board_id, original, { agent_name: reply.agent_name, page: reply.page })
      return
    }
    if (reply && reply.action !== 'route') {
      clarify_set(clarify_from_reply(reply, original, trimmed, history, list, fallback))
      text_set('')
      sending_set(false)
      return
    }
    await handoff(fallback.id, original)
  }

  return {
    text, text_set, trimmed, sending, clarify, clarify_set,
    handoff, create_and_send, submit,
  }
}

export function HomeQuickComposer(props: Props) {
  const fallback = recent_board(props.list, props.visits)
  const state = use_home_composer(props, fallback)
  if (fallback === null) return null

  return (
    <form className="home-composer" aria-label="Start a chat from Home" onSubmit={state.submit}>
      {state.sending && state.clarify === null && (
        <p className="home-composer__status" role="status" aria-live="polite">
          Finding the right board…
        </p>
      )}
      {state.clarify && (
        <ClarifyRow
          clarify={state.clarify}
          sending={state.sending}
          onPick={(id) => void state.handoff(id, state.clarify!.original)}
          onCreate={(name) => void state.create_and_send(name)}
          onCancel={() => {
            state.text_set(state.clarify!.original)
            state.clarify_set(null)
          }}
        />
      )}
      <div className="home-composer__well">
        <input
          type="text"
          className="home-composer__input"
          value={state.text}
          placeholder={state.clarify ? 'Reply to pick a board' : 'Start a chat'}
          aria-label="Start a chat"
          autoComplete="off"
          enterKeyHint="send"
          disabled={state.sending}
          onChange={(event) => state.text_set(event.target.value)}
        />
        <Button
          kind="send"
          type="submit"
          aria-label="Start chat"
          disabled={state.trimmed === '' || state.sending}
        >
          {icon_send}
        </Button>
      </div>
    </form>
  )
}
