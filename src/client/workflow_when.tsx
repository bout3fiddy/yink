// When a workflow runs, on the panel its sheet stands on. It is always played by hand, with Play
// on Home: that row says so. A schedule can be switched on too: some days of the week at one or
// more times of day on the Mac's clock, from a first day, until its agent says it is done, until
// a last day, or with no end. Switched off, it keeps its settings for when it is on again. Past
// its last day, or done, it has ended, and Play still runs the workflow. Done saves it, and so do
// Back and the sheet put away any other way: what was set is never lost unsaid. What is wrong is
// said here, as it is set. Nothing else starts a workflow (formal/Workflows.md).

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { today_iso } from '../shared/todos'
import { schedule_minute_read, schedule_minutes } from '../shared/workflow_schedule'
import type { Workflow } from '../shared/workflows'
import { SheetBy } from './ask_sheet'
import { BottomSheet, type SheetPlace } from './bottom_sheet'
import { Button } from './button'
import { icon_back, icon_check_small, icon_next } from './icons'
import { Fold, Grow } from './motion'
import { SwitchRow } from './settings_parts'
import {
  arc,
  arc_away,
  arc_minute,
  arc_off,
  arc_point,
  arc_reach,
  bead_at,
  date_add,
  day_joins,
  day_name,
  days_phrase,
  every_few_hours,
  fortnight,
  last_monday,
  minute_step,
  monday_of,
  month_said,
  presets,
  preset_chosen,
  runs_on,
  time_added,
  time_dropped,
  time_moved,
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
  const [minutes, minutes_set] = useState<number[]>(
    kept === null ? [9 * 60] : [...schedule_minutes(kept)],
  )
  const [from, from_set] = useState<string | null>(kept?.from ?? null)
  const [until, until_set] = useState<string | null>(kept?.until ?? null)
  const [done, done_set] = useState(kept?.done !== undefined)
  const [again, again_set] = useState(false)
  const asked = { on, days, minutes, from, until, done, again }
  // One way to stop at a time. Done chosen once its agent has said so begins it anew.
  const end_set = (end: End) => {
    done_set(end === 'done')
    again_set(end === 'done' && kept?.done?.at_ms != null)
    until_set(end === 'done' ? null : end)
  }
  const set = { on_set, days_set, minutes_set, from_set, end_set }
  return { asked, set }
}

