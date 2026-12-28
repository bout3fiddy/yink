import { expect, test } from 'bun:test'
import { initial_member } from '../shared/board_member'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import type { Board } from './board'
import { BoardRegistry } from './board_registry'
import { latest_response } from './http_latest'
const hash = '1'.repeat(16)
let made = 0
const request_id = () => {
  made += 1
  return `00000000-${made.toString(16).padStart(4, '0')}-7aaa-8000-000000000000`
}
function board_make(registry: BoardRegistry, name: string): Board {
  const created = registry.create(name, `owner-${name}`)
  if (created.kind !== 'created') throw new Error('The list is full.')
  const lookup = registry.board(created.session.id)
  if (lookup.kind !== 'board') throw new Error('The board did not open.')
  return lookup.board
}
function answered(board: Board, sent_ms: number, at_ms: number, reply: string) {
  const request = { request_id: request_id(), text: 'Do it', include_sketch: false }
  const event = board.events.queue('sketch_notify', hash, sent_ms, crypto.randomUUID(), request)
  if (typeof event === 'string') throw new Error(event)
  expect(board.events.poll()).toMatchObject([{ id: event.id }])
  expect(board.events.ack(event.id, 'received')).toMatchObject({ state: 'received' })
  const ended = board.events.ack(
    event.id, 'updated', reply, { revision: 0, now_ms: at_ms }, initial_member.id,
  )
  if (typeof ended === 'string') throw new Error(ended)
  expect(ended).toMatchObject({ state: 'updated', answered_at_ms: at_ms })
  return ended
}
const latest_boards = async (registry: BoardRegistry) => {
  const body = (await latest_response(registry).json()) as {
    boards: { id: string; at_ms: number }[]
  }
  return new Map(body.boards.map(({ id, at_ms }) => [id, at_ms]))
}
test('a guest, agent or checked answer still touches a board', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const now_ms = time.now_ms()
  const guest = board_make(registry, 'Guest')
  const checked = board_make(registry, 'Checked')
  const agent = board_make(registry, 'Agent')
  guest.events.queue('sketch_notify', hash, now_ms + 10, crypto.randomUUID(), {
    request_id: request_id(), text: 'Before', include_sketch: false,
  })
  time.advance(900)
  const accepted = guest.queue_accepted_guest_draft({
    request_id: request_id(),
    text: 'From Sam',
    guest_name: 'Sam',
    approval: { draft: crypto.randomUUID(), digest: 'c'.repeat(64) },
    shapes: [],
  })
  expect(typeof accepted).not.toBe('string')
  agent.events.queue('sketch_notify', hash, now_ms + 800, crypto.randomUUID(), {
    request_id: request_id(), text: 'Agent asks', include_sketch: false, agent_sent: true,
  })
  const ended = answered(checked, now_ms + 20, now_ms + 1_000, 'Done.')
  expect(checked.events.check(ended.id, true, now_ms + 1_100)).toMatchObject({
    checked_at_ms: now_ms + 1_100,
  })
  const boards = await latest_boards(registry)
  expect({
    guest: boards.get(guest.session),
    agent: boards.get(agent.session),
    checked: boards.get(checked.session),
  }).toEqual({
    guest: now_ms + 900,
    agent: now_ms + 800,
    checked: now_ms + 1_000,
  })
  registry.destroy()
})
