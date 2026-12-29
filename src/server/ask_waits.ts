import { assert } from '../shared/assert'
import { board_sessions_count_max } from '../shared/constants'
import { events_count_max, type Asked } from '../shared/whiteboard'

export type AgentPlace = { readonly board: string; readonly member: string }

export type Holding = (place: AgentPlace) => readonly { readonly asked?: Asked }[]

const same = (a: AgentPlace, b: AgentPlace) => a.board === b.board && a.member === b.member

export function ask_waits_on_asker(asker: AgentPlace, asked: AgentPlace, held: Holding): boolean {
  assert(!same(asker, asked), 'an agent asks another')
  assert(asker.board !== '' && asked.board !== '', 'each agent is of a board')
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
