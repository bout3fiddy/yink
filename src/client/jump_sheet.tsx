// Fast jumper (jump_sheet.tsx): Command-K or one tap from Home or any board opens a flat
// filter over boards and agent chats. Choosing a board calls board_home_hold so it opens
// straight to the last view instead of stopping at Board Home.

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { agent_open } from './agent_open'
import { AgentDisc } from './agent_disc'
import { board_home_hold } from './board_home_open'
import type { SessionsState } from './board_sessions'
import { Button } from './button'
import { use_latest } from './home_latest'
import { icon_search } from './icons'
import { jump_close, jump_toggle, use_jump_open } from './jump_open'
import { Presence } from './motion'
import {
  jump_search,
  type JumpAgent,
  type JumpBoard,
  type JumpItem,
  type JumpResults,
} from './jump_search'
import { home_page_visits_read } from './page_visits'
import './jump_sheet.css'

type Props = {
  sessions: SessionsState
  active: string | null
  onChoose: (id: string) => void
}

export function JumpSheet({ sessions, active, onChoose }: Props) {
  const open = use_jump_open()

  useEffect(() => {
    const on_key = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        jump_toggle()
      }
    }
    window.addEventListener('keydown', on_key)
    return () => window.removeEventListener('keydown', on_key)
  }, [])

  return (
    <Presence show={open}>
      <JumpDialog sessions={sessions} active={active} onChoose={onChoose} />
    </Presence>
  )
}

function board_abouts(latest: ReturnType<typeof use_latest>): Record<string, string> {
  const map: Record<string, string> = {}
  for (const one of latest?.boards ?? []) {
    const told = (one as { told?: { about?: unknown } }).told
    if (typeof told?.about === 'string' && told.about !== '') map[one.id] = told.about
  }
  return map
}

function use_jump_state({ sessions, active, onChoose }: Props) {
  const [query, query_set] = useState('')
  const [cursor, cursor_set] = useState(0)
  const latest = use_latest()
  const boards = sessions.list ?? []
  const visits = useMemo(() => home_page_visits_read(boards), [boards])
  const about = useMemo(() => board_abouts(latest), [latest])
  const agents = useMemo(() => latest?.agents ?? [], [latest])
  const results = useMemo(
    () =>
      jump_search({
        query,
        boards,
        projects: sessions.projects,
        agents,
        visits,
        about,
        active_board: active,
      }),
    [query, boards, sessions.projects, agents, visits, about, active],
  )
  const agent_names = useMemo(() => agents.map((agent) => agent.name), [agents])
  const chosen = results.flat.length === 0 ? -1 : Math.min(cursor, results.flat.length - 1)

  const pick = useCallback(
    (item: JumpItem) => {
      jump_close()
      if (item.kind === 'board') {
        board_home_hold(item.id)
        onChoose(item.id)
        return
      }
      agent_open(item.agent, onChoose)
    },
    [onChoose],
  )

  const on_key = (event: KeyboardEvent<HTMLDivElement>) => {
    const count = results.flat.length
    if (event.key === 'Escape') {
      event.preventDefault()
      jump_close()
    } else if (event.key === 'ArrowDown' && count > 0) {
      event.preventDefault()
      cursor_set((prev) => (prev + 1) % count)
    } else if (event.key === 'ArrowUp' && count > 0) {
      event.preventDefault()
      cursor_set((prev) => (prev - 1 + count) % count)
    } else if (event.key === 'Enter' && chosen >= 0) {
      event.preventDefault()
      pick(results.flat[chosen]!)
    }
  }

  return { query, query_set, cursor_set, results, agent_names, chosen, pick, on_key }
}

