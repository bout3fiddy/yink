// The questions at the end of an agent's answer, a line each with a thumb at its end. A thumb
// says yes, and the last one sends them all; a question with choices has its words to press in
// place of the thumb. There is no thumbs down: what is not a yes is typed. Answered, each
// shows what it was told, and when.

import { useState } from 'react'
import { assert } from '../shared/assert'
import { yes_picks_all, yes_picks_whole, type YesAsk, type YesPicks } from '../shared/answer_yes'
import type { AsideOutcome } from './chat_state'
import { use_yes_held, yes_hold, type YesOpen } from './chat_yes'
import { Button } from './button'
import { icon_check_small, icon_thumb, icon_thumb_full } from './icons'
import './yes_rows.css'

export type YesSend = (open: YesOpen, picks: YesPicks) => Promise<AsideOutcome>

type WaitingProps = { session: string; open: YesOpen; send: YesSend }

// Those that wait on the person.
export function YesWaiting({ session, open, send }: WaitingProps) {
  const { asks } = open
  const held = use_yes_held(session, open)
  const [sending, sending_set] = useState<YesPicks | null>(null)
  const fly = async (picks: YesPicks) => {
    assert(yes_picks_whole(picks), 'only a whole set is sent by a thumb')
    sending_set(picks)

    // Refused, nothing was sent: the thumb pressed last is there to press again.
    await send(open, picks)
    sending_set(null)
  }
  const pick = (index: number, choice: number) => {
    if (sending !== null) return

    const next = held.map((was, at) => (at !== index ? was : was === choice ? null : choice))

    if (yes_picks_whole(next)) void fly(next)
    else yes_hold(session, open, next)
  }
  const shown = sending ?? held
  return (
    <div className="yes" data-place="yes-thumbs" role="group" aria-label="Questions for you">
      {asks.map((ask, index) => (
        <YesLine
          key={ask.text}
          ask={ask}
          pick={shown[index] ?? null}
          press={(choice) => pick(index, choice)}
        />
      ))}
      {asks.length > 1 && (
        <Button
          kind="action"
          className="yes__all"
          disabled={sending !== null}
          onClick={() => void fly(yes_picks_all(asks))}
        >
          Yes to all
          {icon_thumb}
        </Button>
      )}
    </div>
  )
}

type LineProps = { ask: YesAsk; pick: number | null; press: (choice: number) => void }

function YesLine({ ask, pick, press }: LineProps) {
  if (ask.choices === undefined) {
    return (
      <div className="yes__line">
        <p>{ask.text}</p>
        <YesThumb text={ask.text} on={pick !== null} press={() => press(0)} />
      </div>
    )
  }

  return (
    <div className="yes__line" data-choices="true">
      <p>{ask.text}</p>
      <div className="yes__choices">
        {ask.choices.map((choice, index) => (
          <Button
            key={choice}
            kind={index === (pick ?? 0) ? 'action' : 'quiet'}
            aria-pressed={pick === index}
            onClick={() => press(index)}
          >
            {pick === index && icon_check_small}
            {choice}
          </Button>
        ))}
      </div>
    </div>
  )
}

type ThumbProps = { text: string; on: boolean; disabled?: boolean; press: () => void }

export function YesThumb({ text, on, disabled = false, press }: ThumbProps) {
  return (
    <Button
      kind="yes"
      aria-label={`Yes: ${text}`}
      aria-pressed={on}
      disabled={disabled}
      onClick={press}
    >
      {on ? icon_thumb_full : icon_thumb}
    </Button>
  )
}

// Those already answered, or let go: what each was told, or with nothing told the question
// alone. `when` says when they were answered.
type ToldProps = { asks: readonly YesAsk[]; picks: YesPicks | null; when: string | null }

export function YesTold({ asks, picks, when }: ToldProps) {
  assert(picks === null || picks.length === asks.length, 'each question has its answer')
  return (
    <div className="yes" data-place="yes-thumbs">
      {asks.map((ask, index) => {
        const pick = picks?.[index] ?? null
        return (
          <div key={ask.text} className="yes__line" data-choices={ask.choices !== undefined}>
            <p>{ask.text}</p>
            {pick !== null && ask.choices === undefined && (
              <span className="yes__told" role="img" aria-label="Yes">
                {icon_thumb_full}
              </span>
            )}
            {pick !== null && ask.choices !== undefined && (
              <span className="yes__chose">
                {icon_check_small}
                {ask.choices[pick]}
              </span>
            )}
          </div>
        )
      })}
      {when !== null && <p className="yes__note">{when}</p>}
    </div>
  )
}
