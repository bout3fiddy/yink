// LiveViews.tla. Exercise the room through its sockets, including what a new
// page actually receives. Only the source and the unfinished take are durable.
import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createShapeId, createTLSchema, InstancePresenceRecordType, PageRecordType, UserRecordType,
  type TLRecord,
} from '@tldraw/tlschema'
import { LiveSession, read_source } from '../client/live_session'
import { sqlite_open, type Sqlite } from '../runtime/sqlite'
import { save_delay_ms_max } from '../shared/constants'
import { sketch_square } from '../simulation/test_sketch'
import { VirtualTime } from '../simulation/virtual_time'
import { Board } from './board'
import { board_file_name } from './board_file'
import { disk_open } from './storage'
import { VoiceEarly } from './voice_early'

const draft = '0190f3a2-7c1e-7b0a-9d3e-000000000001'
const take = '0190f3a2-7c1e-7b0a-9d3e-000000000002'
const webm = Buffer.from('1a45dfa30102030405060708', 'hex')
const schema = createTLSchema().serialize()

function page(board: Board, id: string) {
  const replies: string[] = []
  // A frame already being decoded can finish after a replacement takes this slot.
  const socket = { readyState: WebSocket.OPEN, send: (s: string) => replies.push(s), close() {} }
  const send = (message: object) => board.session_message(id, socket, JSON.stringify(message))
  expect(board.session_open(id, 'draw', socket)).toBe(true)
  send({
    type: 'connect', connectRequestId: id, lastServerClock: 0,
    protocolVersion: 8, schema,
  })
  expect(replies[0]).toBeDefined()
  const opening = JSON.parse(replies[0]!)
  expect(opening.type).toBe('connect')
  const diff: Record<string, ['put', TLRecord]> = opening.diff
  const records = Object.values(diff).map(([, record]) => record)
  let clock = 0
  return {
    records,
    push: (change: object) => send({ type: 'push', clientClock: ++clock, ...change }),
  }
}

function presence(user: string, x: number) {
  const record = InstancePresenceRecordType.create({
    userId: UserRecordType.createId(user), userName: user,
    currentPageId: PageRecordType.createId('page'),
    cursor: { x, y: 1, type: 'default', rotation: 0 },
    camera: { x: -x, y: 2, z: 1 },
  })
  return { presence: ['put', record] }
}

// Use a second connection so committed changes in the WAL count too. Read
// every table, including ones added as more of the board moves into SQLite.
function rows(db: Sqlite) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
  return tables.all().map(({ name }) => ({
    name, rows: db.prepare(`SELECT * FROM "${name}"`).all(),
  }))
}

test('presence, live views and early voice leave no row in board.sqlite', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-show-'))
  const time = new VirtualTime()
  let board: Board | undefined
  let db: Sqlite | undefined
  try {
    const disk = disk_open(root)
    Board.initialize_native(disk, '0000000000000001', '0000000000000002')
    board = Board.open({ disk, time })
    const pen = page(board, 'pen')
    const id = createShapeId('live')
    const live = { name: 'One.tsx', source: '<b>One</b>' }
    const shape = { ...sketch_square(id, 0), meta: { live } }
    pen.push({ diff: { [id]: ['put', shape] } })
    time.advance(save_delay_ms_max)
    expect(board.takes.hear_next()).toBeNull()
    expect(board.takes.piece({
      take, page: 'page:page', phrase: 1, piece: 0, start_ms: 0, end_ms: 1000,
      ids: [id], closed: false, audio: webm.toString('base64'),
    })).toBe('kept')
    expect(board.takes.hear_next()?.pieces).toBe(1)
    db = sqlite_open(path.join(root, board_file_name))
    const before = rows(db)
    expect(before.some(table => table.rows.length > 0)).toBe(true)
    // Even a write undone before close would change this connection's data version.
    const version = db.prepare('PRAGMA data_version')
    const start = version.get()
    const snapshot = disk.read('board.snapshot')
    const document = board.document_state()

    pen.push(presence('pen', 1))
    const second = page(board, 'second')
    const first = second.records.find(r => r.typeName === 'instance_presence')
    expect(first?.cursor?.x).toBe(1)
    expect(first?.camera?.x).toBe(-1)
    const file = read_source(second.records.find(r => r.id === id)?.meta.live)
    expect(file).toEqual(live)
    const views = new LiveSession()
    expect(views.play(id, file!)).toBe(true)
    expect(views.state.get().focus).toEqual({ id, mode: 'view' })
    second.push(presence('second', 2))
    const replacement = page(board, 'pen')
    replacement.push(presence('pen', 3))
    replacement.push(presence('pen', 4))
    pen.push(presence('pen', 1))
    const seen = page(board, 'reader').records.filter(r => r.typeName === 'instance_presence')
    expect(seen.map(r => [r.userId, r.cursor?.x, r.camera?.x]).sort()).toEqual([
      [UserRecordType.createId('pen'), 4, -4], [UserRecordType.createId('second'), 2, -2],
    ])
    expect(board.takes.heard(take, 1, 1, 'words so far', false)).toBe('kept')
    expect(board.takes.view(take)?.phrases[0]?.interim).toBe('words so far')
    expect(board.early.put(draft, 0, webm)).toBe('kept')
    expect(board.early.hear(null, 0)?.bytes).toEqual(new Uint8Array(webm))
    time.advance(save_delay_ms_max)
    expect(board.document_state()).toEqual(document)
    expect(rows(db)).toEqual(before)
    board.close()
    board = undefined
    expect(rows(db)).toEqual(before)
    expect(version.get()).toEqual(start)
    expect(disk.read('board.snapshot')).toEqual(snapshot)
  } finally {
    board?.destroy()
    db?.close()
    fs.rmSync(root, { recursive: true })
  }
})

test('an older early-voice piece is dropped', () => {
  const early = new VoiceEarly(() => 0)
  let changes = 0
  const stop = early.watch(() => changes++)
  expect(early.put(draft, 0, webm)).toBe('kept')
  expect(early.put(draft, 2, Uint8Array.of(9))).toBe('order')
  expect(early.put(draft, 1, Uint8Array.of(1))).toBe('kept')
  expect(early.put(draft, 0, Buffer.concat([webm, Buffer.of(9)]))).toBe('order')
  expect(early.hear(draft, 2)).toBeNull()
  expect(changes).toBe(2)
  expect(early.put(draft, 2, Uint8Array.of(2))).toBe('kept')
  expect(early.put(draft, 1, Uint8Array.of(9))).toBe('order')
  const next = early.hear(draft, 2)
  expect(next?.pieces).toBe(3)
  expect(next?.bytes).toEqual(Uint8Array.of(...webm, 1, 2))
  expect(changes).toBe(3)
  stop()
})
