// How hard the agent in the open chat thinks, changed while it works. A small window beside its
// name says the level; held and slid along, or tapped, it opens a dial the width of the row, its
// levels laid out like stations, and the one let go on is taken up from the next message. Max
// and Ultra stand together as More reasoning, as the programs' own pickers have them; Persistent
// is a switch of its own beside the window, since while it is on the level is fixed.

import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent, RefObject } from 'react'
import { assert } from '../shared/assert'
import type { Effort, ThinkingShown } from '../shared/agent_models'
import { Button } from './button'
import { level_name } from './chat_agents'
import type { AgentOutcome } from './chat_state'
import './thinking_dial.css'

type DialProps = {
  name: string
  thinking: ThinkingShown
  think: (effort: Effort) => Promise<AgentOutcome>
}

// The levels that stand together past the rest, as More reasoning.
const more: readonly Effort[] = ['max', 'ultra']

// How far a held finger slides before the dial follows it, not a tap.
const slide_px = 8

export function ThinkingDial({ name, thinking, think }: DialProps) {
  const [open, open_set] = useState(false)
  const stations_ref = useRef<HTMLDivElement>(null)
  const dial_ref = useRef<HTMLDivElement>(null)
  const { chosen, told, choose } = useChoice(thinking, think, open_set)
  const stations = thinking.efforts.filter((level) => level !== 'persistent')
  const persists = thinking.efforts.includes('persistent')
  const now = chosen ?? thinking.wanted ?? thinking.effort
  const pending = (thinking.wanted ?? chosen) !== undefined && now !== thinking.effort
  const word = now === undefined ? 'Usual' : level_name(now)
  assert(stations.length + Number(persists) === thinking.efforts.length, 'each level is shown')

  const pick = (level: Effort) => choose(level, now)
  const hold = useHold(open, open_set, stations_ref, pick)
  useDismiss(open, open_set, dial_ref, hold.holding)
  const back = now === 'persistent' ? back_from(thinking.effort, stations) : 'persistent'
  const dial_name = `How hard ${name} thinks`

  return (
    <div className="thinking">
      <Button
        kind="quiet"
        className="thinking__window"
        aria-label={`Thinking: ${word}${pending ? ', from your next message' : ''}`}
        aria-expanded={open}
        data-pending={pending || undefined}
        {...hold.handlers}
        onClick={(event) => {
          // A press from the keyboard has no pointer: it opens or closes the dial.
          if (event.detail === 0) open_set((was) => !was)
        }}
      >
        {icon_dial}
        <span className="thinking__word">{word}</span>
      </Button>
      {persists && (
        <Button
          kind="icon"
          className="thinking__persist"
          aria-label="Persistent"
          aria-pressed={now === 'persistent'}
          onClick={() => void pick(back)}
        >
          {icon_persist}
        </Button>
      )}
      {open && (
        <div ref={dial_ref} className="thinking__dial" role="radiogroup" aria-label={dial_name}>
          <div className="thinking__ticks" aria-hidden="true" />
          <Stations {...{ stations, stations_ref }} choose={pick} shown={hold.hover ?? now} />
          <p className="thinking__note">{note(pending)}</p>
        </div>
      )}
      <span className="visually-hidden" role="status">
        {told}
      </span>
    </div>
  )
}

// A level chosen: shown at once, sent, and let go when the board says otherwise or refuses it.
function useChoice(
  thinking: ThinkingShown,
  think: (effort: Effort) => Promise<AgentOutcome>,
  open_set: (open: boolean) => void,
) {
  const [chosen, chosen_set] = useState<Effort | null>(null)
  const [told, told_set] = useState('')

  // What the board says next is what is shown: a level chosen here waits only until then.
  useEffect(() => chosen_set(null), [thinking.wanted, thinking.effort])

  const choose = async (level: Effort, now: Effort | undefined) => {
    assert(thinking.efforts.includes(level), 'only a level offered is chosen')
    open_set(false)

    if (level === now) return

    chosen_set(level)
    told_set('')
    const outcome = await think(level)

    if (outcome === 'done') return

    chosen_set(null)
    told_set(outcome === 'unpaired' ? 'Pair this device with the Mac first.' : 'Not changed.')
  }
  return { chosen, told, choose }
}

type StationsProps = {
  stations: readonly Effort[]
  shown: Effort | undefined
  choose: (level: Effort) => Promise<void>
  stations_ref: RefObject<HTMLDivElement>
}

