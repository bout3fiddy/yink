// Home's Overview, as lines and not cards: two sentences on how things stand, then what waits
// on the person, a line each, questions first, the answers already opened folded into one line;
// then each agent at work, a quiet line each with how long since its last step, one gone quiet
// first and saying so. Every line opens its ask's sheet, as the cards did: the answer in full,
// its steps, the reply and Checked. An answer swiped right is checked there and then, as iOS
// does it (swipe_check.ts), with a line to take it back for a few seconds.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { agent_pace, type AgentNow } from '../shared/board_agents_now'
import { yes_shown } from '../shared/answer_yes'
import { ask_wants_yes, type Ask } from '../shared/board_asks'
import { board_label, type BoardSession } from '../shared/board_session'
import { Button } from './button'
import { StepWords } from './chat_inline'
import { news_unread } from './chat_lanes'
import { reads_stored, yes_from_afar } from './chat_state'
import { ask_is_message } from './home_asks'
import { YesThumb } from './yes_rows'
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
import { icon_check_small, icon_row_opens, icon_tick_drawing } from './icons'
import { Fold, motion_ms } from './motion'
import type { HomePageVisit } from './page_visits'
import { use_swipe_check } from './swipe_check'
import './home_lines.css'

// Whether this device has yet to open an answer; one too old to tell is shown open.
export const ask_unread = (ask: Ask) => {
  const reads = reads_stored(ask.board)
  return ask.seq === null || reads.all === null || news_unread([[ask.seq, ask.chat]], reads) > 0
}

// When the person was last here, read once as Home opens, and this visit kept for the next.
function use_seen(scope: Props['scope']): number | null {
  const [seen] = useState(() => {
    // A project reports its own totals without advancing the all-boards visit time.
    if (scope === 'project') return null
    const was = home_seen_read()
    home_seen_keep(Date.now())
    return was
  })
  return seen
}

type Props = {
  scope: 'home' | 'project'

  // The asks that wait on the person, one an agent, questions first.
  waiting: readonly Ask[]

  // The agents at work now, on boards listed.
  working: readonly AgentNow[]
  list: readonly BoardSession[]

  // A line pressed opens its ask's sheet, with the answer, its steps and the reply in full;
  // an agent's, the ask it works on.
  onAsk: (ask: Ask) => void
  onAgent: (agent: AgentNow) => void

  // An answer swiped is ticked checked, or the tick taken back.
  onCheck: (ask: Ask, checked: boolean) => void

  // Recently visited pages across boards, newest first, and all known agents for dot indicators.
  visits?: readonly HomePageVisit[]
  agents?: readonly AgentNow[]
  onVisit?: (visit: HomePageVisit) => void
}

// How long the line to take a check back stays.
const undo_ms = 5000

export function HomeLines({
  scope,
  waiting,
  working,
  list,
  onAsk,
  onAgent,
  onCheck,
  visits = [],
  agents = [],
  onVisit,
}: Props) {
  use_press_forgotten()
  const seen = use_seen(scope)
  const now_ms = Date.now()
  const named = (id: string) => {
    const board = list.find((one) => one.id === id)
    return board === undefined ? 'a board' : board_label(board)
  }
  const has_visits = visits.length > 0 && onVisit !== undefined
  return (
    <div className="lines-wrap">
      <div className="lines" data-visits={has_visits || undefined}>
        <p className="lines__weather" aria-live="polite">
          <span>{since_words(waiting, seen, now_ms)}</span>
          <span className="lines__lead">{work_words(working, now_ms)}</span>
        </p>
        {has_visits && (
          <RecentPages
            visits={visits}
            agents={agents}
            named={named}
            now_ms={now_ms}
            onVisit={onVisit}
          />
        )}
        <Waiting {...{ waiting, now_ms, onAsk, onCheck }} named={(ask) => named(ask.board)} />
        <section className="lines__part lines__work" aria-label="At work">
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
                  onAgent={onAgent}
                />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  )
}

type RecentPagesProps = {
  visits: readonly HomePageVisit[]
  agents: readonly AgentNow[]
  named: (board: string) => string
  now_ms: number
  onVisit: (visit: HomePageVisit) => void
}

