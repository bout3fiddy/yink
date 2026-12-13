// Home, the rail and canvas marks read the board list. Inside a chat the held read gives
// the same information immediately, even when nobody sent a message.
import { createContext, useContext } from 'react'
import { agents_shown_max } from '../shared/addressed'
import type { AgentPresence } from '../shared/board_chat'
import { board_sessions_count_max } from '../shared/constants'
import { member_label_valid } from '../shared/board_member'

export const agent_names_valid = (
  list: unknown,
  max = agents_shown_max,
): list is readonly string[] =>
  Array.isArray(list) && list.length <= max && list.every(member_label_valid)

export function presence_valid(value: unknown, max = agents_shown_max): value is AgentPresence {
  const here = value as Partial<AgentPresence> | null
  const listening = here?.listening
  if (!agent_names_valid(listening, max)) return false

  const sleeping = here?.sleeping
  if (sleeping === undefined) return true
  return (
    agent_names_valid(sleeping, max) &&
    new Set(sleeping).size === sleeping.length &&
    sleeping.every((name) => listening.includes(name))
  )
}

export type BoardPresence = Readonly<Record<string, AgentPresence>>

export function presence_read(value: unknown, boards: Set<string>): BoardPresence {
  const result: Record<string, AgentPresence> = {}
  if (!value || typeof value !== 'object') return result

  for (const board of boards) {
    const one = (value as Record<string, unknown>)[board]
    if (presence_valid(one, board_sessions_count_max)) result[board] = one
  }
  return result
}

export function all_sleeping(here?: AgentPresence): boolean {
  return !!here?.listening.length && here.sleeping?.length === here.listening.length
}

export const BoardAgents = createContext<BoardPresence>({})
export const Here = createContext<AgentPresence | undefined>(undefined)

// The names each board's agents are drawn by, in the order they joined, as the board list tells
// them: where boards meet, an agent's colour and creature are the ones its board's chat gives
// it. A board with one agent is not named, as one alone takes the first place.
export type BoardsNamed = Readonly<Record<string, readonly string[]>>

export function named_read(value: unknown, boards: Set<string>): BoardsNamed {
  const result: Record<string, readonly string[]> = {}
  if (!value || typeof value !== 'object') return result

  for (const board of boards) {
    const names = (value as Record<string, unknown>)[board]
    if (agent_names_valid(names)) result[board] = names
  }
  return result
}

export const Named = createContext<BoardsNamed>({})

// A board's agents, for the colour and creature of one of them; none for no board.
export function use_named(board: string | null): readonly string[] {
  const named = useContext(Named)
  return board === null ? [] : (named[board] ?? [])
}

export function use_agent_status(name?: string | null, board?: string | null) {
  const boards = useContext(BoardAgents)
  const current = useContext(Here)
  const here = board === undefined ? current : board === null ? undefined : boards[board]
  if (!name || !here?.listening.includes(name)) return undefined
  return here.sleeping?.includes(name) ? 'sleeping' : 'awake'
}
