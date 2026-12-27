// What working agents said of themselves (their model, level and gauges) outlives the board: one
// that restarts shows each agent's sheet at once, not only when that agent next speaks. It is
// only ever shown, so a kept file that cannot be read is forgotten, never a reason not to start.

import { type AgentGauges, gauges_valid } from '../shared/agent_gauges'
import { effort_valid, model_pattern, type Effort } from '../shared/agent_models'
import { assert } from '../shared/assert'
import { member_id_valid } from '../shared/board_member'

export type Kept = { read: () => string | null; write: (text: string) => void }
export type AtWorkKept = { agent: string; model?: string; effort?: Effort }
type Boards<T> = Map<string, Map<string, T>>

// Well under the 512 KiB the file may hold: 64 boards of a few agents take a few KiB.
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

function boards_read<T>(value: unknown, valid: (one: unknown) => one is T, into: Boards<T>) {
  if (typeof value !== 'object' || value === null) return

  for (const [session, board] of Object.entries(value)) {
    if (typeof board !== 'object' || board === null) continue
    const members = Object.entries(board).filter(([id, one]) => member_id_valid(id) && valid(one))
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

// Everything known is written whole, when an agent says something new of itself. A level the
// person chose and the agent has not yet taken up is not kept: they choose it again.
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

  // An agent says its model, its level and its gauges again each time it listens. While the
  // store holds this exact text already there is nothing new to show after a restart, so the
  // file is left as it is instead of committing the same words anew. A store that cannot be
  // read is written to all the same: whether the write worked is the write's own answer.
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
    // Kept only to be shown after a restart: the board goes on, and says it again next time.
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
