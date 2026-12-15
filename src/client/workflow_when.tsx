// When a workflow runs, on the panel its sheet stands on: one of three, the chosen one ticked.
// Manual, run with Play; on a schedule, some days of the week at a time of day, on the Mac's
// clock; or after another workflow finishes, with what it found. Done saves the choice, and a
// refusal (a chain that would loop, or grow too long) is said here. Nothing else is offered: a
// trigger in the person's own words would run an agent's code on the Mac (formal/Workflows.md).

import { useState, type ReactNode } from 'react'
import {
  schedule_days_valid,
  schedule_minute_read,
  type Weekday,
} from '../shared/workflow_schedule'
import type { Workflow, WorkflowState } from '../shared/workflows'
import { BottomSheet } from './bottom_sheet'
import { Button } from './button'
import { icon_check_small, icon_row_opens } from './icons'
import {
  followable,
  minute_text,
  schedule_hint,
  trigger_chosen,
  type WhenChoice,
} from './workflow_words'
import { use_write, workflow_trigger } from './workflows_data'

type Sheet = {
  open: boolean
  lead: ReactNode
  line: null
  close: () => void
  pull: boolean
}

type Props = { workflow: Workflow; state: WorkflowState; sheet: Sheet; done: () => void }

// Monday first, as a week is said.
const week: readonly { day: Weekday; name: string; said: string }[] = [
  { day: 1, name: 'Mon', said: 'Monday' },
  { day: 2, name: 'Tue', said: 'Tuesday' },
  { day: 3, name: 'Wed', said: 'Wednesday' },
  { day: 4, name: 'Thu', said: 'Thursday' },
  { day: 5, name: 'Fri', said: 'Friday' },
  { day: 6, name: 'Sat', said: 'Saturday' },
  { day: 0, name: 'Sun', said: 'Sunday' },
]

export function WhenChoices({ workflow, state, sheet, done }: Props) {
  const t = workflow.trigger
  const [choice, choice_set] = useState<WhenChoice>(t.kind)
  const [days, days_set] = useState<number[]>(t.kind === 'schedule' ? [...t.days] : [1, 2, 3, 4, 5])
  const [time, time_set] = useState(t.kind === 'schedule' ? minute_text(t.minute) : '09:00')
  const [after, after_set] = useState<string | null>(t.kind === 'after' ? t.workflow : null)
  const save = use_write()
  const chosen = trigger_chosen(choice, days, time, after)
  const [missing, missing_set] = useState<string | null>(null)
  const finish = () => {
    if ('missing' in chosen) return missing_set(chosen.missing)

    missing_set(null)
    save.run(() => workflow_trigger(workflow.id, chosen), done)
  }
  const foot = (
    <div className="sheet-foot">
      <Button kind="main" disabled={save.busy} onClick={finish}>
        Done
      </Button>
    </div>
  )
  const said = schedule_shown(days, time)
  const error = missing ?? save.error
  return (
    <BottomSheet {...sheet} title="When" foot={foot}>
      <div className="workflow-when" role="radiogroup" aria-label="When">
        <Choice
          name="Manual"
          hint="Play on Home"
          chosen={choice === 'manual'}
          onChoose={() => choice_set('manual')}
        />
        <Choice
          name="On a schedule"
          hint={said}
          chosen={choice === 'schedule'}
          onChoose={() => choice_set('schedule')}
        />
        {choice === 'schedule' && <Schedule {...{ days, days_set, time, time_set }} />}
        <Choice
          name="After another workflow"
          hint="When it finishes"
          chosen={choice === 'after'}
          onChoose={() => choice_set('after')}
        />
        {choice === 'after' && <After {...{ workflow, state, after, after_set }} />}
      </div>
      {error !== null && (
        <p className="todo__error" role="alert">
          {error}
        </p>
      )}
    </BottomSheet>
  )
}

// The schedule as its hint says it, "Fridays at 6 pm", while the days and time make one.
function schedule_shown(days: readonly number[], time: string): string {
  const minute = schedule_minute_read(time)
  const sorted = [...days].sort((a, b) => a - b) as Weekday[]

  if (minute === null || !schedule_days_valid(sorted)) return 'Some days, at a time'

  return schedule_hint(sorted, minute)
}

type ChoiceProps = { name: string; hint: string; chosen: boolean; onChoose: () => void }

// A choice: its name, a line under it while it is not the one chosen, and the tick where it is.
function Choice({ name, hint, chosen, onChoose }: ChoiceProps) {
  return (
    <Button
      kind="row"
      role="radio"
      aria-checked={chosen}
      className="workflow-when__choice"
      onClick={onChoose}
    >
      <span className="workflow-when__words">
        <span className="workflow-when__name">{name}</span>
        {!chosen && <span className="workflow-when__hint">{hint}</span>}
      </span>
      <span className="settings__row-end" data-tick="true">
        {chosen && icon_check_small}
      </span>
    </Button>
  )
}

type ScheduleProps = {
  days: readonly number[]
  days_set: (days: number[]) => void
  time: string
  time_set: (time: string) => void
}

// The days, each pressed in or out, and the time of day in a field.
function Schedule({ days, days_set, time, time_set }: ScheduleProps) {
  const toggle = (day: number) =>
    days_set(days.includes(day) ? days.filter((one) => one !== day) : [...days, day])
  return (
    <div className="workflow-when__more">
      <div className="workflow-when__days" role="group" aria-label="Days">
        {week.map(({ day, name, said }) => (
          <Button
            key={day}
            kind="quiet"
            className="workflow-when__day"
            aria-pressed={days.includes(day)}
            aria-label={said}
            onClick={() => toggle(day)}
          >
            {name}
          </Button>
        ))}
      </div>
      <label className="workflow-when__time">
        <span>At</span>
        <input
          className="settings__field"
          type="time"
          value={time}
          onChange={(event) => time_set(event.target.value)}
        />
      </label>
    </div>
  )
}

type AfterProps = {
  workflow: Workflow
  state: WorkflowState
  after: string | null
  after_set: (id: string) => void
}

// The workflow it follows, in a well that opens the list of those it may follow.
function After({ workflow, state, after, after_set }: AfterProps) {
  const [picking, picking_set] = useState(after === null)
  const others = followable(state, workflow.id)
  const up = state.workflows.find((one) => one.id === after)

  if (others.length === 0) {
    return <p className="workflow-when__note">Make another workflow first: this one follows it.</p>
  }

  return (
    <div className="workflow-when__more">
      <div className="workflow-when__well">
        <Button kind="row" aria-expanded={picking} onClick={() => picking_set(!picking)}>
          <span className="workflow-when__name">{up?.name ?? 'Choose a workflow'}</span>
          {up !== undefined && <span className="workflow-when__hint">finishes</span>}
          <span className="settings__row-end" aria-hidden="true">
            {icon_row_opens}
          </span>
        </Button>
      </div>
      {picking && (
        <div className="workflow-when__pick" role="radiogroup" aria-label="Follows">
          {others.map((one) => (
            <Button
              key={one.id}
              kind="row"
              role="radio"
              aria-checked={one.id === after}
              onClick={() => {
                after_set(one.id)
                picking_set(false)
              }}
            >
              <span className="workflow-when__name">{one.name}</span>
              <span className="settings__row-end" data-tick="true">
                {one.id === after && icon_check_small}
              </span>
            </Button>
          ))}
        </div>
      )}
      <p className="workflow-when__note">What it found comes to this one.</p>
    </div>
  )
}
