// The person's asks on Home, as a tracker of work: Now, what is at work and what waits on them,
// a card each; and a row for each project, a square for each ask of the week, so how far each
// has come is seen at a glance. Its pieces are those of a project's page and of an ask opened
// too: a card, a square, the agents' discs.

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type RefObject,
} from 'react'
import { flushSync } from 'react-dom'
import type { AgentNow } from '../shared/board_agents_now'
import type { Ask, AskState } from '../shared/board_asks'
import { board_label, type BoardSession } from '../shared/board_session'
import {
  ask_key,
  asks_now,
  asks_squares,
  asks_who,
  now_shown_max,
  quiet_words,
  state_words,
  type ProjectRow,
} from './home_asks'
import type { Place } from './home_place'
import { StepWords } from './chat_inline'
import { use_agent_status, use_named } from './agent_presence'
import { agent_tint } from './agent_color'
import { agent_creature } from './agent_disc'
import { goes } from './home_rows'
import { Fold, reflow } from './motion'
import { icon_done, icon_row_opens, icon_tick } from './icons'
import './home_work.css'
import { Button } from './button'

// An agent's disc, the chat's (AgentDisc): its creature on its colour, by its place among its
// board's agents, so it looks the same here as in its board's chat. A sleeping one says so; a
// request nobody has taken has none.
type DiscProps = { who: string | null; board: string | null; small?: boolean }

export function Disc({ who, board, small }: DiscProps) {
  const status = use_agent_status(who, board)
  const agents = use_named(board)
  if (who === null) return null

  const Creature = agent_creature(who, agents)
  return (
    <span
      className="chat__disc home__disc"
      data-agent-status={status}
      data-small={small || undefined}
      style={agent_tint(who, agents)}
      aria-hidden={status !== 'sleeping'}
      role={status === 'sleeping' ? 'img' : undefined}
      aria-label={status === 'sleeping' ? `${who}, sleeping` : undefined}
    >
      <Creature weight="fill" focusable="false" />
    </span>
  )
}

// The agents who worked here, their discs overlapping, a few at most. With none, the place they
// would take is kept, so the rows' columns stay in line.
export function Discs({ names }: { names: readonly DiscProps[] }) {
  if (names.length === 0) return <span className="work__discs" aria-hidden="true" />

  return (
    <span className="work__discs">
      {names.slice(0, 3).map(({ who, board }) => (
        <Disc key={`${board} ${who}`} who={who} board={board} />
      ))}
    </span>
  )
}

type CardProps = {
  ask: Ask

  // Where it was asked; null where the board is named already, as under an ask opened.
  board: BoardSession | undefined | null
  onOpen: (ask: Ask) => void
  onTick: ((ask: Ask) => void) | null
}

// The card a press came down on. A tap opens that card, even where the cards moved under the
// finger before it lifted: on 2026-12-14 a phone, stalled, drew the column again without a card
// above between the press and its click, and WebKit gave the click to what had moved under the
// finger, the next card down, which opened another board's ask. A click from the keyboard has
// no press, and opens its own card.
type Press = { phase: 'ready' } | { phase: 'pressed'; id: number; open: () => void }
let press: Press = { phase: 'ready' }

function press_opens(open: () => void) {
  return {
    onPointerDown: (event: PointerEvent) => {
      press = { phase: 'pressed', id: event.pointerId, open }
    },
    onPointerCancel: (event: PointerEvent) => {
      if (press.phase === 'pressed' && press.id === event.pointerId) press = { phase: 'ready' }
    },
    onClick: (event: MouseEvent) => {
      const opened = event.detail === 0 || press.phase === 'ready' ? open : press.open
      press = { phase: 'ready' }
      opened()
    },
  }
}

// Every press begins by forgetting the card of the last, so one that came down anywhere else
// never opens a card pressed before it.
function use_press_forgotten() {
  useEffect(() => {
    const forget = () => {
      press = { phase: 'ready' }
    }
    document.addEventListener('pointerdown', forget, true)
    return () => document.removeEventListener('pointerdown', forget, true)
  }, [])
}

