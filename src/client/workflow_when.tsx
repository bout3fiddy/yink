// When a workflow runs, on the panel its sheet stands on. It is always played by hand, with Play
// on Home: that row says so. A schedule can be switched on too: some days of the week at a time
// of day on the Mac's clock, from a first day, until its agent says it is done, until a last day,
// or with no end. Switched off, it keeps its settings for when it is on again. Past its last day,
// or done, it has ended, and Play still runs the workflow. Done saves it, and so do Back and the
// sheet put away any other way: what was set is never lost unsaid. What is wrong is said here,
// as it is set. Nothing else starts a workflow (formal/Workflows.md).

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { today_iso } from '../shared/todos'
import { schedule_minute_read } from '../shared/workflow_schedule'
import type { Workflow } from '../shared/workflows'
import { SheetBy } from './ask_sheet'
import { BottomSheet, type SheetPlace } from './bottom_sheet'
import { Button } from './button'
import { icon_back, icon_check_small, icon_next } from './icons'
import { Fold, Grow } from './motion'
import { SwitchRow } from './settings_parts'
import {
  arc,
  arc_minute,
  arc_point,
  date_add,
  day_joins,
  day_name,
  days_phrase,
  fortnight,
  last_monday,
  minute_step,
  monday_of,
  month_said,
  presets,
  preset_chosen,
  runs_on,
  week_order,
} from './workflow_sentence'
import {
  date_said,
  minute_said,
  schedule_chosen,
  schedule_stands,
  schedule_write,
  minute_text,
  when_words,
  window_trouble,
  type ScheduleWrite,
} from './workflow_words'
import {
  use_write,
  workflow_schedule,
  workflow_scheduled,
  type WorkflowWrite,
} from './workflows_data'

type Sheet = SheetPlace & { lead: ReactNode; line: null }

type Props = {
  workflow: Workflow
  sheet: Omit<Sheet, 'lead'>
  done: () => void
}

// What Done sends for a write, where it sends anything.
function sent(id: string, write: ScheduleWrite): (() => Promise<WorkflowWrite>) | null {
  if (write.kind === 'switch') return () => workflow_scheduled(id, write.on)

  if (write.kind !== 'set') return null

  const { kind: _, ...schedule } = write
  return () => workflow_schedule(id, schedule)
}

// How a schedule stops: once its agent says it is done, on a last day, or never.
type End = 'done' | string | null

