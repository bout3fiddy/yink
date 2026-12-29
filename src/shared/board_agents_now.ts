// What each agent is doing now, across every board, for the screen a person starts from: who is
// asking the person something, who is at work and on what, and who is idle. Only agents that
// are there are told of: one that went away in the middle of a request is not at work, whatever
// it said last. What an agent is doing is said in its own latest words, one short line.

import { assert } from './assert'
import { latest_text, latest_text_length_max, latest_text_unplain_pattern } from './board_latest'
import {
  chats_by_id,
  member_chat,
  member_id_valid,
  member_label_valid,
  member_valid,
  type BoardMember,
} from './board_member'
import { board_id_pattern } from './board_session'
import { board_sessions_count_max } from './constants'
import { page_name_clean } from './page_name'
import { page_id_pattern } from './take'

// A screen shows the busy ones and folds the rest: more than this is no list to read.
export const agents_now_max = 64
export const agent_states = ['asks', 'working', 'idle'] as const
export type AgentState = (typeof agent_states)[number]

export type AgentNow = {
  readonly board: string
  readonly id: string
  readonly name: string
  readonly chat?: string
  readonly state: AgentState

  // The question it asks, or what it says it is doing; none when idle.
  readonly text: string

  // The page it last worked on: where its answer drew, else where it was asked. Its name only
  // while it works there.
  readonly page: string | null
  readonly page_name: string | null

  // When the request it works on was sent; 0 when idle.
  readonly since_ms: number

  // When it last said what it was doing, a step or the request itself; 0 when idle. An agent
  // whose last step is long past may be stuck (agent_pace).
  readonly step_ms: number
}

// A request as the journal keeps it, as far as this reads it.
export type AgentAsked = {
  readonly state: string
  readonly created_at_ms: number
  readonly unpolled?: boolean
  readonly claim?: {
    readonly id: string
    readonly label?: string
    readonly chat?: string
  }
  readonly message?: string
  readonly question?: { readonly text: string; readonly chosen?: number }
  readonly steps?: readonly {
    readonly text: string
    readonly at_ms?: number
  }[]
  readonly page?: string
  readonly page_name?: string
  readonly canvas_page?: string
}

const idle = (board: string, member: BoardMember, page: string | null): AgentNow => ({
  board,
  id: member.id,
  name: member.label,
  chat: member_chat(member),
  state: 'idle',
  text: '',
  page,
  page_name: null,
  since_ms: 0,
  step_ms: 0,
})

// Whose a request is: nobody's until it is read, and the board's first agent's when it was
// read before requests named who took them.
const holder = (event: AgentAsked) => (event.unpolled ? null : (event.claim?.id ?? 'initial'))

// The page an agent last worked on, of the requests it took: an agent pressed anywhere opens
// its board there (agent_pages.ts).
function page_last(events: readonly AgentAsked[], member: string): string | null {
  assert(member.length > 0, 'an agent is named by its id')
  const worked = events.filter((e) => holder(e) === member && (e.canvas_page ?? e.page))
  const page = worked.at(-1)?.canvas_page ?? worked.at(-1)?.page ?? null
  assert(worked.length <= events.length, 'only requests of the board are read')
  return page !== null && page_id_pattern.test(page) ? page : null
}

// The agents of one board that are there (`present`), each with the request it has in hand, if
// any: the newest it claimed that has not ended.
function members_read(
  members: readonly BoardMember[],
  events: readonly AgentAsked[],
): readonly BoardMember[] {
  const heard: BoardMember[] = []
  for (const event of events) {
    const claim = event.claim
    if (claim !== undefined && member_valid(claim)) heard.push(claim)
  }
  const read = chats_by_id([...heard, ...members])
  const resolved = members.map(read)
  assert(heard.length <= events.length, 'a claim is heard once')
  assert(resolved.length === members.length, 'every agent is read')
  return resolved
}