// One ask, as a card: what it is and where. One to check has a round to tick it checked.
export function AskCard({ ask, board, onOpen, onTick }: CardProps) {
  return (
    <li className="work__card" data-state={ask.state} data-reflow={`ask ${ask_key(ask)}`}>
      <button type="button" className="work__open" {...press_opens(() => onOpen(ask))}>
        <span className="work__title">{ask.title}</span>
        {board !== null && (
          <span className="work__where">
            <Disc who={ask.who} board={ask.board} small />
            <span>{board === undefined ? 'A board' : board_label(board)}</span>
            {ask.state === 'attention' && <b>{state_words.attention}</b>}
          </span>
        )}
      </button>
      {onTick !== null && ask.state === 'check' && (
        <Button
          kind="icon"
          className="work__tick"
          aria-label={`Checked: ${ask.title}`}
          title="Checked"
          onClick={() => onTick(ask)}
        >
          {icon_tick}
        </Button>
      )}
    </li>
  )
}

type CardsProps = {
  asks: readonly Ask[]
  list: readonly BoardSession[]
  none: string
  onOpen: (ask: Ask) => void
  onTick: ((ask: Ask) => void) | null
}

// Cards, a few, and the rest folded into one line that opens them.
export function AskCards({ asks, list, none, onOpen, onTick }: CardsProps) {
  const card = (ask: Ask) => (
    <AskCard
      key={`${ask.board} ${ask.id}`}
      ask={ask}
      board={list.find((one) => one.id === ask.board)}
      onOpen={onOpen}
      onTick={onTick}
    />
  )

  if (asks.length === 0) return <None words={none} />

  return <Folded cards={asks.map(card)} />
}

type AgentProps = {
  agent: AgentNow

  // Where it works; undefined when its board is not listed.
  board: BoardSession | undefined
  onOpen: (agent: AgentNow) => void
}

// An agent at work, as a card: who it is and where, and what it says it is doing, a command
// as code.
export function AgentCard({ agent, board, onOpen }: AgentProps) {
  const doing = <StepWords text={agent.text === '' ? 'Starting' : agent.text} />
  return (
    <li className="work__card" data-state="working" data-reflow={`agent ${ask_key(agent)}`}>
      <button type="button" className="work__open" {...press_opens(() => onOpen(agent))}>
        <span className="work__title work__agent">
          <Disc who={agent.name} board={agent.board} small />
          <span>{agent.name}</span>
          <span className="work__agent-where">
            {board === undefined ? 'A board' : board_label(board)}
          </span>
        </span>
        <span className="work__where work__doing">
          <span>{doing}</span>
        </span>
      </button>
    </li>
  )
}

type AgentsProps = {
  agents: readonly AgentNow[]
  list: readonly BoardSession[]
  none: string
  onOpen: (agent: AgentNow) => void
}

// The agents at work, a card each, a few, and the rest folded, as asks are.
export function AgentCards({ agents, list, none, onOpen }: AgentsProps) {
  const card = (agent: AgentNow) => (
    <AgentCard
      key={`${agent.board} ${agent.id}`}
      agent={agent}
      board={list.find((one) => one.id === agent.board)}
      onOpen={onOpen}
    />
  )

  if (agents.length === 0) return <None words={none} />

  return <Folded cards={agents.map(card)} />
}

// A column with no cards says so, coming up where they stood as they go.
function None({ words }: { words: string }) {
  return (
    <p className="home__none" data-reflow={words}>
      {words}
    </p>
  )
}

// A few cards, and the rest folded into one line that opens them.
function Folded({ cards }: { cards: readonly ReactElement[] }) {
  const [open, open_set] = useState(false)
  use_press_forgotten()
  const more = cards.length - now_shown_max
  const shown = (some: readonly ReactElement[]) => <ul className="work__cards">{some}</ul>
  return (
    <>
      {shown(cards.slice(0, now_shown_max))}
      {more > 0 && (
        <>
          <Fold open={open}>{shown(cards.slice(now_shown_max))}</Fold>
          <Button
            kind="quiet"
            className="work__more"
            aria-expanded={open}
            onClick={() => open_set(!open)}
          >
            <span className="home__fold" data-open={open || undefined} aria-hidden="true">
              {icon_row_opens}
            </span>
            {open ? 'Fewer' : `${more} more`}
          </Button>
        </>
      )}
    </>
  )
}

