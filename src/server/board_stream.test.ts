import { expect, test } from 'bun:test'
import { SimulatedDisk } from '../simulation/simulated_disk'
import type { BoardEvent } from '../shared/whiteboard'
import { BoardStream } from './board_stream'

const event = (id: string): BoardEvent => ({
  id,
  kind: 'sketch_notify',
  sketch_hash: 'a'.repeat(64),
  created_at_ms: 1,
  state: 'queued',
})

test('an unconfirmed stream write is not overwritten by the next board', () => {
  const disk = new SimulatedDisk()
  const stream = new BoardStream(disk)
  stream.open(1)
  disk.on_write = (name) => {
    if (name === 'stream.state') throw new Error('directory sync failed')
  }
  expect(() => stream.observe('default', [event('one')], 2)).toThrow()
  disk.on_write = undefined
  stream.observe('b'.repeat(16), [event('two')], 3)
  const reopened = new BoardStream(disk)
  reopened.open(4)
  const seen = reopened.after(0, 10).entries.map((entry) => entry.request)
  expect(seen).toEqual(['one', 'two'])
})

test('a stream write that fails after rename still records the request holder', () => {
  const disk = new SimulatedDisk()
  const stream = new BoardStream(disk)
  stream.open(1)
  const board = '0123456789abcdef'
  const request_id = '01a2842e-0f13-7f76-89f9-0123456789ab'
  const held = { id: 'm-00000000000000aa-1', label: 'Agent One' }
  const write_atomic = disk.write_atomic.bind(disk)
  let armed = true
  disk.write_atomic = (name, bytes, approval) => {
    write_atomic(name, bytes, approval)
    if (armed && name === 'stream.state') {
      armed = false
      throw new Error('directory sync failed')
    }
  }
  const held_event: BoardEvent = { ...event('event-one'), request_id, held_for: held }
  expect(() => stream.observe(board, [held_event], 2)).toThrow('directory sync failed')
  expect(stream.taker(board, request_id)).toBe(held.label)
  expect(stream.after(0, 10).entries.map((entry) => entry.request)).toEqual(['event-one'])
})

test('a board forgotten while the stream is closed leaves no saved note', async () => {
  const { envelope_decode } = await import('./storage')
  const disk = new SimulatedDisk()
  const board = '0123456789abcdef'
  const first = new BoardStream(disk)
  first.open(1)
  first.observe(board, [event('one')], 2)
  const closed = new BoardStream(disk)
  closed.forget(board)
  expect(closed.opened()).toBe(false)
  const decoded = envelope_decode(disk.read('stream.state')!, 'stream')
  if (!decoded.ok) throw Error(decoded.reason)
  const saved = JSON.parse(new TextDecoder().decode(decoded.envelope.payload)) as {
    noted: Record<string, unknown>
  }
  expect(saved.noted[board]).toBeUndefined()
})
