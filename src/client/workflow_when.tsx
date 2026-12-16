// When a workflow runs, on the panel its sheet stands on. It is always played by hand, with Play
// on Home: that row is on and stays on. A schedule can be switched on too: some days of the week
// at a time of day on the Mac's clock, from a first day and until a last one, each left open if
// the person likes. Switched off, it keeps its days, time and days between for when it is on
// again. Past its last day it has ended, and Play still runs the workflow. Done saves it, and a
// refusal is said here. Nothing else starts a workflow (formal/Workflows.md).

import { useState, type ReactNode } from 'react'
import { schedule_minute_read, type Weekday } from '../shared/workflow_schedule'
import type { Workflow } from '../shared/workflows'
import { BottomSheet } from './bottom_sheet'
import { Button } from './button'
import { icon_check_small } from './icons'
import { SwitchRow } from './settings_parts'
import {
  date_said,
  minute_said,
  minute_text,
  schedule_chosen,
  schedule_hint,
  schedule_stands,
  schedule_write,
  window_said,
  type ScheduleWrite,
} from './workflow_words'
import {
  use_write,
  workflow_schedule,
  workflow_scheduled,
  type WorkflowWrite,
} from './workflows_data'

type Sheet = {
  open: boolean
  lead: ReactNode
  line: null
  close: () => void
  pull: boolean
  away: () => void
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

// What Done sends for a write, where it sends anything.
function sent(id: string, write: ScheduleWrite): (() => Promise<WorkflowWrite>) | null {
  if (write.kind === 'switch') return () => workflow_scheduled(id, write.on)

  if (write.kind !== 'set') return null

  const { kind: _, ...schedule } = write
  return () => workflow_schedule(id, schedule)
}

// The sheet's settings, as the schedule kept them or as a new one starts: weekdays at 9 am.
function use_asked(workflow: Workflow) {
  const kept = workflow.schedule
  const [on, on_set] = useState(kept?.on === true)
  const [days, days_set] = useState<number[]>(kept === null ? [1, 2, 3, 4, 5] : [...kept.days])
  const [time, time_set] = useState(kept === null ? '09:00' : minute_text(kept.minute))
  const [from, from_set] = useState<string | null>(kept?.from ?? null)
  const [until, until_set] = useState<string | null>(kept?.until ?? null)
  const asked = { on, days, time, from, until }
  const set = { on_set, days_set, time_set, from_set, until_set }
  return { asked, set }
}

export function WhenChoices({ workflow, sheet, done }: Props) {
  const { asked, set } = use_asked(workflow)
  const [missing, missing_set] = useState<string | null>(null)
  const save = use_write()
  const finish = () => {
    const write = schedule_write(workflow.schedule, asked)

    if (write.kind === 'missing') return missing_set(write.missing)

    missing_set(null)
    const send = sent(workflow.id, write)
    return send === null ? done() : save.run(send, done)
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
        <SwitchRow
          className="workflow-when__choice"
          on={asked.on}
          onToggle={() => set.on_set(!asked.on)}
        >
          <span className="workflow-when__words">
            <span className="workflow-when__name">On a schedule</span>
            {!asked.on && <span className="workflow-when__hint">Some days, at a time</span>}
          </span>
        </SwitchRow>
        {asked.on && <Schedule workflow={workflow} asked={asked} set={set} />}
      </div>
      {error !== null && (
        <p className="todo__error" role="alert">
          {error}
        </p>
      )}
    </BottomSheet>
  )
}

type Asked = ReturnType<typeof use_asked>

// The days, each pressed in or out; the time and the first and last days, each in a well that
// says it as the schedule does; and the schedule said whole, or that it has ended.
function Schedule({ workflow, asked, set }: { workflow: Workflow } & Asked) {
  const now_ms = Date.now()
  const { days, time, from, until } = asked
  const toggle = (day: number) =>
    set.days_set(days.includes(day) ? days.filter((one) => one !== day) : [...days, day])
  const minute = schedule_minute_read(time)
  const ended = schedule_stands(workflow.schedule, now_ms) === 'ended'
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
      <div className="workflow-when__fields">
        <Well name="At" type="time" value={time} onPick={(value) => set.time_set(value ?? '')}>
          {minute === null ? 'Choose a time' : minute_said(minute)}
        </Well>
        <Well name="From" type="date" value={from} onPick={set.from_set}>
          {from === null ? 'Not set' : date_said(from, now_ms)}
        </Well>
        <Well name="Until" type="date" value={until} onPick={set.until_set}>
          {until === null ? 'Not set' : date_said(until, now_ms)}
        </Well>
      </div>
      <p className="workflow-when__note" data-ended={ended || undefined}>
        {ended
          ? `Ended ${date_said(workflow.schedule!.until!, now_ms)}. Play still runs it.`
          : schedule_note(days, time, from, until, now_ms)}
      </p>
    </div>
  )
}

type WellProps = {
  name: string
  type: 'time' | 'date'
  value: string | null
  onPick: (value: string | null) => void
  children: ReactNode
}

// A time or a day in a well, said in words; the system's own picker opens from it. A day can be
// cleared, which leaves that end of the schedule open.
function Well({ name, type, value, onPick, children }: WellProps) {
  return (
    <div className="workflow-when__field">
      <span className="workflow-when__label">{name}</span>
      <label className="settings__field workflow-when__well" data-empty={!value || undefined}>
        {children}
        <input
          type={type}
          aria-label={name}
          value={value ?? ''}
          onClick={(event) => picker_show(event.currentTarget)}
          onChange={(event) => onPick(event.currentTarget.value || null)}
        />
      </label>
      {type === 'date' && value !== null && (
        <Button kind="quiet" aria-label={`Clear ${name}`} onClick={() => onPick(null)}>
          Clear
        </Button>
      )}
    </div>
  )
}

// A pointer opens the picker wherever the well is pressed, not only on its small mark.
function picker_show(input: HTMLInputElement) {
  try {
    input.showPicker?.()
  } catch {
    // A browser that will not show it here leaves the field to the keyboard.
  }
}

// The schedule as it will run, "Fridays at 6 pm, until 31 Jan", while the days and time make one.
function schedule_note(
  days: readonly number[],
  time: string,
  from: string | null,
  until: string | null,
  now_ms: number,
): string {
  const chosen = schedule_chosen(days, time)

  if ('missing' in chosen) return chosen.missing

  const window = window_said(from, until, now_ms)
  const hint = schedule_hint(chosen.days, chosen.minute)
  return window === null
    ? hint
    : `${hint}, ${window.replace(/^(From|Until)/u, (w) => w.toLowerCase())}`
}
