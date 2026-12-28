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

test('people chat keeps visible flags and direction marks across reload', () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const created = registry.create('Flags board')
    if (created.kind !== 'created') throw new Error('board not created')
    const id = created.session.id
    const lookup = registry.board(id)
    if (lookup.kind !== 'board') throw new Error('board not open')
    const flags = 'See 🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f} ' +
      '🏴\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f} ' +
      '🏴\u{e0067}\u{e0062}\u{e0077}\u{e006c}\u{e0073}\u{e007f} today'
    const marks = 'One\u200FTwo\u200EThree'
    const rtl = 'שלום\u200Eעולם'
    expect(lookup.board.multiplayer.post_message('owner', null, 'Owner', flags)).not.toBeNull()
    expect(
      lookup.board.multiplayer.post_message('guest', '0123456789abcdef', 'Sam', marks),
    ).not.toBeNull()
    expect(
      lookup.board.multiplayer.post_message('guest', '0123456789abcdef', 'Sam', rtl),
    ).not.toBeNull()
    for (const hidden of [
      'a\u202Eb', 'a\u2066b', 'a\u061Cb', 'a\u{e0067}b', 'a\u{e007f}b',
      '🏴\u{e0062}\u{e0075}\u{e0079}\u{e007f}',
      '🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}\u{e0061}',
      '\u200E', '\u200E\u200F',
    ]) {
      expect(lookup.board.multiplayer.post_message('owner', null, 'Owner', hidden)).toBeNull()
    }
    expect(
      lookup.board.multiplayer.post_message('guest', '0123456789abcdef', 'Sam', '\u200E\u200F'),
    ).toBeNull()

    time.advance(board_idle_close_ms)
    expect(registry.boards_close_idle()).toEqual([])
    const reopened = registry.board(id)
    if (reopened.kind !== 'board') throw new Error('board not reopened')
    expect(reopened.board.multiplayer.list_messages().map((message) => message.text))
      .toEqual([flags, marks, rtl])
  } finally {
    registry.destroy()
  }
})

test('guest chat posts never evict other people history', () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const created = registry.create('Guest board')
    if (created.kind !== 'created') throw new Error('board not created')
    const lookup = registry.board(created.session.id)
    if (lookup.kind !== 'board') throw new Error('board not open')
    const chat = lookup.board.multiplayer
    expect(chat.post_message('owner', null, 'Owner', 'Earlier')).not.toBeNull()
    for (let n = 0; n < 205; n += 1) {
      chat.post_message('guest', 'guest-one', 'Sam', `flood ${n}`)
    }
    const texts = chat.list_messages().map((message) => message.text)
    expect(texts[0]).toBe('Earlier')
    expect(texts.length).toBe(200)
  } finally {
    registry.destroy()
  }
})
