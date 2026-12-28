// What the Workflows tab and a workflow's sheet say of the workflows and their runs, worked out
// from the state the computer keeps (shared/workflows.ts) and the time now: when it runs, where
// it stands, its two weeks in bars, how many it ran this week, and each run's title, time,
// length and who started it. Pure, so each is tested on its own (workflow_words.test.ts).

import { assert } from '../shared/assert'
import {
  schedule_date_valid,
  schedule_days_valid,
  schedule_ended,
  schedule_minutes,
  schedule_said,
  schedule_times,
  zone_local,
  type Schedule,
  type ScheduleDate,
  type ScheduleTimes,
  type Weekday,
} from '../shared/workflow_schedule'
import { clipped, run_title_code_points_max } from '../shared/run_outcome'
import type { Run, RunBy, Workflow, WorkflowState } from '../shared/workflows'
import { today_iso } from '../shared/todos'
import { time_of } from './clock'

const minute_ms = 60_000
const hour_ms = 60 * minute_ms
export const day_ms = 24 * hour_ms
export const week_ms = 7 * day_ms
export const bars_days = 14

// A workflow's runs, newest first.
export function runs_of(state: WorkflowState, id: string): Run[] {
  return state.runs
    .filter((run) => run.workflow === id)
    .sort((a, b) => b.started_at_ms - a.started_at_ms)
}

// The run still open, which Stop ends: there is at most one per Play, and the newest is shown.
export function run_open(runs: readonly Run[]): Run | null {
  return runs.find((run) => run.phase !== 'ended') ?? null
}

// Where a schedule stands: never set, switched off, past its last day, or on.
export type ScheduleStands = 'none' | 'off' | 'ended' | 'on'

export function schedule_stands(schedule: Schedule | null, now_ms: number): ScheduleStands {
  if (schedule === null) return 'none'

  if (!schedule.on) return 'off'

  return schedule_ended(schedule, now_ms, zone_local) ? 'ended' : 'on'
}

// When it runs, as the list and the When row say it: by hand, on its schedule too, or by hand
// again once its last day has passed or its agent has said it is done: "Manual", "Fridays 6 pm",
// "Ended 31 Jan", "Done 24 Dec".
export function when_words(workflow: Workflow, now_ms: number): string {
  const schedule = workflow.schedule
  const stands = schedule_stands(schedule, now_ms)

  if (schedule === null || stands === 'none' || stands === 'off') return 'Manual'

  const done_ms = schedule.done?.at_ms ?? null

  if (done_ms !== null) return `Done ${date_said(today_iso(done_ms), now_ms)}`

  if (stands === 'ended') return `Ended ${date_said(schedule.until!, now_ms)}`

  return schedule_short(schedule.days, schedule_minutes(schedule))
}

// A day of the window as the sheet and the lists say it: "31 Jan", and its year where it is not
// this one or has passed, "31 Jan 2027", "3 Jan 2026".
export function date_said(date: ScheduleDate, now_ms: number): string {
  assert(schedule_date_valid(date), 'a day is named as year, month and day')
  const at_ms = Date.parse(`${date}T12:00:00Z`)
  const year = new Date(now_ms).getFullYear()
  const this_year = date.startsWith(`${year}-`) && date >= today_iso(now_ms)
  return (this_year ? day_month_utc : day_month_year_utc).format(at_ms)
}

// What is wrong with a window as asked, in the words the sheet says it with, or null: its first
// day after its last, or a last day set now that has already passed. A last day kept from before
// may have passed: the schedule has ended, and says so.
export function window_trouble(
  kept_until: ScheduleDate | null,
  from: ScheduleDate | null,
  until: ScheduleDate | null,
  now_ms: number,
): string | null {
  if (from !== null && until !== null && from > until) return 'The first day is after the last.'

  if (until !== null && until !== kept_until && until < today_iso(now_ms)) {
    return `${date_said(until, now_ms)} has passed. Choose a later last day, or clear it.`
  }

  return null
}

const day_month_utc = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
})
const day_month_year_utc = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})

// A time of day as the schedule says it: "6 pm", "8:30 am".
export function minute_said(minute: number): string {
  assert(Number.isInteger(minute) && minute >= 0 && minute < 24 * 60, 'a time of day')
  const hour = Math.floor(minute / 60)
  const twelve = hour % 12 === 0 ? 12 : hour % 12
  const half = hour < 12 ? 'am' : 'pm'
  const at = minute % 60
  return at === 0 ? `${twelve} ${half}` : `${twelve}:${String(at).padStart(2, '0')} ${half}`
}

