// An agent's helpers at work. A helper the agent started in the background goes on after the
// agent has answered, so the request it came from has ended: without this, Home shows the agent
// idle while its helpers work. Nothing here is guessed from the agent's words: each program says
// when a helper starts and ends (Claude Code's `background_tasks_changed`, Codex's
// `subAgentActivity`, Antigravity's subagent steps), its bridge says it as Claude's list of the
// tasks running, the host reads that list, and tells the board how many there are.

import { assert } from './assert'
import { latest_text, latest_text_unplain_pattern } from './board_latest'
import type { AgentNow } from './board_agents_now'

export const helpers_max = 64
const helper_text_length_max = 200
const helper_text_hidden =
  /[\s\x00-\x1f\x7f-\x9f\u2028\u2029\p{Bidi_Control}\u{e0000}-\u{e007f}\p{Cs}]+/gu

// One helper at work, as the agent's program names it.
export type Helper = {
  readonly id: string
  readonly text: string
  readonly since_ms: number
}

// What the host tells the board: how many helpers work, the newest's words, since when the
// first began; and whether the agent goes on with their work in a turn of its own, which no
// request of the board's holds.
export type HelpersReport = {
  readonly helpers: number
  readonly text: string
  readonly since_ms: number
  readonly own_turn: boolean
}

export const helpers_none: HelpersReport = { helpers: 0, text: '', since_ms: 0, own_turn: false }

// Claude's tasks of agents: a shell left running in the background is not a helper, and may
// run for as long as the agent listens.
const helper_task = (type: unknown) => typeof type === 'string' && /agent|workflow/u.test(type)

// The helpers in Claude Code's list of the background tasks running, which it prints whole each
// time one starts or ends.
export function helpers_of_tasks(tasks: unknown, now_ms: number): Helper[] {
  assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'helpers are read at a time')

  if (!Array.isArray(tasks)) return []

  const helpers = tasks
    .filter((task): task is Record<string, unknown> => typeof task === 'object' && task !== null)
    .filter((task) => helper_task(task.task_type) && typeof task.task_id === 'string')
    .slice(0, helpers_max)
    .map((task) => ({
      id: String(task.task_id),
      text: typeof task.description === 'string' ? task.description : '',
      since_ms:
        Number.isSafeInteger(task.start_time) && (task.start_time as number) >= 0
          ? Math.min(task.start_time as number, now_ms)
          : now_ms,
    }))
  assert(helpers.length <= helpers_max, 'the helpers are bounded')
  return helpers
}

// The list as Claude Code prints it, for a bridge to say its own program's helpers in.
export function tasks_line(helpers: readonly Helper[]): Record<string, unknown> {
  assert(helpers.length <= helpers_max, 'the helpers are bounded')
  assert(new Set(helpers.map((one) => one.id)).size === helpers.length, 'each helper once')
  const tasks = helpers.map(({ id, text, since_ms }) => ({
    task_id: id,
    task_type: 'local_agent',
    description: text,
    start_time: since_ms,
  }))
  return { type: 'system', subtype: 'background_tasks_changed', tasks }
}

// The report of the helpers at work, and of the agent's own turn when one began at `own_ms`.
export function helpers_report(helpers: readonly Helper[], own_ms: number | null): HelpersReport {
  assert(own_ms === null || (Number.isSafeInteger(own_ms) && own_ms >= 0), 'a turn began')
  const own_turn = own_ms !== null

  if (helpers.length === 0) return { ...helpers_none, since_ms: own_ms ?? 0, own_turn }

  const newest = helpers.reduce((a, b) => (b.since_ms >= a.since_ms ? b : a))
  const report = {
    helpers: helpers.length,
    text: Array.from(newest.text.replace(helper_text_hidden, ' ').trim())
      .slice(0, helper_text_length_max)
      .join(''),
    since_ms: Math.min(...helpers.map((one) => one.since_ms)),
    own_turn,
  }
  assert(helpers_valid(report), 'the report is one the board takes')
  return report
}

export function helpers_valid(value: unknown): value is HelpersReport {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false

  const { helpers, text, since_ms, own_turn } = value as Record<string, unknown>
  assert(typeof value === 'object', 'a report is read from an object')
  return (
    Object.keys(value).length === 4 &&
    Number.isSafeInteger(helpers) &&
    (helpers as number) >= 0 &&
    (helpers as number) <= helpers_max &&
    typeof text === 'string' &&
    Array.from(text).length <= helper_text_length_max &&
    !latest_text_unplain_pattern.test(text) &&
    Number.isSafeInteger(since_ms) &&
    (since_ms as number) >= 0 &&
    typeof own_turn === 'boolean'
  )
}

// Whether the agent is at work beyond any request: a helper of its working, or itself going on
// with what one brought back.
export const helpers_at_work = (report: HelpersReport | null): report is HelpersReport =>
  report !== null && (report.helpers > 0 || report.own_turn)

// What Home says of the agent, in its own voice.
export function helpers_words(report: HelpersReport): string {
  assert(helpers_at_work(report), 'only an agent with work in hand is told of')
  const about = report.text === '' ? '' : `: ${report.text}`
  const said =
    report.helpers === 0
      ? "Going on from my helper's work"
      : report.helpers === 1
        ? `My helper is at work${about}`
        : `My ${report.helpers} helpers are at work${about}`
  const words = latest_text(said)
  assert(words !== '', 'an agent at work says so')
  return words
}

// Whether two reports describe the same activity: a retry does not advance the step.
export function helpers_same(a: HelpersReport | null | undefined, b: HelpersReport): boolean {
  assert(helpers_valid(b), 'a report to compare is valid')
  assert(a == null || helpers_valid(a), 'an earlier report is valid')
  return (
    a != null &&
    a.helpers === b.helpers &&
    a.text === b.text &&
    a.since_ms === b.since_ms &&
    a.own_turn === b.own_turn
  )
}

// An agent as Home shows it: one idle by its requests is at work while its helpers are. One
// that asks the person, or works on a request, says so already.
export function agent_with_helpers(
  agent: AgentNow,
  report: HelpersReport | null,
  step_ms?: number,
): AgentNow {
  if (agent.state !== 'idle' || !helpers_at_work(report)) return agent

  assert(helpers_valid(report), 'a report the board took')
  const at_ms = step_ms ?? report.since_ms
  assert(Number.isSafeInteger(at_ms) && at_ms >= 0, 'a step is a time')
  const working = {
    ...agent,
    state: 'working' as const,
    text: helpers_words(report),
    since_ms: report.since_ms,
    step_ms: at_ms,
  }
  assert(working.board === agent.board && working.id === agent.id, 'the same agent')
  return working
}

assert(helpers_valid(helpers_none), 'a report of no helpers is one the board takes')
assert(!helpers_at_work(helpers_none), 'no helpers and no turn is no work')