// What a list shows of what it is told: when its rows come, go or change places (`order` names
// them, in order), it shows them as they were until where each stands is read, then as they are
// now, each gliding there (reflow) and one new to it coming up out of nothing. Its rows are what
// in `list` carries data-reflow, by that key; those folded away are not among them.
export function use_relisted<T>(told: T, order: string, list: RefObject<HTMLElement>): T {
  const shown = useRef({ told, order })
  const [, drawn] = useState(0)
  const moved = order !== shown.current.order

  if (!moved) shown.current = { told, order }

  useLayoutEffect(() => {
    if (!moved) return

    let live = true
    const show = () => {
      shown.current = { told, order }
      drawn((count) => count + 1)
    }
    // Out of React's own drawing, so the list is drawn anew at once, between the two reads.
    queueMicrotask(() => {
      const node = list.current
      const within = node?.offsetParent

      if (!live) return

      if (!node?.isConnected || !(within instanceof HTMLElement)) return show()

      reflow(within, () => rows_marked(node), () => flushSync(show))
    })
    return () => {
      live = false
    }
  }, [moved, told, order, list])
  return shown.current.told
}

// The rows of a list that glide as it changes, by their keys, but for those folded away.
function rows_marked(list: HTMLElement): Map<string, HTMLElement> {
  const rows = new Map<string, HTMLElement>()

  for (const row of list.querySelectorAll<HTMLElement>('[data-reflow]')) {
    if (row.closest('.fold[data-open="false"]') === null) rows.set(row.dataset.reflow!, row)
  }

  return rows
}

// The head of a column: a dot for work going on, a tick for work to check, and how many.
export function ColumnHead({ tone, count }: { tone: 'working' | 'check'; count: number }) {
  return (
    <h3 className="work__column-head" data-tone={tone} data-reflow={`head ${tone}`}>
      {tone === 'working' ? <span className="work__dot" aria-hidden="true" /> : icon_done}
      {tone === 'working' ? state_words.working : state_words.check}
      {count > 0 && <span className="work__count">{count}</span>}
    </h3>
  )
}

type NowProps = {
  asks: readonly Ask[]

  // The agents at work now, on boards listed.
  agents: readonly AgentNow[]
  list: readonly BoardSession[]
  onOpen: (ask: Ask) => void
  onAgent: (agent: AgentNow) => void
  onTick: (ask: Ask) => void
}

// What is going on now, across every board: which agents are at work and on what, and the
// asks that wait on the person, the ones that need their attention first.
export function NowPart({ asks, agents: at_work, list, onOpen, onAgent, onTick }: NowProps) {
  const columns = useRef<HTMLDivElement>(null)
  const { check, agents } = use_now(asks_now(asks).check, at_work, columns)
  return (
    <section className="home__part" aria-label="Now">
      <h2 className="home__head">Now</h2>
      <div className="work__now" ref={columns}>
        <div className="work__column">
          <ColumnHead tone="working" count={agents.length} />
          <AgentCards agents={agents} list={list} none="Nobody at work" onOpen={onAgent} />
        </div>
        <div className="work__column">
          <ColumnHead tone="check" count={check.length} />
          <AskCards
            asks={check}
            list={list}
            none="Nothing to check"
            onOpen={onOpen}
            onTick={onTick}
          />
        </div>
      </div>
    </section>
  )
}

// Now's two columns, as one list: as agents start and finish and asks come and are checked, the
// cards in either column and what stands over them glide to their new places together.
export function use_now(
  check: readonly Ask[],
  agents: readonly AgentNow[],
  columns: RefObject<HTMLElement>,
) {
  const order = `${agents.map(ask_key).join(' ')} | ${check.map(ask_key).join(' ')}`
  return use_relisted({ check, agents }, order, columns)
}

// A project's row holds a line of this many squares.
const project_squares_max = 24

// A square for each ask, in the order a bar fills: done, to check, needs attention, working.
function AskSquares({ asks, max }: { asks: readonly Ask[]; max: number }) {
  const squares = asks_squares(asks, max)
  const counts = (['done', 'check', 'attention', 'working'] as const)
    .map((state) => [state, asks.filter((ask) => ask.state === state).length] as const)
    .filter(([, count]) => count > 0)
  return (
    <span
      className="work__squares"
      role="img"
      aria-label={counts.map(([state, count]) => `${count} ${state_words[state]}`).join(', ')}
    >
      {squares.map((state, at) => (
        <span key={at} className="work__square" data-state={state} />
      ))}
    </span>
  )
}

