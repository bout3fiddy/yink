import { expect, test } from 'bun:test'
import { SyncJoin, join_take } from './sync_join'
import { join_header } from '../shared/sync_join'

const address = (name = 'a') =>
  new URL('wss://paired/sync?role=draw&session=board&parts=1&front=newest&storeId=' + name)
const connect = {
  type: 'connect', connectRequestId: 'native', schema: { schemaVersion: 2 },
  protocolVersion: 9, lastServerClock: -1,
}
const start = (url = address()) => new SyncJoin(url, connect.schema, connect.protocolVersion)

test('only the store that offered this exact opening can combine a connect', () => {
  const url = address()
  const visit = start(url)
  for (const key of ['session', 'role', 'storeId', 'generation', 'front', 'parts']) {
    const other = new URL(url)
    other.searchParams.set(key, 'different')
    expect(join_take(other)).toBeNull()
  }
  const [key, body] = join_take(url)!
  expect(key).toBe(join_header)
  const first = JSON.parse(body)
  expect(first).toEqual({ ...connect, connectRequestId: 'yink-open' })
  expect(join_take(url)).toBeNull()
  expect(visit.send(connect)).toBe('sent')
  expect(visit.read(first)).toEqual(connect)
  expect(visit.send(connect)).toBe('send')
})

test('old hosts, closed, interrupted or replaced openings use ordinary sync', () => {
  const url = address()
  const old = start()
  const next = start()
  old.stop()
  expect(old.send(connect)).toBe('send')
  expect(join_take(url)).not.toBeNull()
  next.stop()
  expect(next.send(connect)).toBe('send')
  const legacy = start()
  expect(legacy.send(connect)).toBe('send')
  expect(join_take(url)).toBeNull()
})

test('a different schema, clock or protocol must reconnect without the early offer', () => {
  for (const change of [{ schema: {} }, { lastServerClock: 1 }, { protocolVersion: 8 }]) {
    const visit = start()
    expect(join_take(address())).not.toBeNull()
    expect(visit.send({ ...connect, ...change })).toBe('restart')
    expect(visit.send(connect)).toBe('send')
  }
})

test('an offer whose socket never opened does not swallow the next connect', async () => {
  const { ClientSocket } = await import('../simulation/simulated_client')
  const { StagedSocket } = await import('./staged_socket')
  const url = address('lost')
  const visit = start(url)
  expect(join_take(url)).not.toBeNull()
  const sent: object[] = []
  const inner = new ClientSocket((message) => sent.push(message), () => {})
  const staged = new StagedSocket(inner, () => () => {}, { set() {} }, visit)
  inner.status_set('online')
  staged.sendMessage(connect)
  expect(sent).toEqual([connect])
  staged.close()
})
