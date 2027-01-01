import { type AgentGauges, gauges_valid } from '../shared/agent_gauges'
import { effort_valid, model_pattern, type Effort } from '../shared/agent_models'
import { assert } from '../shared/assert'
import { member_id_valid } from '../shared/board_member'

export type Kept = { read: () => string | null; write: (text: string) => void }
export type AtWorkKept = { agent: string; model?: string; effort?: Effort }
type Boards<T> = Map<string, Map<string, T>>

export const kept_text_max = 256 * 1024
const agent_name_max = 64

export function kept_read(kept: Kept | undefined) {
  const at_work: Boards<AtWorkKept> = new Map()
  const gauges: Boards<AgentGauges> = new Map()
  let value: unknown = null

  try {
    const text = kept?.read() ?? null
    value = text === null ? null : JSON.parse(text)
  } catch {
    value = null
  }

  const { work, gauged } = (typeof value === 'object' && value !== null ? value : {}) as Record<
    string,
    unknown
  >
  boards_read(work, at_work_valid, at_work)
  boards_read(gauged, gauges_valid, gauges)
  assert(
    [...at_work.values()].every((board) => [...board.values()].every(at_work_valid)),
    'what was kept is whole',
  )
  assert(
    [...gauges.values()].every((board) => [...board.values()].every(gauges_valid)),
    'what was kept is whole',
  )
  return { at_work, gauges }
}

const kept_session_key_pattern = /^[A-Za-z0-9_]{1,64}$/
const kept_legacy_key_pattern = /^[0-9a-f]{1,64}$/
const kept_member_key = (key: string): boolean =>
  member_id_valid(key) || kept_legacy_key_pattern.test(key)

export const kept_whole = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length === 0 || !keys.every((key) => key === 'work' || key === 'gauged')) return false
  return (record.work === undefined || boards_whole(record.work, at_work_valid)) &&
    (record.gauged === undefined || boards_whole(record.gauged, gauges_valid))
}

const boards_whole = (value: unknown, valid: (one: unknown) => boolean): boolean => {
  assert(typeof valid === 'function', 'a kept entry is checked by its validator')
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false

  for (const [session, board] of Object.entries(value)) {
    if (!kept_session_key_pattern.test(session)) return false
    if (typeof board !== 'object' || board === null || Array.isArray(board)) return false
    const members = Object.entries(board)
    if (members.length === 0) return false
    for (const [member, one] of members) {
      if (!kept_member_key(member) || !valid(one)) return false
    }
  }

  return true
}

function boards_read<T>(value: unknown, valid: (one: unknown) => one is T, into: Boards<T>) {
  if (typeof value !== 'object' || value === null) return

  for (const [session, board] of Object.entries(value)) {
    if (typeof board !== 'object' || board === null) continue
    const members = Object.entries(board).filter(
      ([id, one]) => kept_member_key(id) && valid(one),
    )
    if (members.length > 0) into.set(session, new Map(members as [string, T][]))
  }

  assert(
    [...into.values()].every((board) => board.size > 0),
    'no empty board is read',
  )

  assert(into.size <= Object.keys(value).length, 'only boards kept are read')
}

const at_work_valid = (value: unknown): value is AtWorkKept => {
  const work = value as Partial<AtWorkKept> | null
  return (
    typeof work?.agent === 'string' &&
    work.agent.length > 0 &&
    work.agent.length <= agent_name_max &&
    (work.model === undefined ||
      (typeof work.model === 'string' && model_pattern.test(work.model))) &&
    (work.effort === undefined || effort_valid(work.effort))
  )
}

export function kept_write(
  kept: Kept | undefined,
  at_work: Boards<AtWorkKept & { wanted?: unknown }>,
  gauges: Boards<AgentGauges>,
) {
  if (kept === undefined) return

  const work = boards_text(at_work, ({ agent, model, effort }) => ({ agent, model, effort }))
  const gauged = boards_text(gauges, (one) => one)
  const text = JSON.stringify({ work, gauged })
  assert(text.length > 0, 'what is kept is said')
  assert(Object.keys(work).length <= at_work.size, 'only boards known are kept')

  if (text.length > kept_text_max) return

  let held: string | null = null
  try {
    held = kept.read()
  } catch {
    held = null
  }
  if (held === text) return

  try {
    kept.write(text)
  } catch {
  }
}

const boards_text = <T, U>(boards: Boards<T>, said: (one: T) => U) => {
  const text: Record<string, Record<string, U>> = {}

  for (const [session, board] of boards) {
    if (board.size === 0) continue
    text[session] = Object.fromEntries([...board].map(([id, one]) => [id, said(one)]))
  }

  assert(Object.keys(text).length <= boards.size, 'only boards known are kept')
  return text
}
