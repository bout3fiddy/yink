// When a workflow runs, on the panel its sheet stands on. It is always played by hand, with Play
// on Home: that row says so. A schedule can be switched on too: some days of the week at a time
// of day on the Mac's clock, from a first day and until a last one, each left open if the person
// likes. Switched off, it keeps its days, time and days between for when it is on again. Past its
// last day it has ended, and Play still runs the workflow. Done saves it, and so do Back and the
// sheet put away any other way: what was set is never lost unsaid. What is wrong is said here,
// as it is set. Nothing else starts a workflow (formal/Workflows.md).

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Weekday } from '../shared/workflow_schedule'
import type { Workflow } from '../shared/workflows'
import { SheetBy } from './ask_sheet'
import { BottomSheet } from './bottom_sheet'
import { Button } from './button'
import { SwitchRow } from './settings_parts'
import {
  date_said,
  minute_said,
  schedule_chosen,
  schedule_hint,
  schedule_stands,
  schedule_write,
  minute_text,
  window_said,
  window_trouble,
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

type Props = { workflow: Workflow; sheet: Omit<Sheet, 'lead'>; done: () => void }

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
  // A refusal goes once what it was said of changes. What is wrong with the schedule as set is
  // said in its note, once, and Done waits until it is right.
  const save = use_write(JSON.stringify(asked))
  const write = () => schedule_write(workflow.schedule, asked, Date.now())
  const finished = use_saved_on_leave(workflow.id, sheet.open, write)
  const finish = () => {
    const now = write()

    if (now.kind === 'missing') return

    finished.current = true
    const send = sent(workflow.id, now)
    return send === null ? done() : save.run(send, done)
  }
  const foot = (
    <div className="sheet-foot">
      <Button kind="main" disabled={save.busy} onClick={finish}>
        Done
      </Button>
    </div>
  )
  const lead = <SheetBy back={finish} words={workflow.name} onClose={sheet.close} />
  const error = save.error
  return (
    <BottomSheet {...sheet} lead={lead} title="When" foot={foot}>
      <div className="workflow-when">
        <SwitchRow
          className="workflow-when__choice"
          on={asked.on}
          onToggle={() => set.on_set(!asked.on)}
        >
          <span className="workflow-when__words">
            <span className="workflow-when__name">On a schedule</span>
            {!asked.on && <span className="workflow-when__hint">It runs when you press Run</span>}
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

// What was set is saved as the panel goes, however it goes: put away, another tab, another
// sheet. Not again once Done or Back saved it, and not where it is incomplete or wrong.
function use_saved_on_leave(id: string, open: boolean, write: () => ScheduleWrite) {
  const finished = useRef(false)
  const leave = useRef(() => {})
  leave.current = () => {
    if (finished.current) return

    finished.current = true
    const now = write()
    const send = now.kind === 'missing' ? null : sent(id, now)

    if (send !== null) void send()
  }
  useEffect(() => {
    if (!open) leave.current()
  }, [open])
  useEffect(() => () => leave.current(), [])
  return finished
}

type Asked = ReturnType<typeof use_asked>

// The days, each pressed in or out; the time and the first and last days, each in its field; and
// the schedule said whole, or what is wrong with it, or that it has ended.
function Schedule({ workflow, asked, set }: { workflow: Workflow } & Asked) {
  const now_ms = Date.now()
  const { days, time, from, until } = asked
  const toggle = (day: number) =>
    set.days_set(days.includes(day) ? days.filter((one) => one !== day) : [...days, day])
  const kept_until = workflow.schedule?.until ?? null
  const chosen = schedule_chosen(days, time)
  const trouble =
    window_trouble(kept_until, from, until, now_ms) ?? ('missing' in chosen ? chosen.missing : null)
  const ended = trouble === null && schedule_stands(workflow.schedule, now_ms) === 'ended'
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
        <Field name="At" type="time" value={time} onPick={(value) => set.time_set(value ?? '')} />
        <Field name="From" type="date" value={from} onPick={set.from_set} />
        <Field name="Until" type="date" value={until} onPick={set.until_set} />
      </div>
      <p
        className="workflow-when__note"
        data-ended={ended || undefined}
        data-trouble={trouble !== null || undefined}
        role={trouble === null ? undefined : 'alert'}
      >
        {trouble ??
          (ended
            ? `Ended ${date_said(kept_until!, now_ms)}. Play still runs it.`
            : schedule_note(days, time, from, until, now_ms))}
      </p>
    </div>
  )
}

// "18:30" as the schedule says it, "6:30 pm".
const time_said = (value: string) => {
  const [hour, minute] = value.split(':').map(Number)
  return minute_said(hour! * 60 + minute!)
}

type FieldProps = {
  name: string
  type: 'time' | 'date'
  value: string | null
  onPick: (value: string | null) => void
}

// A time or a day, a line of its own said as the schedule says them, "6 pm", "16 Dec";
// a press on it opens the device's own picker. A day can be cleared, which leaves that end of
// the schedule open, and an open end says so.
function Field({ name, type, value, onPick }: FieldProps) {
  const field = useRef<HTMLInputElement>(null)
  const set = value !== null && value !== ''
  const said = !set ? 'Not set' : type === 'time' ? time_said(value) : date_said(value, Date.now())
  const pick = () => {
    try {
      field.current?.showPicker()
    } catch {
      // Opened already, or a device that opens it on the press itself.
    }
  }
  return (
    <div className="workflow-when__field" data-open={!set || undefined}>
      <span className="workflow-when__label">{name}</span>
      <span className="workflow-when__clear">
        {type === 'date' && set && (
          <Button kind="quiet" aria-label={`Clear ${name}`} onClick={() => onPick(null)}>
            Clear
          </Button>
        )}
      </span>
      <span className="workflow-when__value">
        <span aria-hidden="true">{said}</span>
        <input
          ref={field}
          type={type}
          className="workflow-when__input"
          aria-label={name}
          value={value ?? ''}
          onClick={pick}
          onChange={(event) => onPick(event.currentTarget.value || null)}
        />
      </span>
    </div>
  )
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
