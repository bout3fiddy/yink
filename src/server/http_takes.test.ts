import { expect, test } from 'bun:test'
import { createTLSchema } from 'tldraw'
import { geo_record, guest_sam } from '../../tests/fixtures/canvas_rules_table'
import { shape_is_guest, type GuestStamp } from '../shared/multiplayer'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import type { Board } from './board'
import { BoardRegistry } from './board_registry'
import { socket_minimal } from './http'
import { take_host_route } from './http_takes'

const schema = createTLSchema().serialize()
const take = '11111111-2222-4333-8444-555555555555'
function peer(board: Board, sid: string, guest: GuestStamp | null) {
  const raw = {
    readyState: WebSocket.OPEN as number,
    send() {},
    close() {
      this.readyState = WebSocket.CLOSED
    },
  }
  const socket = socket_minimal(raw)
  expect(board.session_open(sid, 'draw', socket, guest)).toBe(true)
  board.session_message(
    sid,
    socket,
    JSON.stringify({
      type: 'connect',
      connectRequestId: sid,
      lastServerClock: 0,
      protocolVersion: 8,
      schema,
    }),
  )
  let clock = 0
  return (record: { id: string }) => {
    clock += 1
    board.session_message(
      sid,
      socket,
      JSON.stringify({ type: 'push', clientClock: clock, diff: { [record.id]: ['put', record] } }),
    )
  }
}

test('an agent take read never carries unapproved guest shapes', async () => {
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  try {
    const lookup = registry.board('default')
    if (lookup.kind !== 'board') throw new Error('board not open')
    const board = lookup.board
    const owner = peer(board, 'owner', null)
    const guest = peer(board, 'guest', guest_sam)
    const own = geo_record('shape:owner', 'Owner words')
    const hidden = geo_record('shape:guest', 'Guest hidden words')
    owner(own)
    guest(hidden)
    expect(shape_is_guest(board.shapes().find((shape) => shape.id === hidden.id))).toBe(true)
    expect(
      board.takes.piece({
        take,
        page: 'page:page',
        phrase: 1,
        piece: 0,
        start_ms: 0,
        end_ms: 1000,
        ids: [hidden.id, own.id],
        closed: true,
        audio: '',
      }),
    ).toBe('kept')
    const url = new URL(`http://mac.local/api/whiteboard/take/read?take=${take}`)
    const response = await take_host_route('take/read', board, url, new Request(url))
    expect(response.status).toBe(200)
    const read = (await response.json()) as { shapes: { id: string }[] }
    expect(read.shapes.map((shape) => shape.id)).toEqual([own.id])
  } finally {
    registry.close()
  }
})

test('a slow take piece does not overwrite a reopened board', async () => {
  const { board_idle_close_ms } = await import('./board_registry')
  const { whiteboard_route } = await import('./http_whiteboard')
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  try {
    const created = registry.create('Talk board')
    if (created.kind !== 'created') throw new Error('board create failed')
    const id = created.session.id
    const before = registry.board(id)
    if (before.kind !== 'board') throw new Error('board open failed')
    const piece = (takeId: string, n: number, closed: boolean) =>
      JSON.stringify({
        take: takeId,
        page: 'page:page',
        phrase: 1,
        piece: n,
        start_ms: 0,
        end_ms: 1000,
        ids: [],
        closed,
        audio: '',
      })
    const first = '11111111-2222-4333-8444-555555555555'
    const second = '22222222-2222-4333-8444-555555555555'
    expect(before.board.takes.piece(JSON.parse(piece(first, 0, false)))).toBe('kept')
    const url = new URL(`http://127.0.0.1/api/whiteboard/take/piece?session=${id}`)
    const body = piece(first, 1, true)
    const request = new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(body.length) },
      body,
    })
    const pending = whiteboard_route(request, registry, id, '3'.repeat(64), true)
    time.advance(board_idle_close_ms)
    expect(registry.boards_close_idle()).toEqual([])
    const reopened = registry.board(id)
    if (reopened.kind !== 'board') throw new Error('board reopen failed')
    expect(reopened.board).not.toBe(before.board)
    expect(reopened.board.takes.piece(JSON.parse(piece(second, 0, true)))).toBe('kept')
    await pending
    registry.destroy()
    const again = BoardRegistry.open(env)
    try {
      const after = again.board(id)
      if (after.kind !== 'board') throw new Error('board reread failed')
      expect(after.board.takes.view(second)).not.toBeNull()
    } finally {
      again.destroy()
    }
  } finally {
    registry.destroy()
  }
})

