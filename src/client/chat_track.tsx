import { assert } from '../shared/assert'
import type { WorkStep } from '../shared/whiteboard'
import { AnswerText } from './chat_message'
import type { Answer } from './chat_thread'
import { StopButton, Typed, WorkDone, use_now, work_silence } from './chat_work'

export type Leg = { readonly steps: readonly WorkStep[]; readonly at_ms: number; text: string }

export function track_legs(
  said: readonly WorkStep[],
  steps: readonly WorkStep[],
  answer: { text: string; at_ms: number } | null,
): { legs: Leg[]; ahead: readonly WorkStep[] } {
  const stops = answer === null ? [...said] : [...said, answer]
  const legs: Leg[] = []
  let from = 0

  for (const stop of stops) {
    let to = from

    while (to < steps.length && steps[to]!.at_ms <= stop.at_ms) to += 1

    legs.push({ steps: steps.slice(from, to), at_ms: stop.at_ms, text: stop.text })
    from = to
  }

  const ahead = steps.slice(from)
  assert(
    legs.reduce((sum, leg) => sum + leg.steps.length, 0) + ahead.length === steps.length,
    'every step lies on one leg of the track',
  )
  return { legs, ahead }
}

const no_steps: readonly WorkStep[] = []

type TrackProps = {
  answer: Answer
  said: readonly WorkStep[]
  time_of: (ms: number) => string
  stop?: (id: string) => void
}

export function AnswerTrack({ answer, said, time_of, stop }: TrackProps) {
  const writing = answer.writing === true
  const final = writing || answer.text === '' ? null : { text: answer.text, at_ms: answer.at_ms }
  const steps = answer.steps ?? no_steps
  const { legs, ahead } = track_legs(said, steps, final)
  const last = legs.length - 1
  const request = answer.request
  const running = use_now(writing && (steps.length > 0 || said.length > 0))
  const quiet_min = work_silence(steps, running, said)

  return (
    <ol className="chat__track" aria-label="Messages">
      {legs.map((leg, index) => (
        <li
          key={`${leg.at_ms}:${index}`}
          className="chat__stop"
          data-last={!writing && index === last}
        >
          {leg.steps.length > 0 && (
            <WorkDone steps={leg.steps} ended_ms={leg.at_ms} time_of={time_of} />
          )}
          <p className="chat__stop-head">
            <span className="chat__stop-mark" aria-hidden="true" />
            <time>{time_of(leg.at_ms)}</time>
          </p>
          <AnswerText text={leg.text} />
        </li>
      ))}
      {writing && (
        <li
          className="chat__stop chat__stop--now"
          data-at-work={answer.at_work === true}
          data-quiet={quiet_min !== null}
        >
          {(ahead.length > 0 || quiet_min !== null) && (
            <WorkSoFar count={ahead.length} quiet_min={quiet_min} />
          )}
          <p className="chat__stop-head">
            <span className="chat__stop-mark" aria-hidden="true" />
            <span className="chat__stop-now">
              <Typed text={answer.status ?? 'At work'} />
              <span className="visually-hidden">{answer.status ?? 'At work'}</span>
            </span>
            {stop && request !== undefined && <StopButton edged stop={() => stop(request)} />}
          </p>
        </li>
      )}
    </ol>
  )
}

function WorkSoFar({ count, quiet_min }: { count: number; quiet_min: number | null }) {
  assert(count > 0 || quiet_min !== null, 'work so far has steps or silence')
  const parts: string[] = []
  if (count > 0) parts.push(`${count} ${count === 1 ? 'step' : 'steps'}`)
  if (quiet_min !== null) parts.push(`quiet ${quiet_min} min`)
  return <span className="chat__stop-work">{parts.join(', ')}</span>
}
