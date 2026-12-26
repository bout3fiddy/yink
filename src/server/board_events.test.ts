import { expect, test } from 'bun:test'
import { events_count_max } from '../shared/whiteboard'
import { VirtualTime } from '../simulation/virtual_time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { approval_digest } from './board_events'

const request_id = (n: number) =>
  `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`

test('retiring a saved approval takes the accepted draft out of the room', () => {
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  try {
    const created = registry.create('Drafts')
    if (created.kind !== 'created') throw new Error('board not created')
    const lookup = registry.board(created.session.id)
    if (lookup.kind !== 'board') throw new Error('board not open')
    const board = lookup.board
    const draft = board.multiplayer.draft_create({
      guest_id: 'guest', guest_name: 'Sam', agent: null, text: 'Draw a cat', shapes: [], now_ms: 1,
    })
    if (typeof draft === 'string') throw new Error(draft)
    const decided = board.multiplayer.draft_decide(draft.id, draft.bundle_hash, 'accept')
    if (!decided.ok || decided.state !== 'prepared') throw new Error('draft not prepared')
    const event = board.queue_accepted_guest_draft({
      request_id: request_id(1),
      text: decided.accepted.text,
      guest_name: 'Sam',
      approval: { draft: draft.id, digest: approval_digest(draft.bundle_hash, undefined) },
      shapes: [],
    })
    if (typeof event === 'string') throw new Error(event)
    board.multiplayer.draft_committed(draft.id)
    board.events.poll()
    expect(board.events.ack(event.id, 'received')).toMatchObject({ state: 'received' })
    expect(board.events.ack(event.id, 'updated', 'Done', { revision: 0, now_ms: 2 }))
      .toMatchObject({ state: 'updated' })
    expect(board.events.approval(draft.id, draft.bundle_hash, undefined))
      .toEqual({ event_id: event.id, request_id: request_id(1) })
    expect(board.multiplayer.list_drafts().some((one) => one.id === draft.id)).toBe(true)

    for (let n = 2; n <= events_count_max; n++) {
      const queued = board.events.queue(
        'sketch_notify',
        'a'.repeat(16),
        10 + n,
        `10000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`,
        { request_id: request_id(n), text: `Question ${n}` },
      )
      if (typeof queued === 'string') throw new Error(queued)
    }
    const extra = board.events.queue(
      'sketch_notify',
      'a'.repeat(16),
      100,
      '20000000-0000-7000-8000-000000000000',
      { request_id: request_id(events_count_max + 1), text: 'One more' },
    )
    if (typeof extra === 'string') throw new Error(extra)

    expect(board.events.chat().events.some((one) => one.id === event.id)).toBe(false)
    expect(board.events.approval(draft.id, draft.bundle_hash, undefined)).toBeNull()
    expect(board.multiplayer.list_drafts().some((one) => one.id === draft.id)).toBe(false)
    expect(board.multiplayer.draft_decide(draft.id, draft.bundle_hash, 'accept'))
      .toEqual({ ok: false, code: 'missing' })
  } finally {
    registry.destroy()
  }
})
