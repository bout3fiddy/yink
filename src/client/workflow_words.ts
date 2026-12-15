// What the Workflows tab and a workflow's sheet say of the workflows and their runs, worked out
// from the state the computer keeps (shared/workflows.ts) and the time now: when it runs, where
// it stands, its two weeks in bars, how many it ran this week, and each run's title, time,
// length and who started it. Pure, so each is tested on its own (workflow_words.test.ts).

import { assert } from '../shared/assert'
import type { AgentMessage, AskedItem, ChatItem } from '../shared/board_chat'
import {
  schedule_date_valid,
  schedule_days_valid,
  schedule_ended,
  schedule_minute_read,
  schedule_said,
  zone_local,
  type Schedule,
  type ScheduleDate,
  type Weekday,
} from '../shared/workflow_schedule'
import type { Run, RunBy, Workflow, WorkflowState } from '../shared/workflows'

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
// again once the schedule's last day has passed: "Manual", "Fridays 6 pm", "Ended 31 Jan".
export function when_words(workflow: Workflow, now_ms: number): string {
  const schedule = workflow.schedule
  const stands = schedule_stands(schedule, now_ms)

  if (schedule === null || stands === 'none' || stands === 'off') return 'Manual'

  if (stands === 'ended') return `Ended ${date_said(schedule.until!, now_ms)}`

  return schedule_said(schedule.days, schedule.minute)
}

