import { expect, test } from 'bun:test'
import { VirtualTime } from '../simulation/virtual_time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry, board_idle_close_ms } from './board_registry'

test('people chat and pending guest asks survive an idle close', () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const created = registry.create('People board')
    if (created.kind !== 'created') throw new Error('board not created')
    const id = created.session.id
    const lookup = registry.board(id)
    if (lookup.kind !== 'board') throw new Error('board not open')
    const board = lookup.board
    const guest_post = board.multiplayer.post_message(
      'guest', '0123456789abcdef', 'Sam', 'Hello owner',
    )
    expect(guest_post).not.toBeNull()
    expect(board.multiplayer.post_message('owner', null, 'Owner', 'Hello Sam')).not.toBeNull()
    const draft = board.multiplayer.draft_create({
      guest_id: '0123456789abcdef',
      guest_name: 'Sam',
      agent: null,
      text: 'Please draw a blue box',
      shapes: [],
      now_ms: time.now_ms(),
    })
    if (typeof draft === 'string') throw new Error('draft not created')

    time.advance(board_idle_close_ms)
    expect(registry.boards_close_idle()).toEqual([])

    const reopened = registry.board(id)
    if (reopened.kind !== 'board') throw new Error('board not reopened')
    expect(reopened.board.multiplayer.list_messages().map((message) => message.text)).toEqual([
      'Hello owner', 'Hello Sam',
    ])
    expect(reopened.board.multiplayer.list_drafts().find((one) => one.id === draft.id))
      .toMatchObject({
        id: draft.id,
        text: 'Please draw a blue box',
        state: 'pending',
        bundle_hash: draft.bundle_hash,
      })
  } finally {
    registry.destroy()
  }
})
