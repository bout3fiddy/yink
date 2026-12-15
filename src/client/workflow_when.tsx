// When a workflow runs, on the panel its sheet stands on. It is always played by hand, with Play
// on Home: that row is on and stays on. A schedule can be switched on too, some days of the week
// at a time of day on the Mac's clock, and off again. Done saves it, and a refusal is said here.
// Nothing else starts a workflow (formal/Workflows.md).

import { useState, type ReactNode } from 'react'
import {
  schedule_days_valid,
  schedule_minute_read,
  type Weekday,
} from '../shared/workflow_schedule'
import type { Workflow } from '../shared/workflows'
import { BottomSheet } from './bottom_sheet'
import { Button } from './button'
import { icon_check_small } from './icons'
import { SwitchRow } from './settings_parts'
import { minute_text, schedule_chosen, schedule_hint } from './workflow_words'
import { use_write, workflow_schedule } from './workflows_data'

type Sheet = {
  open: boolean
  lead: ReactNode
  line: null
  close: () => void
  pull: boolean
}

type Props = { workflow: Workflow; sheet: Sheet; done: () => void }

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

export function WhenChoices({ workflow, sheet, done }: Props) {
  const kept = workflow.schedule
  const [on, on_set] = useState(kept !== null)
  const [days, days_set] = useState<number[]>(kept === null ? [1, 2, 3, 4, 5] : [...kept.days])
  const [time, time_set] = useState(kept === null ? '09:00' : minute_text(kept.minute))
  const [missing, missing_set] = useState<string | null>(null)
  const save = use_write()
  const finish = () => {
    if (!on) return save.run(() => workflow_schedule(workflow.id, null), done)

    const chosen = schedule_chosen(days, time)

    if ('missing' in chosen) return missing_set(chosen.missing)

    missing_set(null)
    save.run(() => workflow_schedule(workflow.id, chosen), done)
  }
  const foot = (
    <div className="sheet-foot">
      <Button kind="main" disabled={save.busy} onClick={finish}>
        Done
      </Button>
    </div>
  )
  const error = missing ?? save.error
  return (
    <BottomSheet {...sheet} title="When" foot={foot}>
      <div className="workflow-when">
        <div className="workflow-when__always" role="group" aria-label="Manual">
          <span className="workflow-when__words">
            <span className="workflow-when__name">Manual</span>
            <span className="workflow-when__hint">Play on Home</span>
          </span>
          <span className="settings__row-end" data-tick="true">
            {icon_check_small}
            <span className="visually-hidden">On, always</span>
          </span>
        </div>
        <SwitchRow className="workflow-when__choice" on={on} onToggle={() => on_set(!on)}>
          <span className="workflow-when__words">
            <span className="workflow-when__name">On a schedule</span>
            {!on && <span className="workflow-when__hint">Some days, at a time</span>}
          </span>
        </SwitchRow>
        {on && <Schedule {...{ days, days_set, time, time_set }} />}
      </div>
      {error !== null && (
        <p className="todo__error" role="alert">
          {error}
        </p>
      )}
    </BottomSheet>
  )
}

type ScheduleProps = {
  days: readonly number[]
  days_set: (days: number[]) => void
  time: string
  time_set: (time: string) => void
}

// The days, each pressed in or out, the time of day in a field, and the schedule said whole.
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
      <p className="workflow-when__note">{schedule_shown(days, time)}</p>
    </div>
  )
}

// The schedule as it will run, "Fridays at 6 pm", while the days and time make one.
function schedule_shown(days: readonly number[], time: string): string {
  const minute = schedule_minute_read(time)
  const sorted = [...days].sort((a, b) => a - b) as Weekday[]

  if (minute === null || !schedule_days_valid(sorted)) return 'Choose the days and a time.'

  return schedule_hint(sorted, minute)
}
