import { assert } from './assert'
import { effort_valid, model_pattern, type Effort } from './agent_models'
import { member_label_valid } from './board_member'
import { board_id_pattern, text_shows_words } from './board_session'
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

export type StartShown = {
  readonly key: string
  readonly from: string
  readonly board: string
  readonly title: string
  readonly task: string
  readonly agent?: string
  readonly model?: string
  readonly effort?: Effort
  readonly phase: StartPhase
  readonly who: string | null
  readonly said: string | null
}

export type StartsShown = {
  readonly starts: readonly StartShown[]
  readonly boards: Readonly<Record<string, string>>
}

const words = (value: unknown, max: number): value is string =>
  request_text_valid(value) && text_shows_words(value) && value.length <= max
const line = (value: unknown, max: number): value is string =>
  words(value, max) && !/[\n\t]/u.test(value)
const board = (value: unknown): value is string =>
  typeof value === 'string' && board_id_pattern.test(value)
const maybe = (value: unknown, valid: (value: unknown) => boolean) =>
  value === undefined || valid(value)

const ask_fields = ['key', 'from', 'board', 'title', 'task', 'agent', 'model', 'effort']
const model_valid = (value: unknown) => typeof value === 'string' && model_pattern.test(value)

export const start_key_valid = (value: unknown): value is string => line(value, start_key_max)

export const start_ask_same = (a: StartAsk, b: StartAsk): boolean =>
  a.key === b.key && a.from === b.from && a.board === b.board &&
  a.title === b.title && a.task === b.task && a.agent === b.agent &&
  a.model === b.model && a.effort === b.effort

export function start_ask_valid(value: unknown): value is StartAsk {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false

  const ask = value as Record<string, unknown>
  assert(ask_fields.length === 8, 'an offer is known by all its fields')
  return Object.keys(ask).every((field) => ask_fields.includes(field)) &&
    start_key_valid(ask.key) && board(ask.from) && board(ask.board) &&
    line(ask.title, start_title_max) && words(ask.task, start_task_max) &&
    maybe(ask.agent, member_label_valid) && maybe(ask.model, model_valid) &&
    maybe(ask.effort, effort_valid)
}

function start_shown_valid(value: unknown): value is StartShown {
  if (typeof value !== 'object' || value === null) return false

  const one = value as Record<string, unknown>
  assert(start_phases.length > 0, 'a start stands somewhere')
  return start_key_valid(one.key) && board(one.from) && board(one.board) &&
    line(one.title, start_title_max) && words(one.task, start_task_max) &&
    maybe(one.agent, member_label_valid) && maybe(one.model, model_valid) &&
    maybe(one.effort, effort_valid) &&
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
