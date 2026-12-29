import { board_home_set } from './board_home_open'
import { chat_pin_clear } from './chat_pin'
import { mark_set } from './device_marks'
import { assert } from '../shared/assert'
import type { Role } from '../shared/constants'
import { member_label_valid } from '../shared/board_member'
import { page_id_pattern } from '../shared/take'
import type { AgentNow } from '../shared/board_agents_now'

type Store = Pick<Storage, 'setItem'>

export const lane_key = (session: string) => `tldraw-sync.chat.lane.${session}`
export const chat_view_key = (role: Role) => `tldraw-sync.view.${role}`

export function agent_place_keep(
  role: Role,
  board: string,
  page: string | null,
  lane: string,
  storage: () => Store | null = () => window.localStorage,
): void {
  assert(member_label_valid(lane), 'an agent’s chat is kept by its name')
  assert(page === null || page_id_pattern.test(page), 'a page is kept by its id')

  mark_set(lane_key(board), lane, storage)

  mark_set(chat_view_key(role), 'chat', storage)
}

type LaneAsked = (session: string, lane: string) => void
type PageTurned = (session: string, page: string) => void

const lanes_asked = new Set<LaneAsked>()
const pages_turned = new Set<PageTurned>()

export function lane_ask(session: string, lane: string): void {
  assert(lane.length > 0, 'a chat is asked for by its name')
  for (const listener of lanes_asked) listener(session, lane)
}

export function on_lane_ask(listener: LaneAsked): () => void {
  lanes_asked.add(listener)
  return () => lanes_asked.delete(listener)
}

export function page_turned_by_hand(session: string, page: string): void {
  assert(page.length > 0, 'a page is turned to by its id')
  for (const listener of pages_turned) listener(session, page)
}

export function on_page_turned(listener: PageTurned): () => void {
  pages_turned.add(listener)
  return () => pages_turned.delete(listener)
}

export function agent_open(agent: AgentNow, choose: (board: string) => void): void {
  assert(agent.name.length > 0, 'an agent has a name')
  chat_pin_clear()
  agent_place_keep('draw', agent.board, agent.page, agent.name)
  choose(agent.board)
  board_home_set(null)
}
