// Home's Overview, as lines and not cards: two sentences on how things stand, then what waits
// on the person, a line each with a lane of colour at its edge (amber, a question; evergreen,
// an answer), the answers already opened folded into one line; then each agent at work, a quiet
// line each with how long since its last step, one gone quiet first and saying so. Every line
// opens its agent's chat on its board, where the person answers, checks and steers.

import { useState } from 'react'
import { agent_pace, type AgentNow } from '../shared/board_agents_now'
import type { Ask } from '../shared/board_asks'
import { board_label, type BoardSession } from '../shared/board_session'
import { Button } from './button'
import { chat_open_keep } from './chat_drawer'
import { news_unread } from './chat_lanes'
import { chat_lane_keep, reads_stored } from './chat_state'
import { ask_is_message } from './home_asks'
import { ago_words } from './home_latest'
import {
  agents_listed,
  home_seen_keep,
  home_seen_read,
  names_words,
  since_words,
  waiting_split,
  work_words,
} from './home_summary'
import { Disc, press_opens, use_press_forgotten } from './home_work'
import { icon_row_opens } from './icons'
import { Fold } from './motion'
import { page_carry } from './place_arrive'
import './home_lines.css'

// Opens a board on its agent's chat, at the page the work is on.
function chat_go(
  board: string,
  lane: string | null,
  page: string | null,
  onChoose: (id: string) => void,
) {
  chat_open_keep('draw', true)

  if (lane !== null) chat_lane_keep(board, lane)

  page_carry(board, page)
  onChoose(board)
}

const ask_go = (ask: Ask, onChoose: (id: string) => void) =>
  chat_go(ask.board, ask.chat ?? ask.who, ask.page, onChoose)

// Whether this device has yet to open an answer; one too old to tell is shown open.
const ask_unread = (ask: Ask) =>
  ask.seq === null || news_unread([[ask.seq, ask.chat]], reads_stored(ask.board)) > 0

// When the person was last here, read once as Home opens, and this visit kept for the next.
function use_seen(): number | null {
  const [seen] = useState(() => {
    const was = home_seen_read()
    home_seen_keep(Date.now())
    return was
  })
  return seen
}

type Props = {
  // The asks that wait on the person, one an agent, questions first.
  waiting: readonly Ask[]

  // The agents at work now, on boards listed.
  working: readonly AgentNow[]
  list: readonly BoardSession[]
  onChoose: (id: string) => void
}