// Recently visited pages across boards: right column on a wide screen, top list on a narrow one.
function RecentPages({ visits, agents, named, now_ms, onVisit }: RecentPagesProps) {
  return (
    <section className="lines__part lines__recent" aria-label="Last visited">
      <h2 className="lines__head">Last visited</h2>
      <ul className="lines__list lines__recent-list">
        {visits.map((visit) => {
          const has_agent = agents.some(
            (agent) => agent.board === visit.board && agent.page === visit.page,
          )
          const ago = ago_words(visit.at_ms, now_ms)
          return (
            <li key={`${visit.board} ${visit.page} ${visit.name}`} className="lines__recent-item">
              <Button
                kind="row"
                className="lines__recent-row"
                {...press_opens(() => onVisit(visit))}
              >
                <span className="lines__recent-slot" aria-hidden="true">
                  {has_agent && <span className="lines__recent-dot" />}
                </span>
                <span className="lines__words">
                  <span className="lines__recent-name">{visit.name}</span>
                  <span className="lines__recent-meta">
                    <span className="lines__recent-board">{named(visit.board)}</span>
                    <span className="lines__recent-inline-when">{ago}</span>
                  </span>
                </span>
                <span className="lines__when lines__recent-when">{ago}</span>
              </Button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export type WaitingProps = Pick<Props, 'waiting' | 'onAsk' | 'onCheck'> & {
  named: (ask: Ask) => string
  now_ms: number
  hideEmpty?: boolean
}

// The answer last checked by a swipe, said for a few seconds with Undo, and the one taken back.
function use_checked(onCheck: Props['onCheck']) {
  const [checked, checked_set] = useState<Ask | null>(null)
  const [back, back_set] = useState('')
  const shown = useRef<Ask | null>(null)
  if (checked !== null) shown.current = checked
  useEffect(() => {
    if (checked === null) return
    const gone = setTimeout(() => checked_set(null), undo_ms)
    return () => clearTimeout(gone)
  }, [checked])
  const check = (ask: Ask) => {
    onCheck(ask, true)
    back_set('')
    checked_set(ask)
  }
  const undo = () => {
    if (checked === null) return
    onCheck(checked, false)
    back_set(ask_id(checked))
    checked_set(null)
  }
  return { open: checked !== null, title: shown.current?.title, back, check, undo }
}

// What waits on the person: the answers not yet opened and the questions, then those opened.
export function Waiting({
  waiting, named, now_ms, onAsk, onCheck, hideEmpty = false,
}: WaitingProps) {
  const checked = use_checked(onCheck)
  const { back, check } = checked
  // A check taken back puts the answer back where it was, though checking it read it.
  const { open, opened } = waiting_split(waiting, (ask) => ask_id(ask) === back || ask_unread(ask))
  if (hideEmpty && waiting.length === 0 && !checked.open) return null
  return (
    <section className="lines__part" aria-label="Waiting for you">
      <h2 className="lines__head">Waiting for you</h2>
      <Fold open={checked.open}>
        <p className="lines__checked" role="status">
          {icon_check_small}
          <span className="lines__checked-what">Checked {checked.title}</span>
          <Button kind="word" onClick={checked.undo}>
            Undo
          </Button>
        </p>
      </Fold>
      {!hideEmpty && waiting.length === 0 && (
        <p className="lines__none">Questions and answers wait here.</p>
      )}
      {open.length > 0 && (
        <ul className="lines__list">
          {open.map((ask) => (
            <WaitLine
              key={ask_id(ask)}
              ask={ask}
              where={named(ask)}
              now_ms={now_ms}
              onAsk={onAsk}
              onCheck={check}
              back={back === ask_id(ask)}
            />
          ))}
        </ul>
      )}
      {opened.length > 0 && <Opened {...{ opened, named, now_ms, onAsk, back }} onCheck={check} />}
    </section>
  )
}

const ask_id = (ask: Ask) => `${ask.board} ${ask.id}`

// Who an ask is from and where: asks, answered, or said, on a board.
function from_words(ask: Ask, where: string): string {
  const who = ask.who ?? 'An agent'
  const many = ask_wants_yes(ask) && ask.yes!.count > 1

  if (many) return `${who} asks ${ask.yes!.count} things on ${where}`

  const asks = ask.state === 'attention' || ask_wants_yes(ask)
  const did = asks ? 'asks' : ask_is_message(ask) ? 'said' : 'answered'
  return `${who} ${did} on ${where}`
}

type WaitProps = {
  ask: Ask
  where: string
  now_ms: number
  onAsk: (ask: Ask) => void

  // An answer swiped away is checked; one brought back by Undo arrives from the edge.
  onCheck?: (ask: Ask) => void
  back?: boolean

  // Opened already: its words quieter.
  seen?: boolean
}

// One thing that waits on the person: what it is, in ink, who and where under it, and when. An
// answer swipes right to be checked; a question only gives, as it wants words.
export function WaitLine({ ask, where, now_ms, onAsk, onCheck, back = false, seen }: WaitProps) {
  const wants = ask_wants_yes(ask)
  const lane = seen ? 'seen' : ask.state === 'attention' || wants ? 'asks' : 'answer'
  const thumb = use_home_yes(ask)
  const can =
    onCheck !== undefined && ask.state === 'check' && ask.ended_ms !== null && !ask_is_message(ask)
  const row = useRef<HTMLButtonElement>(null)
  const action = useRef<HTMLSpanElement>(null)
  const [shut, shut_set] = useState(back)
  const swipe = use_swipe_check(
    can,
    () => {
      shut_set(true)
      setTimeout(() => onCheck?.(ask), motion_ms('standard'))
    },
    { row, action },
  )
  const arrived = useRef(!back)
  useLayoutEffect(() => {
    if (back && !arrived.current && !shut) {
      arrived.current = true
      swipe.arrive()
    }
    if (back && !arrived.current && shut) shut_set(false)
  }, [back, shut, swipe])
  return (
    <li className="lines__item">
      <Fold open={!shut} className="lines__fold">
        <div className="lines__swipe" {...swipe.handlers}>
          {can && (
            <span className="lines__action" ref={action} aria-hidden="true">
              {icon_tick_drawing}
            </span>
          )}
          <Button
            ref={row}
            kind="row"
            className="lines__row"
            data-lane={lane}
            {...press_opens(() => onAsk(ask))}
          >
            <Disc who={ask.who} board={ask.board} />
            <span className="lines__words">
              <span className="lines__what">
                {wants && ask.yes!.count === 1 ? yes_shown(ask.yes!.text) : ask.title}
              </span>
              <span className="lines__who">{thumb.told ?? from_words(ask, where)}</span>
            </span>
            <span className="lines__when">{ago_words(ask.ended_ms ?? ask.at_ms, now_ms)}</span>
          </Button>
        </div>
      </Fold>
      {wants && ask.yes!.plain && !shut && (
        <span className="lines__thumb" data-place="yes-thumbs">
          <YesThumb
            text={ask.yes!.text}
            on={thumb.on}
            disabled={thumb.on}
            press={thumb.press}
          />
        </span>
      )}
    </li>
  )
}

// Yes to an answer's one question, said from its line. It stays full until Home hears of the
// reply, which takes the line away; not sent, it can be pressed again, and the line says why.
function use_home_yes(ask: Ask) {
  const [on, on_set] = useState(false)
  const [told, told_set] = useState<string | null>(null)
  const press = async () => {
    on_set(true)
    told_set(null)
    const outcome = await yes_from_afar(ask.board, `${ask.id}:answer`, ask.who)

    if (outcome.kind === 'sent') return

    on_set(outcome.kind === 'waiting')
    told_set(
      outcome.kind === 'refused'
        ? outcome.message
        : 'Not confirmed. Open its chat to send it again.',
    )
  }
  return { on, told, press: () => void press() }
}

type OpenedProps = {
  opened: readonly Ask[]
  named: (ask: Ask) => string
  now_ms: number
  onAsk: (ask: Ask) => void
  onCheck: (ask: Ask) => void
  back: string
}

// The answers opened here and not yet checked: one quiet line naming whose, that opens them.
function Opened({ opened, named, now_ms, onAsk, onCheck, back }: OpenedProps) {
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
              where={named(ask)}
              now_ms={now_ms}
              onAsk={onAsk}
              onCheck={onCheck}
              back={back === ask_id(ask)}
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
  onAgent: (agent: AgentNow) => void
}

// An agent at work: who, where, how long since its last step, and what it says it is doing; one
// quiet past a quarter hour says that instead, in ink.
export function AgentLine({ agent, where, now_ms, onAgent }: AgentProps) {
  const quiet = agent_pace(agent, now_ms) === 'quiet'
  const ago = ago_words(agent.step_ms || agent.since_ms, now_ms)
  const doing = quiet
    ? `May be stuck, quiet for ${ago}`
    : agent.text === ''
      ? 'Starting'
      : agent.text
  return (
    <li className="lines__item">
      <Button
        kind="row"
        className="lines__agent"
        data-quiet={quiet || undefined}
        {...press_opens(() => onAgent(agent))}
      >
        <Disc who={agent.name} board={agent.board} small />
        <span className="lines__words">
          <span className="lines__name">
            <b>{agent.name}</b> {where}
          </span>
          <span className="lines__doing">
            <StepWords text={doing} />
          </span>
        </span>
        {!quiet && <span className="lines__when">{ago === 'now' ? 'now' : `${ago} ago`}</span>}
      </Button>
    </li>
  )
}
