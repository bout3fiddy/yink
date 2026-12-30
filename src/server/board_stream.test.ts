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
