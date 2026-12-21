// Shared by Home, project overviews and the sheets opened from them.

import { useEffect, type MouseEvent, type PointerEvent } from 'react'
import { use_agent_status, use_named } from './agent_presence'
import { agent_tint } from './agent_color'
import { agent_creature } from './agent_disc'
import './home_work.css'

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

// A tap opens the line pressed, even if a refresh moves another under the finger
// before WebKit delivers the click. Keyboard activation opens the focused line.
type Press = { phase: 'ready' } | { phase: 'pressed'; id: number; open: () => void }
let press: Press = { phase: 'ready' }

export function press_opens(open: () => void) {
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

// Every press begins by forgetting the line of the last, so one that came down anywhere else
// never opens a line pressed before it.
export function use_press_forgotten() {
  useEffect(() => {
    const forget = () => {
      press = { phase: 'ready' }
    }
    document.addEventListener('pointerdown', forget, true)
    return () => document.removeEventListener('pointerdown', forget, true)
  }, [])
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
