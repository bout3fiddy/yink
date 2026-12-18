import { expect, test } from 'bun:test'
import { createTLSchema } from '@tldraw/tlschema'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { restart_clock_jump, save_delay_ms, save_delay_ms_max } from '../shared/constants'
import { guest_shapes_max, shape_as_guest } from '../shared/multiplayer'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { sketch_disk, sketch_save, sketch_square } from '../simulation/test_sketch'
import { VirtualTime } from '../simulation/virtual_time'
import { Board } from './board'
import { disk_open } from './storage'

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
    const put = (x: number) => board!['room'].updateStore((store) =>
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
