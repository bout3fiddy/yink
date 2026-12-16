// The sheet an agent's held name brings up, where its board says how much it has left: who it
// is and the model it works with, how hard it thinks, how full its memory of the chat is and how
// much of the plan is left. Ending it is one small word at the foot, which asks once: the sheet
// turns in place to the question, and what it holds rises in.
//
// It stands in the middle of the screen on an iPad and rises from the foot on a phone, as every
// sheet does. A press outside it, or Escape, puts it away; asking, only Escape or Cancel does.

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { type AgentGauges, model_said } from '../shared/agent_gauges'
import { assert } from '../shared/assert'
import { AgentDisc } from './agent_disc'
import { Button } from './button'
import { Question, use_dialog } from './confirm_delete'
import { Grow, use_turn } from './motion'
import './agent_sheet.css'

type Props = {
  agent: string
  agents: readonly string[]
  gauges: AgentGauges
  tuner?: ReactNode
  done: () => void
  end: () => void

  // The clock the plan's time is read against, and the reader's own way of saying it.
  now_ms?: number
}

// What ending an agent does, as its question says.
export const end_said = 'It stops and leaves this board. What it said stays here.'

export function AgentSheet(props: Props) {
  const { agent, done, end } = props
  const [asking, asking_set] = useState(false)
  const keep = useRef<HTMLButtonElement>(null)
  const id = useId()
  const { dialog, leave } = use_dialog(done, !asking, 'dialog')
  const turned = use_turn<HTMLDivElement>(asking)
  // Turned to the question, Cancel has the focus, as it has on every question.
  useLayoutEffect(() => {
    if (asking) keep.current?.focus()
  }, [asking])

  return (
    <dialog
      className="rail__confirm agent-sheet"
      aria-labelledby={asking ? `${id}-title` : `${id}-name`}
      aria-describedby={asking ? `${id}-said` : undefined}
      tabIndex={-1}
      {...dialog}
    >
      <Grow>
        <div ref={turned} className={asking ? 'agent-sheet__ask' : 'agent-sheet__body'}>
          {asking ? (
            <Question
              id={id}
              title={`End ${agent}?`}
              said={end_said}
              action={`End ${agent}`}
              keep={keep}
              cancel={() => leave(done)}
              confirm={() => leave(end)}
            />
          ) : (
            <Sheet {...props} id={id} end={() => asking_set(true)} done={() => leave(done)} />
          )}
        </div>
      </Grow>
    </dialog>
  )
}

// The sheet itself: who it is, how hard it thinks, what it has left, and the foot: End, Done.
function Sheet({ id, agent, agents, gauges, tuner, done, end, now_ms }: Props & { id: string }) {
  return (
    <>
      <div className="agent-sheet__head">
        <AgentDisc name={agent} agents={agents} />
        <div className="agent-sheet__who">
          <h3 id={`${id}-name`}>{agent}</h3>
          {gauges.model !== undefined && (
            <p className="agent-sheet__model">{model_said(gauges.model)}</p>
          )}
        </div>
      </div>
      {tuner}
      {gauges.memory !== undefined && (
        <Gauge name="Memory" said={`${gauges.memory}% full`} used={gauges.memory} />
      )}
      {gauges.plan !== undefined && (
        <Gauge
          name={plan_name(gauges.model)}
          said={`${gauges.plan.left}% left, ${whole_said(gauges.plan.whole_at_ms, now_ms)}`}
          used={100 - gauges.plan.left}
        />
      )}
      <div className="sheet-foot">
        <Button kind="danger" onClick={end}>
          End {agent}
        </Button>
        <Button kind="main" onClick={done}>
          Done
        </Button>
      </div>
    </>
  )
}

// One line of what is used: its name, how much in words, and a bar under them.
function Gauge({ name, said, used }: { name: string; said: string; used: number }) {
  assert(used >= 0 && used <= 100, 'a gauge reads a percent')
  return (
    <div className="agent-sheet__gauge">
      <p className="agent-sheet__gauge-line">
        <span className="agent-sheet__gauge-name">{name}</span>
        <span className="agent-sheet__gauge-said">{said}</span>
      </p>
      <span className="agent-sheet__bar" aria-hidden="true">
        <span className="agent-sheet__used" style={{ width: `${used}%` }} />
      </span>
    </div>
  )
}

// The plan is its program's: Claude's, ChatGPT's, or a plan unnamed.
export function plan_name(model: string | undefined): string {
  if (model?.startsWith('claude') === true) return 'Claude plan'
  if (model?.startsWith('gpt') === true) return 'ChatGPT plan'
  if (model?.startsWith('gemini') === true) return 'Gemini plan'
  return 'Plan'
}

// When the plan is whole again: at a time today, else on the day, as the chat says its times.
export function whole_said(whole_at_ms: number, now_ms: number = Date.now()): string {
  assert(Number.isFinite(whole_at_ms), 'a time is a time')
  const at = new Date(whole_at_ms)
  const today = new Date(now_ms).toDateString() === at.toDateString()

  if (whole_at_ms <= now_ms) return 'back in full now'

  const time = clock.format(at)
  if (today) return `back in full at ${time}`

  return `back in full ${weekday.format(at)} ${time}`
}

const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long' })