// The sheet's settings, as the schedule kept them or as a new one starts: weekdays at 9 am.
function use_asked(workflow: Workflow) {
  const kept = workflow.schedule
  const [on, on_set] = useState(kept?.on === true)
  const [days, days_set] = useState<number[]>(kept === null ? [1, 2, 3, 4, 5] : [...kept.days])
  const [time, time_set] = useState(kept === null ? '09:00' : minute_text(kept.minute))
  const [from, from_set] = useState<string | null>(kept?.from ?? null)
  const [until, until_set] = useState<string | null>(kept?.until ?? null)
  const [done, done_set] = useState(kept?.done !== undefined)
  const [again, again_set] = useState(false)
  const asked = { on, days, time, from, until, done, again }
  // One way to stop at a time. Done chosen once its agent has said so begins it anew.
  const end_set = (end: End) => {
    done_set(end === 'done')
    again_set(end === 'done' && kept?.done?.at_ms != null)
    until_set(end === 'done' ? null : end)
  }
  const set = { on_set, days_set, time_set, from_set, end_set }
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
    <BottomSheet name="when" {...sheet} lead={lead} title="When" foot={foot}>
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
        <Fold open={asked.on}>
          <Schedule workflow={workflow} asked={asked} set={set} />
        </Fold>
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

// The schedule as one sentence, each of its green words opening what sets it right under its
// line, the rest of the sentence moved down and faded while it is open; and what is wrong with
// it, or that it has ended.
function Schedule({ workflow, asked, set }: { workflow: Workflow } & Asked) {
  const [open, open_set] = useState<Part | null>(null)
  const now_ms = Date.now()
  const { days, time, from, until } = asked
  const kept_until = workflow.schedule?.until ?? null
  const has_done = workflow.schedule?.done !== undefined
  const chosen = schedule_chosen(days, time)
  const trouble =
    window_trouble(kept_until, from, until, now_ms) ?? ('missing' in chosen ? chosen.missing : null)
  const stands = schedule_stands(workflow.schedule, now_ms)
  const ended = trouble === null && stands === 'ended' && asked.done === has_done && !asked.again
  const [before, after] = sentence_split(sentence_parts(asked, now_ms), open)
  const say = (part: SentencePart, key: number) => (
    <Said key={key} part={part} open={open} toggle={open_set} />
  )
  return (
    <div className="workflow-when__more">
      <div className="workflow-when__sentence" data-open={open !== null || undefined}>
        <p className="workflow-when__line">{before.map(say)}</p>
        <Fold open={open !== null} className="workflow-when__fold">
          <Grow>
            {open !== null && (
              <Setter
                part={open}
                asked={asked}
                set={set}
                now_ms={now_ms}
                means={workflow.done_means ?? null}
              />
            )}
          </Grow>
        </Fold>
        {after.length > 0 && (
          <p className="workflow-when__line">
            {after.map((part, i) => say(part, before.length + i))}
          </p>
        )}
      </div>
      {(trouble !== null || ended) && (
        <p
          className="workflow-when__note"
          data-ended={ended || undefined}
          data-trouble={trouble !== null || undefined}
          role={trouble === null ? undefined : 'alert'}
        >
          {trouble ?? ended_said(workflow, now_ms)}
        </p>
      )}
    </div>
  )
}

// Why nothing runs on it now: what its agent said when it was done, or its last day gone.
function ended_said(workflow: Workflow, now_ms: number): string {
  const why = workflow.schedule?.done?.why ?? null
  const said = when_words(workflow, now_ms)
  return why === null ? `${said}. Play still runs it.` : `${said}: ${why}`
}

type Part = 'days' | 'time' | 'from' | 'until'
type SentencePart = { text: string; word?: Part; name?: string }

// "Every weekday at 9 am, starting today, with no end.", its words each named for what they set.
function sentence_parts(asked: Asked['asked'], now_ms: number): SentencePart[] {
  const { days, time, from, until, done } = asked
  const at = schedule_minute_read(time)
  return [
    { text: 'Every ' },
    { text: days_phrase(days), word: 'days', name: 'Days' },
    { text: ' at ' },
    {
      text: at === null ? 'a time you choose' : minute_said(at),
      word: 'time',
      name: 'Time',
    },
    { text: ', starting ' },
    {
      text: from === null ? 'today' : date_said(from, now_ms),
      word: 'from',
      name: 'First day',
    },
    { text: done || until !== null ? ', until ' : ', with ' },
    {
      text: done ? 'it’s done' : until === null ? 'no end' : date_said(until, now_ms),
      word: 'until',
      name: 'Stops',
    },
    { text: '.' },
  ]
}

// The sentence parted under an open word: the stops after the word stay on its line, so the
// line under the fold never begins with a comma.
function sentence_split(
  parts: SentencePart[],
  open: Part | null,
): [SentencePart[], SentencePart[]] {
  if (open === null) return [parts, []]

  const at = parts.findIndex((part) => part.word === open) + 1
  const next = parts[at]
  const stop = next?.word === undefined ? (/^[,.]/u.exec(next?.text ?? '')?.[0] ?? '') : ''
  const rest =
    stop === ''
      ? parts.slice(at)
      : [{ text: next!.text.slice(1).trimStart() }, ...parts.slice(at + 1)]
  const after = rest.filter((part) => part.text !== '')
  return [[...parts.slice(0, at), ...(stop === '' ? [] : [{ text: stop }])], after]
}

type SaidProps = {
  part: SentencePart
  open: Part | null
  toggle: (part: Part | null) => void
}

// A plain stretch of the sentence, or one of its words, pressed to open or shut what sets it.
// While one is open, the rest fade.
function Said({ part, open, toggle }: SaidProps) {
  const word = part.word
  const faded = open !== null && open !== word

  if (word === undefined) {
    return (
      <span className="workflow-when__plain" data-faded={faded || undefined}>
        {part.text}
      </span>
    )
  }

  return (
    <Button
      kind="word"
      className="workflow-when__word"
      data-faded={faded || undefined}
      aria-expanded={open === word}
      aria-label={`${part.name}: ${part.text}`}
      onClick={() => toggle(open === word ? null : word)}
    >
      {part.text}
    </Button>
  )
}

type SetterProps = { part: Part; now_ms: number; means: string | null } & Asked

// What opens under a word: the days to paint, the arc of the day, two weeks to choose from, or
// the ways to stop.
function Setter({ part, asked, set, now_ms, means }: SetterProps) {
  if (part === 'days') return <PaintedWeek days={asked.days} set={set.days_set} />

  if (part === 'time') return <DayArc time={asked.time} set={set.time_set} />

  const today = today_iso(now_ms)

  if (part === 'until') return <Ends asked={asked} set={set} today={today} means={means} />

  return (
    <Fortnight
      name="First day"
      chosen={asked.from ?? today}
      today={today}
      runs={(date) => runs_on(date, asked, today)}
      pick={(date) => set.from_set(date === today ? null : date)}
    />
  )
}

type EndsProps = { today: string; means: string | null } & Asked

// The ways to stop, one chosen: once its agent says it is done, on a day chosen from the two
// weeks that open under the row, or never. The tick moves to a day once one is pressed.
function Ends({ asked, set, today, means }: EndsProps) {
  const [dating, dating_set] = useState(asked.until !== null)
  const choose = (end: 'done' | null) => {
    dating_set(false)
    set.end_set(end)
  }
  return (
    <div className="workflow-when__ends" role="radiogroup" aria-label="Stops">
      <EndRow
        name="When it’s done"
        line={means ?? 'Its agent says when'}
        chosen={asked.done}
        choose={() => choose('done')}
      />
      <EndRow name="On a date" chosen={asked.until !== null} choose={() => dating_set(true)} />
      <Fold open={dating}>
        <Fortnight
          name="Last day"
          chosen={asked.until}
          today={today}
          runs={(date) => runs_on(date, asked, today)}
          pick={set.end_set}
        />
      </Fold>
      <EndRow
        name="No end"
        chosen={!asked.done && asked.until === null}
        choose={() => choose(null)}
      />
    </div>
  )
}

type EndRowProps = { name: string; line?: string; chosen: boolean; choose: () => void }

function EndRow({ name, line, chosen, choose }: EndRowProps) {
  return (
    <Button
      kind="row"
      className="workflow-when__end"
      role="radio"
      aria-checked={chosen}
      onClick={choose}
    >
      <span className="workflow-when__words">
        <span className="workflow-when__name">{name}</span>
        {line !== undefined && <span className="workflow-when__hint">{line}</span>}
      </span>
      {chosen && icon_check_small}
    </Button>
  )
}

type PaintedWeekProps = { days: number[]; set: (days: number[]) => void }

// The week, Monday first: a finger drawn across the days paints them, or takes the paint away
// where it began on a painted day. A press, or a key, turns one day. The words under it set the
// usual weeks at once.
function PaintedWeek({ days, set }: PaintedWeekProps) {
  const paint = use_paint(days, set)
  return (
    <div className="workflow-when__setter">
      <div className="workflow-when__week" role="group" aria-label="Days" {...paint}>
        {week_order.map((day) => (
          <WeekDay key={day} day={day} days={days} set={set} />
        ))}
      </div>
      <div className="workflow-when__presets">
        {presets.map((preset) => (
          <Button
            key={preset.name}
            kind="quiet"
            className="workflow-when__preset"
            aria-pressed={preset_chosen(days, preset.days)}
            onClick={() => set([...preset.days])}
          >
            {preset.name}
          </Button>
        ))}
      </div>
    </div>
  )
}

// Painting: the day a finger goes down on says whether it paints or takes away, and every day it
// passes over after is made the same.
function use_paint(days: number[], set: (days: number[]) => void) {
  const painting = useRef<boolean | null>(null)
  const current = useRef(days)
  current.current = days
  const paint = (day: number) => {
    const now = current.current

    if (painting.current === null || now.includes(day) === painting.current) return

    set(painting.current ? [...now, day] : now.filter((one) => one !== day))
  }
  const end = () => (painting.current = null)
  return {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      const day = day_at(event.clientX, event.clientY)

      if (day === null) return

      painting.current = !current.current.includes(day)
      event.currentTarget.setPointerCapture(event.pointerId)
      paint(day)
    },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      const day = painting.current === null ? null : day_at(event.clientX, event.clientY)

      if (day !== null) paint(day)
    },
    onPointerUp: end,
    onPointerCancel: end,
  }
}

