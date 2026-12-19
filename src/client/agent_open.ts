// An agent pressed anywhere opens its board on the page it last worked on, with its chat open
// (one working on an ask opens that ask's panel on Home, and its Open in chat goes there too);
// and on the board, the chat and the page in front keep to one agent (shared/agent_pages.ts).
// From Home, before the board is chosen, this device keeps the page, the chat and that the chat
// is open, as another device's choice is kept before it is followed (follow_bindings.ts): the
// board then opens there, and tells the other devices so as it is chosen. On the board, the
// chat and a page turned by hand tell each other here.

import { board_home_set } from './board_home_open'
import { assert } from '../shared/assert'
import type { Role } from '../shared/constants'
import { member_label_valid } from '../shared/board_member'
import { page_id_pattern } from '../shared/take'
import type { AgentNow } from '../shared/board_agents_now'
import { page_key } from './board_pages'

type Store = Pick<Storage, 'setItem'>

export const lane_key = (session: string) => `tldraw-sync.chat.lane.${session}`
export const chat_view_key = (role: Role) => `tldraw-sync.view.${role}`

// Kept for the board about to open: its page, when the agent worked on one, its chat, and the
// chat open. Storage that refuses leaves the board to open as it would have.
export function agent_place_keep(
  role: Role,
  board: string,
  page: string | null,
  lane: string,
  storage: () => Store | null = () => window.localStorage,
): void {
  assert(member_label_valid(lane), 'an agent’s chat is kept by its name')
  assert(page === null || page_id_pattern.test(page), 'a page is kept by its id')

  try {
    const store = storage()

    if (page !== null) store?.setItem(page_key(board), page)

    store?.setItem(lane_key(board), lane)
    store?.setItem(chat_view_key(role), 'chat')
  } catch {
    // The board opens where this device last was.
  }
}

type LaneAsked = (session: string, lane: string) => void
type PageTurned = (session: string, page: string) => void

const lanes_asked = new Set<LaneAsked>()
const pages_turned = new Set<PageTurned>()

// An agent pressed on the board, as on its home: its chat comes on screen, and the canvas turns
// to its page.
export function lane_ask(session: string, lane: string): void {
  assert(lane.length > 0, 'a chat is asked for by its name')
  for (const listener of lanes_asked) listener(session, lane)
}

export function on_lane_ask(listener: LaneAsked): () => void {
  lanes_asked.add(listener)
  return () => lanes_asked.delete(listener)
}

// A page the person turned to by hand: the chat turns to the agent that worked there last.
export function page_turned_by_hand(session: string, page: string): void {
  assert(page.length > 0, 'a page is turned to by its id')
  for (const listener of pages_turned) listener(session, page)
}

export function on_page_turned(listener: PageTurned): () => void {
  pages_turned.add(listener)
  return () => pages_turned.delete(listener)
}

// An agent with no ask pressed on Home or a project's page: its board opens on its page, its
// chat open.
export function agent_open(agent: AgentNow, choose: (board: string) => void): void {
  assert(agent.name.length > 0, 'an agent has a name')
  agent_place_keep('draw', agent.board, agent.page, agent.name)
  choose(agent.board)
  board_home_set(null)
}
