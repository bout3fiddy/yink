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

test('retiring an approved guest draft whose state write failed removes it', async () => {
  const { multiplayer_route } = await import('./http_multiplayer')
  const { pairing_create } = await import('./pairing')
  const { events_count_max } = await import('../shared/whiteboard')
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  try {
    env.disk.write_atomic('whiteboard.key', Buffer.from('a'.repeat(64)))
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw new Error('board link failed')
    const session = linked.session.id
    const opened = registry.board(session)
    if (opened.kind !== 'board') throw new Error('board not open')
    const board = opened.board
    const draft = board.multiplayer.draft_create({
      guest_id: 'guest-sam', guest_name: 'Sam', agent: null,
      text: 'Please draw', shapes: [], now_ms: time.now_ms(),
    })
    if (typeof draft === 'string') throw new Error('draft create failed')
    const disk = env.disks.get(session)!
    disk.on_write = (name) => {
      if (name === 'events.state') disk.write_fault_armed = true
    }
    const url = new URL(`http://board.test/api/multiplayer/draft/decide?session=${session}`)
    const text = JSON.stringify({
      draft_id: draft.id, bundle_hash: draft.bundle_hash, action: 'accept',
    })
    try {
      await multiplayer_route(new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': String(text.length) },
        body: text,
      }), url, {
        registry, home: null, owner: true, guest: null, secure: false,
        pairing: pairing_create('127.0.0.1', 5173),
      })
    } catch {}
    disk.on_write = undefined
    disk.write_fault_armed = false
    const approval = board.events.chat().events.find((event) => event.approval)
    if (!approval) throw new Error('approval not recorded')
    board.events.poll()
    expect(board.event_ack(approval.id, 'received')).toMatchObject({ state: 'received' })
    expect(board.event_ack(approval.id, 'updated', 'Done')).toMatchObject({ state: 'updated' })
    const now = time.now_ms()
    const stamp = now.toString(16).padStart(12, '0')
    const key = (n: number) => {
      const tail = n.toString(16).padStart(12, '0')
      return `${stamp.slice(0, 8)}-${stamp.slice(8)}-7000-8000-${tail}`
    }
    const id = (n: number) => n.toString(16).padStart(36, '0')
    let failure: unknown
    try {
      for (let n = 1; n <= events_count_max; n += 1) {
        board.events.queue('sketch_notify', 'a'.repeat(16), now, id(n), {
          request_id: key(n), text: `Question ${n}`, include_sketch: false,
        })
      }
    } catch (error) {
      failure = error
    }
    expect(failure).toBeUndefined()
    expect(board.multiplayer.list_drafts().some((one) => one.id === draft.id)).toBe(false)
  } finally {
    registry.destroy()
  }
})

test('a guest draft saved under an old agent name loads with the name repaired', () => {
  const { SimulatedDisk } = require('../simulation/simulated_disk')
  const { envelope_encode } = require('./storage')
  const { BoardMultiplayer } = require('./board_multiplayer')
  const disk = new SimulatedDisk()
  const state = {
    changes: 1,
    messages: [],
    drafts: [
      {
        id: 'draft-1', guest_id: 'guest-1', guest_name: 'Guest', agent: 'Bir\u200fch',
        text: 'hello', shapes: [], shape_ids: [], shape_count: 0, extracted_texts: [],
        bundle_hash: 'a'.repeat(16), created_at_ms: 10, state: 'pending',
      },
    ],
  }
  const payload = new TextEncoder().encode(JSON.stringify(state))
  disk.write_atomic(
    'multiplayer.state',
    envelope_encode({ kind: 'multiplayer', label: '-', payload }),
  )
  let loaded: InstanceType<typeof BoardMultiplayer> | null = null
  try {
    loaded = new BoardMultiplayer(new VirtualTime(), disk)
  } catch {
    loaded = null
  }
  expect(loaded?.list_drafts().map((draft: { agent: string | null }) => draft.agent)).toEqual([
    'Birch',
  ])
})