// The window in words, where it has one: "From 3 Jan", "Until 31 Jan", "3 Jan to 31 Jan".
export function window_said(
  from: ScheduleDate | null,
  until: ScheduleDate | null,
  now_ms: number,
): string | null {
  if (from === null && until === null) return null

  if (from === null) return `Until ${date_said(until!, now_ms)}`

  if (until === null) return `From ${date_said(from, now_ms)}`

  return `${date_said(from, now_ms)} to ${date_said(until, now_ms)}`
}

// Who started a run: the person, an agent by its name, or the schedule.
export function run_by_said(by: RunBy): string {
  return by.kind === 'person' ? 'You' : by.kind === 'agent' ? by.name : 'Schedule'
}

// A schedule in a line's few words: its time, or how many it has: "Daily 9 am", "5 times a day",
// "Weekdays, 3 times".
export function schedule_short(days: readonly Weekday[], minutes: readonly number[]): string {
  if (minutes.length === 1) return schedule_said(days, minutes)

  if (days.length === 7) return `${minutes.length} times a day`

  const one = schedule_said(days, [0])
  assert(one.endsWith(' 12 am'), 'the days are said before the time')
  return `${one.slice(0, -' 12 am'.length)}, ${minutes.length} times`
}

// The count a line says beside a sheet, or under its name on a phone: none where there is none.
export function count_said(count: number, project: boolean): string | null {
  if (count === 0) return null

  return project ? runs_said(count) : `${count} this week`
}

// How long ago, as a person says it after a word: "2 h ago", "yesterday", "11 Dec".
export function ago_said(at_ms: number, now_ms: number): string {
  assert(Number.isFinite(at_ms) && Number.isFinite(now_ms), 'times are numbers')
  const passed = Math.max(0, now_ms - at_ms)

  if (passed < minute_ms) return 'just now'
  if (passed < hour_ms) return `${Math.floor(passed / minute_ms)} min ago`
  if (passed < day_ms) return `${Math.floor(passed / hour_ms)} h ago`
  if (passed < 2 * day_ms) return 'yesterday'

  return date_format.format(at_ms)
}

const date_format = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const weekday_format = new Intl.DateTimeFormat('en-GB', { weekday: 'long' })

function local_day_start(now_ms: number, back_days: number): number {
  const day = new Date(now_ms)
  // Noon exists across daylight-saving and date-line jumps; shift from noon, then to midnight.
  day.setHours(12, 0, 0, 0)
  day.setTime(day.getTime() - back_days * day_ms)
  day.setHours(0, 0, 0, 0)
  return day.getTime()
}

// When a run started, under its title, its time as the chat gives its steps': "Today 14:20",
// "Yesterday 18:00", "Friday 18:00", "11 Dec".
export function run_when_said(at_ms: number, now_ms: number): string {
  const today = local_day_start(now_ms, 0)
  const yesterday = local_day_start(now_ms, 1)
  const week = local_day_start(now_ms, 6)

  if (at_ms >= today) return `Today ${time_of(at_ms)}`
  if (at_ms >= yesterday) return `Yesterday ${time_of(at_ms)}`
  if (at_ms >= week) return `${weekday_format.format(at_ms)} ${time_of(at_ms)}`

  return date_format.format(at_ms)
}


const outcome_words = { done: 'Done', failed: 'Failed', stopped: 'Stopped' } as const

