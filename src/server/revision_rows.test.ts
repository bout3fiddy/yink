import { expect, test } from 'bun:test'
import { createTLSchema } from '@tldraw/tlschema'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { sketch_square } from '../simulation/test_sketch'
import { VirtualTime } from '../simulation/virtual_time'
import { Board } from './board'
import type { SceneRecord } from './native_room_view'
import { BoardFileError } from './storage'

const square = sketch_square('shape:new-box', 1) as unknown as SceneRecord
const edit = {
  base_sequence: 1, request_id: 'add-square',
  request: { adds: [square], updates: [], deletes: [] },
}

test('a deferred receipt constraint refuses COMMIT without sending a patch to a page', async () => {
  const disk = new SimulatedDisk()
  Board.initialize_native(disk, '0000000000000001', '0000000000000002')
  const board = Board.open({ disk, time: new VirtualTime() })
  const replies: string[] = []
  const socket = {
    readyState: 1,
    send(text: string) { replies.push(text) },
    close() { this.readyState = 3 },
  }
  try {
    expect(board.session_open('watch', 'draw', socket)).toBe(true)
    board.session_message('watch', socket, JSON.stringify({
      type: 'connect', connectRequestId: 'watch', lastServerClock: 0,
      protocolVersion: 8, schema: createTLSchema().serialize(),
    }))
    expect(JSON.parse(replies.shift()!).type).toBe('connect')
    const snapshot = disk.read('board.snapshot')
    const journal = disk.read('native.journal')
    const db = disk['board']!['db']!
    db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE required (id INTEGER PRIMARY KEY);
      CREATE TABLE missing (id INTEGER REFERENCES required(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER refuse AFTER INSERT ON revisions BEGIN INSERT INTO missing VALUES(1); END;
    `)
    expect(board.native.edit(edit, () => true).kind).toBe('unavailable')
    await Promise.resolve()
    expect(replies).toEqual([])
    expect(socket.readyState).toBe(1)
    expect(disk.read('board.snapshot')).toEqual(snapshot)
    expect(disk.read('native.journal')).toEqual(journal)
    expect(board.native.revision).toBe(0)
    db.exec('DROP TRIGGER refuse')
    const retry = board.native.edit(edit, () => true)
    expect(retry).toMatchObject({
      kind: 'written', sequence: 1,
      minted: [{ placeholder: square.id, id: 'shape:edit-0000000000000002-1' }],
    })
    await Promise.resolve()
    expect(replies.join('')).toContain('shape:edit-0000000000000002-1')
    expect(disk['files'].get('native.journal')).toEqual(disk.read('native.journal')!)
  } finally {
    board.destroy()
  }
})

test('a missing receipt fails the board file checksum even with an intact old copy', () => {
  const disk = new SimulatedDisk()
  Board.initialize_native(disk, '0000000000000001', '0000000000000002')
  const board = Board.open({ disk, time: new VirtualTime() })
  try {
    expect(board.native.edit(edit, () => true).kind).toBe('written')
    const copy = disk['files'].get('native.journal')
    disk['board']!['db']!.exec('DELETE FROM revisions')
    expect(() => disk.read('native.journal')).toThrow(BoardFileError)
    expect(disk['files'].get('native.journal')).toEqual(copy)
  } finally {
    board.destroy()
  }
})
