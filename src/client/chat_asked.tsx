import { useCallback, useState, type KeyboardEvent, type MouseEvent, type UIEvent } from 'react'
import { assert } from '../shared/assert'
import { agent_tint } from './agent_color'
import { AgentDisc } from './agent_disc'
import { AnswerText } from './chat_message'
import type { Asked } from './chat_thread'
import { DrawnReplies, type DrawnReply } from './drawn_reply'
import { icon_fold } from './icons'
import { Fold } from './motion'
import { Button } from './button'
import { QuestionCard } from './chat_agents'
import type { AgentActions } from './chat_state'

type Props = {
  asked: Asked
  drawn: DrawnReply | null
  agents: readonly string[]
  time_of: (ms: number) => string
  actions?: AgentActions
}

function Pair({ by, to, agents }: { by: string; to: string; agents: readonly string[] }) {
  return (
    <span className="chat__asked-pair" aria-hidden="true">
      <span style={agent_tint(by, agents)}>
        <AgentDisc name={by} agents={agents} />
      </span>
      <span style={agent_tint(to, agents)}>
        <AgentDisc name={to} agents={agents} />
      </span>
    </span>
  )
}

const named = (name: string, board: string | undefined) =>
  board === undefined ? name : `${name} of ${board}`

export function AskedLine({ asked, drawn, agents, time_of, actions }: Props) {
  const [turned, open_set] = useState<boolean | null>(null)
  const open = turned ?? drawn !== null
  const who = `${named(asked.by, asked.from)} asked ${named(asked.to, asked.at)}`
  const question = asked.question
  const pair = <Pair by={asked.by} to={asked.to} agents={agents} />

  if (asked.answered_ms === null) {
    return (
      <li className="chat__asked" data-state="waiting">
        <div className="chat__asked-head chat__asked-still">
          {pair}
          <span className="chat__asked-who">{who}</span>
          <span className="chat__asked-state" style={agent_tint(asked.to, agents)}>
            <span className="chat__asked-dot" aria-hidden="true" />
            waiting
          </span>
        </div>
        <div className="chat__asked-text">
          <Said label={`${asked.by}’s question`} text={asked.text} />
        </div>
        {question && actions && (
          <QuestionCard
            question={question}
            author={asked.to}
            agents={agents}
            choose={(choice) => actions.choose(asked.event, question.key, choice)}
          />
        )}
      </li>
    )
  }

  const ended = asked.failed ? 'no answer' : 'answered'
  const keep = (event: KeyboardEvent<HTMLButtonElement>) => event.stopPropagation()
  assert(asked.reply !== null || asked.failed, 'an answered question has its answer')
  return (
    <li
      className="chat__asked"
      data-key={asked.key}
      data-state={asked.failed ? 'failed' : 'answered'}
      data-open={open}
      data-asks={drawn !== null}
    >
      <Button
        kind="quiet"
        className="chat__asked-head"
        aria-expanded={open}
        onClick={() => open_set(!open)}
        onKeyDown={keep}
      >
        {pair}
        <span className="chat__asked-who">{who}</span>
        <span className="chat__asked-state">
          {!open && ended}
          <span className="chat__asked-caret">{icon_fold}</span>
        </span>
      </Button>
      <Fold open={open}>
        <AskedSaid asked={asked} drawn={drawn} time_of={time_of} close={() => open_set(false)} />
      </Fold>
    </li>
  )
}

type SaidProps = Pick<Props, 'asked' | 'drawn' | 'time_of'> & { close: () => void }

function AskedSaid({ asked, drawn, time_of, close }: SaidProps) {
  assert(asked.answered_ms !== null, 'only an answered question folds')
  return (
    <ol className="chat__asked-said" onClick={close_on_touch(close)}>
      <li>
        <time>{time_of(asked.at_ms)}</time>
        <div className="chat__asked-reply">
          <b>{asked.by}</b>
          <Said label={`${asked.by}’s question`} text={asked.text} />
        </div>
      </li>
      <li>
        <time>{time_of(asked.answered_ms)}</time>
        <DrawnReplies.Provider value={drawn}>
          <Answer name={asked.failed ? null : asked.to} reply={asked.reply} />
        </DrawnReplies.Provider>
      </li>
    </ol>
  )
}

function close_on_touch(close: () => void) {
  return (event: MouseEvent<HTMLElement>) => {
    const target = event.target as Element

    const pressed = target.closest('a, button, pre, [data-kind="word"]')

    if (pressed || !(window.getSelection()?.isCollapsed ?? true)) return

    close()
  }
}

function Said({ label, text }: { label: string; text: string }) {
  const [more, more_set] = useState(true)
  const scrolled = (event: UIEvent<HTMLDivElement>) => {
    const { scrollTop, scrollHeight, clientHeight } = event.currentTarget
    more_set(scrollTop + clientHeight < scrollHeight - 2)
  }
  const measured = useCallback((element: HTMLDivElement | null) => {
    if (element) more_set(element.scrollHeight > element.clientHeight + 2)
  }, [])
  return (
    <div
      className="chat__asked-answer"
      ref={measured}
      data-more={more}
      tabIndex={0}
      role="region"
      aria-label={label}
      onScroll={scrolled}
    >
      <AnswerText text={text} />
    </div>
  )
}

function Answer({ name, reply }: { name: string | null; reply: string | null }) {
  return (
    <div className="chat__asked-reply">
      {name !== null && <b>{name}</b>}
      {reply === null ? (
        <span>No answer came.</span>
      ) : (
        <Said label={name === null ? 'Answer' : `${name}’s answer`} text={reply} />
      )}
    </div>
  )
}