export function HomeLines({ waiting, working, list, onChoose }: Props) {
  use_press_forgotten()
  const seen = use_seen()
  const now_ms = Date.now()
  const { open, opened } = waiting_split(waiting, ask_unread)
  const named = (id: string) => {
    const board = list.find((one) => one.id === id)
    return board === undefined ? 'a board' : board_label(board)
  }
  return (
    <div className="lines">
      <p className="lines__weather" aria-live="polite">
        <span>{since_words(waiting, seen, now_ms)}</span>
        <span className="lines__lead">{work_words(working, now_ms)}</span>
      </p>
      <section className="lines__part" aria-label="Waiting for you">
        <h2 className="lines__head">Waiting for you</h2>
        {waiting.length === 0 ? (
          <p className="lines__none">Questions and answers wait here.</p>
        ) : (
          <ul className="lines__list">
            {open.map((ask) => (
              <WaitLine
                key={`${ask.board} ${ask.id}`}
                ask={ask}
                where={named(ask.board)}
                now_ms={now_ms}
                onChoose={onChoose}
              />
            ))}
          </ul>
        )}
        {opened.length > 0 && (
          <Opened opened={opened} named={named} now_ms={now_ms} onChoose={onChoose} />
        )}
      </section>
      <section className="lines__part" aria-label="At work">
        <h2 className="lines__head">At work</h2>
        {working.length === 0 ? (
          <p className="lines__none">An agent at work shows here.</p>
        ) : (
          <ul className="lines__lanes">
            {agents_listed(working, now_ms).map((agent) => (
              <AgentLine
                key={`${agent.board} ${agent.id}`}
                agent={agent}
                where={named(agent.board)}
                now_ms={now_ms}
                onChoose={onChoose}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

// Who an ask is from and where: asks, answered, or said, on a board.
function from_words(ask: Ask, where: string): string {
  const who = ask.who ?? 'An agent'
  const did = ask.state === 'attention' ? 'asks' : ask_is_message(ask) ? 'said' : 'answered'
  return `${who} ${did} on ${where}`
}

type WaitProps = {
  ask: Ask
  where: string
  now_ms: number
  onChoose: (id: string) => void

  // Opened already: quieter, its lane a rule.
  seen?: boolean
}

// One thing that waits on the person: what it is, in ink, who and where under it, and when.
export function WaitLine({ ask, where, now_ms, onChoose, seen }: WaitProps) {
  const lane = seen ? 'seen' : ask.state === 'attention' ? 'asks' : 'answer'
  return (
    <li className="lines__item">
      <Button
        kind="row"
        className="lines__row"
        data-lane={lane}
        {...press_opens(() => ask_go(ask, onChoose))}
      >
        <Disc who={ask.who} board={ask.board} />
        <span className="lines__words">
          <span className="lines__what">{ask.title}</span>
          <span className="lines__who">{from_words(ask, where)}</span>
        </span>
        <span className="lines__when">{ago_words(ask.ended_ms ?? ask.at_ms, now_ms)}</span>
      </Button>
    </li>
  )
}

type OpenedProps = {
  opened: readonly Ask[]
  named: (board: string) => string
  now_ms: number
  onChoose: (id: string) => void
}

// The answers opened here and not yet checked: one quiet line naming whose, that opens them.
function Opened({ opened, named, now_ms, onChoose }: OpenedProps) {
  const [open, open_set] = useState(false)
  const whose = names_words(opened.map((ask) => ask.who ?? 'An agent'))
  return (
    <>
      <Button
        kind="row"
        className="lines__opened"
        aria-expanded={open}
        onClick={() => open_set(!open)}
      >
        <span className="home__fold" data-open={open || undefined} aria-hidden="true">
          {icon_row_opens}
        </span>
        <span>
          {opened.length} you have opened: {whose}
        </span>
      </Button>
      <Fold open={open}>
        <ul className="lines__list">
          {opened.map((ask) => (
            <WaitLine
              key={`${ask.board} ${ask.id}`}
              ask={ask}
              where={named(ask.board)}
              now_ms={now_ms}
              onChoose={onChoose}
              seen
            />
          ))}
        </ul>
      </Fold>
    </>
  )
}

type AgentProps = {
  agent: AgentNow
  where: string
  now_ms: number
  onChoose: (id: string) => void
}

// An agent at work: who, where, how long since its last step, and what it says it is doing; one
// quiet past a quarter hour says that instead, in ink.
export function AgentLine({ agent, where, now_ms, onChoose }: AgentProps) {
  const quiet = agent_pace(agent, now_ms) === 'quiet'
  const ago = ago_words(agent.step_ms || agent.since_ms, now_ms)
  const doing = quiet
    ? `May be stuck, quiet for ${ago}`
    : agent.text === ''
      ? 'Starting'
      : agent.text
  const go = () => chat_go(agent.board, agent.name, agent.page, onChoose)
  return (
    <li className="lines__item">
      <Button
        kind="row"
        className="lines__agent"
        data-quiet={quiet || undefined}
        {...press_opens(go)}
      >
        <Disc who={agent.name} board={agent.board} small />
        <span className="lines__words">
          <span className="lines__name">
            <b>{agent.name}</b> {where}
          </span>
          <span className="lines__doing">{doing}</span>
        </span>
        {!quiet && <span className="lines__when">{ago === 'now' ? 'now' : `${ago} ago`}</span>}
      </Button>
    </li>
  )
}