function day_at(x: number, y: number): number | null {
  const found = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-day]')
  return found === null || found === undefined ? null : Number(found.dataset.day)
}

type WeekDayProps = { day: number; days: number[]; set: (days: number[]) => void }

// One day of the painted week, joined to the painted days beside it.
function WeekDay({ day, days, set }: WeekDayProps) {
  const joins = day_joins(days, day)
  return (
    <Button
      kind="day"
      className="workflow-when__day"
      data-day={day}
      data-before={joins.before || undefined}
      data-after={joins.after || undefined}
      aria-pressed={days.includes(day)}
      aria-label={day_name(day)}
      // A pointer painted it as it went down; a key presses it here.
      onClick={(event) => {
        if (event.detail !== 0) return

        set(days.includes(day) ? days.filter((one) => one !== day) : [...days, day])
      }}
    >
      {day_name(day)[0]}
    </Button>
  )
}

type DayArcProps = { time: string; set: (time: string) => void }

// The day as an arc, midnight at each foot and noon at its top, and a bead on it at the time:
// drawn along, it stops every quarter of an hour; the arrow keys move it a quarter, Page Up and
// Down an hour. A press on the time itself opens the device's own picker, for any minute.
function DayArc({ time, set }: DayArcProps) {
  const minute = schedule_minute_read(time) ?? 9 * 60
  const drag = use_arc_drag(minute, set)
  return (
    <div className="workflow-when__setter workflow-when__arc">
      <svg
        className="workflow-when__day-arc"
        viewBox={`0 0 ${arc.width} ${arc.height}`}
        role="slider"
        tabIndex={0}
        aria-label="Time"
        aria-valuemin={0}
        aria-valuemax={24 * 60 - minute_step}
        aria-valuenow={minute}
        aria-valuetext={minute_said(minute)}
        {...drag}
      >
        <ArcMarks minute={minute} />
      </svg>
      <span className="workflow-when__arc-name" data-at="dawn">
        6 am
      </span>
      <span className="workflow-when__arc-name" data-at="noon">
        noon
      </span>
      <span className="workflow-when__arc-name" data-at="dusk">
        6 pm
      </span>
      <TimeField minute={minute} set={set} />
    </div>
  )
}

