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


test('a future-dated key retired never expires later requests or messages', async () => {
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { BoardEvents } = await import('./board_events')
  const { agent_messages_max } = await import('../shared/board_chat')
  const key = (ms: number, n: number) => {
    const stamp = ms.toString(16).padStart(12, '0')
    const tail = n.toString(16).padStart(12, '0')
    return `${stamp.slice(0, 8)}-${stamp.slice(8)}-7000-8000-${tail}`
  }
  const event_id = (n: number) => n.toString(16).padStart(36, '0')
  const disk = new SimulatedDisk()
  const events = BoardEvents.open(disk)
  const now = 1_000_000
  const hash = 'a'.repeat(16)
  const future_key = key(now + 300_000, 1)
  const future = events.queue('sketch_notify', hash, now, event_id(1), {
    request_id: future_key, text: 'Future', include_sketch: false,
  })
  expect(typeof future).toBe('object')
  if (typeof future === 'string') return
  expect(events.stop(future.id, now + 1)).toMatchObject({ state: 'failed' })
  for (let n = 2; n <= events_count_max; n++) {
    expect(events.queue('sketch_notify', hash, now + n, event_id(n), {
      request_id: key(now, n), text: `Question ${n}`, include_sketch: false,
    })).toMatchObject({ request_id: key(now, n) })
  }
  const evict = events.queue('sketch_notify', hash, now + 200, event_id(events_count_max + 1), {
    request_id: key(now, events_count_max + 1), text: 'Evict', include_sketch: false,
  })
  if (typeof evict === 'string') throw new Error(evict)
  expect(events.stop(evict.id, now + 200)).toMatchObject({ state: 'failed' })
  expect(events.queue('sketch_notify', hash, now + 201, event_id(events_count_max + 2), {
    request_id: key(now + 201, events_count_max + 2), text: 'Fresh', include_sketch: false,
  })).toMatchObject({ text: 'Fresh' })
  expect(events.queue('sketch_notify', hash, now + 202, event_id(events_count_max + 3), {
    request_id: future_key, text: 'Future', include_sketch: false,
  })).toBe('expired')

  const future_message = key(now + 300_000, 500)
  expect(events.say(future_message, 'First', now)).toMatchObject({ text: 'First' })
  for (let n = 1; n < agent_messages_max; n++) {
    const note = `Note ${n}`
    expect(events.say(key(now, 500 + n), note, now + 1)).toMatchObject({ text: note })
  }
  expect(events.say(key(now, 600), 'Evict', now + 2)).toMatchObject({ text: 'Evict' })
  expect(events.say(key(now + 3, 601), 'Fresh note', now + 3))
    .toMatchObject({ text: 'Fresh note' })
  expect(events.say(future_message, 'First', now + 4)).toBe('expired')

  const reopened = BoardEvents.open(disk)
  expect(reopened.replay('sketch_notify', hash, { request_id: future_key })).toBe('expired')
  expect(reopened.say(future_message, 'First', now + 5)).toBe('expired')

  const chats = BoardEvents.open(new SimulatedDisk())
  const other = { id: 'm-0000000000000000-1', label: 'Other' }
  expect(chats.say(future_message, 'One', now)).toMatchObject({ text: 'One' })
  expect(chats.say(future_message, 'Two', now, other)).toMatchObject({ text: 'Two' })
  for (let n = 2; n < agent_messages_max; n++) {
    expect(chats.say(key(now, 700 + n), 'Fill', now)).toMatchObject({ text: 'Fill' })
  }
  expect(chats.say(key(now, 800), 'Evict one', now)).toMatchObject({ text: 'Evict one' })
  expect(chats.say(key(now, 801), 'Evict two', now)).toMatchObject({ text: 'Evict two' })
  expect(chats.say(future_message, 'One', now)).toBe('expired')
})