// Two weeks of a board's asks, a bar a day, today last: a taller bar is a busier day, and a day
// with none a dash.
// Heights are shares of the bars' own height, which is less on a phone.
const bar_share_min = 22

type BarsProps = {
  days: readonly number[]

  // The days on which something failed, in rose: a workflow's runs.
  failed?: readonly boolean[]

  // What the bars say to a reader, where they count something other than asks.
  label?: string
  className?: string
}

export function DayBars({ days, failed, label, className }: BarsProps) {
  const most = Math.max(1, ...days)
  const total = days.reduce((sum, n) => sum + n, 0)
  const height = (n: number) => `${Math.max(bar_share_min, Math.round((n / most) * 100))}%`
  const said = `${total} ${total === 1 ? 'ask' : 'asks'} in two weeks, ${days.at(-1)} today`
  return (
    <span
      className={className === undefined ? 'work__bars' : `work__bars ${className}`}
      role="img"
      aria-label={label ?? said}
    >
      {days.map((n, day) => (
        <span
          key={day}
          className="work__bar"
          data-today={day === days.length - 1 || undefined}
          data-failed={failed?.[day] || undefined}
          data-none={n === 0 || undefined}
          style={n === 0 ? undefined : { height: height(n) }}
        />
      ))}
    </span>
  )
}

const legend: readonly AskState[] = ['done', 'check', 'attention', 'working']

const count_words: Readonly<Record<AskState, string>> = {
  done: 'done',
  check: 'to check',
  attention: 'needs attention',
  working: 'working',
}

// Inline counts beside each project's squares, naming only the states this project actually has.
function AskCounts({ asks }: { asks: readonly Ask[] }) {
  const counts = legend
    .map((state) => [state, asks.filter((ask) => ask.state === state).length] as const)
    .filter(([, count]) => count > 0)
  return (
    <span className="work__counts">
      {counts.map(([state, count]) => (
        <span key={state} className="work__count" data-state={state}>
          <span className="work__square work__square--key" data-state={state} aria-hidden="true" />
          <span>
            <b>{count}</b> {count_words[state]}
          </span>
        </span>
      ))}
    </span>
  )
}

type ProjectsProps = {
  rows: readonly ProjectRow[]
  touched: ReadonlyMap<string, number>
  now_ms: number
  onGo: (to: Place) => void
}

// A row for each project: who works there, a square for each ask of the week, and its active
// counts inline beside them. A project opens its own page.
export function ProjectsPart({ rows, touched, now_ms, onGo }: ProjectsProps) {
  if (rows.length === 0) return null

  return (
    <section className="home__part" aria-label="Projects">
      <div className="work__projects-head">
        <h2 className="home__head">Projects</h2>
        <span className="work__projects-span">This week</span>
      </div>
      <ul className="work__projects">
        {rows.map((row) => {
          const last = row.boards.map((one) => touched.get(one.id) ?? one.created_at_ms)
          const touched_ms = last.length === 0 ? null : Math.max(...last)
          const quiet = row.asks.length === 0
          const inner = (
            <>
              <span className="work__project-name">{row.project?.name ?? 'In no project'}</span>
              {!quiet && <Discs names={asks_who(row.asks)} />}
              {!quiet && <AskSquares asks={row.asks} max={project_squares_max} />}
              {quiet ? (
                <span className="work__week">{quiet_words(touched_ms, now_ms)}</span>
              ) : (
                <AskCounts asks={row.asks} />
              )}
              <span className="work__chevron" aria-hidden="true">
                {row.project !== null && icon_row_opens}
              </span>
            </>
          )
          return (
            <li key={row.project?.id ?? 'loose'}>
              {row.project === null ? (
                <div className="work__project" data-quiet={quiet || undefined}>
                  {inner}
                </div>
              ) : (
                <a
                  className="work__project"
                  data-quiet={quiet || undefined}
                  {...goes(`project-${row.project.id}`, onGo)}
                >
                  {inner}
                </a>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