const arc_keys: Record<string, number> = {
  ArrowRight: minute_step,
  ArrowUp: minute_step,
  ArrowLeft: -minute_step,
  ArrowDown: -minute_step,
  PageUp: 60,
  PageDown: -60,
}

// The bead follows a finger drawn along the arc, and the keys.
function use_arc_drag(minute: number, set: (time: string) => void) {
  const drawing = useRef(false)
  const to = (next: number) => set(minute_text(Math.min(24 * 60 - 1, Math.max(0, next))))
  const at = (event: ReactPointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const x = ((event.clientX - box.left) / box.width) * arc.width
    const y = ((event.clientY - box.top) / box.height) * arc.height
    to(arc_minute(x, y))
  }
  const end = () => (drawing.current = false)
  return {
    onPointerDown: (event: ReactPointerEvent<SVGSVGElement>) => {
      drawing.current = true
      event.currentTarget.setPointerCapture(event.pointerId)
      at(event)
    },
    onPointerMove: (event: ReactPointerEvent<SVGSVGElement>) => drawing.current && at(event),
    onPointerUp: end,
    onPointerCancel: end,
    onKeyDown: (event: KeyboardEvent<SVGSVGElement>) => {
      const step = arc_keys[event.key]

      if (step === undefined) return

      event.preventDefault()
      to(minute + step)
    },
  }
}