test('a guest touches only the take its own session began', async () => {
  const { grant_open } = await import('./grant')
  const { body_admit } = await import('./http_body')
  const { take_page_route } = await import('./http_takes')
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const lookup = registry.board('default')
    if (lookup.kind !== 'board') throw new Error('board not open')
    const board = lookup.board
    const guest = grant_open({ kind: 'guest', id: 'b'.repeat(32), time })
    const other = grant_open({ kind: 'guest', id: 'c'.repeat(32), time })
    const sent = async (action: 'take/piece' | 'take/stop', body: object, who = guest) => {
      const url = new URL(`http://mac.local/api/whiteboard/${action}?session=default`)
      const text = JSON.stringify(body)
      const request = new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': String(text.length) },
        body: text,
      })
      body_admit(request, who)
      return take_page_route(action, board, url, request)
    }
    const own_take = '22222222-3333-4333-8444-555555555555'
    const piece = (id: string, at: number) => ({
      take: id,
      page: 'page:page',
      phrase: 1,
      piece: at,
      start_ms: 0,
      end_ms: 1000,
      ids: [],
      closed: false,
      audio: '',
    })

    expect(board.takes.piece(piece(take, 0))).toBe('kept')
    expect((await sent('take/stop', { take, length_ms: 0 })).status).toBe(400)
    expect(board.takes.view(take)?.stopped).toBe(false)
    expect((await sent('take/stop', { take, discard: true })).status).toBe(400)
    expect(board.takes.view(take)).not.toBeNull()
    expect((await sent('take/piece', piece(take, 1))).status).toBe(400)
    expect(board.takes.piece(piece(take, 1))).toBe('kept')

    expect((await sent('take/piece', piece(own_take, 0))).status).toBe(200)
    expect((await sent('take/stop', { take: own_take, length_ms: 0 }, other)).status).toBe(400)
    expect(board.takes.view(own_take)?.stopped).toBe(false)
    expect((await sent('take/stop', { take: own_take, length_ms: 0 })).status).toBe(200)
    expect(board.takes.view(own_take)?.stopped).toBe(true)
    expect((await sent('take/stop', { take: own_take, discard: true })).status).toBe(200)
    expect(board.takes.view(own_take)).toBeNull()
  } finally {
    registry.destroy()
  }
})

test('a take stopped after a message was queued still gives its words to the event', async () => {
  const { take_text } = await import('../shared/take')
  const { take_page_route } = await import('./http_takes')
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  try {
    const taken = '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55'
    const made = registry.create('Talk board')
    if (made.kind !== 'created') throw new Error(made.kind)
    const found = registry.board(made.session.id)
    if (found.kind !== 'board') throw new Error(found.kind)
    const board = found.board
    expect(board.takes.hear_next()).toBeNull()
    expect(
      board.takes.piece({
        take: taken,
        page: 'page:page',
        phrase: 1,
        piece: 0,
        start_ms: 0,
        end_ms: 1000,
        ids: [],
        closed: true,
        audio: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8]).toString('base64'),
      }),
    ).toBe('kept')
    expect(board.takes.hear_next()).toMatchObject({ take: taken, phrase: 1, whole: true })
    expect(board.takes.heard(taken, 1, 1, 'the words that were said', true)).toBe('kept')

    const queued = board.queue_event(
      null,
      {
        request_id: '00000000-0001-7000-8000-000000000001',
        include_sketch: false,
        text: take_text(taken),
      },
      undefined,
    )
    if (typeof queued === 'string') throw new Error(queued)

    const url = new URL(`http://127.0.0.1/api/whiteboard/take/stop?session=${board.session}`)
    const body = JSON.stringify({ take: taken, length_ms: 1000 })
    const request = new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(body.length) },
      body,
    })
    const stopped = await take_page_route('take/stop', board, url, request)
    expect(stopped.status).toBe(200)

    const event = board.events.chat().events.find((one) => one.id === queued.id)
    expect(event?.takes_heard).toBe('the words that were said')
  } finally {
    registry.destroy()
  }
})

