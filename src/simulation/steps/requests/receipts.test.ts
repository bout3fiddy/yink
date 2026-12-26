import { expect, test } from 'bun:test'
import type { Comparison } from '../../world/comparisons'
import { unsure } from '../../world/slots'
import { Approvals, approved_words, type Draft } from './approvals'
import { ReceiptBody, receipt_bytes_max, record_check, untouched_check, Versions } from './receipts'
import { Revisions } from './revisions'

function observer() {
  const keys: string[] = []
  const compared = new Set<Comparison>()
  return {
    keys, compared, not_simulated: new Set<string>(),
    comparison: (name: Comparison) => compared.add(name),
    finding: (_: string, key: string) => {
      keys.push(key)
      return null
    },
  }
}

test('a complete write response can span chunks, even in the middle of a character', () => {
  const watch = observer()
  const reply = new ReceiptBody()
  const wanted = { name: '手', list: 'a'.repeat(110_000) }
  const body = Buffer.from(JSON.stringify(wanted))
  const cut = body.indexOf('手') + 1
  reply.add(body.subarray(0, cut))
  reply.add(body.subarray(cut))
  expect(reply.read(watch, '/write')).toEqual(wanted)
  expect(watch.keys).toEqual([])
})

test('empty or invalid completed receipts fail and a size limit is reported separately', () => {
  const watch = observer()
  for (const text of ['', 'null', '[]', '{']) {
    const reply = new ReceiptBody()
    reply.add(Buffer.from(text))
    expect(reply.read(watch, '/write')).toBeNull()
  }
  const large = new ReceiptBody()
  large.add(new Uint8Array(receipt_bytes_max + 1))
  expect(large.read(watch, '/write')).toBeNull()
  expect(watch.keys).toEqual(Array(4).fill('missing receipt: /write'))
  expect([...watch.not_simulated]).toEqual(['large receipt for /write'])
})

test('a change can be wrong even when every reader sees the same record', () => {
  const watch = observer()
  const got = { id: 'item', value: null, association: 'old' }
  const wanted = { value: 'new', association: null }
  record_check(watch, 'edit', wanted, got, { rows: [got] })
  expect(watch.keys).toEqual(['receipt: edit value', 'receipt: edit association'])
  expect([...watch.compared]).toEqual(['accepted fields', 'returned list'])
})

test('only the fields specified by a partial edit are compared with the request', () => {
  const watch = observer()
  const got = { id: 'item', choice: false, other: 42, nested: { times: [1, 3] } }
  const wanted = { choice: false, other: undefined, derived: unsure, nested: { times: [1, 3] } }
  record_check(watch, 'edit', wanted, got)
  expect(watch.keys).toEqual([])
  expect([...watch.compared]).toEqual(['accepted fields'])
  record_check(watch, 'edit', { id: 'different', choice: true }, got)
  expect(watch.keys).toEqual(['receipt: edit id', 'receipt: edit choice'])
})

test('the record has to be present once and match the snapshot in full', () => {
  const got = { id: 'one', name: 'new', value: 42 }
  const other = { ...got, id: 'two' }
  for (const rows of [undefined, [], [other], [got, got], [{ ...got, value: 2 }]]) {
    const watch = observer()
    record_check(watch, 'save', { name: 'new' }, got, { rows })
    expect(watch.keys).toEqual(['receipt: save inconsistent list'])
  }
  const watch = observer()
  record_check(watch, 'save', { name: 'new' }, got, { rows: [other, { ...got }] })
  expect(watch.keys).toEqual([])
  record_check(watch, 'save', { name: 'new' }, undefined)
  expect(watch.keys).toEqual(['receipt: save missing record'])
})

test('a comparison without any expected fields is not counted', () => {
  const watch = observer()
  record_check(watch, 'save', { a: undefined, b: unsure }, { id: 'one' })
  expect(watch.compared.size).toBe(0)
})

test('only consecutive changed versions on the same server establish the previous values', () => {
  const history = new Versions()
  const server = {}
  const items = (n: number) => [{ id: 'item', n }]
  const seen = (n: number, changed = true) => history.before(server, n, items(n), changed)
  expect(seen(2)).toEqual([])
  expect(seen(4)).toEqual([])
  expect(seen(3)).toEqual([])
  expect(seen(5)).toEqual(items(4))
  expect(seen(5)).toEqual([])
  expect(seen(6, false)).toEqual([])
  expect(history.before({}, 7, items(7), true)).toEqual([])
  expect(seen(7)).toEqual(items(6))
})