function title_line(output: string): string {
  const line = output.split('\n').find((one) => one.trim() !== '')
  return line?.replace(/^[#>*\s-]+/u, '').trim() ?? ''
}

function agent_title(run: Run): string | null {
  const outcome = run.outcome

  if (outcome === null || outcome.outcome !== 'done') return null

  if (outcome.title !== null && outcome.title.trim() !== '') return outcome.title.trim()

  const said = title_line(outcome.output)
  return said === '' ? null : clipped(said, run_title_code_points_max)
}

// Whether a run's title is its agent's words, not the screen's own word for how it went.
export function run_title_agent(run: Run): boolean {
  return agent_title(run) !== null
}

// A run's title: the one its agent gave its answer, else the answer's first line, else how it
// ended. An open run is running.
export function run_title(run: Run): string {
  const outcome = run.outcome

  if (outcome === null) return 'Running'

  // A stopped run says so in the outcome's own word, not the board's sentence.
  if (outcome.outcome === 'stopped') return outcome_words.stopped

  if (outcome.title !== null && outcome.title.trim() !== '') return outcome.title.trim()

  const said = title_line(outcome.output)
  return said === '' ? outcome_words[outcome.outcome] : clipped(said, run_title_code_points_max)
}

export type Standing =
  | { readonly kind: 'running' }
  | { readonly kind: 'failed'; readonly words: string }
  | { readonly kind: 'done'; readonly words: string }
  | { readonly kind: 'none' }

// Where a workflow stands, as its row says under its name: running while a run is open, failed
// when its last run did, else what its last run did and when.
export function standing(runs: readonly Run[], now_ms: number): Standing {
  if (run_open(runs) !== null) return { kind: 'running' }

  const last = runs.find((run) => run.outcome !== null)

  if (last === undefined || last.outcome === null) return { kind: 'none' }

  const ago = ago_said(last.outcome.ended_at_ms, now_ms)

  if (last.outcome.outcome === 'failed') return { kind: 'failed', words: `Failed ${ago}` }

  return { kind: 'done', words: `${run_title(last)} ${ago}` }
}

export type Bar = { readonly count: number; readonly failed: boolean; readonly today: boolean }

// The last two weeks, a day each, oldest first: how many runs started that day, and whether one
// of them failed. Days are this computer's.
export function two_weeks(runs: readonly Run[], now_ms: number): Bar[] {
  const midnight = new Date(now_ms).setHours(0, 0, 0, 0)
  const bars = Array.from({ length: bars_days }, (_, day) => ({
    count: 0,
    failed: false,
    today: day === bars_days - 1,
  }))

  for (const run of runs) {
    const start = new Date(run.started_at_ms).setHours(0, 0, 0, 0)
    const back = Math.round((midnight - start) / day_ms)

    if (back < 0 || back >= bars_days) continue

    const bar = bars[bars_days - 1 - back]!
    bar.count += 1
    bar.failed ||= run.outcome?.outcome === 'failed'
  }

  assert(bars.length === bars_days, 'two weeks are fourteen days')
  return bars
}

// How many runs started in the last seven days.
export function runs_this_week(runs: readonly Run[], now_ms: number): number {
  return runs.filter((run) => now_ms - run.started_at_ms <= week_ms).length
}

export const runs_said = (count: number) => (count === 1 ? '1 run' : `${count} runs`)

export type ScheduleChosen = ScheduleTimes & { readonly days: readonly Weekday[] }

// The schedule the When sheet asks for, or what is missing for it, in words.
export function schedule_chosen(
  days: readonly number[],
  minutes: readonly number[],
): ScheduleChosen | { readonly missing: string } {
  const sorted = [...new Set(days)].sort((a, b) => a - b)

  if (!schedule_days_valid(sorted)) return { missing: 'Choose at least one day.' }

  return { days: sorted, ...schedule_times(minutes) }
}

// What Done on the When sheet writes: nothing, the schedule switched on or off with its settings
// kept, or its settings as now set; or what is missing for them, in words.
export type ScheduleWrite =
  | { readonly kind: 'none' }
  | { readonly kind: 'switch'; readonly on: boolean }
  | (ScheduleChosen & {
      readonly kind: 'set'
      readonly from: ScheduleDate | null
      readonly until: ScheduleDate | null
      readonly done: boolean
      readonly on: boolean
    })
  | { readonly kind: 'missing'; readonly missing: string }

type Asked = {
  readonly on: boolean
  readonly days: readonly number[]
  readonly minutes: readonly number[]
  readonly from: ScheduleDate | null
  readonly until: ScheduleDate | null

  // It runs until its agent says it is done; `again`, chosen anew after the agent had said so.
  readonly done: boolean
  readonly again: boolean
}

export function schedule_write(kept: Schedule | null, asked: Asked, now_ms: number): ScheduleWrite {
  const chosen = schedule_chosen(asked.days, asked.minutes)
  const { from, until, done, on } = asked
  assert(!done || until === null, 'until done, there is no last day')

  if ('missing' in chosen) {
    if (on) return { kind: 'missing', missing: chosen.missing }

    return kept?.on === true ? { kind: 'switch', on: false } : { kind: 'none' }
  }

  const trouble = window_trouble(kept?.until ?? null, from, until, now_ms)

  if (trouble !== null) {
    if (on) return { kind: 'missing', missing: trouble }

    return kept?.on === true ? { kind: 'switch', on: false } : { kind: 'none' }
  }

  const same =
    kept !== null &&
    schedule_minutes(kept).join() === asked.minutes.join() &&
    kept.days.join() === chosen.days.join() &&
    kept.from === from &&
    kept.until === until &&
    (kept.done !== undefined) === done &&
    !asked.again

  if (!same)
    return kept === null && !on
      ? { kind: 'none' }
      : { kind: 'set', ...chosen, from, until, done, on }

  return kept.on === on ? { kind: 'none' } : { kind: 'switch', on }
}

// A time of day as the time field holds it, on a 24 hour clock: "09:00".
export function minute_text(minute: number): string {
  assert(Number.isInteger(minute) && minute >= 0 && minute < 24 * 60, 'a time of day')
  const hours = String(Math.floor(minute / 60)).padStart(2, '0')
  return `${hours}:${String(minute % 60).padStart(2, '0')}`
}
