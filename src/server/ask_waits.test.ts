// Two agents never wait on each other's questions: an agent that is to answer a question, ask by
// ask, from another cannot ask that agent back. Method: the pure walk over what each holds.

import { expect, test } from 'bun:test'
import type { BoardMember } from '../shared/board_member'
import type { Asked } from '../shared/whiteboard'
import { ask_waits_on_asker, type AgentPlace } from './ask_waits'

const one = '0000000000000001'
const two = '0000000000000002'
const member = (id: string): BoardMember => ({ id: `m-${id.repeat(16)}-1`, label: id })
const [a, b, c] = [member('a'), member('b'), member('c')]
const at = (board: string, who: BoardMember): AgentPlace => ({ board, member: who.id })
const person = {}
const from = (by: BoardMember, to: BoardMember, board?: string): { asked: Asked } => ({
  asked: { by, to, hops: 1, ...(board !== undefined && { board }) },
})

// What each agent holds, by board and member.
function holding(held: [AgentPlace, { asked?: Asked }[]][]) {
  return (place: AgentPlace) =>
    held.find(([one]) => one.board === place.board && one.member === place.member)?.[1] ?? []
}

test('an agent asked by another cannot ask it back until it has answered', () => {
  // A works on the person's request and asked B, which holds the question.
  const busy = holding([
    [at(one, a), [person]],
    [at(one, b), [from(a, b)]],
  ])
  expect(ask_waits_on_asker(at(one, b), at(one, a), busy)).toBe(true)

  // A holds nothing on the board: its turn may be for its host's own message, waiting all the
  // same, so B answers first here too.
  const unseen = holding([[at(one, b), [from(a, b)]]])
  expect(ask_waits_on_asker(at(one, b), at(one, a), unseen)).toBe(true)

  // A holds nothing of B's: B may ask A, busy or not; and A may always ask B.
  const unrelated = holding([
    [at(one, a), [person]],
    [at(one, b), [person]],
  ])
  expect(ask_waits_on_asker(at(one, b), at(one, a), unrelated)).toBe(false)
  expect(ask_waits_on_asker(at(one, a), at(one, b), busy)).toBe(false)
})

test('a longer ring and one across boards are found too', () => {
  // A asked B, B asked C: C cannot ask A, nor B; A may ask C, which waits on nobody it holds.
  const ring = holding([
    [at(one, a), [person]],
    [at(one, b), [from(a, b)]],
    [at(one, c), [from(b, c)]],
  ])
  expect(ask_waits_on_asker(at(one, c), at(one, a), ring)).toBe(true)
  expect(ask_waits_on_asker(at(one, c), at(one, b), ring)).toBe(true)
  expect(ask_waits_on_asker(at(one, a), at(one, c), ring)).toBe(false)

  // A of board one asked B of board two: the request on two names one as the asker's board.
  const across = holding([
    [at(one, a), [person]],
    [at(two, b), [from(a, b, one)]],
  ])
  expect(ask_waits_on_asker(at(two, b), at(one, a), across)).toBe(true)

  // The same member id on another board is another agent.
  expect(ask_waits_on_asker(at(two, b), at(two, a), across)).toBe(false)
})

test('independent asks can form a wait chain longer than the forwarding limit', () => {
  // All five agents are already working for the person. Each question starts a fresh
  // chain before the next listener polls it, so each request has just one hop.
  const d = member('d')
  const e = member('e')
  const waiting = holding([
    [at(one, b), [from(a, b)]],
    [at(two, c), [from(b, c, one)]],
    [at(one, d), [from(c, d, two)]],
    [at(two, e), [from(d, e, one)]],
  ])
  expect(ask_waits_on_asker(at(two, e), at(one, a), waiting)).toBe(true)
  expect(ask_waits_on_asker(at(two, e), at(two, a), waiting)).toBe(false)
})