export function WhenChoices({ workflow, sheet, done }: Props) {
  const { asked, set } = use_asked(workflow)
  // A refusal goes once what it was said of changes. What is wrong with the schedule as set is
  // said in its note, once, and Done waits until it is right.
  const save = use_write(`${workflow.id}:${JSON.stringify(asked)}`)
  const write = () => schedule_write(workflow.schedule, asked, Date.now())
  const saving = use_saved_on_leave(workflow, sheet.open, asked, write)
  const finish = () => {
    const now = write()

    if (now.kind === 'missing') return

    if (now.kind === 'none') return done()

    return save.run(saving.track(JSON.stringify(asked), now), done)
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

type Attempt = {
  key: string; order: number; watch: boolean; status: 'pending' | 'ok' | 'failed'
  write: ScheduleWrite; unknown: boolean; base: string; expect: string
}
type Current = {
  key: string; write: ScheduleWrite; full: ScheduleWrite; kept: Workflow['schedule']
}

const sendable = (write: ScheduleWrite) => write.kind === 'set' || write.kind === 'switch'
const live_of = (attempts: readonly Attempt[]) =>
  attempts.filter((attempt) => attempt.status !== 'failed')

type Settings = {
  days: readonly number[]; minute: number; also?: readonly number[]; from: string | null
  until: string | null; done?: unknown; on: boolean
}

const settings_key = (s: Settings) =>
  JSON.stringify([s.days, s.minute, s.also, s.from, s.until, !!s.done, s.on])
const non_on = (w: ScheduleWrite) => (w.kind === 'set' ? settings_key({ ...w, on: false }) : null)
const schedule_settings = (s: Workflow['schedule']) => (s === null ? 'null' : settings_key(s))
const write_on = (w: ScheduleWrite) => (w.kind === 'set' || w.kind === 'switch' ? w.on : null)

function written_settings(write: ScheduleWrite, base: Workflow['schedule']): string {
  if (write.kind === 'set') return settings_key(write)
  if (write.kind === 'switch' && base !== null) return settings_key({ ...base, on: write.on })
  return schedule_settings(base)
}

function doubt_of(attempts: readonly Attempt[]): Attempt[] {
  let from = 0
  for (const a of attempts) if (a.status === 'ok' && a.write.kind === 'set') from = a.order
  return attempts.filter((a) => a.unknown && a.status === 'failed' && a.order > from)
}

function wide_of(attempts: readonly Attempt[], current: Current): boolean {
  const mine = non_on(current.full)
  if (mine === null) return false
  return doubt_of(attempts).some((a) => a.write.kind === 'set' && non_on(a.write) !== mine)
}

function on_unknown(attempts: readonly Attempt[], current: Current): boolean {
  if (current.full.kind !== 'set') return false
  let target: boolean | null = null
  for (const a of attempts) {
    if (a.status === 'ok') target = null
    else if (a.unknown && a.status === 'failed') target = write_on(a.write)
  }
  return target !== null && target !== current.full.on
}

function save_choice(
  current: Current, attempts: readonly Attempt[], blocked: boolean,
): ScheduleWrite | null {
  if (blocked) return null
  const last = live_of(attempts).at(-1)
  if (wide_of(attempts, current) && current.full.kind !== 'missing') {
    if (last?.key === current.key && last.write.kind === 'set') return null
    return current.full
  }
  if (last?.key === current.key) return null
  if (last !== undefined) {
    if (current.full.kind !== 'missing') return current.full
    return sendable(current.write) ? current.write : null
  }
  if (sendable(current.write)) return current.write
  if (!on_unknown(attempts, current) || current.full.kind !== 'set') return null
  return { kind: 'switch', on: current.full.on }
}

function track_choice(
  key: string, write: ScheduleWrite, current: Current, attempts: readonly Attempt[],
): ScheduleWrite | null {
  const live = live_of(attempts)
  const last = live.at(-1)
  const wide = wide_of(attempts, current)
  const whole = live.some((a) => a.key !== key) || wide ? current.full : write
  const chosen = whole.kind === 'missing' ? write : whole
  if (last?.key === key) {
    return wide && last.write.kind !== 'set' && current.full.kind !== 'missing'
      ? current.full
      : null
  }
  return chosen.kind === 'missing' ? null : chosen
}

type Flags = { gone: boolean; retried: boolean; stale: string | null }
type Seen = { workflow: Workflow; schedule: Workflow['schedule']; settings: string }

const seen_start = (workflow: Workflow): Seen => ({
  workflow, schedule: workflow.schedule, settings: schedule_settings(workflow.schedule),
})

function seen_refresh(seen: { current: Seen }, attempts: Attempt[], workflow: Workflow): boolean {
  const old = seen.current
  if (old.workflow === workflow && old.schedule === workflow.schedule) return false
  const fresh = schedule_settings(workflow.schedule)
  const doubt = attempts.some((a) => a.unknown && a.status === 'failed')
  const known = attempts.some((a) => a.base === fresh || a.expect === fresh)
  seen.current = seen_start(workflow)
  for (const attempt of attempts) if (attempt.unknown) attempt.unknown = false
  return fresh !== old.settings && doubt && !known
}

function leave_run(
  flags: { current: Flags },
  attempts: Attempt[],
  current: Current,
  save: (current: Current, watch: boolean) => void,
): void {
  if (flags.current.gone) return
  flags.current = { ...flags.current, gone: true, retried: false }
  for (const a of attempts) {
    if (a.key === current.key && a.status === 'pending') a.watch = true
  }
  save(current, true)
}

// Sends numbered for the whole file, and the newest send each workflow has begun: what a
// retired panel left behind yields its retry to a save begun after its own attempt.
const begun = new Map<string, number>()
const sending = new Map<string, Promise<void>>()
let sends = 0

function in_turn<T>(id: string, send: () => Promise<T>): Promise<T> {
  const before = sending.get(id) ?? Promise.resolve()
  const request = before.then(send)
  const done = request.then(
    () => undefined,
    () => undefined,
  )
  sending.set(id, done)
  void done.then(() => {
    if (sending.get(id) === done) sending.delete(id)
  })
  return request
}

// What was set is saved as the panel goes, however it goes: put away, another tab, another
// sheet. Not again once Done or Back saved it, and not where it is incomplete or wrong.
function use_saved_on_leave(
  workflow: Workflow,
  open: boolean,
  asked: Asked['asked'],
  write: () => ScheduleWrite,
) {
  const id = workflow.id
  const latest = useRef(current_of(asked, workflow.schedule, write))
  const attempts = useRef<Attempt[]>([])
  const flags = useRef({ gone: false, retried: false, stale: null as string | null })
  const seen = useRef(seen_start(workflow))
  latest.current = current_of(asked, workflow.schedule, write)

  if (seen_refresh(seen, attempts.current, workflow)) flags.current.stale = latest.current.key

  function start(key: string, write: ScheduleWrite, watch: boolean) {
    const send = sent(id, write)
    if (send === null) return null
    const kept = latest.current.kept
    const attempt: Attempt = {
      key, order: ++sends, watch, status: 'pending', write, unknown: false,
      base: schedule_settings(kept), expect: written_settings(write, kept),
    }
    begun.set(id, attempt.order)
    attempts.current.push(attempt)
    const request = in_turn(id, send)
    void request.then((done) => {
      attempt.status = done.ok ? 'ok' : 'failed'
      if (done.ok) return
      attempt.unknown = done.code === null
      if (!flags.current.gone || !attempt.watch || flags.current.retried) return
      if ((begun.get(id) ?? 0) > attempt.order) return
      const current = latest.current
      const same = live_of(attempts.current).at(-1)?.key === current.key
      if (current.key !== attempt.key || same) return
      flags.current.retried = true
      save(current, true)
    })
    return request
  }
  function save(current: Current, watch: boolean) {
    const newest = attempts.current.at(-1)?.order ?? 0
    const newer = newest > 0 && (begun.get(id) ?? 0) > newest
    const blocked =
      flags.current.stale === current.key || (newer && doubt_of(attempts.current).length > 0)
    const choice = save_choice(current, attempts.current, blocked)
    if (choice !== null) start(current.key, choice, watch)
  }
  const leave = () => leave_run(flags, attempts.current, latest.current, save)
  useEffect(() => {
    if (open) {
      flags.current = { ...flags.current, gone: false, retried: false }
      return
    }
    leave()
  }, [open])
  useEffect(() => () => leave(), [])
  return {
    track: (key: string, write: ScheduleWrite) => () => {
      const newest = attempts.current.at(-1)?.order ?? 0
      const newer = newest > 0 && (begun.get(id) ?? 0) > newest
      if (newer) return Promise.resolve({ ok: true })
      const chosen = track_choice(key, write, latest.current, attempts.current)
      if (chosen === null) return Promise.resolve({ ok: true })
      flags.current.stale = null

      return start(key, chosen, false) ?? Promise.resolve({ ok: true })
    },
  }
}

type Asked = ReturnType<typeof use_asked>

function full_of(asked: Asked['asked'], kept: string | null, now: number): ScheduleWrite {
  const chosen = schedule_chosen(asked.days, asked.minutes)
  if ('missing' in chosen) return { kind: 'missing', missing: chosen.missing }
  const trouble = window_trouble(kept, asked.from, asked.until, now)
  if (trouble !== null) return { kind: 'missing', missing: trouble }
  return {
    kind: 'set',
    ...chosen,
    from: asked.from,
    until: asked.until,
    done: asked.done,
    on: asked.on,
  }
}

function current_of(
  asked: Asked['asked'],
  kept: Workflow['schedule'],
  write: () => ScheduleWrite,
) {
  return {
    key: JSON.stringify(asked),
    write: write(),
    full: full_of(asked, kept?.until ?? null, Date.now()),
    kept,
  }
}

// The schedule as one sentence, each of its green words opening what sets it right under its
// line, the rest of the sentence moved down and faded while it is open; and what is wrong with
// it, or that it has ended.
function Schedule({ workflow, asked, set }: { workflow: Workflow } & Asked) {
  const [open, open_set] = useState<Part | null>(null)
  const now_ms = Date.now()
  const { days, minutes, from, until } = asked
  const kept_until = workflow.schedule?.until ?? null
  const has_done = workflow.schedule?.done !== undefined
  const chosen = schedule_chosen(days, minutes)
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
function ended_said(workflow: Workflow, now_ms: number) {
  const why = workflow.schedule?.done?.why ?? null
  const said = when_words(workflow, now_ms)

  if (why === null) return `${said}. Play still runs it.`

  return (
    <>
      {`${said}, as its agent said: `}
      <span className="chat-text">
        <span className="chat-text__paragraph">{why}</span>
      </span>
    </>
  )
}

type Part = 'days' | 'time' | 'from' | 'until'
type SentencePart = { text: string; word?: Part; name?: string }

// "Every weekday at 9 am, starting today, with no end.", or "Every day 5 times", its words each
// named for what they set.
function sentence_parts(asked: Asked['asked'], now_ms: number): SentencePart[] {
  const { days, minutes, from, until, done } = asked
  const one = minutes.length === 1
  return [
    { text: 'Every ' },
    { text: days_phrase(days), word: 'days', name: 'Days' },
    { text: one ? ' at ' : ' ' },
    {
      text: one ? minute_said(minutes[0]!) : `${minutes.length} times`,
      word: 'time',
      name: one ? 'Time' : minutes.map(minute_said).join(', '),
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

  if (part === 'time') return <DayArc minutes={asked.minutes} set={set.minutes_set} />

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
        line="Its agent says when"
        agent_line={means}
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

type EndRowProps = {
  name: string
  line?: string
  agent_line?: string | null
  chosen: boolean
  choose: () => void
}

function EndRow({ name, line, agent_line, chosen, choose }: EndRowProps) {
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
        {agent_line != null && (
          <span className="chat-text">
            <span className="chat-text__paragraph">{agent_line}</span>
          </span>
        )}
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

type DayArcProps = { minutes: number[]; set: (minutes: number[]) => void }

// The day as an arc, midnight at each foot and noon at its top, and a bead on it at each time. A
// press on the arc adds one; drawn along, a bead stops every quarter of an hour, and drawn off
// the arc it is dropped. The one last held is large, its time said in the middle: a press on that
// opens the device's own picker, for any minute.
function DayArc({ minutes, set }: DayArcProps) {
  const beads = use_beads(minutes, set)
  const held = beads.held
  const few = every_few_hours(held)
  const evenly = few.join() === minutes.join()
  const before = useRef<number[] | null>(null)
  const few_set = () => {
    if (evenly) return

    before.current = minutes
    set(few)
  }
  const times_set = () => {
    if (!evenly) return

    const times = before.current ?? [held]
    beads.hold(times.includes(held) ? held : times[0]!)
    set(times)
  }
  return (
    <div className="workflow-when__setter workflow-when__arc">
      <svg
        className="workflow-when__day-arc"
        viewBox={`0 0 ${arc.width} ${arc.height}`}
        ref={beads.svg}
        role="group"
        aria-label="Times"
        {...beads.pointer}
      >
        <ArcMarks minute={minutes.length === 1 ? held : null} />
        {minutes.map((minute) => (
          <Bead key={minute} minute={minute} beads={beads} />
        ))}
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
      <TimeField minute={held} set={beads.exact} />
      <div className="workflow-when__presets">
        <Button
          kind="quiet"
          className="workflow-when__preset"
          aria-pressed={!evenly}
          onClick={times_set}
        >
          Set times
        </Button>
        <Button
          kind="quiet"
          className="workflow-when__preset"
          aria-pressed={evenly}
          onClick={few_set}
        >
          Every few hours
        </Button>
      </div>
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

type Beads = ReturnType<typeof use_beads>

// The beads and the one held: taken, added, drawn along and dropped by a finger, or by the keys.
function use_beads(minutes: number[], set: (minutes: number[]) => void) {
  const [last, hold] = useState(minutes[0]!)
  const [off, off_set] = useState(false)
  const held = minutes.includes(last) ? last : minutes[0]!
  const now = useRef({ minutes, held })
  now.current = { minutes, held }
  // Written at once: a finger moves on before the next drawing.
  const put = (next: number[], minute: number) => {
    now.current = { minutes: next, held: minute }
    hold(minute)
    set(next)
  }
  const move = (to: number) => {
    const { minutes: times, held: from } = now.current
    const next = time_moved(times, from, Math.min(24 * 60 - 1, Math.max(0, to)))

    if (!next.includes(from)) put(next, next.find((minute) => !times.includes(minute))!)
  }
  // By the keys, past any time already there, and the focus goes with it.
  const step = (by: number) => {
    const { minutes: times, held: from } = now.current
    let to = from + by
    while (times.includes(to)) to += by
    move(to)
  }
  const svg = use_focus_kept(held)
  const add = (minute: number) => {
    const next = time_added(now.current.minutes, minute)

    if (next.includes(minute)) put(next, minute)
  }
  const drop = () => {
    const { minutes: times, held: gone } = now.current
    const next = time_dropped(times, gone)
    const near = [...next].sort((a, b) => Math.abs(a - gone) - Math.abs(b - gone))
    put(next, near[0]!)
  }
  // The picker's own minute: one that is set already is the one held.
  const exact = (minute: number) =>
    now.current.minutes.includes(minute) ? hold(minute) : move(minute)
  const take = (minute: number) => put(now.current.minutes, minute)
  const pointer = use_bead_drag({ now, take, add, move, drop, off_set })
  return { held, off, svg, hold, exact, step, add, drop, pointer }
}

// A bead moved, added or dropped by the keys leaves the focus on the one now held.
function use_focus_kept(held: number) {
  const svg = useRef<SVGSVGElement>(null)
  const on = useRef(false)
  useEffect(() => {
    if (on.current) svg.current?.querySelector<SVGGElement>(`[aria-valuenow="${held}"]`)?.focus()
  }, [held])
  useEffect(() => {
    const seen = (event: Event) => {
      on.current = event.type === 'keydown' && svg.current?.contains(event.target as Node) === true
    }
    document.addEventListener('keydown', seen, true)
    document.addEventListener('pointerdown', seen, true)
    return () => {
      document.removeEventListener('keydown', seen, true)
      document.removeEventListener('pointerdown', seen, true)
    }
  }, [])
  return svg
}

type BeadDrag = {
  now: { readonly current: { minutes: number[]; held: number } }
  take: (minute: number) => void
  add: (minute: number) => void
  move: (minute: number) => void
  drop: () => void
  off_set: (off: boolean) => void
}

function use_bead_drag({ now, take, add, move, drop, off_set }: BeadDrag) {
  const drawing = useRef<'down' | 'along' | 'off' | null>(null)
  const down = useRef({ x: 0, y: 0 })
  const end = (dropped: boolean) => {
    if (dropped && drawing.current === 'off') drop()

    drawing.current = null
    off_set(false)
  }
  return {
    onPointerDown: (event: ReactPointerEvent<SVGSVGElement>) => {
      const { x, y } = arc_at(event)
      const near = bead_at(now.current.minutes, x, y)

      if (near === null && arc_away(x, y) > arc_reach) return

      if (near === null) add(arc_minute(x, y))
      else take(near)

      drawing.current = 'down'
      down.current = { x, y }
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    onPointerMove: (event: ReactPointerEvent<SVGSVGElement>) => {
      if (drawing.current === null) return

      const { x, y } = arc_at(event)

      // Held still, a bead set to the minute keeps it.
      if (drawing.current === 'down' && Math.hypot(x - down.current.x, y - down.current.y) < 4) {
        return
      }

      const off = now.current.minutes.length > 1 && arc_away(x, y) > arc_off
      drawing.current = off ? 'off' : 'along'
      off_set(off)

      if (!off) move(arc_minute(x, y))
    },
    onPointerUp: () => end(true),
    onPointerCancel: () => end(false),
  }
}

function arc_at(event: ReactPointerEvent<SVGSVGElement>): { x: number; y: number } {
  const box = event.currentTarget.getBoundingClientRect()
  return {
    x: ((event.clientX - box.left) / box.width) * arc.width,
    y: ((event.clientY - box.top) / box.height) * arc.height,
  }
}

// One time's bead. The arrow keys move it, Enter adds another after it and Delete drops it.
function Bead({ minute, beads }: { minute: number; beads: Beads }) {
  const { x, y } = arc_point(minute)
  const held = minute === beads.held
  const press = (event: KeyboardEvent<SVGGElement>) => {
    const step = arc_keys[event.key]
    const drops = event.key === 'Delete' || event.key === 'Backspace'

    if (step === undefined && event.key !== 'Enter' && !drops) return

    event.preventDefault()

    if (step !== undefined) beads.step(step)
    else if (drops) beads.drop()
    else beads.add((minute + 3 * 60) % (24 * 60))
  }
  return (
    <g
      className="workflow-when__bead"
      role="slider"
      tabIndex={0}
      aria-label="Time"
      aria-valuemin={0}
      aria-valuemax={24 * 60 - 1}
      aria-valuenow={minute}
      aria-valuetext={minute_said(minute)}
      data-off={(held && beads.off) || undefined}
      onFocus={() => beads.hold(minute)}
      onKeyDown={press}
    >
      <circle cx={x} cy={y} r={held ? 11 : 8} />
      {held && <circle className="workflow-when__bead-eye" cx={x} cy={y} r={4} />}
    </g>
  )
}

// The arc: for one time, a tick each hour and the part of the day gone by; for several, only the
// ticks its hours are named at.
function ArcMarks({ minute }: { minute: number | null }) {
  const foot = arc_point(0)
  const along = (to: { x: number; y: number }) =>
    `M${foot.x} ${foot.y}A${arc.r} ${arc.r} 0 0 1 ${to.x} ${to.y}`
  return (
    <>
      <path className="workflow-when__arc-line" d={along(arc_point(24 * 60))} />
      {minute !== null && minute > 0 && (
        <path className="workflow-when__arc-gone" d={along(arc_point(minute))} />
      )}
      {Array.from({ length: 25 }, (_, hour) => {
        const major = hour % 6 === 0

        if (minute === null && !major) return null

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
    </>
  )
}

// The time, large, in the arc's middle; a press on it opens the device's own picker.
function TimeField({ minute, set }: { minute: number; set: (minute: number) => void }) {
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
        onChange={(event) => {
          const chosen = schedule_minute_read(event.currentTarget.value)

          if (chosen !== null) set(chosen)
        }}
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
