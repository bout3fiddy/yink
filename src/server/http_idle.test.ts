import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BoardRegistry } from './board_registry'
import { idle_verdict_route } from './http_idle'
import { disk_open, session_storage } from './storage'
import { machine_key } from './whiteboard_keys'
import { idle_verdict_valid, type IdleVerdict } from '../shared/agent_idle'
import { time_real } from '../shared/time'

let root = ''
let registry: BoardRegistry | null = null

afterEach(() => {
  registry?.close()
  registry = null
  if (root !== '') fs.rmSync(root, { recursive: true, force: true })
  root = ''
})

function open_registry(clock: { now: number }) {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-route-'))
  const disk = disk_open(root)
  const storage = session_storage(root)
  let seq = 1
  registry = BoardRegistry.open({
    time: { ...time_real, now_ms: () => clock.now },
    disk,
    ...storage,
    id_create: () => String(seq++).padStart(16, '1'),
  })
  return { registry, key: machine_key(disk) }
}

function add_agent(reg: BoardRegistry, key: string, board: string, label: string) {
  const rev = reg.membership_revision(key, board)
  const added = reg.change_members(key, board, label, undefined, rev)
  if (typeof added === 'string' || added.member === null) throw new Error(String(added))
  const unsub = reg.subscribe(board, () => {}, added.member.id)
  if (unsub === null) throw new Error('subscribe failed')
  return { member: added.member, unsub }
}

function answer_one(
  reg: BoardRegistry,
  board_id: string,
  member: { id: string; label: string },
  at_ms: number,
) {
  const opened = reg.board(board_id)
  if (opened.kind !== 'board') throw new Error('board open failed')
  const event_id = Bun.randomUUIDv7()
  const req_id = Bun.randomUUIDv7()
  const hash = opened.board.document_state().hash
  const queued = opened.board.events.queue('sketch_notify', hash, at_ms, event_id, {
    text: 'hello',
    request_id: req_id,
    include_sketch: false,
  })
  if (typeof queued === 'string') throw new Error(queued)
  opened.board.events.stream_next(new Set(), member)
  opened.board.events.ack(event_id, 'received', undefined, undefined, member.id)
  opened.board.events.ack(event_id, 'working', undefined, undefined, member.id)
  const done = opened.board.events.ack(
    event_id,
    'updated',
    'Done.',
    { revision: 0, now_ms: at_ms + 1000 },
    member.id,
  )
  expect(typeof done).toBe('object')
  return opened.board
}

describe('idle_verdict_route', () => {
  test('ranks agents across boards and tracks viewers and unread answers', async () => {
    const base_ms = Date.now()
    const clock = { now: base_ms }
    const { registry: reg, key } = open_registry(clock)
    const a = reg.create('One')
    const b = reg.create('Two')
    if (a.kind !== 'created' || b.kind !== 'created') throw new Error('create failed')

    const first = add_agent(reg, key, a.session.id, 'Finch')
    clock.now = base_ms + 10_000
    const second = add_agent(reg, key, b.session.id, 'Alder')
    const board_a = answer_one(reg, a.session.id, first.member, base_ms + 5_000)
    reg.follow.apply({
      kind: 'read',
      board: b.session.id,
      lanes: { [second.member.id]: 1 },
      writer: 'device-1234',
    })

    const r1 = idle_verdict_route(reg, a.session.id, first.member.id, { warm_min: 1, kept_min: 1 })
    expect(r1.status).toBe(200)
    const v1 = (await r1.json()) as IdleVerdict
    expect(idle_verdict_valid(v1)).toBe(true)
    expect(v1).toMatchObject({
      board_open: false,
      busy: false,
      unread: true,
      rank: 2,
      total: 2,
      warm: false,
      kept: false,
    })

    const r2 = idle_verdict_route(reg, b.session.id, second.member.id, { warm_min: 1, kept_min: 1 })
    const v2 = (await r2.json()) as IdleVerdict
    expect(v2).toMatchObject({ rank: 1, total: 2, warm: true, kept: true, unread: false })

    const fake_socket = { send() {}, close() {}, readyState: 1 }
    expect(board_a.session_open('viewer-1', 'draw', fake_socket)).toBe(true)
    const r3 = idle_verdict_route(reg, a.session.id, first.member.id, { warm_min: 1, kept_min: 1 })
    expect(((await r3.json()) as IdleVerdict).board_open).toBe(true)

    board_a.session_close('viewer-1', fake_socket)
    first.unsub()
    expect(idle_verdict_route(reg, a.session.id, first.member.id).status).toBe(409)
    second.unsub()
  })
})

