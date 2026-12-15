// What the Workflows tab and a workflow's sheet say of the workflows and their runs, worked out
// from the state the computer keeps (shared/workflows.ts) and the time now: its trigger in
// words, where it stands, its two weeks in bars, how many it ran this week, and each run's
// title, time and length. Pure, so each is tested on its own (workflow_words.test.ts).

import { assert } from '../shared/assert'
import type { AgentMessage, AskedItem, ChatItem } from '../shared/board_chat'
import {
  schedule_days_valid,
  schedule_minute_read,
  schedule_said,
  type Weekday,
} from '../shared/workflow_schedule'
import {
  workflow_above,
  workflow_chain_max,
  type Run,
  type Workflow,
  type WorkflowState,
} from '../shared/workflows'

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

// The trigger in words, as the list and the When row say it.
export function when_words(workflow: Workflow, state: WorkflowState): string {
  const trigger = workflow.trigger

  if (trigger.kind === 'manual') return 'Manual'

  if (trigger.kind === 'schedule') return schedule_said(trigger.days, trigger.minute)

  const up = state.workflows.find((one) => one.id === trigger.workflow)
  return up === undefined ? 'After a workflow that is gone' : `After ${up.name}`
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
  | { readonly kind: 'paused' }
  | { readonly kind: 'failed'; readonly words: string }
  | { readonly kind: 'done'; readonly words: string }
  | { readonly kind: 'none' }

// Where a workflow stands, as its row says under its name: running while a run is open, paused,
// failed when its last run did, else what its last run did and when.
export function standing(workflow: Workflow, runs: readonly Run[], now_ms: number): Standing {
  if (run_open(runs) !== null) return { kind: 'running' }

  if (!workflow.active) return { kind: 'paused' }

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

// The workflows a chain holds, in order: those above this one, farthest first, this one, then
// those that follow it, as deep as a chain goes. Empty for a workflow in no chain.
export function chain_of(state: WorkflowState, id: string): Workflow[] {
  const known = (one: string) => state.workflows.find((w) => w.id === one)
  const above = workflow_above(state, id)
    .map(known)
    .filter((w): w is Workflow => w !== undefined)
    .reverse()
  const below: Workflow[] = []
  let level = [id]

  for (let depth = 0; depth < workflow_chain_max && level.length > 0; depth++) {
    const next = state.workflows.filter(
      (w) => w.trigger.kind === 'after' && level.includes(w.trigger.workflow),
    )
    below.push(...next.filter((w) => !below.includes(w)))
    level = next.map((w) => w.id)
  }

  const self = known(id)

  if (self === undefined || (above.length === 0 && below.length === 0)) return []

  return [...above, self, ...below]
}

// The workflows this one may follow: any other, but those that follow it.
export function followable(state: WorkflowState, id: string): Workflow[] {
  return state.workflows.filter((w) => w.id !== id && !workflow_above(state, w.id).includes(id))
}

export type WhenChoice = 'manual' | 'schedule' | 'after'

export type TriggerChosen =
  | { readonly kind: 'manual' }
  | { readonly kind: 'after'; readonly workflow: string }
  | { readonly kind: 'schedule'; readonly days: readonly Weekday[]; readonly minute: number }

// The trigger the When sheet asks for, or what is missing for it, in words.
export function trigger_chosen(
  choice: WhenChoice,
  days: readonly number[],
  time: string,
  after: string | null,
): TriggerChosen | { readonly missing: string } {
  if (choice === 'manual') return { kind: 'manual' }

  if (choice === 'after') {
    return after === null
      ? { missing: 'Choose the workflow it follows.' }
      : { kind: 'after', workflow: after }
  }

  const sorted = [...new Set(days)].sort((a, b) => a - b)
  const minute = schedule_minute_read(time)

  if (!schedule_days_valid(sorted)) return { missing: 'Choose at least one day.' }

  if (minute === null) return { missing: 'Choose a time of day.' }

  return { kind: 'schedule', days: sorted, minute }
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