export function board_agents_now(
  board: string,
  members: readonly BoardMember[],
  present: (member: string) => boolean,
  events: readonly AgentAsked[],
): readonly AgentNow[] {
  assert(board_id_pattern.test(board), 'the agents are of a board')
  const agents = members_read(members, events)
    .filter((member) => present(member.id))
    .map((member) => {
      const held = events.filter((e) => e.state === 'working' && holder(e) === member.id).at(-1)
      const page = page_last(events, member.id)

      if (held === undefined) return idle(board, member, page)

      const asks = held.question !== undefined && held.question.chosen === undefined
      const doing = held.steps?.at(-1)?.text ?? held.message ?? ''
      return {
        ...idle(board, member, page),
        state: asks ? ('asks' as const) : ('working' as const),
        text: latest_text(asks ? held.question!.text : doing),
        page: held.page ?? page,
        page_name: held.page === undefined ? null : (held.page_name ?? null),
        since_ms: Math.max(0, Math.trunc(held.created_at_ms)),
        step_ms: Math.max(0, Math.trunc(held.steps?.at(-1)?.at_ms ?? held.created_at_ms)),
      }
    })
  assert(agents.length <= members.length, 'only members are told of')
  assert(agents.every(agent_valid), 'an agent told of here is one a page accepts')
  return agents
}

const rank = (agent: AgentNow) => agent_states.indexOf(agent.state)

// Every board's agents together: whoever asks the person first, then those at work, the
// longest at it first, then the idle; and no more than a screen lists.
export function agents_now_merge(agents: readonly AgentNow[]): readonly AgentNow[] {
  const ordered = [...agents].sort((a, b) => rank(a) - rank(b) || a.since_ms - b.since_ms)
  const shown = ordered.slice(0, agents_now_max)
  assert(shown.length <= agents_now_max, 'the agents told of are bounded')
  assert(agents_now_valid(shown), 'what is sent is what a page accepts')
  return shown
}

const agent_valid = (value: unknown): value is AgentNow => {
  const agent = value as Partial<AgentNow> | null
  return (
    !!agent &&
    typeof agent === 'object' &&
    typeof agent.board === 'string' &&
    board_id_pattern.test(agent.board) &&
    member_id_valid(agent.id) &&
    member_label_valid(agent.name) &&
    (agent.chat === undefined || member_id_valid(agent.chat)) &&
    agent_states.includes(agent.state as AgentState) &&
    typeof agent.text === 'string' &&
    agent.text.length <= 4 * latest_text_length_max &&
    !agent.text.includes('\n') &&
    !latest_text_unplain_pattern.test(agent.text) &&
    (agent.page === null || (typeof agent.page === 'string' && page_id_pattern.test(agent.page))) &&
    (agent.page_name === null ||
      (agent.page !== null &&
        typeof agent.page_name === 'string' &&
        page_name_clean(agent.page_name) === agent.page_name)) &&
    Number.isSafeInteger(agent.since_ms) &&
    agent.since_ms! >= 0 &&
    Number.isSafeInteger(agent.step_ms) &&
    agent.step_ms! >= 0
  )
}

// Read by the page from the network: checked whole before any of it is shown.
export function agents_now_valid(value: unknown): value is readonly AgentNow[] {
  if (!Array.isArray(value) || value.length > agents_now_max) return false

  assert(agents_now_max <= board_sessions_count_max * 8, 'the bound is of the boards listed')
  const names = value.map((agent: AgentNow) => `${agent?.board} ${agent?.id}`)
  return value.every(agent_valid) && new Set(names).size === names.length
}

// How an agent at work stands by its last step: at work, or quiet so long it may be stuck.
// Nothing tells a stalled agent from a busy one but time, so time is what is said.
export const agent_quiet_ms = 15 * 60_000
export type AgentPace = 'working' | 'quiet'

export function agent_pace(agent: Pick<AgentNow, 'state' | 'step_ms'>, now_ms: number): AgentPace {
  assert(Number.isFinite(now_ms), 'now is a time')
  const quiet =
    agent.state === 'working' && agent.step_ms > 0 && now_ms - agent.step_ms >= agent_quiet_ms
  return quiet ? 'quiet' : 'working'
}
