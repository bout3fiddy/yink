// An agent that finds work belonging on another board offers, in its answer, to start an agent
// there (client/visual_start.tsx). The person's press starts it and hands it the task
// (server/starts.ts), and the offer then says how that goes, on every device. An offer is named
// by the board and the answer it is in, and its part there.

import { assert } from './assert'
import { effort_valid, model_pattern, type Effort } from './agent_models'
import { member_label_valid } from './board_member'
import { board_id_pattern } from './board_session'
import { request_text_valid } from './whiteboard'

export const path_starts = '/api/starts'
export const starts_max = 64
export const start_title_max = 80
export const start_task_max = 600
export const start_key_max = 200
export const starts_body_bytes_max = 8 * 1024

export type StartAsk = {
  readonly key: string
  readonly from: string
  readonly board: string
  readonly title: string
  readonly task: string
  readonly agent?: string
  readonly model?: string
  readonly effort?: Effort
}

export const start_phases = [
  'starting', 'waiting', 'working', 'asking', 'done', 'stopped', 'failed',
] as const
export type StartPhase = (typeof start_phases)[number]

// How a start goes. `failed` is one no agent came for: it can be pressed again. `stopped` is
// work that ended without an answer. `said` names the answer, once there is one.
export type StartShown = {
  readonly key: string
  readonly from: string
  readonly board: string
  readonly phase: StartPhase
  readonly who: string | null
  readonly said: string | null
}

// Every start kept, and what each listed board is called.
export type StartsShown = {
  readonly starts: readonly StartShown[]
  readonly boards: Readonly<Record<string, string>>
}

// Words for an agent are what a request may hold, so the board can hand over any it took.
const words = (value: unknown, max: number): value is string =>
  request_text_valid(value) && value.trim() !== '' && value.length <= max
const line = (value: unknown, max: number): value is string =>
  words(value, max) && !/[\n\t]/u.test(value)
const board = (value: unknown): value is string =>
  typeof value === 'string' && board_id_pattern.test(value)
const maybe = (value: unknown, valid: (value: unknown) => boolean) =>
  value === undefined || valid(value)

const ask_fields = ['key', 'from', 'board', 'title', 'task', 'agent', 'model', 'effort']

export const start_key_valid = (value: unknown): value is string => line(value, start_key_max)

export function start_ask_valid(value: unknown): value is StartAsk {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false

  const ask = value as Record<string, unknown>
  assert(ask_fields.length === 8, 'an offer is known by all its fields')
  const model = (one: unknown) => typeof one === 'string' && model_pattern.test(one)
  return Object.keys(ask).every((field) => ask_fields.includes(field)) &&
    start_key_valid(ask.key) && board(ask.from) && board(ask.board) &&
    line(ask.title, start_title_max) && words(ask.task, start_task_max) &&
    maybe(ask.agent, member_label_valid) && maybe(ask.model, model) &&
    maybe(ask.effort, effort_valid)
}

function start_shown_valid(value: unknown): value is StartShown {
  if (typeof value !== 'object' || value === null) return false

  const one = value as Record<string, unknown>
  assert(start_phases.length > 0, 'a start stands somewhere')
  return start_key_valid(one.key) && board(one.from) && board(one.board) &&
    start_phases.some((phase) => phase === one.phase) &&
    (one.who === null || member_label_valid(one.who)) &&
    (one.said === null || typeof one.said === 'string')
}

export function starts_parse(text: string): StartsShown | null {
  try {
    const value = JSON.parse(text) as { starts?: unknown; boards?: unknown }
    const { starts, boards } = value

    if (!Array.isArray(starts) || starts.length > starts_max) return null
    if (!starts.every(start_shown_valid)) return null
    if (typeof boards !== 'object' || boards === null || Array.isArray(boards)) return null
    if (!Object.values(boards).every((name) => typeof name === 'string')) return null

    assert(starts.every((one) => start_key_valid(one.key)), 'a start read is named')
    assert(starts.length <= starts_max, 'the starts read are few')
    return { starts, boards: boards as Record<string, string> }
  } catch {
    return null
  }
}