// The dial's stations, in their runs, the one shown checked.
function Stations({ stations, shown, choose, stations_ref }: StationsProps) {
  return (
    <div ref={stations_ref} className="thinking__stations">
      {group(stations).map((run) => (
        <div
          key={run.join()}
          className="thinking__run"
          data-more={more.includes(run[0]!)}
          style={{ '--stations': run.length } as CSSProperties}
        >
          <div className="thinking__run-levels">
            {run.map((level) => (
              <Button
                key={level}
                kind="quiet"
                className="thinking__station"
                role="radio"
                aria-checked={level === shown}
                data-level={level}
                onClick={() => void choose(level)}
              >
                {level_name(level)}
              </Button>
            ))}
          </div>
          {more.includes(run[0]!) && <span className="thinking__more">More reasoning</span>}
        </div>
      ))}
    </div>
  )
}

type Held = { x: number; was_open: boolean; slid: boolean }

// The window held and slid along the dial: the station let go on is chosen; a tap opens or shuts.
function useHold(
  open: boolean,
  open_set: (open: boolean) => void,
  stations_ref: RefObject<HTMLDivElement>,
  choose: (level: Effort) => Promise<void>,
) {
  const held = useRef<Held | null>(null)
  const [hover, hover_set] = useState<Effort | null>(null)

  // The station under a finger slid along the dial, if any.
  const under = (x: number): Effort | null => {
    const buttons = stations_ref.current?.querySelectorAll<HTMLElement>('[data-level]') ?? []
    for (const button of buttons) {
      const box = button.getBoundingClientRect()
      if (x >= box.left && x <= box.right) return button.dataset.level as Effort
    }
    return null
  }

  const handlers = {
    onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return

      held.current = { x: event.clientX, was_open: open, slid: false }
      event.currentTarget.setPointerCapture(event.pointerId)
      open_set(true)
    },
    onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => {
      const hold = held.current
      if (hold === null) return

      if (Math.abs(event.clientX - hold.x) > slide_px) hold.slid = true
      if (hold.slid) hover_set(under(event.clientX))
    },
    onPointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => {
      const hold = held.current
      held.current = null
      if (hold === null) return

      const landed = hold.slid ? under(event.clientX) : null
      hover_set(null)

      if (landed !== null) return void choose(landed)

      if (hold.slid || hold.was_open) open_set(false)
    },
    onPointerCancel: () => {
      held.current = null
      hover_set(null)
    },
  }
  return { hover, hover_set, handlers, holding: () => held.current !== null }
}

// An open dial shuts at a press outside it, or Escape.
function useDismiss(
  open: boolean,
  open_set: (open: boolean) => void,
  dial_ref: RefObject<HTMLDivElement>,
  holding: () => boolean,
) {
  useEffect(() => {
    if (!open) return

    const away = (event: PointerEvent) => {
      const inside = dial_ref.current?.contains(event.target as Node) ?? false
      if (!inside && !holding()) open_set(false)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') open_set(false)
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', key)
    }
  }, [open])
}

// The stations in their runs: those before More reasoning, then Max and Ultra together.
function group(stations: readonly Effort[]): Effort[][] {
  const plain = stations.filter((level) => !more.includes(level))
  const reasoning = stations.filter((level) => more.includes(level))
  const runs = [plain, reasoning].filter((run) => run.length > 0)
  assert(runs.flat().length === stations.length, 'every station is in a run')
  return runs
}

// The level Persistent gives way to: the one it works at, or Medium where it began persistent.
function back_from(effort: Effort | undefined, stations: readonly Effort[]): Effort {
  if (effort !== undefined && effort !== 'persistent') return effort
  const level = stations.includes('medium') ? 'medium' : stations[0]
  assert(level !== undefined, 'a model with Persistent offers another level')
  return level
}

const note = (pending: boolean) =>
  pending ? 'Taken up from your next message' : 'Slide or tap. From your next message'

// A short run of ticks, the middle one standing: a dial's window.
const icon_dial = (
  <svg className="thinking__icon" viewBox="0 0 20 20" aria-hidden="true">
    <path d="M4 12v3M7 10v5M13 10v5M16 12v3" />
    <path className="thinking__needle" d="M10 4v12" />
  </svg>
)

const icon_persist = (
  <svg className="thinking__icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 12c-2.5-3.5-4.5-5-6.5-5a5 5 0 0 0 0 10c2 0 4-1.5 6.5-5z" />
    <path d="M12 12c2.5 3.5 4.5 5 6.5 5a5 5 0 0 0 0-10c-2 0-4 1.5-6.5 5z" />
  </svg>
)
