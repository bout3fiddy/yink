import { useEffect, type MouseEvent, type PointerEvent } from 'react'
import { use_agent_status, use_named } from './agent_presence'
import { agent_tint } from './agent_color'
import { agent_creature } from './agent_disc'
import './home_work.css'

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

type Press = { phase: 'ready' } | { phase: 'pressed'; id: number; open: () => void }
let press: Press = { phase: 'ready' }

export function press_opens(open: () => void) {
  return {
    onPointerDown: (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0) return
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

export function use_press_forgotten() {
  useEffect(() => {
    const forget = () => {
      press = { phase: 'ready' }
    }
    document.addEventListener('pointerdown', forget, true)
    return () => document.removeEventListener('pointerdown', forget, true)
  }, [])
}

const bar_share_min = 22

type BarsProps = {
  days: readonly number[]

  failed?: readonly boolean[]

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
