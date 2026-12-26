import { expect, test } from 'bun:test'
import { replaced } from './compare'
import type { Sent } from './outside/network'
import { Observed } from './world/observed'

function request(view: Observed, path = '/api/things'): Sent {
  const about: Sent = {
    to: { gone: false, enter: (run) => run() }, method: 'POST',
    url: 'https://local.test' + path + '?query=hidden', status: 200, headers: null,
  }
  view.begin(about)
  return about
}

function complete(view: Observed, sent: Sent, step: number, ...parts: string[]) {
  for (const part of parts) view.add(sent, Buffer.from(part))
  view.end(sent, step)
}

test('a base overlay uses only modified product sources and refuses missing inputs', () => {
  const diff = 'M\0src/app.tsx\0A\0src/simulation/new.ts\0M\0src/theme.css\0'
  expect(replaced(diff, 'src/simulation/compare.ts\0')).toEqual(['src/app.tsx'])
  expect(() => replaced('D\0src/old.ts\0', '')).toThrow()
  expect(() => replaced('A\0src/new.ts\0', '')).toThrow()
  expect(() => replaced('', 'src/new.ts\0')).toThrow()
})

test('reply order, object key order, whitespace and chunk boundaries alone do not count', () => {
  const old = new Observed()
  const now = new Observed()
  const [first, second] = [request(old), request(old)]
  complete(old, first, 3, '{"name":"same", "id":1}')
  complete(old, second, 4, '{"id":2}')
  const [a, b] = [request(now), request(now)]
  complete(now, b, 2, '{"id":2}')
  complete(now, a, 5, '{"id":1,', '"name":"same"}')
  expect(old.changes(now)).toEqual([])
})

test('show the first changed reply field, page boundary and file, without query or values', () => {
  const old = new Observed()
  const now = new Observed()
  complete(old, request(old), 5, '{"title":"private"}')
  complete(now, request(now), 5, '{"title":"other"}')
  complete(old, request(old, '/api/list'), 2, '{"item":{"color":"red"}}')
  complete(now, request(now, '/api/list'), 2, '{"item":{"color":null}}')
  old.pages.push([1n], [2n], [3n])
  now.pages.push([1n], [4n], [5n])
  old.files.set('/data/board.json', 1n)
  now.files.set('/data/board.json', 2n)
  expect(old.changes(now)).toEqual([
    'step 2, POST /api/list reply 1 body.item.color changed from string to null',
    'page snapshot changed before step 2',
    'file board.json changed at the end',
  ])
})

test('the first changed reply within one step follows completion order across routes', () => {
  const old = new Observed()
  const now = new Observed()
  for (const view of [old, now]) {
    const slow = request(view, '/api/slow')
    const fast = request(view, '/api/fast')
    complete(view, fast, 5, view === old ? '1' : '2')
    complete(view, slow, 5, view === old ? '1' : '2')
  }
  expect(old.changes(now)[0]).toContain('/api/fast')
})

test('a status alone, a missing response and a changed large value are all visible', () => {
  const a = new Observed()
  const b = new Observed()
  const first = request(a)
  const next = request(b)
  next.status = 204
  complete(a, first, 1)
  expect(a.changes(b)[0]).toContain('no longer completed')
  expect(b.changes(a)[0]).toContain('now completed')
  complete(b, next, 1)
  expect(a.changes(b)[0]).toContain('HTTP 200 to 204')
  const large = 'a'.repeat(100_000)
  const left = new Observed()
  const right = new Observed()
  complete(left, request(left), 3, large, 'A')
  complete(right, request(right), 3, large, 'B')
  expect(left.changes(right)[0]).toContain('body changed')
})
