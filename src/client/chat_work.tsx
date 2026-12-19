// The work's pieces the tray and the answers share: an agent's steps with their times, how long
// it has been silent, Stop, and, once a request is answered, its steps folded to a count over
// the answer, which still opens. Every word here is the agent's own: the board adds only times.

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { assert } from '../shared/assert'
import type { WorkStep } from '../shared/whiteboard'
import { StepWords } from './chat_inline'
import { icon_done, icon_fold } from './icons'
import { Grow, motion_ms } from './motion'
import { Button } from './button'

// A step older than this, with none after it, is silence.
export const work_quiet_ms = 2 * 60_000

const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000))
export const counted = (steps: readonly WorkStep[]) =>
  `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`

// How long the agent has said nothing, in whole minutes, or null while it is still in step or
// soon after a progress message.
export function work_silence(
  steps: readonly WorkStep[],
  now_ms: number,
  said: readonly WorkStep[] = [],
): number | null {
  const last_ms = Math.max(steps.at(-1)?.at_ms ?? -Infinity, said.at(-1)?.at_ms ?? -Infinity)

  if (last_ms === -Infinity || now_ms - last_ms < work_quiet_ms) return null

  assert(now_ms > last_ms, 'silence is time since the agent was last heard')
  return minutes(now_ms - last_ms)
}

// The count a finished request's steps fold to: how many, and how long they took.
export function work_summary(steps: readonly WorkStep[], ended_ms: number): string {
  assert(steps.length > 0, 'a summary counts steps')
  const took_ms = Math.max(0, ended_ms - steps[0]!.at_ms)
  return `${counted(steps)}, ${took_ms < 60_000 ? 'under a minute' : `${minutes(took_ms)} min`}`
}

// The time now, told again every so often, while something on screen depends on it.
export function use_now(running: boolean): number {
  const [now_ms, now_set] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return

    now_set(Date.now())
    const timer = window.setInterval(() => now_set(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [running])
  return now_ms
}

type StepsProps = {
  steps: readonly WorkStep[]
  time_of: (ms: number) => string
  live: boolean
  close: () => void
}

// Every step with its time, newest last. The whole list is the control that closes it, and a
// caret pointing up in its corner says so: the person did not see that touching it again
// would close it.
function Steps({ steps, time_of, live, close }: StepsProps) {
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation()

    if (event.key !== 'Enter' && event.key !== ' ') return

    event.preventDefault()
    close()
  }
  return (
    <div
      className="chat__steps"
      role="button"
      tabIndex={0}
      aria-expanded="true"
      aria-label={`Hide ${counted(steps)}`}
      data-live={live}
      onClick={close}
      onKeyDown={key}
    >
      <span className="chat__steps-close" aria-hidden="true">
        {icon_fold}
      </span>
      <StepsList steps={steps} time_of={time_of} />
    </div>
  )
}

// The steps themselves, each with its time, newest last: here, and wherever a request is told
// of apart from its chat.
export function StepsList({ steps, time_of }: Pick<StepsProps, 'steps' | 'time_of'>) {
  return (
    <ol>
      {steps.map((step, index) => (
        <li key={`${step.at_ms}:${index}`}>
          <time>{time_of(step.at_ms)}</time>
          <span>
            <StepWords text={step.text} />
          </span>
        </li>
      ))}
    </ol>
  )
}

// Ends the step being taken and the request with it. Pressed once, it waits for the board.
// In the tray it is a stone set in the tray's corner; on a line of the thread, where nothing
// holds a stone, it is `edged`.
type StopProps = { stop: () => void; edged?: boolean; label?: string }

export function StopButton({ stop, edged = false, label = 'Stop' }: StopProps) {
  const [phase, change] = useState<'active' | 'stopping'>('active')
  const pressed = phase === 'stopping'
  return (
    <Button
      kind={edged ? 'stop-edged' : 'stop'}
      className="chat__work-stop"
      aria-label={label}
      aria-busy={pressed}
      disabled={pressed}
      onClick={(event) => {
        event.stopPropagation()
        change('stopping')
        stop()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <span aria-hidden="true" />
    </Button>
  )
}

type DoneProps = {
  steps: readonly WorkStep[]
  ended_ms: number
  time_of: (ms: number) => string

  // Ticked where the work was done; work that failed or was stopped has no tick.
  done?: boolean
}

// Under an answer: how much work it took, opening into the steps; the height glides between.
export function WorkDone({ steps, ended_ms, time_of, done = true }: DoneProps) {
  const [open, open_set] = useState(false)

  if (steps.length === 0) return null

  return (
    <Grow className="grow--column">
      {open ? (
        <Steps steps={steps} time_of={time_of} live={false} close={() => open_set(false)} />
      ) : (
        <DoneCount steps={steps} ended_ms={ended_ms} done={done} open={() => open_set(true)} />
      )}
    </Grow>
  )
}

type CountProps = Omit<DoneProps, 'time_of'> & { open: () => void }

// The quiet line over an answer: ticked where done, how much work it took, and a caret that
// opens it.
function DoneCount({ steps, ended_ms, done, open }: CountProps) {
  return (
    <Button
      kind="quiet"
      className="chat__work-count chat__work-count--done"
      aria-expanded="false"
      aria-label={`Show ${work_summary(steps, ended_ms)}`}
      onClick={open}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {done && <span className="chat__work-tick">{icon_done}</span>}
      {work_summary(steps, ended_ms)} {icon_fold}
    </Button>
  )
}

// Words written out as if by the line that follows them: a status arrives a few letters at a
// time, quickly, and a new one starts over. One already there when its line appears, as when
// the tray unfolds or the page loads, stands whole. All at once where motion is unwelcome.
// The pace is of writing, read letter by letter, not of a thing moving, so it is its own: a
// letter each 30ms, the longest status whole within 1200ms.
const typed_step_ms = 30
const typed_whole_ms = 1200

export function Typed({ text }: { text: string }) {
  const points = [...text]
  const [count, count_set] = useState(points.length)
  const seen = useRef(text)
  // Started over before the new words are drawn, so they never show whole for a frame first.
  useLayoutEffect(() => {
    if (seen.current === text) return

    seen.current = text
    const still = motion_ms('quick') === 0
    const stride = Math.max(1, Math.ceil(points.length / (typed_whole_ms / typed_step_ms)))
    count_set(still ? points.length : 0)

    if (still || points.length === 0) return

    const timer = window.setInterval(() => {
      count_set((shown) => {
        if (shown + stride >= points.length) window.clearInterval(timer)

        return Math.min(points.length, shown + stride)
      })
    }, typed_step_ms)
    return () => window.clearInterval(timer)
  }, [text])
  assert(count >= 0, 'a count of letters is not negative')

  // Only the eye sees it arrive: the place is named by the whole status from the start.
  return <span aria-hidden="true">{points.slice(0, count).join('')}</span>
}
