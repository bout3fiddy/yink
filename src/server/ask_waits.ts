// Whether two agents would wait on each other. An agent that asks another usually waits for the
// answer inside its turn (whiteboard-ask --wait), and its host holds any other agent's question
// until that turn ends. So when an agent asks back one whose question it holds, ask by ask, each
// holds the other's question while it waits for its own: neither works until a wait runs out, up
// to ten minutes. Such an ask is refused, and the asker answers the question it holds first,
// from what it has. Whether the one asked waits cannot be told from the board (its turn may be
// for a message of its host's own), so one that asked and did not wait is refused as well. The
// chain is short (asked_hops_max), so the walk is too.

import { assert } from '../shared/assert'
import { asked_hops_max, type Asked } from '../shared/whiteboard'

// An agent, as the board it is on and its member id there.
export type AgentPlace = { readonly board: string; readonly member: string }

// What an agent is to answer on its board, taken or not yet: only who asked each is read.
export type Holding = (place: AgentPlace) => readonly { readonly asked?: Asked }[]

const same = (a: AgentPlace, b: AgentPlace) => a.board === b.board && a.member === b.member

export function ask_waits_on_asker(asker: AgentPlace, asked: AgentPlace, held: Holding): boolean {
  assert(!same(asker, asked), 'an agent asks another')
  assert(asker.board !== '' && asked.board !== '', 'each agent is of a board')
  let frontier: AgentPlace[] = [asker]
  const seen: AgentPlace[] = [asker]

  // Up the chain: who asked what the asker holds, who asked what they hold, and so on.
  for (let hop = 0; hop < asked_hops_max && frontier.length > 0; hop++) {
    const next: AgentPlace[] = []

    for (const place of frontier) {
      for (const { asked: by } of held(place)) {
        if (by === undefined) continue

        const above = { board: by.board ?? place.board, member: by.by.id }

        if (same(above, asked)) return true

        if (seen.some((one) => same(one, above))) continue

        seen.push(above)
        next.push(above)
      }
    }

    frontier = next
  }

  return false
}