test('a sleeping member keeps the same verdict when its board closes', async () => {
  const { board_idle_close_ms } = await import('./board_registry')
  const base_ms = Date.now()
  const clock = { now: base_ms }
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-closed-'))
  const disk = disk_open(root)
  const storage = session_storage(root)
  let seq = 1
  const reg = BoardRegistry.open({
    time: {
      ...time_real,
      now_ms: () => clock.now,
      elapsed_ms: () => clock.now,
    },
    disk,
    ...storage,
    id_create: () => String(seq++).padStart(16, '1'),
  })
  registry = reg
  const key = machine_key(disk)
  const created = reg.create('Asleep')
  if (created.kind !== 'created') throw new Error('create failed')
  const session = created.session.id

  const members = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((label) => {
    const rev = reg.membership_revision(key, session)
    const added = reg.change_members(key, session, label, undefined, rev)
    if (typeof added === 'string' || added.member === null) throw new Error(String(added))
    return added.member
  })
  const target = members[5]!

  answer_one(reg, session, target, base_ms)
  reg.follow.apply({ kind: 'read', board: session, all: 0, writer: 'device-1234' })
  for (const member of members) reg.asleep_set(session, member.id, true)

  const open = (await (
    await idle_verdict_route(reg, session, target.id, { warm_min: 1, kept_min: 1 })
  ).json()) as IdleVerdict
  expect(open).toMatchObject({ rank: 1, total: 6, unread: true, warm: true, kept: true })

  clock.now = base_ms + board_idle_close_ms
  expect(reg.boards_close_idle()).toEqual([])
  expect(reg.board_open(session)).toBeNull()

  const closed = (await (
    await idle_verdict_route(reg, session, target.id, { warm_min: 1, kept_min: 1 })
  ).json()) as IdleVerdict
  expect(closed).toEqual(open)
})

test('listener reconnects do not outrank work recorded before a restart', async () => {
  const base = Date.now()
  const clock = { now: base }
  let seq = 1
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-restart-'))
  const open = () => {
    const disk = disk_open(root)
    return BoardRegistry.open({
      time: { ...time_real, now_ms: () => clock.now },
      disk,
      ...session_storage(root),
      id_create: () => String(seq++).padStart(16, '1'),
    })
  }
  let reg = open()
  registry = reg
  const key = machine_key(disk_open(root))
  const created = reg.create('Restart')
  if (created.kind !== 'created') throw new Error('create failed')
  const session = created.session.id
  const worker = add_agent(reg, key, session, 'Worker')
  const idler = add_agent(reg, key, session, 'Idler')

  clock.now = base + 10_000
  answer_one(reg, session, worker.member, base + 10_000)
  worker.unsub()
  idler.unsub()
  clock.now = base + 50_000
  expect(reg.subscribe(session, () => {}, worker.member.id)).not.toBeNull()
  clock.now = base + 51_000
  expect(reg.subscribe(session, () => {}, idler.member.id)).not.toBeNull()
  const reconnected = (await (
    await idle_verdict_route(reg, session, worker.member.id, { warm_min: 1, kept_min: 1 })
  ).json()) as IdleVerdict
  expect(reconnected).toMatchObject({ last_active_ms: base + 11_000, rank: 1, kept: true })
  reg.close()

  clock.now = base + 100_000
  reg = open()
  registry = reg
  expect(reg.subscribe(session, () => {}, worker.member.id)).not.toBeNull()
  clock.now = base + 101_000
  expect(reg.subscribe(session, () => {}, idler.member.id)).not.toBeNull()

  const after = (await (
    await idle_verdict_route(reg, session, worker.member.id, { warm_min: 1, kept_min: 1 })
  ).json()) as IdleVerdict
  expect(after).toMatchObject({
    last_active_ms: base + 11_000,
    rank: 1,
    warm: true,
    kept: true,
  })
})