// A day of the window as the sheet and the lists say it: "31 Jan", and its year where it is not
// this one, "31 Jan 2027".
export function date_said(date: ScheduleDate, now_ms: number): string {
  assert(schedule_date_valid(date), 'a day is named as year, month and day')
  const at_ms = Date.parse(`${date}T12:00:00Z`)
  const year = new Date(now_ms).getFullYear()
  const format = date.startsWith(`${year}-`) ? day_month_utc : day_month_year_utc
  return format.format(at_ms)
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

// A schedule as a choice's hint says it, with the time joined by "at": "Fridays at 6 pm".
export function schedule_hint(days: readonly Weekday[], minute: number): string {
  const said = schedule_said(days, minute)
  return said.replace(/ (\d{1,2}(?::\d{2})? [ap]m)$/u, ' at $1')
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

// A time of day on a twelve hour clock, as the schedule says it: "6 pm", "2:20 pm".
export function clock_said(at_ms: number): string {
  const at = new Date(at_ms)
  const hour = at.getHours()
  const minute = at.getMinutes()
  const twelve = hour % 12 === 0 ? 12 : hour % 12
  const half = hour < 12 ? 'am' : 'pm'
  return minute === 0 ? `${twelve} ${half}` : `${twelve}:${String(minute).padStart(2, '0')} ${half}`
}

// When a run started, under its title: "Today 2:20 pm", "Yesterday 6 pm", "Friday 6 pm",
// "11 Dec".
export function run_when_said(at_ms: number, now_ms: number): string {
  const midnight = new Date(now_ms).setHours(0, 0, 0, 0)

  if (at_ms >= midnight) return `Today ${clock_said(at_ms)}`
  if (at_ms >= midnight - day_ms) return `Yesterday ${clock_said(at_ms)}`
  if (at_ms >= midnight - 6 * day_ms) return `${weekday_format.format(at_ms)} ${clock_said(at_ms)}`

  return date_format.format(at_ms)
}

// How long a run took: "38 s", "4 min", "2 h".
export function took_said(from_ms: number, to_ms: number): string {
  const took = Math.max(0, to_ms - from_ms)

  if (took < minute_ms) return `${Math.max(1, Math.round(took / 1000))} s`
  if (took < hour_ms) return `${Math.round(took / minute_ms)} min`

  return `${Math.round(took / hour_ms)} h`
}

const outcome_words = { done: 'Done', failed: 'Failed', stopped: 'Stopped' } as const

// A run's title: the one its agent gave its answer, else the answer's first line, else how it
// ended. An open run is running.
export function run_title(run: Run): string {
  const outcome = run.outcome

  if (outcome === null) return 'Running'

  if (outcome.title !== null && outcome.title.trim() !== '') return outcome.title.trim()

  const line = outcome.output.split('\n').find((one) => one.trim() !== '')
  const said = line?.replace(/^[#>*\s-]+/u, '').trim() ?? ''
  return said === '' ? outcome_words[outcome.outcome] : [...said].slice(0, 80).join('')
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

export type ScheduleChosen = { readonly days: readonly Weekday[]; readonly minute: number }

// The schedule the When sheet asks for, or what is missing for it, in words.
export function schedule_chosen(
  days: readonly number[],
  time: string,
): ScheduleChosen | { readonly missing: string } {
  const sorted = [...new Set(days)].sort((a, b) => a - b)
  const minute = schedule_minute_read(time)

  if (!schedule_days_valid(sorted)) return { missing: 'Choose at least one day.' }

  if (minute === null) return { missing: 'Choose a time of day.' }

  return { days: sorted, minute }
}

// What Done on the When sheet writes: nothing, the schedule switched on or off with its settings
// kept, or its settings as now set; or what is missing for them, in words.
export type ScheduleWrite =
  | { readonly kind: 'none' }
  | { readonly kind: 'switch'; readonly on: boolean }
  | {
      readonly kind: 'set'
      readonly days: readonly Weekday[]
      readonly minute: number
      readonly from: ScheduleDate | null
      readonly until: ScheduleDate | null
      readonly on: boolean
    }
  | { readonly kind: 'missing'; readonly missing: string }

type Asked = {
  readonly on: boolean
  readonly days: readonly number[]
  readonly time: string
  readonly from: ScheduleDate | null
  readonly until: ScheduleDate | null
}

export function schedule_write(kept: Schedule | null, asked: Asked): ScheduleWrite {
  const chosen = schedule_chosen(asked.days, asked.time)
  const { from, until, on } = asked

  if ('missing' in chosen) {
    if (on) return { kind: 'missing', missing: chosen.missing }

    return kept?.on === true ? { kind: 'switch', on: false } : { kind: 'none' }
  }

  if (from !== null && until !== null && from > until) {
    return { kind: 'missing', missing: 'The first day comes before the last.' }
  }

  const same =
    kept !== null &&
    kept.minute === chosen.minute &&
    kept.days.join() === chosen.days.join() &&
    kept.from === from &&
    kept.until === until

  if (!same)
    return kept === null && !on ? { kind: 'none' } : { kind: 'set', ...chosen, from, until, on }

  return kept.on === on ? { kind: 'none' } : { kind: 'switch', on }
}

// A time of day as the time field holds it, on a 24 hour clock: "09:00".
export function minute_text(minute: number): string {
  assert(Number.isInteger(minute) && minute >= 0 && minute < 24 * 60, 'a time of day')
  const hours = String(Math.floor(minute / 60)).padStart(2, '0')
  return `${hours}:${String(minute % 60).padStart(2, '0')}`
}

// A chat as Edit and Investigate show it: only what is said after they opened it, never a
// workflow's run, so the conversation with the fresh agent starts clean on a busy board.
type Said = {
  readonly items: readonly ChatItem[] | null
  readonly messages: readonly AgentMessage[]
  readonly asked?: readonly AskedItem[]
}

export type ChatSeen = {
  readonly items: ReadonlySet<string>
  readonly answer_seq: number
  readonly asked: ReadonlySet<string>
}

export function chat_seen(chat: Said): ChatSeen {
  assert(chat.items !== null, 'what was there is read once the chat is')
  return {
    items: new Set(chat.items.map((item) => item.id)),
    answer_seq: Math.max(0, ...chat.messages.map((message) => message.answer_seq)),
    asked: new Set((chat.asked ?? []).map((one) => one.id)),
  }
}

export function chat_since<C extends Said>(chat: C, seen: ChatSeen): C {
  const items =
    chat.items?.filter((item) => !seen.items.has(item.id) && item.workflow === undefined) ?? null
  return {
    ...chat,
    items,
    messages: chat.messages.filter((message) => message.answer_seq > seen.answer_seq),
    ...(chat.asked !== undefined && { asked: chat.asked.filter((one) => !seen.asked.has(one.id)) }),
  }
}