test('a partial answer without the whole flag never settles a phrase', async () => {
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  try {
    const lookup = registry.board('default')
    if (lookup.kind !== 'board') throw new Error('board not open')
    const board = lookup.board
    const taken = '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55'
    const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]).toString(
      'base64',
    )
    const piece = (at: number, closed: boolean, audio: string) => ({
      take: taken,
      page: 'page:page',
      phrase: 1,
      piece: at,
      start_ms: 0,
      end_ms: (at + 1) * 1000,
      ids: [],
      closed,
      audio,
    })
    expect(board.takes.hear_next()).toBeNull()
    expect(board.takes.piece(piece(0, false, webm))).toBe('kept')
    expect(board.takes.hear_next()).toMatchObject({ phrase: 1, pieces: 1, whole: false })
    expect(board.takes.piece(piece(1, true, ''))).toBe('kept')
    expect(board.takes.hear_next()).toMatchObject({ phrase: 1, pieces: 1, whole: true })
    const told = async (fields: object) => {
      const url = new URL('http://127.0.0.1/api/whiteboard/take/heard?session=default')
      const text = JSON.stringify(fields)
      const request = new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': String(text.length) },
        body: text,
      })
      return take_host_route('take/heard', board, url, request)
    }
    const answer = (words: string, whole?: boolean) => ({
      take: taken,
      phrase: 1,
      pieces: 1,
      words,
      ...(whole !== undefined && { whole }),
    })
    expect((await told(answer('quick wrong'))).status).toBe(200)
    expect(board.takes.view(taken)?.phrases[0]).toMatchObject({
      state: 'closed',
      interim: 'quick wrong',
    })
    expect((await told(answer('still wrong'))).status).toBe(200)
    expect(board.takes.view(taken)?.phrases[0]).toMatchObject({
      state: 'closed',
      interim: 'still wrong',
    })
    expect((await told(answer('the whole words', true))).status).toBe(200)
    expect(board.takes.view(taken)?.phrases[0]).toMatchObject({
      state: 'heard',
      text: 'the whole words',
    })
  } finally {
    registry.destroy()
  }
})

test('take reads show each guest only their own takes and the owner all', async () => {
  const { grant_open } = await import('./grant')
  const { body_admit } = await import('./http_body')
  const { take_page_route } = await import('./http_takes')
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const lookup = registry.board('default')
    if (lookup.kind !== 'board') throw new Error('board not open')
    const board = lookup.board
    const guest = grant_open({ kind: 'guest', id: 'b'.repeat(32), time })
    const other = grant_open({ kind: 'guest', id: 'c'.repeat(32), time })
    const own = '22222222-3333-4333-8444-555555555555'
    const words = 'the private words sent to my agent'
    const piece = (id: string) => ({
      take: id,
      page: 'page:page',
      phrase: 1,
      piece: 0,
      start_ms: 0,
      end_ms: 1000,
      ids: ['shape:selected'],
      closed: true,
      audio: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8]).toString(
        'base64',
      ),
    })
    expect(board.takes.hear_next()).toBeNull()
    expect(board.takes.piece(piece(take))).toBe('kept')
    expect(board.takes.hear_next()).toMatchObject({ take, whole: true })
    expect(board.takes.heard(take, 1, 1, words, true)).toBe('kept')
    expect(board.takes.piece(piece(own), guest.id)).toBe('kept')

    const read = async (action: 'take/now' | 'take/view', id: string, who?: typeof guest) => {
      const query = action === 'take/now' ? '' : `&take=${id}`
      const url = new URL(`http://mac.local/api/whiteboard/${action}?session=default${query}`)
      const request = new Request(url)
      if (who) body_admit(request, who)
      const response = await take_page_route(action, board, url, request)
      const text = await response.text()
      return { status: response.status, text, value: JSON.parse(text) as Record<string, unknown> }
    }

    const guest_view = await read('take/view', take, guest)
    expect(guest_view.status).toBe(200)
    expect(guest_view.text).not.toContain(words)
    expect(guest_view.text).not.toContain('shape:selected')
    expect(await read('take/view', take, other)).toMatchObject({ status: 200, text: '{}' })
    expect(await read('take/now', '', other)).toMatchObject({ status: 200, value: { take: null } })
    expect(await read('take/view', own, other)).toMatchObject({ status: 200, text: '{}' })
    expect(await read('take/view', own, guest)).toMatchObject({
      status: 200, value: { id: own },
    })
    expect(await read('take/now', '', guest)).toMatchObject({ value: { take: { id: own } } })
    expect(await read('take/view', own)).toMatchObject({ status: 200, value: { id: own } })
    expect(await read('take/view', take)).toMatchObject({
      status: 200,
      value: { phrases: [{ text: words, ids: ['shape:selected'] }] },
    })
    expect(await read('take/now', '')).toMatchObject({ value: { take: { id: own } } })
  } finally {
    registry.destroy()
  }
})

