import { expect, test } from 'bun:test'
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