function JumpDialog(props: Props) {
  const input_ref = useRef<HTMLInputElement>(null)
  const { query, query_set, cursor_set, results, agent_names, chosen, pick, on_key } =
    use_jump_state(props)

  useEffect(() => {
    input_ref.current?.focus()
  }, [])

  return (
    <div
      className="jump-scrim"
      onClick={(event) => {
        if (event.target === event.currentTarget) jump_close()
      }}
      onKeyDown={on_key}
    >
      <div
        className="jump-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Jump to a board or chat"
      >
        <div className="jump-sheet__head">
          <div className="jump-sheet__well">
            {icon_search}
            <input
              ref={input_ref}
              type="text"
              className="jump-sheet__input"
              value={query}
              placeholder="Jump to a board or chat"
              aria-label="Jump to a board or chat"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
              onChange={(event) => {
                query_set(event.target.value)
                cursor_set(0)
              }}
            />
          </div>
          <Button kind="close" aria-label="Close" onClick={jump_close} />
        </div>
        <JumpBody
          query={query}
          results={results}
          agent_names={agent_names}
          chosen={chosen}
          onPick={pick}
        />
        <div className="jump-sheet__foot">
          <span className="jump-sheet__hint">Opens directly to your last view</span>
          <Button kind="quiet" onClick={jump_close}>
            Done
          </Button>
        </div>
      </div>
    </div>
  )
}

function JumpBody({
  query,
  results,
  agent_names,
  chosen,
  onPick,
}: {
  query: string
  results: JumpResults
  agent_names: readonly string[]
  chosen: number
  onPick: (item: JumpItem) => void
}) {
  const current = chosen >= 0 ? results.flat[chosen] : undefined
  const chosen_id = current?.kind === 'board' ? current.id : null
  const chosen_key = current?.kind === 'agent' ? current.key : null
  return (
    <div className="jump-sheet__body">
      {results.boards.length > 0 && (
        <JumpBoardList
          label={query.trim() === '' ? 'Recent boards' : 'Boards'}
          items={results.boards}
          chosen_id={chosen_id}
          onPick={onPick}
        />
      )}
      {results.agents.length > 0 && (
        <JumpAgentList
          label="Chats"
          items={results.agents}
          agent_names={agent_names}
          chosen_key={chosen_key}
          onPick={onPick}
        />
      )}
      {results.flat.length === 0 && (
        <p className="jump-sheet__empty">No matching boards or chats.</p>
      )}
    </div>
  )
}

function JumpBoardList({
  label,
  items,
  chosen_id,
  onPick,
}: {
  label: string
  items: readonly JumpBoard[]
  chosen_id: string | null
  onPick: (item: JumpItem) => void
}) {
  return (
    <div className="jump-sheet__group">
      <div className="jump-sheet__label">{label}</div>
      {items.map((item) => {
        const dot_class = item.listening
          ? 'jump-sheet__dot'
          : 'jump-sheet__dot jump-sheet__dot--empty'
        return (
          <Button
            key={item.id}
            kind="row"
            className="jump-sheet__row"
            data-chosen={item.id === chosen_id}
            onClick={() => onPick(item)}
          >
            <span className={dot_class} aria-hidden="true" />
            <span className="jump-sheet__words">
              <span className="jump-sheet__name">{item.name}</span>
              {item.about !== '' && <span className="jump-sheet__sub">{item.about}</span>}
            </span>
            {item.path !== '' && <span className="jump-sheet__meta">{item.path}</span>}
          </Button>
        )
      })}
    </div>
  )
}

function JumpAgentList({
  label,
  items,
  agent_names,
  chosen_key,
  onPick,
}: {
  label: string
  items: readonly JumpAgent[]
  agent_names: readonly string[]
  chosen_key: string | null
  onPick: (item: JumpItem) => void
}) {
  return (
    <div className="jump-sheet__group">
      <div className="jump-sheet__label">{label}</div>
      {items.map((item) => (
        <Button
          key={item.key}
          kind="row"
          className="jump-sheet__row"
          data-chosen={item.key === chosen_key}
          onClick={() => onPick(item)}
        >
          <AgentDisc name={item.agent.name} agents={agent_names} />
          <span className="jump-sheet__words">
            <span className="jump-sheet__name">{item.agent.name}</span>
            <span className="jump-sheet__sub">{item.detail}</span>
          </span>
          <span className="jump-sheet__meta">{item.board_name}</span>
        </Button>
      ))}
    </div>
  )
}