test('a saved board repairs refused marks in chat and draft text', () => {
  const { SimulatedDisk } = require('../simulation/simulated_disk')
  const { envelope_encode } = require('./storage')
  const { BoardMultiplayer } = require('./board_multiplayer')
  const disk = new SimulatedDisk()
  const flags = 'See 🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}'
  const draft = (id: string, extra: Record<string, unknown> = {}) => ({
    id, guest_id: 'guest-1', guest_name: 'Guest', agent: null, text: 'hello',
    shapes: [], shape_ids: [], shape_count: 0, extracted_texts: [],
    bundle_hash: 'a'.repeat(16), created_at_ms: 10, state: 'pending', ...extra,
  })
  const state = {
    changes: 3,
    messages: [
      {
        order: 1,
        message: {
          id: 'message-1', author_kind: 'guest', author_id: 'guest-1',
          author_name: 'Sa\u200fm', text: 'Hello\u200fSam', created_at_ms: 5,
        },
      },
      {
        order: 2,
        message: {
          id: 'message-2', author_kind: 'owner', author_id: null,
          author_name: 'Owner', text: flags, created_at_ms: 6,
        },
      },
    ],
    drafts: [
      draft('draft-agent', { agent: 'Bir\u200fch' }),
      draft('draft-text', { agent: 'Birch', text: 'Please\u200fdraw' }),
      draft('draft-half', { agent: 'Birch', text: 'half\ud800sign' }),
      draft('draft-extracted', {
        agent: 'Birch', text: 'safe', extracted_texts: ['line\u200f', '\u200f', 'ok'],
      }),
    ],
  }
  const payload = new TextEncoder().encode(JSON.stringify(state))
  disk.write_atomic(
    'multiplayer.state',
    envelope_encode({ kind: 'multiplayer', label: '-', payload }),
  )
  let loaded: InstanceType<typeof BoardMultiplayer> | null = null
  try {
    loaded = new BoardMultiplayer(new VirtualTime(), disk)
  } catch {
    loaded = null
  }
  expect(loaded).not.toBeNull()
  if (loaded === null) return
  const drafts = loaded.list_drafts()
  expect(drafts.map((one: { id: string }) => one.id)).toEqual([
    'draft-agent', 'draft-text', 'draft-half', 'draft-extracted',
  ])
  expect(drafts.find((one: { id: string }) => one.id === 'draft-agent').agent).toBe('Birch')
  expect(drafts.find((one: { id: string }) => one.id === 'draft-text').text)
    .toBe('Pleasedraw')
  expect(drafts.find((one: { id: string }) => one.id === 'draft-half').text)
    .toBe('halfsign')
  expect(drafts.find((one: { id: string }) => one.id === 'draft-extracted').extracted_texts)
    .toEqual(['line', 'ok'])
  const messages = loaded.list_messages()
  expect(messages.map((one: { text: string }) => one.text)).toEqual(['HelloSam', flags])
  expect(messages[0]?.author_name).toBe('Sam')
})

test('a saved board with blank-only chat or draft text still opens', () => {
  const { SimulatedDisk } = require('../simulation/simulated_disk')
  const { envelope_encode } = require('./storage')
  const { BoardMultiplayer } = require('./board_multiplayer')
  const disk = new SimulatedDisk()
  const state = {
    changes: 1,
    messages: [
      {
        order: 1,
        message: {
          id: 'message-1', author_kind: 'guest', author_id: 'guest-1',
          author_name: 'Sam', text: ' \t\n\uFEFF\u2028', created_at_ms: 5,
        },
      },
      {
        order: 2,
        message: {
          id: 'message-2', author_kind: 'owner', author_id: null,
          author_name: 'Owner', text: 'Hello owner', created_at_ms: 6,
        },
      },
    ],
    drafts: [
      {
        id: 'draft-1', guest_id: 'guest-1', guest_name: 'Guest', agent: null,
        text: ' \u2028\uFEFF', shapes: [], shape_ids: [], shape_count: 0,
        extracted_texts: ['line'], bundle_hash: 'a'.repeat(16),
        created_at_ms: 10, state: 'pending',
      },
    ],
  }
  const payload = new TextEncoder().encode(JSON.stringify(state))
  disk.write_atomic(
    'multiplayer.state',
    envelope_encode({ kind: 'multiplayer', label: '-', payload }),
  )
  let loaded: InstanceType<typeof BoardMultiplayer> | null = null
  try {
    loaded = new BoardMultiplayer(new VirtualTime(), disk)
  } catch {
    loaded = null
  }
  expect(loaded).not.toBeNull()
  if (loaded === null) return
  expect(loaded.list_messages().map((one: { text: string }) => one.text)).toEqual([
    'Hidden text removed.', 'Hello owner',
  ])
  expect(loaded.list_drafts().map((one: { text: string }) => one.text)).toEqual([
    'Hidden text removed.',
  ])
})

test('saved orders from an earlier run do not outrank a new guest', () => {
  const { SimulatedDisk } = require('../simulation/simulated_disk')
  const { BoardMultiplayer } = require('./board_multiplayer')
  const disk = new SimulatedDisk()
  const first = new BoardMultiplayer(new VirtualTime(), disk)
  expect(first.post_message('owner', null, 'Owner', 'old one')).not.toBeNull()
  expect(first.post_message('owner', null, 'Owner', 'old two')).not.toBeNull()
  expect(first.post_message('owner', null, 'Owner', 'old three')).not.toBeNull()
  const time = new VirtualTime()
  expect([time.order_next(), time.order_next(), time.order_next(), time.order_next()]).toEqual([
    1, 2, 3, 4,
  ])
  const reopened = new BoardMultiplayer(time, disk)
  expect(reopened.list_messages(1).map((one: { text: string }) => one.text)).toEqual([])
  expect(reopened.list_messages().map((one: { text: string }) => one.text)).toEqual([
    'old one', 'old two', 'old three',
  ])
})
