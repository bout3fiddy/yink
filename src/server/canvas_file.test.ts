import { expect, test } from 'bun:test'
import { createTLSchema } from '@tldraw/tlschema'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { restart_clock_jump, save_delay_ms, save_delay_ms_max } from '../shared/constants'
import { guest_shapes_max, shape_as_guest } from '../shared/multiplayer'
import { Prng } from '../simulation/prng'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { sketch_disk, sketch_save, sketch_square, sketch_write } from '../simulation/test_sketch'
import { globals_install, VirtualTime } from '../simulation/virtual_time'
import { Board } from './board'
import { board_file_name, type BoardFile } from './board_file'
import { disk_open, envelope_encode } from './storage'

test('closing a board after a deletion leaves no prune timer or late error', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-close-'))
  const disk = disk_open(directory)
  const time = new VirtualTime()
  const restore = globals_install(time, new Prng(1))
  const error = console.error
  const errors: unknown[][] = []
  try {
    Board.initialize_native(disk, '0000000000000001', '0000000000000002')
    const board = Board.open({ disk, time })
    const shape = sketch_square('shape:gone', 1)
    sketch_write(board['room'], store => store.put(shape))
    sketch_write(board['room'], store => store.delete(shape.id))
    expect(board['room'].getCurrentSnapshot().tombstones?.[shape.id]).toBeDefined()
    board.close()
    console.error = (...args) => { errors.push(args) }
    // sync-core throttles pruning for one second after deleting a record.
    const fired = time.run_next_elapsed(2_000)
    expect(errors).toEqual([])
    expect(fired).toBe(false)
  } finally {
    console.error = error
    restore()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('only the page push commits at NORMAL, with FULL restored before its answer', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-sync-'))
  const disk = disk_open(directory)
  const time = new VirtualTime()
  const active = disk.board_active
  let file: BoardFile | undefined
  disk.board_active = open => (file = active(open))
  let board: Board | undefined
  try {
    Board.initialize_native(disk, '0000000000000001', '0000000000000002')
    board = Board.open({ disk, time })
    const db = file!['db']!
    const mode = () => db.prepare('PRAGMA synchronous').get()?.synchronous
    expect(db.prepare('PRAGMA wal_autocheckpoint').get()?.wal_autocheckpoint).toBe(0)
    const commits: unknown[] = []
    const exec = db.exec.bind(db)
    db.exec = sql => {
      if (sql === 'COMMIT') commits.push(mode())
      exec(sql)
    }
    const replies: unknown[] = []
    const socket = { readyState: 1, send() { replies.push(mode()) }, close() {} }
    expect(board.session_open('pen', 'draw', socket)).toBe(true)
    board.session_message('pen', socket, JSON.stringify({
      type: 'connect', connectRequestId: 'pen', lastServerClock: 0,
      protocolVersion: 8, schema: createTLSchema().serialize(),
    }))
    // Cross the checkpoint threshold before the pen arrives. The copy must restart
    // the WAL and write its first frame, so the next push need not sync the header.
    const wal_bytes = () => fs.statSync(path.join(directory, board_file_name + '-wal')).size
    const fill = 4 * 1024 * 1024
    db.exec(`CREATE TABLE filler AS SELECT zeroblob(${fill}) AS bytes`)
    const shape = sketch_square('shape:page', 1)
    board.session_message('pen', socket, JSON.stringify({
      type: 'push', clientClock: 1, diff: { [shape.id]: ['put', shape] },
    }))
    expect(replies).toEqual([2, 2])
    expect(wal_bytes()).toBeGreaterThan(fill)
    time.advance(save_delay_ms)
    expect(wal_bytes()).toBeGreaterThan(0)
    expect(wal_bytes()).toBeLessThan(fill)
    sketch_write(board['room'], store => store.put(sketch_square('shape:server', 2)))
    const id = 'a'.repeat(36)
    expect(board.events.queue('sketch_notify', 'f'.repeat(16), 1, id)).toMatchObject({ id })
    expect(commits).toEqual([2, 1, 2, 2])
  } finally {
    board?.destroy()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('one guest push counts its own creates and deletes and caches only the final room', () => {
  const guest = { id: 'aaaaaaaaaaaaaaaa', name: 'Sam' }
  const disk = new SimulatedDisk()
  Board.initialize_native(disk, '0000000000000001', '0000000000000002')
  sketch_save(disk, Array.from({ length: guest_shapes_max - 2 }, (_, index) =>
    shape_as_guest(sketch_square(`shape:s${index}`, index), guest)))
  const board = Board.open({ disk, time: new VirtualTime() })
  const socket = { readyState: 1, send() {}, close() { this.readyState = 3 } }
  try {
    expect(board.session_open('guest', 'draw', socket, guest)).toBe(true)
    const send = (frame: object) => board.session_message('guest', socket, JSON.stringify(frame))
    send({
      type: 'connect', connectRequestId: 'guest', lastServerClock: 0,
      protocolVersion: 8, schema: createTLSchema().serialize(),
    })
    const before = board.document_state()
    const put = (id: string) => ['put', sketch_square(id, 1)]
    send({
      type: 'push', clientClock: 1,
      diff: {
        'shape:a': put('shape:a'), 'shape:b': put('shape:b'), 'shape:full': put('shape:full'),
        'shape:s1': ['remove'], 'shape:c': put('shape:c'), 'shape:extra': put('shape:extra'),
      },
    })
    expect(socket.readyState).toBe(1)
    expect(board.document_state().clock).toBe(before.clock + 1)
    expect(board.shapes()).toHaveLength(guest_shapes_max)
    expect(board.shapes_missing(['shape:a', 'shape:b', 'shape:c', 'shape:s1',
      'shape:full', 'shape:extra'])).toEqual(['shape:s1', 'shape:full', 'shape:extra'])
  } finally {
    board.destroy()
  }
})

test('the 1.13.0 copy waits for quiet or the deadline and imports old edits', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-copy-'))
  const disk = disk_open(directory)
  const time = new VirtualTime()
  const copy = () => new Uint8Array(fs.readFileSync(path.join(directory, 'board.snapshot')))
  let board: Board | undefined
  try {
    Board.initialize_native(disk, '0000000000000001', '0000000000000002')
    board = Board.open({ disk, time })
    const initial = copy()
    const put = (x: number) => sketch_write(board!['room'], (store) =>
      store.put(sketch_square('shape:ink', x)))
    await put(0)
    const live = disk.read('board.snapshot')
    expect(live).not.toEqual(initial)
    time.advance(save_delay_ms - 1)
    expect(copy()).toEqual(initial)
    time.advance(1)
    expect(live).toEqual(copy())

    for (let ms = 0; ms < save_delay_ms_max; ms += save_delay_ms / 2) {
      expect(live).toEqual(copy())
      await put(ms + 1)
      time.advance(save_delay_ms / 2)
    }
    expect(disk.read('board.snapshot')).toEqual(copy())
    expect(copy()).not.toEqual(live)

    await put(99)
    const committed = disk.read('board.snapshot')
    const clock = board.document_state().clock
    board.destroy()
    board = undefined
    expect(copy()).not.toEqual(committed)
    expect(disk.read('board.snapshot')).toEqual(committed)
    board = Board.open({ disk, time })
    expect(board.document_state().clock).toBe(clock + restart_clock_jump)
    board.close()
    board = undefined

    const older = sketch_disk([sketch_square('shape:old', 1)]).read('board.snapshot')!
    disk.write_atomic('board.snapshot', older)
    expect(disk.read('board.snapshot')).toEqual(older)
    board = Board.open({ disk, time })
    expect(board.shapes().map(record => record.id)).toEqual(['shape:old'])
  } finally {
    board?.destroy()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('the timed copy matches sync-core byte for byte with Unicode and deletions', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-bytes-'))
  const disk = disk_open(directory)
  const time = new VirtualTime()
  let board: Board | undefined
  try {
    Board.initialize_native(disk, '0000000000000001', '0000000000000002')
    board = Board.open({ disk, time })
    const room = board['room']
    const first = sketch_square('shape:one', 42)
    const last = sketch_square('shape:two', 15)
    await room.updateStore(store => {
      store.put(first)
      store.put({ ...last, meta: { note: '🖊️ Één, "two"\n]}\\' } })
    })
    await room.updateStore(store => store.delete(first.id))
    time.advance(save_delay_ms)
    const snapshot = room.getCurrentSnapshot()
    expect(snapshot.tombstones?.[first.id]).toBe(snapshot.documentClock)
    const payload = new TextEncoder().encode(JSON.stringify(snapshot))
    const expected = envelope_encode({ kind: 'board', label: '-', payload })
    expect(disk.read('board.snapshot')).toEqual(expected)
    const copy = fs.readFileSync(path.join(directory, 'board.snapshot'))
    expect(expected).toEqual(new Uint8Array(copy))
    board.destroy()
    board = undefined
    expect(disk.read('board.snapshot')).toEqual(expected)
  } finally {
    board?.destroy()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

// A deferred foreign key lets every statement succeed and fails COMMIT itself.
// The next push on the same connection proves the failed transaction was rolled back.
test('SQLite refusing COMMIT drops only the writer and leaves the next push usable', async () => {
  const disk = new SimulatedDisk()
  Board.initialize_native(disk, '0000000000000001', '0000000000000002')
  const board = Board.open({ disk, time: new VirtualTime() })
  const connect = (page: string) => {
    const closes: (number | undefined)[] = []
    const replies: string[] = []
    const socket = {
      readyState: 1,
      send(text: string) { replies.push(text) },
      close(code?: number) { closes.push(code); this.readyState = 3 },
    }
    const send = (frame: object) => board.session_message(page, socket, JSON.stringify(frame))
    expect(board.session_open(page, 'draw', socket)).toBe(true)
    send({
      type: 'connect', connectRequestId: page, lastServerClock: 0,
      protocolVersion: 8, schema: createTLSchema().serialize(),
    })
    expect(JSON.parse(replies.shift()!).type).toBe('connect')
    const push = (id: string) => send({
      type: 'push', clientClock: 1, diff: { [id]: ['put', sketch_square(id, 0)] },
    })
    return { push, closes, replies }
  }
  try {
    const db = disk['board']!['db']!
    db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE required (id INTEGER PRIMARY KEY);
      CREATE TABLE missing (id INTEGER REFERENCES required(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER refuse AFTER INSERT ON canvas_documents WHEN NEW.id='shape:refused'
        BEGIN INSERT INTO missing VALUES(1); END;
    `)
    const writer = connect('writer')
    const other = connect('other')
    const before = disk.read('board.snapshot')
    writer.push('shape:refused')
    expect(writer.closes[0]).toBe(1013)
    expect(db.prepare('PRAGMA synchronous').get()?.synchronous).toBe(2)
    await Promise.resolve()
    expect(writer.closes).not.toContain(4099)
    expect(writer.replies).toEqual([])
    expect(other.replies).toEqual([])
    expect(board.viewers_count()).toBe(1)
    expect(disk.read('board.snapshot')).toEqual(before)
    other.push('shape:accepted')
    expect(other.closes).toEqual([])
    expect(board.shapes().map(record => record.id)).toEqual(['shape:accepted'])
    expect(disk.read('board.snapshot')).not.toEqual(before)
  } finally {
    board.destroy()
  }
})