test('a patch preserves omitted fields, even when the new row and snapshot agree', () => {
  const watch = observer()
  const was = { id: 'row', choice: true, name: 'first', at: 1, note: 'keep', end: null }
  const now = { ...was, choice: false, name: null, at: 2, note: null, end: 3 }
  const patch = { choice: false, name: null, at: unsure, note: undefined }
  untouched_check(watch, 'save', Object.keys(was), patch, was, now)
  expect(watch.keys).toEqual(['changed too: save note', 'changed too: save end'])
  expect([...watch.compared]).toEqual(['untouched fields'])
})

const draft: Draft = {
  id: 'one', bundle_hash: 'revision', state: 'pending', agent: 'Robin',
  guest_name: 'Guest', shape_ids: ['shape:a'], text: 'first',
}
const accept = {
  action: 'accept', draft_id: draft.id, bundle_hash: draft.bundle_hash, edited_text: ' final ',
}
const receipt = { status: 'accepted', event_id: 'event', request_id: 'request' }

test('one draft can be accepted again only for the same edit and receipt', () => {
  const watch = observer()
  const log = new Approvals()
  log.saw('board', draft)
  log.decided(watch, 'board', accept, receipt, {})
  log.decided(watch, 'board', { ...accept, edited_text: 'final' }, receipt, {})
  expect(watch.keys).toEqual([])
  expect([...watch.compared]).toEqual(['approval retry'])
  log.decided(watch, 'board', { ...accept, edited_text: 'second' }, receipt, {})
  log.decided(watch, 'board', accept, { ...receipt, request_id: 'other' }, {})
  expect(watch.keys).toHaveLength(2)
  expect(log.accepted.size).toBe(1)
  expect([...log.accepted.values()][0]?.text).toBe('@Robin final')
})

test('compare the full approved message, request and selection at handoff', () => {
  const watch = observer()
  const log = new Approvals()
  log.saw('board', draft)
  log.decided(watch, 'board', accept, receipt, {})
  const approved = [...log.accepted.values()][0]!
  const exact = {
    text: '@Robin final', guest_name: 'Guest', request_id: 'request',
    selected_shapes: [{ id: 'shape:a' }],
  }
  approved_words(watch, approved, exact, 'agent')
  expect(watch.keys).toEqual([])
  approved_words(watch, approved, { ...exact, text: '@Finch final' }, 'chat')
  approved_words(watch, approved, { ...exact, request_id: 'other', selected_shapes: [] }, 'agent')
  expect(watch.keys).toEqual([
    'a different suggestion in chat', 'a different suggestion in agent',
    'a different selection for a suggestion',
  ])
})

const edit = {
  request_id: 'accepted', adds: [{ id: 'shape:new-a' }], deletes: [{ id: 'shape:old' }],
}
const fresh = 'shape:edit-123'
const written = {
  session: 'board', result: 'written', sequence: 3, base_sequence: 4, reverts: null,
  minted: [{ placeholder: 'shape:new-a', id: fresh }], hashes: { [fresh]: 'hash' },
}

test('a later replay can have a newer base, but every added record must be named once', () => {
  const watch = observer()
  const changes = new Revisions()
  changes.edit(watch, 'board', edit, written)
  changes.edit(watch, 'board', edit, { ...written, result: 'replayed', base_sequence: 13 })
  expect(watch.keys).toEqual([])
  changes.edit(watch, 'board', edit, { ...written, hashes: {} })
  changes.edit(watch, 'board', edit, { ...written, minted: [] })
  changes.edit(watch, 'board', edit, { ...written, base_sequence: 13 })
  changes.edit(watch, 'board', { ...edit, dry_run: true }, written)
  expect(watch.keys).toHaveLength(4)
})

test('Undo and Redo must each change the page, even if the round trip is identical', () => {
  const watch = observer()
  const changes = new Revisions()
  changes.edit(watch, 'board', edit, written)
  const revert = (n: number) => changes.revert(watch, 'board', { sequence: n, seen: n },
    { ...written, sequence: n + 1, base_sequence: n + 2, reverts: n, minted: [] })
  const old = new Map([['shape:old', {}]])
  const now = new Map([[fresh, {}], ['shape:other', {}]])
  revert(3)
  const untouched = () => false
  changes.page(watch, 'board', 4, now, old, untouched)
  revert(4)
  changes.page(watch, 'board', 5, old, now, untouched)
  expect(watch.keys).toEqual([])
  const changed = new Map([[fresh, { value: 'different' }]])
  changes.page(watch, 'board', 5, old, changed, (id) => id === fresh)
  expect(watch.keys).toEqual([])
  changes.page(watch, 'board', 4, now, now, untouched)
  changes.page(watch, 'board', 5, old, old, untouched)
  changes.page(watch, 'board', 5, old, changed, untouched)
  expect(watch.keys).toEqual([
    'a revert leaves the wrong records', 'a revert leaves the wrong records',
    'a revert restores another record',
  ])
})
