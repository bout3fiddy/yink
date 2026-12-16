// The sheet an agent's held name brings up, where its board says how much it has left: who it
// is and the model it works with, how hard it thinks, how full its memory of the chat is and how
// much of the plan is left. Ending it is one small word at the foot, which asks once.
//
// It stands in the middle of the screen on an iPad and rises from the foot on a phone, as every
// sheet does. A press outside it, or Escape, puts it away.

import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { type AgentGauges, model_said } from '../shared/agent_gauges'
import { assert } from '../shared/assert'
import { AgentDisc } from './agent_disc'
import { Button } from './button'
import { ConfirmDelete } from './confirm_delete'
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
  const [asking, asking_set] = useState(false)
  const { agent } = props

  if (!asking) return <Sheet {...props} end={() => asking_set(true)} />

  return (
    <ConfirmDelete
      title={`End ${agent}?`}
      said={end_said}
      action={`End ${agent}`}
      onCancel={props.done}
      onConfirm={props.end}
    />
  )
}

function Sheet({ agent, agents, gauges, tuner, done, end, now_ms }: Props) {
  const { dialog, close, outside } = use_sheet(done)
  const id = useId()

  return (
    <dialog
      ref={dialog}
      className="rail__confirm agent-sheet"
      aria-labelledby={`${id}-name`}
      tabIndex={-1}
      onCancel={close}
      onClick={outside}
      onKeyDown={(event) => event.stopPropagation()}
    >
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
        <Button kind="main" onClick={close}>
          Done
        </Button>
      </div>
    </dialog>
  )
}

// The sheet opens as a dialog over everything, and a press outside it puts it away.
function use_sheet(done: () => void) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    element?.focus()
    return () => element?.close()
  }, [])

  const close = () => {
    dialog.current?.close()
    done()
  }

  // A press on the backdrop lands on the dialog itself, outside the box it draws.
  const outside = (event: MouseEvent<HTMLDialogElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const { clientX: x, clientY: y } = event
    const away = x < box.left || x > box.right || y < box.top || y > box.bottom
    if (event.target === event.currentTarget && away) close()
  }

  return { dialog, close, outside }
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
