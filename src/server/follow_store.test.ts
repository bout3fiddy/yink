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

    fs.rmSync(path.join(directory, 'follow.state'))
    fs.mkdirSync(path.join(directory, 'follow.state'))
    expect(() => new FollowStore(disk).read()).toThrow(StorageError)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

import { follow_empty, follow_epoch_pattern, path_follow } from '../shared/follow_state'
import { time_real } from '../shared/time'
import { BoardRegistry } from './board_registry'
import { follow_route } from './http_follow'
import { session_storage } from './storage'

test('a non-empty pre-epoch follow file is served under a stable epoch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-follow-legacy-'))
  const env = {
    time: time_real,
    disk: disk_open(dir),
    ...session_storage(dir),
    id_create: () => 'a'.repeat(16),
  }
  try {
    BoardRegistry.open(env).destroy()
    const legacy = {
      ...follow_empty(),
      version: 1,
      place: { ...follow_empty().place, place: 'settings', seq: 1, writer: 'tab_old_0001' },
    }
    const payload = new TextEncoder().encode(JSON.stringify(legacy))
    env.disk.write_atomic('follow.state', envelope_encode({ kind: 'follow', label: '-', payload }))
    const active = BoardRegistry.open(env)
    try {
      const url = new URL(`https://board.example${path_follow}`)
      const read = await follow_route(new Request(url), url, active, 30)
      const state = await read.json()
      expect(follow_epoch_pattern.test(state.epoch)).toBe(true)
      expect(state.version).toBe(1)
      expect(state.place.place).toBe('settings')

      const patch = { kind: 'place', board: null, place: 'home', writer: 'tab_new_0001' }
      const body = JSON.stringify(patch)
      const wrote = await follow_route(
        new Request(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': String(Buffer.byteLength(body)),
          },
          body,
        }),
        url,
        active,
        30,
      )
      const answered = await wrote.json()
      expect(answered.state.version).toBe(2)
      expect(answered.state.epoch).toBe(state.epoch)
      expect(answered.state.place.place).toBe('home')
    } finally {
      active.destroy()
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a saved old agent name keeps every follow draft and read mark', () => {
  const disk = new SimulatedDisk()
  const name = 'Bir\u200fch'
  const writer = 'tab_kept'
  const state = {
    version: 19,
    place: {
      board: 'default', place: null, page: null, chat_open: true, lane: name, seq: 4, writer,
    },
    reads: {
      default: { all: 2, lanes: { [name]: 5, constructor: 6, ['__proto__']: 7 } },
    },
    drafts: {
      default: { text: 'still writing', seq: 15, writer },
      [`default:${name}`]: { text: 'another lane', seq: 16, writer },
    },
  }
  const payload = new TextEncoder().encode(JSON.stringify(state))
  disk.write_atomic('follow.state', envelope_encode({ kind: 'follow', label: '-', payload }))
  const store = new FollowStore(disk)
  expect(store.read().drafts.default?.text).toBe('still writing')
  expect(store.read().reads.default?.all).toBe(2)
  store.apply({ kind: 'place', board: 'default', page: 'page:two', writer: 'tab_new_0001' })
  const again = new FollowStore(disk).read()
  expect(again.drafts.default?.text).toBe('still writing')
  expect(again.reads.default?.all).toBe(2)
  expect((again.reads.default?.lanes as Record<string, number>)['constructor']).toBe(6)
})

test('a legacy pre-epoch state keeps its served epoch across a restart after an edit', () => {
  const disk = new SimulatedDisk()
  let seq = 0
  const make_epoch = () => (++seq).toString(16).padStart(16, '0')
  const legacy = {
    ...follow_empty(),
    version: 5,
    place: { ...follow_empty().place, board: 'default', seq: 2, writer: 'tab_old_0001' },
    reads: { default: { all: 1, lanes: {} } },
    drafts: { default: { text: 'kept', seq: 3, writer: 'tab_old_0001' } },
  }
  const payload = new TextEncoder().encode(JSON.stringify(legacy))
  disk.write_atomic('follow.state', envelope_encode({ kind: 'follow', label: '-', payload }))
  const first = new FollowStore(disk, make_epoch)
  const before = first.served().epoch
  expect(typeof before).toBe('string')
  const edit = first.apply({
    kind: 'place', board: 'default', page: 'page:one', writer: 'tab_new_0001',
  })
  expect(edit.changed).toBe(true)
  expect(edit.state.epoch).toBeUndefined()
  const reopened = new FollowStore(disk, make_epoch)
  expect(reopened.served().epoch).toBe(before)
  expect(reopened.read().epoch).toBeUndefined()
  expect(reopened.read().drafts.default?.text).toBe('kept')
  expect(new FollowStore(disk, make_epoch).served().epoch).toBe(before)
  expect(seq).toBe(1)
})

