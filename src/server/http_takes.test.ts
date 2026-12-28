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
