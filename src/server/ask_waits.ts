// Whether two agents would wait on each other. An agent that asks another usually waits for the
// answer inside its turn (whiteboard-ask --wait), and its host holds any other agent's question
// until that turn ends. So when an agent asks back one whose question it holds, ask by ask, each
// holds the other's question while it waits for its own: neither works until a wait runs out, up
// to ten minutes. Such an ask is refused, and the asker answers the question it holds first,
// from what it has. Whether the one asked waits cannot be told from the board (its turn may be
// for a message of its host's own), so one that asked and did not wait is refused as well. The
// forwarding limit applies to a single question. Independent questions can form longer chains.

import { assert } from '../shared/assert'
import { board_sessions_count_max } from '../shared/constants'
import { events_count_max, type Asked } from '../shared/whiteboard'

// An agent, as the board it is on and its member id there.
export type AgentPlace = { readonly board: string; readonly member: string }

// What an agent is to answer on its board, taken or not yet: only who asked each is read.
export type Holding = (place: AgentPlace) => readonly { readonly asked?: Asked }[]

const same = (a: AgentPlace, b: AgentPlace) => a.board === b.board && a.member === b.member

export function ask_waits_on_asker(asker: AgentPlace, asked: AgentPlace, held: Holding): boolean {
  assert(!same(asker, asked), 'an agent asks another')
  assert(asker.board !== '' && asked.board !== '', 'each agent is of a board')
  // Every new place after the first comes from a distinct open journal entry.
  const limit = 1 + board_sessions_count_max * events_count_max
  const queue = [asker]
  const seen = new Set([asker.board + ':' + asker.member])

  for (let i = 0; i < queue.length; i++) {
    const place = queue[i]!

    for (const { asked: by } of held(place)) {
      if (by === undefined) continue

      const above = { board: by.board ?? place.board, member: by.by.id }

      if (same(above, asked)) return true

      const key = above.board + ':' + above.member

      if (seen.has(key)) continue

      seen.add(key)
      queue.push(above)
      assert(queue.length <= limit, 'each additional agent has a request on a board')
    }
  }

  assert(seen.size === queue.length, 'every agent in the chain was checked once')
  return false
}
