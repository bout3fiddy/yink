import { expect, test } from 'bun:test'
import { join_chars_max, join_header, join_id } from '../shared/sync_join'
import { join_read } from './sync_join'

const join = {
  type: 'connect', connectRequestId: join_id, schema: { schemaVersion: 2 },
  protocolVersion: 9, lastServerClock: -1,
}
const message = JSON.stringify(join)
const read = (body: string) => join_read('/sync?parts=1', [[join_header, body]])

test('only the single initial sync message can ride with a socket open', () => {
  expect(read(message)).toBe(message)
  expect(join_read('/api/held', [[join_header, message]])).toBeNull()
  expect(join_read('/sync', [[join_header, message], [join_header, message]])).toBeNull()
  for (const change of [
    { type: 'push' }, { type: 'ping' }, { lastServerClock: 1 }, { connectRequestId: '' },
    { schema: null }, { schema: [] }, { protocolVersion: 9.5 },
  ]) expect(read(JSON.stringify({ ...join, ...change }))).toBeNull()
  for (const body of ['{', 'null', '[]', '1_' + message, message + '\n', message + '\x00']) {
    expect(read(body)).toBeNull()
  }
  expect(read(message.padEnd(join_chars_max))).not.toBeNull()
  expect(read(message.padEnd(join_chars_max + 1))).toBeNull()
})