// The arc, the part of the day gone by, a tick each hour, and the bead.
function ArcMarks({ minute }: { minute: number }) {
  const bead = arc_point(minute)
  const foot = arc_point(0)
  const end = arc_point(24 * 60)
  const along = (to: { x: number; y: number }) =>
    `M${foot.x} ${foot.y}A${arc.r} ${arc.r} 0 0 1 ${to.x} ${to.y}`
  return (
    <>
      <path className="workflow-when__arc-line" d={along(end)} />
      {minute > 0 && <path className="workflow-when__arc-gone" d={along(bead)} />}
      {Array.from({ length: 25 }, (_, hour) => {
        const major = hour % 6 === 0
        const inner = arc_point(hour * 60, arc.r - (major ? 12 : 7))
        const outer = arc_point(hour * 60, arc.r - 1)
        return (
          <line
            key={hour}
            className="workflow-when__tick"
            data-major={major || undefined}
            x1={inner.x}
            y1={inner.y}
            x2={outer.x}
            y2={outer.y}
          />
        )
      })}
      <circle className="workflow-when__bead" cx={bead.x} cy={bead.y} r={11} />
      <circle className="workflow-when__bead-eye" cx={bead.x} cy={bead.y} r={4} />
    </>
  )
}

// The time, large, in the arc's middle; a press on it opens the device's own picker.
function TimeField({ minute, set }: { minute: number; set: (time: string) => void }) {
  const field = useRef<HTMLInputElement>(null)
  return (
    <span className="workflow-when__time">
      <span aria-hidden="true">{minute_said(minute)}</span>
      <input
        ref={field}
        type="time"
        className="workflow-when__input"
        aria-label="Exact time"
        value={minute_text(minute)}
        onClick={() => open_picker(field.current)}
        onChange={(event) => event.currentTarget.value && set(event.currentTarget.value)}
      />
    </span>
  )
}

function open_picker(field: HTMLInputElement | null) {
  try {
    field?.showPicker()
  } catch {
    // Opened already, or a device that opens it on the press itself.
  }
}

type FortnightProps = {
  name: string
  chosen: string | null
  today: string
  runs: (date: string) => boolean
  pick: (date: string) => void
}

// Two weeks of days, from the Monday of the chosen day's week, to step back and on by a week:
// days gone cannot be chosen, the chosen day is pale moss, and a green dot marks each day the
// schedule runs.
function Fortnight({ name, chosen, today, runs, pick }: FortnightProps) {
  const [monday, monday_set] = useState(() => monday_of(chosen ?? today))
  const this_year = Number(today.slice(0, 4))
  const first = monday_of(today)
  return (
    <div className="workflow-when__setter" role="group" aria-label={name}>
      <div className="workflow-when__month">
        <span className="workflow-when__month-name">{month_said(monday, this_year)}</span>
        <span className="workflow-when__steps">
          <Button
            kind="icon"
            aria-label="Week before"
            disabled={monday <= first}
            onClick={() => monday_set(date_add(monday, -7))}
          >
            {icon_back}
          </Button>
          <Button
            kind="icon"
            aria-label="Week after"
            disabled={monday >= last_monday}
            onClick={() => monday_set(date_add(monday, 7))}
          >
            {icon_next}
          </Button>
        </span>
      </div>
      <div className="workflow-when__dates">
        {week_order.map((day) => (
          <span key={day} className="workflow-when__weekday" aria-hidden="true">
            {day_name(day)[0]}
          </span>
        ))}
        {fortnight(monday)
          .flat()
          .map((date) => (
            <span key={date} className="workflow-when__date">
              <Button
                kind="date"
                className="workflow-when__date-day"
                disabled={date < today}
                aria-pressed={date === chosen}
                aria-label={date_said(date, Date.parse(`${today}T12:00:00`))}
                onClick={() => pick(date)}
              >
                {Number(date.slice(8))}
              </Button>
              <span className="workflow-when__runs" data-runs={runs(date) || undefined} />
            </span>
          ))}
      </div>
    </div>
  )
}
