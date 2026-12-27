// How a piece of agent work ended, in one record: derived from a request that has ended, never
// kept beside it as a second copy. The request's own fields (state, stopped, interrupted, its
// message) stay as they are; this reads them. See formal/Workflows.md.
//
// Interrupted counts as failed: stopped means a person chose to end it. An interruption is the
// host's loss, and the work did not finish. Neither starts what follows a workflow.

import { assert } from './assert'
import {
  event_state_terminal,
  message_length_max,
  text_code_points_max,
  work_steps_max,
  work_steps_valid,
  type BoardEvent,
  type WorkStep,
} from './whiteboard'

export const run_outcomes = ['done', 'failed', 'stopped'] as const
export type RunOutcomeKind = (typeof run_outcomes)[number]

// The output a run passes on: the answer's first characters. Its newest steps are its log.
export const run_output_code_points_max = 1000
export const run_steps_max = 12
export const run_title_code_points_max = 80

assert(run_steps_max <= work_steps_max, 'the steps kept are some of those a request keeps')
assert(run_output_code_points_max * 2 <= text_code_points_max, 'what a run passes on leaves room')

export type RunOutcome = {
  readonly outcome: RunOutcomeKind
  readonly title: string | null
  readonly output: string
  readonly steps: readonly WorkStep[]
  readonly ended_at_ms: number
}

export function run_outcome_kind(event: BoardEvent): RunOutcomeKind | null {
  if (!event_state_terminal(event.state)) return null

  if (event.state === 'updated') return 'done'

  assert(!(event.stopped && event.interrupted), 'a request is stopped or interrupted, not both')
  assert(event.state === 'failed', 'an end without an answer failed')
  return event.stopped ? 'stopped' : 'failed'
}

export function clipped(text: string, max: number): string {
  assert(Number.isSafeInteger(max) && max >= 1, 'a cut keeps something')
  const characters = [...text]
  const cut = characters.length <= max ? text : `${characters.slice(0, max - 1).join('')}…`
  assert([...cut].length <= max, 'a cut fits its bound')
  return cut
}

// `now_ms` stands for when it ended where the journal kept no time: an interruption keeps none.
export function run_outcome_of(event: BoardEvent, now_ms: number): RunOutcome | null {
  assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'an end is placed in time')
  const outcome = run_outcome_kind(event)

  if (outcome === null) return null

  const steps = (event.steps ?? []).slice(-run_steps_max)
  const result: RunOutcome = {
    outcome,
    title: event.title === undefined ? null : clipped(event.title, run_title_code_points_max),
    output: clipped(event.message ?? '', run_output_code_points_max),
    steps,
    ended_at_ms: event.answered_at_ms ?? now_ms,
  }
  assert(run_outcome_valid(result), 'a derived outcome is valid')
  return result
}

export function run_outcome_valid(value: unknown): value is RunOutcome {
  const o = value as Partial<RunOutcome> | null

  if (o === null || typeof o !== 'object' || Array.isArray(o)) return false

  const steps = o.steps
  return (
    Object.keys(o).length === 5 &&
    run_outcomes.includes(o.outcome as RunOutcomeKind) &&
    (o.title === null ||
      (typeof o.title === 'string' && [...o.title].length <= run_title_code_points_max)) &&
    typeof o.output === 'string' &&
    [...o.output].length <= run_output_code_points_max &&
    Array.isArray(steps) &&
    steps.length <= run_steps_max &&
    (steps.length === 0 || work_steps_valid(steps)) &&
    steps.every((step) => step.text.length <= message_length_max) &&
    Number.isSafeInteger(o.ended_at_ms) &&
    (o.ended_at_ms as number) >= 0
  )
}
