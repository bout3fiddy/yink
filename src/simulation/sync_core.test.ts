import { expect, test } from 'bun:test'
import { SyncJoin, join_take } from '../client/sync_join'
import * as page from '@tldraw/sync'
import * as board from '@tldraw/sync-core'
import { createTLSchema } from '@tldraw/tlschema'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Board } from '../server/board'
import { board_file_name, push_receipts_max } from '../server/board_file'
import { disk_open } from '../server/storage'
import { sqlite_open } from '../runtime/sqlite'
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
  const replies: string[] = []
  const socket = {
    readyState: 1,
    send(data: string) { replies.push(data) },
    close() { this.readyState = 3 },
  }
  const send = (frame: object) => room.session_message('tab', socket, JSON.stringify(frame))
  expect(room.session_open('tab', 'draw', socket)).toBe(true)
  send({
    type: 'connect', connectRequestId: 'tab', protocolVersion: 8,
    schema: createTLSchema().serialize(), lastServerClock: -1, storeId,
  })
  const reply = JSON.parse(replies.shift()!)
  expect(reply.type).toBe('connect')
  const put = (x: number, id = storeId) => send({
    type: 'push', clientClock: x, storeId: id,
    diff: { 'shape:a': ['put', sketch_square('shape:a', x)] },
  })
  return { reply, replies, put, close: () => room.session_close('tab', socket) }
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
    db.exec('DROP TABLE canvas_receipts')
    db.close()
    room = Board.open({ disk, time })
    const tab = open(room) // paired opening can precede the client's first connect
    for (let i = 0; i < push_receipts_max; i++) tab.put(i, id(i))
    tab.close()
    const first = open(room, id(0))
    expect(first.reply.lastCommittedClientClock).toBe(0)
    first.put(push_receipts_max)
    first.put(push_receipts_max + 1, id(push_receipts_max))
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

function session(room: Board, tab: string, storeId: string, visitor = false) {
  const frames: string[] = []
  const socket = {
    readyState: 1,
    send(text: string) { frames.push(text) },
    close() { this.readyState = 3 },
  }
  expect(room.session_open(tab, 'draw', socket, visitor ? guest : null)).toBe(true)
  const send = (frame: object) => room.session_message(tab, socket, JSON.stringify(frame))
  const connect = (id: string) => send({
    type: 'connect', connectRequestId: tab, protocolVersion: 8, schema, lastServerClock: -1,
    storeId: id,
  })
  connect(storeId)
  const put = (clock: number, x: number, id = storeId) => send({
    type: 'push', clientClock: clock, storeId: id,
    diff: { ['shape:' + tab]: ['put', sketch_square('shape:' + tab, x)] },
  })
  return {
    frames, socket, connect, put, send,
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
  pen.put(1, 1)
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
  peer.put(1, 2, stream)
  peer.close()
  expect(session(room, 'read', stream).reply.lastCommittedClientClock).toBe(0)
  expect(session(room, 'again', other).reply.lastCommittedClientClock).toBe(1)
}))

test('a second live socket cannot read or take a stream', () => with_room(room => {
  const pen = session(room, 'pen', stream)
  pen.put(0, 0)
  const peer = session(room, 'peer', stream)
  expect(peer.reply).toBeUndefined()
  expect(peer.socket.readyState).toBe(3)
  peer.put(1, 2)
  expect(room.shapes()).toHaveLength(1)
  pen.put(1, 3)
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
  const url = new URL('wss://paired/sync?session=a&storeId=' + stream)
  const join = new SyncJoin(url, schema, 8)
  const [, body] = join_take(url)!
  const socket = { readyState: 1, send() {}, close() {} }
  expect(room.session_open('early', 'draw', socket)).toBe(true)
  room.session_message('early', socket, body)
  room.session_message('early', socket, JSON.stringify({
    type: 'push', clientClock: 0, diff: { 'shape:a': ['put', sketch_square('shape:a', 1)] },
  }))
  room.session_close('early', socket)
  expect(session(room, 'next', stream).reply.lastCommittedClientClock).toBe(0)
  join.stop()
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
    expect(JSON.parse(peer.frames[0]!).data[0].action).toHaveProperty('rebaseWithDiff')
    peer.close()
    const { reply } = session(room, 'guest', other, true)
    expect(reply).not.toHaveProperty('lastCommittedClientClock')
    expect(reply.pushOutcomes).toEqual({ 0: [1, 0] })
  })
})
