import { expect, test } from 'bun:test'
import * as page from '@tldraw/sync'
import * as board from '@tldraw/sync-core'
import { createTLSchema } from '@tldraw/tlschema'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { atom, createTLStore, type TLRecord, type TLStore } from 'tldraw'
import { StagedSocket } from '../client/staged_socket'
import { SyncJoin, join_take } from '../client/sync_join'
import { Board } from '../server/board'
import { board_file_name, push_receipts_max } from '../server/board_file'
import { disk_open } from '../server/storage'
import { sqlite_open } from '../runtime/sqlite'
import { ClientSocket } from './simulated_client'
import { SimulatedDisk } from './simulated_disk'
import { sketch_disk, sketch_square } from './test_sketch'
import { VirtualTime } from './virtual_time'

test('the page and the board load one patched sync-core', () => {
  expect(page.TLSyncClient).toBe(board.TLSyncClient)
  expect(page.TLSocketRoom).toBe(board.TLSocketRoom)
  expect(board.TLSyncClient.toString()).toContain('lastCommittedClientClock')
})

// Protocol 8 frames. Omitting storeId gives the exact opening and push of a cached page.
function open(room: Board, storeId?: string) {
  const tab = session(room, 'a', storeId)
  expect(tab.reply.type).toBe('connect')
  return tab
}

test('a cached 1.13.0 page can connect, commit and reconnect without a store id', () => {
  const disk = new SimulatedDisk()
  Board.initialize_native(disk, '0000000000000001', '0000000000000002')
  const room = Board.open({ disk, time: new VirtualTime() })
  try {
    const old = open(room)
    expect(old.reply).not.toHaveProperty('lastCommittedClientClock')
    old.put(0)
    expect(JSON.parse(old.replies[0]!).data[0]).toMatchObject({
      type: 'push_result', clientClock: 0, action: 'commit',
    })
    old.close()
    const next = open(room)
    expect(next.reply).not.toHaveProperty('lastCommittedClientClock')
    expect(next.reply.diff['shape:a']).toEqual(['put', sketch_square('shape:a', 0)])
  } finally {
    room.destroy()
  }
})

