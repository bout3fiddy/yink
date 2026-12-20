import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { follow_state_bytes_max } from '../shared/follow_state'
import { todos_state_bytes_max } from '../shared/todos'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { FollowStore } from './follow_store'
import { disk_open, envelope_decode, envelope_encode, StorageError } from './storage'
import { TodoStore } from './todo_store'

// A place an earlier release could keep, since retired, costs the place and nothing more.
test('a saved place since retired keeps every read mark and draft', () => {
  const disk = new SimulatedDisk()
  const before = new FollowStore(disk)
  before.apply({ kind: 'draft', board: 'default', text: 'not sent yet', writer: 'tab_before' })
  before.apply({ kind: 'read', board: 'default', all: 2, writer: 'tab_before' })
  before.apply({ kind: 'place', board: null, place: 'home', writer: 'tab_before' })

  const decoded = envelope_decode(disk.read('follow.state')!, 'follow')
  if (!decoded.ok) throw new Error('the saved state does not decode')
  const old = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
  old.place.place = 'packs'
  const payload = new TextEncoder().encode(JSON.stringify(old))
  disk.write_atomic('follow.state', envelope_encode({ kind: 'follow', label: '-', payload }))

  const after = new FollowStore(disk).read()
  expect(after.drafts.default?.text).toBe('not sent yet')
  expect(after.reads.default?.all).toBe(2)
  expect(after.version).toBe(3)
  expect(after.place.place).toBeNull()
})

test('turning away and restarting preserves every chat read on both devices', () => {
  const disk = new SimulatedDisk()
  const host = new FollowStore(disk)
  const lanes = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`chat-${i}`, 34]))
  host.apply({ kind: 'read', board: 'default', all: 0, lanes, writer: 'tab_first' })
  host.apply({ kind: 'read', board: 'default', chat: 'later', seq: 34, writer: 'tab_other' })
  host.apply({ kind: 'place', board: null, place: 'home', writer: 'tab_other' })
  expect(new FollowStore(disk).read().reads.default).toEqual({
    all: 0, lanes: { ...lanes, later: 34 },
  })
})

test('oversized damaged follow and to-do files start fresh while non-files still refuse', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-follow-oversized-'))
  try {
    fs.writeFileSync(
      path.join(directory, 'follow.state'),
      Buffer.alloc(follow_state_bytes_max + 1, 1),
    )
    fs.writeFileSync(
      path.join(directory, 'todos.state'),
      Buffer.alloc(todos_state_bytes_max + 1, 1),
    )
    const disk = disk_open(directory)
    const follow = new FollowStore(disk)
    expect(follow.read()).toMatchObject({ version: 0, reads: {}, drafts: {} })
    follow.apply({ kind: 'draft', board: 'default', text: 'fresh', writer: 'tab_first' })
    expect(new FollowStore(disk).read().drafts.default?.text).toBe('fresh')

    const todos = new TodoStore(disk)
    expect(todos.read(10)).toMatchObject({ version: 0, items: [] })
    const item = { id: '00000000-0000-0000-0000-000000000001', title: 'first', board: 'default' }
    expect(todos.add(item, 20).ok).toBe(true)
    expect(new TodoStore(disk).read(20).items.map((one) => one.id)).toEqual([item.id])

    // A non-regular entry in place of follow.state still fails loudly instead of masking EISDIR.
    fs.rmSync(path.join(directory, 'follow.state'))
    fs.mkdirSync(path.join(directory, 'follow.state'))
    expect(() => new FollowStore(disk).read()).toThrow(StorageError)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