test('a held take read of a removed device says access_ended', async () => {
  const { grant_end, grant_open } = await import('./grant')
  const { body_admit } = await import('./http_body')
  const { take_page_route } = await import('./http_takes')
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const lookup = registry.board('default')
    if (lookup.kind !== 'board') throw new Error('board not open')
    const board = lookup.board
    const held_take = '0190f3a2-7c1e-7b0a-9d3e-000000000001'
    expect(board.takes.piece({
      take: held_take, page: 'page:page', phrase: 1, piece: 0,
      start_ms: 0, end_ms: 1000, ids: [], closed: false, audio: '',
    })).toBe('kept')
    const device = grant_open({ kind: 'device', id: 'a'.repeat(16), time })
    const rev = board.takes.view(held_take)!.rev
    const query = `take=${held_take}&rev=${rev}&wait=1`
    const url = new URL(`http://mac.local/api/whiteboard/take/view?session=default&${query}`)
    const request = new Request(url)
    body_admit(request, device)
    const read = take_page_route('take/view', board, url, request)
    grant_end(device)
    const answer = await read
    expect(answer.status).toBe(403)
    expect((await answer.json()) as { code?: string }).toMatchObject({ code: 'access_ended' })
  } finally {
    registry.destroy()
  }
})

test('a guest take the board let go answers its view as gone', async () => {
  const { grant_open } = await import('./grant')
  const { body_admit } = await import('./http_body')
  const { take_page_route } = await import('./http_takes')
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const lookup = registry.board('default')
    if (lookup.kind !== 'board') throw new Error('board not open')
    const board = lookup.board
    const guest = grant_open({ kind: 'guest', id: 'b'.repeat(32), time })
    const other = grant_open({ kind: 'guest', id: 'c'.repeat(32), time })
    const id = (n: number) => `0190f3a2-7c1e-7b0a-9d3e-${String(n).padStart(12, '0')}`
    const send = async (
      action: string, body: object | null, who: typeof guest | null, take?: string,
    ) => {
      const query = take === undefined ? '' : `&take=${take}`
      const url = new URL(`http://mac.local/api/whiteboard/${action}?session=default${query}`)
      const content = body === null ? undefined : JSON.stringify(body)
      const request = body === null
        ? new Request(url)
        : new Request(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': String(content!.length),
          },
          body: content,
        })
      if (who !== null) body_admit(request, who)
      return take_page_route(action, board, url, request)
    }
    const piece = (take: string) => ({
      take,
      page: 'page:page',
      phrase: 1,
      piece: 0,
      start_ms: 0,
      end_ms: 1000,
      ids: [],
      closed: true,
      audio: '',
    })
    for (let n = 1; n <= 9; n += 1) {
      expect((await send('take/piece', piece(id(n)), guest)).status).toBe(200)
    }
    expect(board.takes.view(id(1), guest.id)).toBeNull()
    const evicted = await send('take/view', null, guest, id(1))
    expect(evicted.status).toBe(404)
    expect((await evicted.json()) as { code?: string }).toMatchObject({ code: 'take_gone' })
    const hidden = await send('take/view', null, other, id(2))
    expect(hidden.status).toBe(200)
    expect(await hidden.text()).toBe('{}')
    expect((await send('take/stop', { take: id(9), discard: true }, guest)).status).toBe(200)
    expect((await send('take/stop', { take: id(9), discard: true }, guest)).status).toBe(200)
    const discarded = await send('take/view', null, guest, id(9))
    expect(discarded.status).toBe(404)
    for (let n = 10; n <= 310; n += 1) {
      expect(board.takes.piece(piece(id(n)), guest.id)).toBe('kept')
      expect((await send('take/stop', { take: id(n), discard: true }, guest)).status).toBe(200)
    }
    const turned = await send('take/view', null, guest, id(9))
    expect(turned.status).toBe(404)
    expect((await send('take/view', null, guest, id(999))).status).toBe(200)
  } finally {
    registry.destroy()
  }
})