test('page receipts expire by last write and follow only the current SQLite canvas', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'page-receipts-'))
  const disk = disk_open(directory)
  const time = new VirtualTime()
  const id = (n: number) => String(n).padStart(21, '0')
  Board.initialize_native(disk, '0000000000000001', '0000000000000002')
  let room: Board | undefined
  try {
    // A board from before the patch has no receipt table.
    Board.open({ disk, time }).destroy()
    const db = sqlite_open(path.join(directory, board_file_name))
    db.exec('DROP TABLE canvas_receipts; PRAGMA user_version=2')
    db.close()
    room = Board.open({ disk, time })
    // Each writing stream connects separately. Count presence-only pushes
    // on the socket too, keeping the original document clocks under test.
    for (let i = 0; i < push_receipts_max; i++) {
      const tab = open(room, id(i))
      if (i === 0) tab.put(0)
      else {
        const clock = i === 2 ? 2 : 0
        for (let n = 0; n < clock; n++) tab.send({ type: 'push', clientClock: n })
        tab.move(clock, i)
      }
      tab.close()
    }
    const first = open(room, id(0))
    expect(first.reply.lastCommittedClientClock).toBe(0)
    for (let n = 1; n < push_receipts_max; n++) first.send({ type: 'push', clientClock: n })
    first.move(push_receipts_max, push_receipts_max)
    first.close()
    open(room, id(push_receipts_max)).move(0, push_receipts_max + 1)
    room.destroy()
    room = Board.open({ disk, time })
    const recent = open(room, id(0))
    expect(recent.reply.lastCommittedClientClock).toBe(push_receipts_max)
    recent.close()
    const expired = open(room, id(1))
    expect(expired.reply).not.toHaveProperty('lastCommittedClientClock')
    expired.close()
    expect(open(room, id(2)).reply.lastCommittedClientClock).toBe(2)
    room.destroy()
    disk.write_atomic('board.snapshot', sketch_disk([]).read('board.snapshot')!)
    room = Board.open({ disk, time })
    expect(open(room, id(0)).reply).not.toHaveProperty('lastCommittedClientClock')
  } finally {
    room?.destroy()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

const stream = 's'.repeat(21)
const other = 't'.repeat(21)
const guest = { id: '0000000000000003', name: 'visitor' }
const schema = createTLSchema().serialize()

function session(room: Board, tab: string, storeId?: string, visitor = false) {
  const frames: string[] = []
  const socket = {
    readyState: 1,
    send(text: string) { frames.push(text) },
    close() { this.readyState = 3 },
  }
  expect(room.session_open(tab, 'draw', socket, visitor ? guest : null)).toBe(true)
  const send = (frame: object) => room.session_message(tab, socket, JSON.stringify(frame))
  send({
    type: 'connect', connectRequestId: tab, protocolVersion: 8, schema, lastServerClock: -1,
    storeId,
  })
  const move = (clock: number, x: number, id = storeId) => send({
    type: 'push', clientClock: clock, storeId: id,
    diff: { ['shape:' + tab]: ['patch', { x: ['put', x] }] },
  })
  const put = (clock: number, x = clock, id = storeId) => send({
    type: 'push', clientClock: clock, storeId: id,
    diff: { ['shape:' + tab]: ['put', sketch_square('shape:' + tab, x)] },
  })
  return {
    replies: frames, socket, put, move, send,
    reply: frames.length ? JSON.parse(frames.shift()!) : undefined,
    close: () => room.session_close(tab, socket),
  }
}

function with_room(run: (room: Board) => void) {
  const disk = new SimulatedDisk()
  Board.initialize_native(disk, '0000000000000001', '0000000000000002')
  const room = Board.open({ disk, time: new VirtualTime() })
  try {
    run(room)
  } finally {
    room.destroy()
  }
}

test('the room refuses a gap even if a sender skips the first clock', () => with_room(room => {
  const pen = session(room, 'pen', stream)
  pen.put(1, 1)
  expect(room.shapes()).toHaveLength(0)
  expect(pen.socket.readyState).toBe(3)
  pen.close()
  const next = session(room, 'new', stream)
  expect(next.reply).not.toHaveProperty('lastCommittedClientClock')
  next.put(0, 0)
  expect(room.shapes()).toHaveLength(1)
}))

test('a duplicate clock cannot rewind a stream after reconnect', () => with_room(room => {
  const pen = session(room, 'pen', stream)
  pen.put(0, 0)
  pen.move(1, 1)
  pen.close()
  const next = session(room, 'new', stream)
  next.put(0, 2)
  next.close()
  expect(session(room, 'last', stream).reply.lastCommittedClientClock).toBe(1)
  expect(room.shapes()).toHaveLength(1)
}))

test('a push can write only the stream of its own connect', () => with_room(room => {
  const pen = session(room, 'pen', stream)
  pen.put(0, 0)
  pen.close()
  const peer = session(room, 'peer', other)
  peer.put(0, 1)
  peer.move(1, 2, stream)
  peer.close()
  expect(session(room, 'read', stream).reply.lastCommittedClientClock).toBe(0)
  expect(session(room, 'again', other).reply.lastCommittedClientClock).toBe(1)
}))

test('a different grant cannot read or take a live stream', () => with_room(room => {
  const pen = session(room, 'pen', stream)
  pen.put(0, 0)
  const peer = session(room, 'peer', stream, true)
  expect(peer.reply).toBeUndefined()
  expect(peer.socket.readyState).toBe(3)
  peer.put(1, 2)
  expect(room.shapes()).toHaveLength(1)
  pen.move(1, 3)
  pen.close()
  expect(session(room, 'next', stream).reply.lastCommittedClientClock).toBe(1)
}))

test('a guest knowing the store id cannot read or advance a parked device stream', () => {
  with_room(room => {
    const pen = session(room, 'pen', stream)
    pen.put(0, 0)
    pen.close()
    const peer = session(room, 'peer', stream, true)
    expect(peer.reply).not.toHaveProperty('lastCommittedClientClock')
    peer.put(0, 1)
    peer.put(1, 2)
    peer.close()
    expect(session(room, 'next', stream).reply.lastCommittedClientClock).toBe(0)
  })
})

test('the first paired connect names the same stream as a later socket', () => with_room(room => {
  const url = new URL('wss://paired/sync?session=a&storeId=' + other)
  const join = new SyncJoin(url, schema, 8, stream)
  const [, body] = join_take(url)!
  const socket = { readyState: 1, send() {}, close() {} }
  expect(room.session_open('early', 'draw', socket)).toBe(true)
  room.session_message('early', socket, body)
  room.session_message('early', socket, JSON.stringify({
    type: 'push', clientClock: 0, diff: { 'shape:a': ['put', sketch_square('shape:a', 1)] },
  }))
  room.session_close('early', socket)
  expect(session(room, 'next', stream).reply.lastCommittedClientClock).toBe(0)

  const frames: object[] = []
  const plain = new ClientSocket(frame => frames.push(frame), () => {})
  const staged = new StagedSocket(plain, () => () => {}, { set() {} }, join)
  const client = new board.TLSyncClient<TLRecord, TLStore>({
    store: createTLStore({ schema: createTLSchema() }), socket: staged,
    presence: atom('presence', null), didCancel: () => false, onLoad() {},
    onSyncError(reason) { throw new Error(reason) },
  })
  try {
    plain.status_set('online')
    expect(frames).toHaveLength(0)
    plain.status_set('offline')
    plain.status_set('online')
    expect(frames[0]).toMatchObject({ type: 'connect', storeId: stream })
  } finally {
    client.close()
    staged.close()
  }
}))

test('a guest stamp and a veto in one push cannot certify the whole push', () => {
  with_room(room => {
    const pen = session(room, 'pen', stream)
    pen.put(0, 0)
    pen.close()
    const peer = session(room, 'peer', other, true)
    peer.send({
      type: 'push', clientClock: 0, storeId: other,
      diff: {
        'shape:peer': ['put', sketch_square('shape:peer', 1)],
        'shape:pen': ['remove'],
      },
    })
    expect(room.shapes()).toHaveLength(2)
    expect(JSON.parse(peer.replies[0]!).data[0].action).toHaveProperty('rebaseWithDiff')
    peer.close()
    const { reply } = session(room, 'guest', other, true)
    expect(reply).not.toHaveProperty('lastCommittedClientClock')
    expect(reply.pushOutcomes).toEqual({ 0: [1, 0] })
  })
})

test('only an acknowledged exception can be forgotten on a live stream', () => with_room(room => {
  for (const acknowledged of [false, true]) {
    const id = acknowledged ? stream : other
    const name = acknowledged ? 'heard' : 'lost'
    const pen = session(room, name, id)
    pen.move(0, 1) // no record yet
    pen.send({
      type: 'push', clientClock: 1, firstPendingClock: acknowledged ? 1 : undefined,
      diff: { ['shape:' + name]: ['put', sketch_square('shape:' + name, 2)] },
    })
    pen.close()
    const { reply } = session(room, 'next' + name, id)
    expect(reply.nextClientClock).toBe(2)
    if (acknowledged) expect(reply.lastCommittedClientClock).toBe(1)
    else {
      expect(reply).not.toHaveProperty('lastCommittedClientClock')
      expect(reply.pushOutcomes).toEqual({ 0: [] })
    }
  }
}))

test('a full outcome window retains the last push and stops before the next', () => {
  // One changed field and many no-ops give a nested mask without saving their names.
  // {"10":[[[1,0,...]]]} takes twelve characters plus two per field.
  for (const count of [32761, 32762]) with_room(room => {
    const pen = session(room, 'pen', stream)
    pen.put(0)
    for (let n = 1; n < 10; n++) pen.send({ type: 'push', clientClock: n })
    const meta: Record<string, unknown> = { changed: ['put', 1] }
    for (let i = 1; i < count; i++) meta['f' + i] = ['delete']
    pen.send({
      type: 'push', clientClock: 10,
      diff: { 'shape:pen': ['patch', { meta: ['patch', meta] }] },
    })
    pen.move(11, 3)
    const full = count === 32762
    expect(pen.socket.readyState).toBe(full ? 3 : 1)
    pen.close()
    const { reply } = session(room, 'next', stream)
    expect(reply.nextClientClock).toBe(full ? 11 : 12)
    expect(JSON.stringify(reply.pushOutcomes).length).toBe(full ? 65536 : 65534)
    expect(reply.diff['shape:pen'][1].meta).toEqual({ changed: 1 })
    expect(reply.diff['shape:pen'][1].x).toBe(full ? 0 : 3)
  })
})

test('unscoped clocks cannot certify a device after a receipt table upgrade', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'earlier-receipts-'))
  const disk = disk_open(directory)
  const time = new VirtualTime()
  Board.initialize_native(disk, '0000000000000001', '0000000000000002')
  let room: Board | undefined
  try {
    room = Board.open({ disk, time })
    open(room).put(0)
    room.destroy()
    const db = sqlite_open(path.join(directory, board_file_name))
    db.exec(`PRAGMA user_version=1; DROP TABLE canvas_receipts;
      CREATE TABLE canvas_receipts (store TEXT PRIMARY KEY, clock INTEGER NOT NULL)`)
    db.prepare('INSERT INTO canvas_receipts VALUES (?, 999)').run(stream)
    db.close()
    room = Board.open({ disk, time })
    const pen = open(room, stream)
    expect(pen.reply).not.toHaveProperty('lastCommittedClientClock')
    expect(pen.reply.diff['shape:a']).toEqual(['put', sketch_square('shape:a', 0)])
    pen.move(0, 3)
    pen.close()
    expect(open(room, stream).reply.lastCommittedClientClock).toBe(0)
  } finally {
    room?.destroy()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('ink and receipt reach the same NORMAL commit and roll back together', () => {
  const disk = new SimulatedDisk()
  Board.initialize_native(disk, '0000000000000001', '0000000000000002')
  const room = Board.open({ disk, time: new VirtualTime() })
  try {
    const pen = open(room, stream)
    const db = disk['board']!['db']!
    const ink = db.prepare("SELECT id FROM canvas_documents WHERE id='shape:a'")
    const receipt = db.prepare('SELECT clock FROM canvas_receipts')
    const exec = db.exec.bind(db)
    const writes: unknown[] = []
    db.exec = sql => {
      if (sql === 'COMMIT') {
        writes.push([db.prepare('PRAGMA synchronous').get()?.synchronous,
          ink.get()?.id, receipt.get()?.clock])
      }
      exec(sql)
    }
    db.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE required (id INTEGER PRIMARY KEY);
      CREATE TABLE missing (id INTEGER REFERENCES required(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER refuse AFTER INSERT ON canvas_receipts
        BEGIN INSERT INTO missing VALUES(1); END`)
    pen.put(0)
    expect(writes).toEqual([[1, 'shape:a', 0]])
    expect(pen.replies).toEqual([])
    expect(ink.all()).toEqual([])
    expect(receipt.all()).toEqual([])
    expect(db.prepare('PRAGMA synchronous').get()?.synchronous).toBe(2)
  } finally {
    room.destroy()
  }
})

test('reconnect cannot accumulate full windows by claiming firstPendingClock zero', () => {
  with_room(room => {
    const pen = open(room, stream)
    pen.put(0)
    pen.close()
    const meta: Record<string, unknown> = { changed: ['put', 1] }
    for (let i = 1; i < 32768; i++) meta['f' + i] = ['delete']
    for (let clock = 1; clock <= 3; clock++) {
      const tab = open(room, stream)
      meta.changed = ['put', clock]
      tab.send({
        type: 'push', clientClock: clock, firstPendingClock: 0,
        diff: { 'shape:a': ['patch', { meta: ['patch', meta] }] },
      })
      tab.close()
      const next = open(room, stream)
      expect(Object.keys(next.reply.pushOutcomes)).toEqual([String(clock)])
      expect(next.reply.diff['shape:a'][1].meta).toEqual({ changed: clock })
      next.close()
    }
  })
})

test('resuming a socket without a stream handshake cannot bypass the receipt clock', () => {
  with_room(room => {
    const pen = open(room, stream)
    pen.put(0)
    const core = room['room']
    const snapshot = core.getSessionSnapshot('a')!
    expect(snapshot).toBeDefined()
    pen.close()
    const socket = { readyState: 1, send() {}, close() { this.readyState = 3 } }
    core.handleSocketResume({
      sessionId: 'a', socket, snapshot, meta: { guest: null, holder: 'local:owner' },
    })
    if (socket.readyState === 1) {
      core.handleSocketMessage('a', JSON.stringify({
        type: 'push', clientClock: 2, diff: { 'shape:a': ['patch', { x: ['put', 9] }] },
      }))
    }
    expect(room.shapes()).toEqual([sketch_square('shape:a', 0)])
    expect(socket.readyState).toBe(3)
    expect(open(room, stream).reply.lastCommittedClientClock).toBe(0)
  })
})

test('a session without a store id resumes and pushes without a handshake', () => {
  with_room(room => {
    const pen = open(room)
    pen.put(0)
    const core = room['room']
    const snapshot = core.getSessionSnapshot('a')!
    expect(snapshot).toBeDefined()
    expect(snapshot).not.toHaveProperty('pushStream')
    pen.close()
    const replies: string[] = []
    const socket = {
      readyState: 1, send(text: string) { replies.push(text) }, close() { this.readyState = 3 },
    }
    core.handleSocketResume({
      sessionId: 'a', socket, snapshot, meta: { guest: null, holder: 'local:owner' },
    })
    expect(socket.readyState).toBe(1)
    core.handleSocketMessage('a', JSON.stringify({
      type: 'push', clientClock: 7, diff: { 'shape:a': ['patch', { x: ['put', 9] }] },
    }))
    expect(JSON.parse(replies[0]!).data[0]).toMatchObject({
      type: 'push_result', clientClock: 7, action: 'commit',
    })
    expect(room.shapes()).toEqual([sketch_square('shape:a', 9)])
  })
})