test('a near-limit legacy follow file keeps its served epoch across a restart', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-follow-limit-'))
  try {
    const writer = 'tab_old_0001'
    const lanes: Record<string, number> = {}
    for (let i = 0; i < 1200; i += 1) {
      lanes[`L${i.toString(36).padStart(7, '0')}`.padEnd(63, 'a')] = 100 + i
    }
    const drafts: Record<string, { text: string; seq: number; writer: string }> = {}
    for (let i = 0; i < 8; i += 1) {
      drafts[i.toString(16).padStart(16, '0')] = { text: 'x'.repeat(24000), seq: 10 + i, writer }
    }
    const base = {
      version: 5,
      place: {
        board: 'default', place: null, page: null, chat_open: false, lane: null, seq: 2, writer,
      },
      reads: { default: { all: 100, lanes } },
      drafts,
    }
    const size_now = () => {
      const payload = new TextEncoder().encode(JSON.stringify(base))
      return envelope_encode({ kind: 'follow', label: '-', payload }).byteLength
    }
    const delta = follow_state_bytes_max - 5 - size_now()
    const first = '0'.repeat(16)
    drafts[first] = { text: 'x'.repeat(24000 + delta), seq: 10, writer }
    const payload = new TextEncoder().encode(JSON.stringify(base))
    const saved = envelope_encode({ kind: 'follow', label: '-', payload })
    expect(saved.byteLength).toBe(follow_state_bytes_max - 5)
    expect(envelope_encode({ kind: 'follow', label: '0'.repeat(16), payload }).byteLength)
      .toBeGreaterThan(follow_state_bytes_max)
    fs.writeFileSync(path.join(directory, 'follow.state'), saved)
    const disk = disk_open(directory)
    let created = 0
    const make_epoch = () => (++created).toString(16).padStart(16, '0')
    const grown: Record<string, number> = {}
    for (let i = 0; i < 32; i += 1) grown[`G${i}`.padEnd(63, 'g')] = 101 + i
    const refused = new FollowStore(disk, make_epoch)
    let threw = false
    try {
      refused.apply({ kind: 'read', board: 'default', lanes: grown, writer: 'tab_new_0001' })
    } catch (error) {
      threw = error instanceof StorageError
    }
    expect(threw).toBe(true)
    const before = refused.served().epoch
    const after = new FollowStore(disk, make_epoch).served().epoch
    expect(typeof before).toBe('string')
    expect(after).toBe(before)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a failing label write keeps one served epoch until the disk recovers', () => {
  const disk = new SimulatedDisk()
  const place = {
    board: 'default', place: null, page: null, chat_open: false, lane: null, seq: 2,
    writer: 'tab_old_0001',
  }
  const payload = new TextEncoder().encode(
    JSON.stringify({ version: 5, place, reads: { default: { all: 1, lanes: {} } }, drafts: {} }),
  )
  disk.write_atomic('follow.state', envelope_encode({ kind: 'follow', label: '-', payload }))
  let created = 0
  const make_epoch = () => (++created).toString(16).padStart(16, '0')
  const store = new FollowStore(disk, make_epoch)
  disk.write_fault_armed = true
  const first = store.served().epoch
  disk.write_fault_armed = true
  expect(store.served().epoch).toBe(first)
  disk.write_fault_armed = false
  const next = new FollowStore(disk, make_epoch).served().epoch
  expect(typeof first).toBe('string')
  expect(next).not.toBe(first)
  expect(new FollowStore(disk, make_epoch).served().epoch).toBe(next)
})

test('a follow patch whose directory sync fails still counts as applied', async () => {
  const { spyOn } = await import('bun:test')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-follow-sync-'))
  try {
    const disk = disk_open(directory)
    const store = new FollowStore(disk)
    const writer = 'tab_new_0001'
    expect(store.apply({ kind: 'place', board: null, place: 'home', writer }).changed).toBe(true)

    const sync = fs.fsyncSync.bind(fs)
    const failing = spyOn(fs, 'fsyncSync').mockImplementation((fd: number, ...rest: unknown[]) => {
      if (fs.fstatSync(fd).isDirectory()) {
        throw Object.assign(new Error('EIO'), { code: 'EIO' })
      }
      return (sync as (fd: number, ...args: unknown[]) => number)(fd, ...rest)
    })
    let failure: unknown = null
    let applied: ReturnType<FollowStore['apply']> | null = null
    try {
      applied = store.apply({ kind: 'place', board: null, place: 'settings', writer })
    } catch (error) {
      failure = error
    } finally {
      failing.mockRestore()
    }
    expect(failure).toBeNull()
    expect(applied).toMatchObject({ changed: true, state: { version: 2 } })
    expect(store.read().version).toBe(2)
    expect(new FollowStore(disk).read().place.place).toBe('settings')
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
