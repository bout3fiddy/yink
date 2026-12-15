// How hard an agent thinks, changed while it works: a tuner on the sheet its held name brings
// up, over End. Under a fixed needle runs a gauge of ticks with the levels on it; dragged right
// it tunes up and left down, a click at each level passed, and let go it settles on the
// nearest, which is taken up from the agent's next message. The arrow keys step it.

import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { assert } from '../shared/assert'
import type { Effort, ThinkingShown } from '../shared/agent_models'
import { level_name } from './chat_agents'
import type { AgentOutcome } from './chat_state'
import { click_play, click_wake } from './thinking_click'
import './thinking_dial.css'

type DialProps = {
  name: string
  thinking: ThinkingShown
  think: (effort: Effort) => Promise<AgentOutcome>
}

// The width of one level on the gauge: a drag this far moves the needle one level along.
export const station_px = 92

// How far a press moves before it is a drag: less is a tap, which changes nothing.
const slide_px = 6

// How far past either end the gauge gives, as a fraction of a level, before it stops.
const give = 0.3

type Drag = {
  id: number
  phase: 'press' | 'sliding'
  x: number
  from: number
  passed: number
}

export function ThinkingDial({ name, thinking, think }: DialProps) {
  const levels = thinking.efforts
  const [tuning, tuning_set] = useState<number | null>(null)
  const drag = useRef<Drag | null>(null)
  const { now, pending, told, choose } = useChoice(thinking, think)
  const at = now === undefined ? -1 : levels.indexOf(now)
  const rest = at === -1 ? usual(levels) : at
  const place = tuning ?? rest
  assert(levels.length > 0 && rest >= 0 && rest < levels.length, 'the tuner rests on a level')

  const handlers = tuner_handlers(drag, rest, levels.length, tuning_set, (index) => {
    const level = levels[index]
    assert(level !== undefined, 'the tuner settles on a level')
    void choose(level)
  })
  const word = at === -1 ? 'Usual' : level_name(levels[at]!)
  const style = { '--place': place, '--station': `${station_px}px` } as CSSProperties

  return (
    <div className="thinking">
      <div
        className="thinking__tuner"
        role="slider"
        tabIndex={0}
        aria-label={`How hard ${name} thinks`}
        aria-valuemin={0}
        aria-valuemax={levels.length - 1}
        aria-valuenow={rest}
        aria-valuetext={`${word}${pending ? ', from your next message' : ''}`}
        data-tuning={tuning !== null || undefined}
        data-pending={pending || undefined}
        style={style}
        {...handlers}
      >
        <div className="thinking__tape" aria-hidden="true">
          {levels.map((level, index) => (
            <span
              key={level}
              className="thinking__level"
              data-near={Math.abs(index - place) < 0.5 || undefined}
            >
              <span className="thinking__name">
                {level === 'persistent' ? icon_persist : level_name(level)}
              </span>
            </span>
          ))}
        </div>
        <span className="thinking__needle" aria-hidden="true" />
      </div>
      <span className="visually-hidden" role="status">
        {told}
      </span>
    </div>
  )
}

// A level chosen: shown at once, sent, and let go when the board says otherwise or refuses it.
function useChoice(thinking: ThinkingShown, think: (effort: Effort) => Promise<AgentOutcome>) {
  const [chosen, chosen_set] = useState<Effort | null>(null)
  const [told, told_set] = useState('')
  const now = chosen ?? thinking.wanted ?? thinking.effort
  const pending = (thinking.wanted ?? chosen) !== undefined && now !== thinking.effort

  // What the board says next is what is shown: a level chosen here waits only until then.
  useEffect(() => chosen_set(null), [thinking.wanted, thinking.effort])

  const choose = async (level: Effort) => {
    assert(thinking.efforts.includes(level), 'only a level offered is chosen')

    if (level === now) return

    chosen_set(level)
    told_set('')
    const outcome = await think(level)

    if (outcome === 'done') return

    chosen_set(null)
    told_set(outcome === 'unpaired' ? 'Pair this device with the Mac first.' : 'Not changed.')
  }
  return { now, pending, told, choose }
}

// The tuner's presses: a drag moves the gauge under the needle, clicking at each level passed,
// and settles on the nearest when let go; the arrow keys step it one level.
function tuner_handlers(
  drag: { current: Drag | null },
  rest: number,
  count: number,
  tuning_set: (place: number | null) => void,
  settle: (index: number) => void,
) {
  const last = count - 1
  const place_at = (held: Drag, x: number) =>
    Math.min(last + give, Math.max(-give, held.from + (x - held.x) / station_px))
  const nearest = (place: number) => Math.min(last, Math.max(0, Math.round(place)))
  const end = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    tuning_set(null)
  }

  return {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || !event.isPrimary || drag.current) return

      click_wake()
      drag.current = {
        id: event.pointerId, phase: 'press', x: event.clientX, from: rest, passed: rest,
      }
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      const held = drag.current
      if (held?.id !== event.pointerId) return

      if (Math.abs(event.clientX - held.x) > slide_px) held.phase = 'sliding'
      if (held.phase === 'press') return

      const place = place_at(held, event.clientX)
      tuning_set(place)
      const near = nearest(place)

      if (near === held.passed) return

      held.passed = near
      click_play()
    },
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => {
      const held = drag.current
      if (held?.id !== event.pointerId) return
      end(event)
      if (held.phase === 'press') return

      const index = nearest(place_at(held, event.clientX))
      if (index !== rest) settle(index)
    },
    onPointerCancel: end,
    onLostPointerCapture: end,
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key]
      if (step === undefined) return

      event.preventDefault()
      const index = rest + step
      if (index < 0 || index > last) return

      click_wake()
      click_play()
      settle(index)
    },
  }
}

// Where the tuner rests when the agent works at its model's usual level: Medium where offered.
function usual(levels: readonly Effort[]): number {
  const index = levels.indexOf('medium')
  assert(levels.length > 0, 'a model with levels offers one')
  return index === -1 ? 0 : index
}

const icon_persist = (
  <svg className="thinking__icon" viewBox="0 0 24 24" role="img" aria-label="Persistent">
    <path d="M12 12c-2.5-3.5-4.5-5-6.5-5a5 5 0 0 0 0 10c2 0 4-1.5 6.5-5z" />
    <path d="M12 12c2.5 3.5 4.5 5 6.5 5a5 5 0 0 0 0-10c-2 0-4 1.5-6.5 5z" />
  </svg>
)
