import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bindings_prune } from '../cli/whiteboard_file'
import { board_default_id } from '../shared/board_session'
import { board_sessions_count_max, save_delay_ms, save_delay_ms_max } from '../shared/constants'
import { png_blank } from '../shared/png'
import { Prng } from '../simulation/prng'
import { SimulatedCrash, SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { sketch_disk, sketch_square, sketch_write } from '../simulation/test_sketch'
import { microtasks_drain, VirtualTime } from '../simulation/virtual_time'
import { Board } from './board'
import { shots_read } from './page_shot_file'
import { BoardEvents } from './board_events'
import { BoardRegistry, board_idle_close_ms } from './board_registry'
import { envelope_decode, envelope_encode, StorageError } from './storage'

function fixture() {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', Buffer.from('a'.repeat(64)))
  return { env, registry }
}

function create(registry: BoardRegistry, name: string | null = null) {
  const result = registry.create(name)

  if (result.kind !== 'created') throw Error(result.kind)

  return result.session.id
}

function room(registry: BoardRegistry, id: string) {
  const result = registry.board(id)

  if (result.kind !== 'board') throw Error(result.kind)

  return result.board
}

const socket = { readyState: 1, send: () => {}, close: () => {} }

function later(time: VirtualTime, ms: number) {
  const until_ms = time.now_ms() + ms

  while (time.run_next(until_ms)) {}
}

let requests_made = 0

function requested(registry: BoardRegistry, id: string, text: string) {
  const now_ms = registry.now_ms()
  const stamp = now_ms.toString(16).padStart(12, '0')
  requests_made += 1
  const count = requests_made.toString(16).padStart(12, '0')
  const request_id = `${stamp.slice(0, 8)}-${stamp.slice(8)}-7aaa-8000-${count}`
  const request = { request_id, text, include_sketch: false }
  const hash = '1'.repeat(16)
  const journal = room(registry, id).events
  const event = journal.queue('sketch_notify', hash, now_ms, crypto.randomUUID(), request)

  if (typeof event === 'string') throw Error(event)

  return event
}

test('a quiet board closes after ten minutes, one with a page or an agent listening not', () => {
  const { env, registry } = fixture()
  const time = env.time as VirtualTime
  const [quiet, paged] = [create(registry, 'Quiet'), create(registry, 'Paged')]
  const linked = registry.create('Listened', 'owner-listened')

  if (linked.kind !== 'created') throw Error(linked.kind)

  const listened = linked.session.id
  const asked = requested(registry, quiet, 'Draw a house')
  room(registry, paged).session_open('pen', 'draw', socket)
  room(registry, listened)
  const left = registry.subscribe(listened, () => {})
  const open = () => [quiet, paged, listened].map((id) => registry.board_open(id) !== null)

  later(time, board_idle_close_ms - 1)
  expect(registry.boards_close_idle()).toEqual([])
  expect(open()).toEqual([true, true, true])
  later(time, 1)
  expect(registry.boards_close_idle()).toEqual([])
  expect(open()).toEqual([false, true, true])
  expect(registry.board_open(board_default_id)).not.toBeNull()
  expect(registry.summary(quiet)?.asks.map((ask) => [ask.title, ask.state])).toEqual([
    ['Draw a house', 'working'],
  ])

  registry.board_open(paged)!.session_close('pen', socket)
  left?.()
  later(time, board_idle_close_ms - 1)
  expect(registry.boards_close_idle()).toEqual([])
  expect(open()).toEqual([false, true, true])
  later(time, 1)
  expect(registry.boards_close_idle()).toEqual([])
  expect(open()).toEqual([false, false, false])
  expect(registry.open_count()).toBe(1)

  const heard: boolean[] = []
  registry.subscribe(listened, (detached) => heard.push(detached))
  const sent = requested(registry, listened, 'Label the door')
  registry.requests_ready(listened)
  expect(heard).toEqual([false])
  expect(room(registry, listened).events.eligible('initial').map((e) => e.id)).toEqual([sent.id])
  expect(room(registry, quiet).events.outstanding().map((e) => e.id)).toEqual([asked.id])
  expect(registry.summary(quiet)?.asks).toHaveLength(1)
  registry.destroy()
})

test('a host that leaves its board, or is let go of it, leaves no binding behind', () => {
  const key = 'a'.repeat(64)
  const { registry } = fixture()
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bindings-prune-')))
  const linked = registry.link('first')

  if (linked.kind !== 'created') throw Error(linked.kind)

  const [next, last] = [create(registry, 'Next'), create(registry, 'Last')]
  const kept = (revision: string) => fs.writeFileSync(path.join(folder, `${revision}.json`), '{}')
  const attached = (target: string) => {
    const plan = registry.inspect_deliveries(key, target, 'first')!.public
    expect(registry.attach(key, target, 'first', { ...plan, interrupt: null }, kept)).toBe(
      'attached',
    )
    return `${plan.revision}.json`
  }
  const left = () => {
    bindings_prune(folder, registry.bindings_live())
    return fs.readdirSync(folder).sort()
  }

  try {
    fs.writeFileSync(path.join(folder, '.unfinished.partial'), '')
    const first = attached(next)
    expect(left()).toEqual(['.unfinished.partial', first])
    const second = attached(last)
    expect(left()).toEqual(['.unfinished.partial', second])

    const proof = registry.membership_revision(key, last)
    expect(registry.change_members(key, last, null, 'initial', proof)).toEqual({ member: null })
    expect(registry.owner(last)).toBeNull()
    expect(left()).toEqual(['.unfinished.partial'])
  } finally {
    registry.destroy()
    fs.rmSync(folder, { recursive: true })
  }
})

test('pre-session ink cannot be initialized as an empty board', () => {
  const disk = sketch_disk([sketch_square('shape:before', 0)])
  const env = registry_environment_simulated(new VirtualTime(), disk)
  const before = disk.read('board.snapshot')
  expect(() => BoardRegistry.open(env)).toThrow(StorageError)
  expect(disk.read('board.snapshot')).toEqual(before)
  expect(disk.read('sessions.registry')).toBeNull()
  expect(disk.read('native.journal')).toBeNull()
})

test('a Mac with a tab on each of nine boards leaves room to open another', () => {
  const { registry } = fixture()
  const watched = Array.from({ length: 9 }, () => create(registry))
  const fresh = create(registry)

  for (const id of watched) expect(room(registry, id).session_open(id, 'stage', socket)).toBe(true)

  expect(registry.board(fresh).kind).toBe('board')
  expect(room(registry, fresh).session_open(fresh, 'draw', socket)).toBe(true)

  for (const id of watched) expect(registry.board_open(id)?.idle()).toBe(false)
})

test('a full list refuses another board, and opens every board it lists at once', () => {
  const { registry } = fixture()
  const ids = Array.from({ length: board_sessions_count_max - 1 }, () => create(registry))
  expect(registry.create(null)).toEqual({ kind: 'full' })
  expect(() => registry.create('two\nlines')).toThrow('clean name')

  for (const id of ids) {
    expect(room(registry, id).native.revision).toBe(0)
    expect(room(registry, id).session_open(id, 'draw', socket)).toBe(true)
  }

  expect(registry.open_count()).toBeGreaterThanOrEqual(ids.length)
  expect(registry.open_count()).toBeLessThanOrEqual(board_sessions_count_max)

  for (const id of ids) {
    expect(registry.board(id).kind).toBe('board')
    expect(registry.board_open(id)?.idle()).toBe(false)
  }

  registry.destroy()
})

test('deletion crash cuts preserve other rooms, close sockets and never reissue an id', () => {
  for (const cut of ['before', 'renamed', 'cleanup', 'completion'] as const) {
    const { env, registry } = fixture()
    env.id_create = () => '1234567890abcdef'
    const peer = create(registry, 'Peer')
    const square = sketch_disk([sketch_square('shape:peer', 0)]).read('board.snapshot')!
    env.disk_board(peer).write_atomic('board.snapshot', square)
    const link = registry.link('owner')

    if (link.kind !== 'created') throw Error(link.kind)

    const id = link.session.id
    let closed = false
    room(registry, id).session_open('pen', 'draw', {
      ...socket,
      close: () => {
        closed = true
      },
    })
    const remove = env.disk_remove
    env.disk_remove = (target) => {
      expect(target).toBe(id)

      if (cut === 'cleanup') throw new StorageError('interrupted cleanup')

      remove(target)

      if (cut === 'completion') env.disk.write_fault_armed = true
    }
    env.disk.write_fault_armed = cut === 'before'

    if (cut === 'renamed')
      env.disk.on_write = () => {
        throw new SimulatedCrash()
      }

    if (cut === 'renamed') {
      expect(() => registry.remove(id)).toThrow('failed registry commit left the old file intact')
    } else {
      expect(() => registry.remove(id)).toThrow()
      expect(closed).toBe(cut !== 'before')
    }

    registry.destroy()
    env.disk_remove = remove
    env.disk.on_write = () => {}
    const reopened = BoardRegistry.open(env)

    if (cut === 'before') {
      expect(reopened.owner(id)).toBe('owner')
      expect(reopened.remove(id)).toBe('removed')
    }

    expect(reopened.find(id)).toBeNull()
    expect(reopened.owner(id)).toBeNull()
    expect(env.disk_exists(id)).toBe(false)
    const shapes = room(reopened, peer).shapes()
    expect(shapes.map((shape) => shape.id)).toEqual(['shape:peer'])
    const next = reopened.link('owner')

    if (next.kind !== 'created') throw Error(next.kind)

    expect(next.session.id).not.toBe(id)
    expect(reopened.rename(id, 'Late')).toEqual({ kind: 'not_found' })
    expect(room(reopened, next.session.id).shapes()).toHaveLength(0)
    reopened.close()
  }
})

function exposed(registry: BoardRegistry, id: string, working: boolean) {
  const journal = room(registry, id).events
  const event = '1'.repeat(36)
  journal.queue('sketch_notify', 'a'.repeat(16), 0, event)
  expect(journal.stream_next(new Set())?.id).toBe(event)
  expect(journal.ack(event, 'received')).toMatchObject({ state: 'received' })

  if (working) expect(journal.ack(event, 'working')).toMatchObject({ state: 'working' })
}

const confirmed = (registry: BoardRegistry, key: string, target: string) => {
  const plan = registry.inspect_deliveries(key, target, 'first')!.public
  expect(plan.deliveries.map(({ received, working }) => [received, working])).toEqual([
    [0, 1],
    [1, 0],
  ])
  return { ...plan, interrupt: plan.recovery }
}

test('an attach crash commits both interruptions, assignments and the writer term or none', () => {
  const key = 'a'.repeat(64)

  for (const cut of ['before', 'renamed'] as const) {
    const { env, registry } = fixture()
    const first = registry.link('first')
    const second = registry.link('second')

    if (first.kind !== 'created' || second.kind !== 'created') throw Error('fixture full')

    const source = first.session.id
    const target = second.session.id
    exposed(registry, source, false)
    exposed(registry, target, true)
    const plan = confirmed(registry, key, target)
    const old = registry.credential(key, target, 'second')
    expect(plan).toMatchObject({ leave: source, displace: 'second' })
    env.disk.write_fault_armed = cut === 'before'

    if (cut === 'renamed')
      env.disk.on_write = () => {
        throw new SimulatedCrash()
      }

    expect(() => registry.attach(key, target, 'first', plan)).toThrow()
    env.disk.on_write = () => {}
    registry.destroy()
    const restored = BoardRegistry.open(env)
    expect(restored.list().map((s) => s.id)).toEqual(['default', source, target])

    if (cut === 'before') {
      expect(restored.owner(source)).toBe('first')
      expect(restored.owner(target)).toBe('second')
      expect(restored.credential(key, target, 'second') === old).toBe(true)
      expect(restored.attach(key, target, 'first', plan)).toBe('assignment_changed')
      const retry = confirmed(restored, key, target)
      expect(restored.attach(key, target, 'first', retry)).toBe('attached')
    }

    expect(restored.owner(source)).toBeNull()
    expect(restored.owner(target)).toBe('first')
    expect(restored.attach(key, target, 'first', plan)).toBe('assignment_changed')
    expect(restored.credential(key, target, 'first') === old).toBe(false)

    for (const id of [source, target]) {
      const events = room(restored, id).events
      expect(events.outstanding()).toEqual([])
      expect(events.chat().answers_count).toBe(0)
      expect(events.latest()).toMatchObject({ interrupted: true, state: 'failed' })
    }

    const current = restored.inspect_deliveries(key, target, 'first')!.public
    const durable = env.disk.read('sessions.registry')
    expect(current).toMatchObject({ leave: null, displace: null })
    expect(restored.attach(key, target, 'first', { ...current, interrupt: null }))
      .toBe('already_bound')
    expect(env.disk.read('sessions.registry')).toEqual(durable)
    restored.close()
  }
})

test('a cut survives another handoff and either outcome of the next journal write', () => {
  const key = 'a'.repeat(64)

  for (const renamed of [false, true]) {
    const { env, registry } = fixture()
    const link = registry.link('old')

    if (link.kind !== 'created') throw Error(link.kind)

    const id = link.session.id
    exposed(registry, id, true)
    registry.close()
    const reopened = BoardRegistry.open(env)
    const plan = reopened.inspect_deliveries(key, id, 'next')!.public
    expect(reopened.board_open(id)).toBeNull()
    const interrupt = plan.recovery
    const other = reopened.inspect_deliveries(key, id, 'other')!.public
    expect(reopened.attach(key, id, 'other', { ...other, interrupt })).toBe('assignment_changed')
    expect(reopened.attach(key, id, 'next', { ...plan, interrupt })).toBe('attached')
    const move = reopened.inspect_deliveries(key, id, 'other')!.public
    expect(reopened.attach(key, id, 'other', { ...move, interrupt: null })).toBe('attached')
    const disk = env.disks.get(id)!
    disk.write_fault_armed = !renamed
    disk.on_write = () => {
      throw new SimulatedCrash()
    }
    const journal = room(reopened, id).events
    const fresh = '2'.repeat(36)
    const send = () => journal.queue('sketch_notify', 'a'.repeat(16), 1, fresh)
    if (renamed) expect(send()).toMatchObject({ id: fresh })
    else expect(send).toThrow(SimulatedCrash)
    expect(journal.outstanding().map((e) => e.id)).toEqual(renamed ? [fresh] : [])
    disk.on_write = () => {}
    reopened.destroy()
    const restored = BoardRegistry.open(env)
    const events = room(restored, id).events
    expect(restored.owner(id)).toBe('other')
    expect(events.chat().events[0]).toMatchObject({ state: 'failed', interrupted: true })
    expect(events.poll().map((e) => e.id)).toEqual(renamed ? [fresh] : [])
    restored.close()
  }
})

test('equal counts and journal revisions do not authorize different events', () => {
  const { env, registry } = fixture()
  const key = 'a'.repeat(64)
  const link = registry.link('old')

  if (link.kind !== 'created') throw Error(link.kind)

  const id = link.session.id
  exposed(registry, id, true)
  registry.close()
  const reopened = BoardRegistry.open(env)
  const plan = reopened.inspect_deliveries(key, id, 'new')!.public
  const disk = env.disks.get(id)!
  const original = disk.read('events.state')!
  const other_disk = new SimulatedDisk()
  const other = BoardEvents.open(other_disk)
  const event = '2'.repeat(36)
  other.queue('sketch_notify', 'a'.repeat(16), 0, event)
  expect(other.stream_next(new Set())?.id).toBe(event)
  other.ack(event, 'received')
  other.ack(event, 'working')
  disk.write_atomic('events.state', other_disk.read('events.state')!)
  const fresh = reopened.inspect_deliveries(key, id, 'new')!.public
  expect(fresh.deliveries).toEqual(plan.deliveries)
  expect(fresh.revision).not.toBe(plan.revision)
  expect(reopened.attach(key, id, 'new', { ...plan, interrupt: plan.recovery })).toBe(
    'assignment_changed',
  )
  expect(reopened.attach(key, id, 'new', { ...fresh, interrupt: fresh.recovery })).toBe('attached')
  reopened.close()
  disk.write_atomic('events.state', original)
  const restored = BoardRegistry.open(env)
  expect(restored.board(id).kind).toBe('damaged')
  restored.close()
})

test('a v2 registry cannot authorize cleanup of the original board', () => {
  const { env, registry } = fixture()
  const sessions = registry.list()
  registry.close()
  const save = (list: typeof sessions, pending: string | null) => {
    const state = {
      format: 'tldraw-sync.sessions.v2',
      allocation: { serial: 0, legacy: [] },
      sessions: list,
      pending,
    }
    env.disk.write_atomic(
      'sessions.registry',
      envelope_encode({
        kind: 'registry',
        label: '-',
        payload: Buffer.from(JSON.stringify(state)),
      }),
    )
  }
  const before = env.disk.read('board.snapshot')
  save([], 'default')
  expect(() => BoardRegistry.open(env)).toThrow(StorageError)
  expect(env.disk.read('board.snapshot')).toEqual(before)
  save(sessions, null)
  const migrated = BoardRegistry.open(env)
  env.disk.write_fault_armed = true
  expect(() => migrated.remove('default')).toThrow(SimulatedCrash)
  migrated.destroy()
  const restored = BoardRegistry.open(env)
  expect(restored.find('default')).not.toBeNull()
  expect(restored.remove('default')).toBe('removed')
  restored.close()
  const empty = BoardRegistry.open(env)
  expect(empty.list()).toEqual([])
  empty.close()
})

test('a stroke whose save fails is saved by the next try, with no other edit', async () => {
  const time = new VirtualTime()
  const disk = new SimulatedDisk()
  Board.initialize_native(disk, '0000000000000001', '0000000000000002')
  const board = Board.open({ time, disk })
  later(time, save_delay_ms)
  sketch_write(board['room'], (store) => store.put(sketch_square('shape:kept', 0)))
  await microtasks_drain()

  for (let tries = 0; tries < 3; tries++) {
    disk.write_fault_armed = true
    later(time, save_delay_ms)
    expect(disk.write_fault_armed).toBe(false)
  }
  expect(disk.dead).toBe(false)
  later(time, save_delay_ms_max)
  const saved = envelope_decode(disk.read('board.snapshot')!, 'board')
  if (!saved.ok) throw Error('the board is saved whole')
  expect(new TextDecoder().decode(saved.envelope.payload)).toContain('shape:kept')
  board.close()
})

test('old registry ids and orphan directories stay reserved after restart', () => {
  const { env, registry } = fixture()
  const id = 'abcdabcdab000001'
  Board.initialize_native(env.disk_board(id), id, id)
  const legacy = { id, name: 'Legacy', named_by: 'person', created_at_ms: 0 }
  const state = {
    format: 'tldraw-sync.sessions.v1',
    sessions: [...registry.list(), legacy],
    owners: { [id]: 'old-owner' },
  }
  registry.close()
  env.disk.write_atomic(
    'sessions.registry',
    envelope_encode({ kind: 'registry', label: '-', payload: Buffer.from(JSON.stringify(state)) }),
  )
  env.id_create = () => id
  const migrated = BoardRegistry.open(env)
  expect(migrated.owner(id)).toBe('old-owner')
  expect(migrated.remove(id)).toBe('removed')
  migrated.close()
  env.disk_board('abcdabcdab000002')
  const reopened = BoardRegistry.open(env)
  expect(reopened.link('old-owner')).toMatchObject({ session: { id: 'abcdabcdab000003' } })
  expect(reopened.board(id)).toEqual({ kind: 'not_found' })
  expect(env.disk_exists('abcdabcdab000002')).toBe(true)
  reopened.close()
})

test('damaged registry or missing listed directory is never reconstructed', () => {
  const { env, registry } = fixture()
  const id = create(registry)
  registry.close()
  const saved = env.disk.read('sessions.registry')!
  env.disks.delete(id)
  expect(() => BoardRegistry.open(env)).toThrow(StorageError)
  expect(env.disk_exists(id)).toBe(false)
  expect(env.disk.read('sessions.registry')).toEqual(saved)
  env.disk.write_atomic('sessions.registry', saved.subarray(0, saved.length - 1))
  expect(() => BoardRegistry.open(env)).toThrow(StorageError)
})

test('a registry whose bytes are not UTF-8 is damaged, not read with a changed name', () => {
  const { env, registry } = fixture()
  create(registry, 'Mine')
  registry.close()
  const decoded = envelope_decode(env.disk.read('sessions.registry')!, 'registry')

  if (!decoded.ok) throw Error(decoded.reason)

  const payload = Buffer.from(decoded.envelope.payload)
  const at = payload.indexOf('Mine')
  expect(at).toBeGreaterThan(0)
  payload[at] = 0xff
  env.disk.write_atomic('sessions.registry', envelope_encode({ ...decoded.envelope, payload }))
  expect(() => BoardRegistry.open(env)).toThrow(StorageError)
})

const first = Number(process.env.SEED ?? 0)
const faults = 'seeded: registry faults preserve names, board identities and isolated ink'
for (let seed = first; seed < first + (process.env.SEED ? 1 : 24); seed++) {
  test(`${faults}, seed ${seed}`, () => {
    const rng = new Prng(seed)
    const fixture_state = fixture()
    const { env } = fixture_state
    let registry = fixture_state.registry
    const ids = Array.from({ length: 12 }, () => create(registry))
    const names = new Map<string, string>()

    for (const id of ids) {
      const ink = sketch_disk([sketch_square(`shape:${id}`, 0)]).read('board.snapshot')!
      env.disk_board(id).write_atomic('board.snapshot', ink)
    }

    for (let step = 0; step < 120; step++) {
      const id = ids[rng.between(0, ids.length - 1)]!
      const name = `Board ${step}`
      const crash = rng.chance(0.2)
      env.disk.write_fault_armed = crash

      if (crash) expect(() => registry.rename(id, name)).toThrow(SimulatedCrash)
      else {
        expect(registry.rename(id, name).kind).toBe('renamed')
        names.set(id, name)
      }

      if (crash || rng.chance(0.1)) {
        registry.destroy()
        registry = BoardRegistry.open(env)
      }

      const label = `seed ${seed}, step ${step}`
      expect(registry.find(id)?.name, label).toBe(names.get(id) ?? null)
      expect(
        room(registry, id)
          .shapes()
          .map((s) => s.id),
        label,
      ).toEqual([`shape:${id}`])
      expect(registry.open_count(), label).toBeLessThanOrEqual(board_sessions_count_max)
    }

    registry.close()
  })
}

test('an idle board can show its current pages after both eviction and restart', async () => {
  const { env, registry } = fixture()
  const id = create(registry)
  const disk = env.disk_board(id)
  const seed = sketch_disk([sketch_square('shape:preview', 0)])
  disk.write_atomic('board.snapshot', seed.read('board.snapshot')!)
  const page = 'page:page'
  const first = room(registry, id).page_shots
  const hash = first.hashes().get(page)!
  expect(first.put(page, hash, png_blank())).toBe('kept')
  later(env.time as VirtualTime, board_idle_close_ms)
  expect(registry.boards_close_idle()).toEqual([])
  expect(registry.board_open(id)).toBeNull()

  expect(registry.summary_read(id)).not.toBeNull()
  const next = room(registry, id).page_shots
  expect(next.fresh()).toEqual({ [page]: hash })
  expect(next.get(page, hash)).toEqual(png_blank())
  registry.close()
  const reopened = BoardRegistry.open(env)
  expect(room(reopened, id).page_shots.get(page, hash)).toEqual(png_blank())
  reopened.close()

  const edited = BoardRegistry.open(env)
  const board = room(edited, id)
  expect(shots_read({ disk, session: id }).size).toBe(1)
  sketch_write(board['room'], (store) => store.delete('shape:preview'))
  later(env.time as VirtualTime, board_idle_close_ms)
  edited.close()
  expect(shots_read({ disk, session: id }).size).toBe(0)
})

test('agent labels that differ only in case cannot share a board', () => {
  const { registry } = fixture()
  const id = create(registry)
  const key = 'a'.repeat(64)
  const join = (label: string) =>
    registry.change_members(key, id, label, undefined, registry.membership_revision(key, id))

  expect(join('Ada')).toMatchObject({ member: { label: 'Ada' } })
  expect(join('ADA')).toBe('invalid_label')
  expect(join('aDa')).toBe('invalid_label')
  expect(join('Bruno')).toMatchObject({ member: { label: 'Bruno' } })
  expect(registry.members(id).map((member) => member.label)).toEqual(['Ada', 'Bruno'])
  registry.close()
})

test('a board deleted under 1.13.0 loses its database on the next start', async () => {
  const { board_file_name } = await import('./board_file')
  const { disk_open: real_disk_open, session_storage } = await import('./storage')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-orphan-'))
  try {
    let next = 0
    const open = () => BoardRegistry.open({
      time: new VirtualTime(),
      disk: real_disk_open(root),
      ...session_storage(root),
      id_create: () => (++next).toString(16).padStart(16, 'a'),
    })
    const first = open()
    const id = create(first, 'Doomed')
    const lookup = first.board(id)
    if (lookup.kind !== 'board') throw Error(lookup.kind)
    lookup.board.say('00000000-0000-7000-8000-000000000001', 'Still here')
    first.close()

    const directory = path.join(root, 'sessions', id)
    const database = path.join(directory, board_file_name)
    expect(fs.existsSync(database)).toBe(true)
    const kept = fs.readdirSync(directory)
      .filter((name) => name.startsWith(board_file_name))
      .map((name) => [name, fs.readFileSync(path.join(directory, name))] as const)
    const remover = open()
    expect(remover.remove(id)).toBe('removed')
    remover.close()
    fs.mkdirSync(directory, { recursive: true })
    for (const [name, bytes] of kept) fs.writeFileSync(path.join(directory, name), bytes)
    const unrelated = path.join(directory, 'notes.txt')
    fs.writeFileSync(unrelated, 'keep')

    const upgraded = open()
    expect(upgraded.find(id)).toBeNull()
    expect(fs.existsSync(database)).toBe(false)
    expect(fs.readFileSync(unrelated, 'utf8')).toBe('keep')
    expect(fs.existsSync(directory)).toBe(true)
    upgraded.close()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a board keeps the namer of the name it carries', () => {
  const { registry } = fixture()
  const made = registry.create('Title', undefined, null, 'agent')

  if (made.kind !== 'created') throw Error(made.kind)

  expect(made.session.named_by).toBe('agent')
  const plain = create(registry, 'Plain')
  expect(registry.find(plain)?.named_by).toBe('person')
  const mine = registry.rename(plain, 'Mine')

  if (mine.kind !== 'renamed') throw Error(mine.kind)

  expect(mine.session.named_by).toBe('person')
  const titled = registry.rename(plain, 'Agent title', 'agent')

  if (titled.kind !== 'renamed') throw Error(titled.kind)

  expect(titled.session.named_by).toBe('agent')
  registry.close()
})

test('a request named for an agent ends when it leaves, and is offered to no one else', () => {
  const { registry } = fixture()
  const key = 'a'.repeat(64)
  const id = create(registry)
  const join = (label: string) => {
    const result = registry.change_members(key, id, label)

    if (typeof result === 'string' || result.member === null) throw Error('expected member')

    return result.member
  }
  const ash = join('Ash')
  const bee = join('Bee')
  const notified: boolean[] = []
  const unsubscribe = registry.subscribe(id, (detached) => notified.push(detached), bee.id)
  const event = requested(registry, id, '@Ash draw the room')
  const open = requested(registry, id, '@Bee draw the garden')
  registry.requests_ready(id)
  expect(room(registry, id).events.eligible(bee.id, true).map((e) => e.id)).toEqual([open.id])
  notified.length = 0
  const proof = registry.membership_revision(key, id)
  expect(registry.change_members(key, id, null, ash.id, proof)).toEqual({ member: null })
  expect(notified).toEqual([false])
  const { events } = room(registry, id)
  expect(events.eligible(bee.id, true).map((e) => e.id)).toEqual([open.id])
  expect(events.outstanding().map((e) => e.id)).toEqual([open.id])
  expect(events.chat().events.find((e) => e.id === event.id)).toMatchObject({
    state: 'failed', message: 'Ash left the board.',
  })
  unsubscribe?.()
  registry.close()
})

test('an agent replaced under its own name still gets what was named for it', () => {
  const { registry } = fixture()
  const key = 'a'.repeat(64)
  const id = create(registry)
  const joined = registry.change_members(key, id, 'Ash')
  if (typeof joined === 'string') throw Error(joined)
  const event = requested(registry, id, '@Ash draw the room')
  const proof = registry.membership_revision(key, id)
  const next = registry.change_members(key, id, 'Ash', joined.member.id, proof)
  if (typeof next === 'string') throw Error(next)
  expect(room(registry, id).events.eligible(next.member.id).map((e) => e.id)).toEqual([event.id])
  registry.close()
})

test('a board with agents refuses takeover as managed, not busy', async () => {
  const { whiteboard_route } = await import('./http_whiteboard')
  const { whiteboard_protocol } = await import('../shared/whiteboard')
  const { registry } = fixture()
  const key = 'a'.repeat(64)
  const id = create(registry)
  const joined = registry.change_members(key, id, 'Agent')

  if (typeof joined === 'string' || joined.member === null) throw Error('join failed')

  const fields = { session: id, owner: 'next', protocol: whiteboard_protocol }
  const post = (action: 'inspect' | 'attach', body: object) => {
    const text = JSON.stringify(body)
    return whiteboard_route(
      new Request(`http://127.0.0.1/api/whiteboard/${action}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-length': `${Buffer.byteLength(text)}`,
          'content-type': 'application/json',
        },
        body: text,
      }),
      registry,
      id,
      key,
      true,
    )
  }
  const inspect = await post('inspect', fields)
  expect(inspect.status).toBe(409)
  expect(await inspect.json()).toMatchObject({
    code: 'board_managed',
    message: 'This board has agents. Manage them with whiteboard-members.',
  })
  const attach = await post('attach', { ...fields, workflow_version: 1 })
  expect(attach.status).toBe(409)
  expect(await attach.json()).toMatchObject({ code: 'board_managed' })
  expect(registry.attach(key, id, 'next', {})).toBe('managed')
  registry.close()
})

test('names saved by an older release open without signs new names refuse', () => {
  const { env, registry } = fixture()
  const key = 'a'.repeat(64)
  const linked = registry.link('owner')
  if (linked.kind !== 'created') throw Error(linked.kind)
  const id = linked.session.id
  const added = registry.change_members(key, id, 'Birch')
  if (typeof added === 'string' || added.member === null) throw Error('member')
  const project = registry.project_create('Roadmap')
  if (project.kind !== 'project') throw Error(project.kind)
  const project_id = project.project.id
  const journal = room(registry, id).events
  const queued = journal.queue('sketch_notify', 'a'.repeat(16), 1, '1'.repeat(36))
  if (typeof queued === 'string') throw Error(queued)
  expect(journal.stream_next(new Set(), added.member)?.claim?.label).toBe('Birch')
  const said = journal.say('00000000-0000-7000-8000-000000000001', 'hi', 2, added.member)
  if (typeof said === 'string') throw Error(said)
  registry.close()
  const edit = (
    disk: typeof env.disk,
    file: 'sessions.registry' | 'events.state',
    kind: 'registry' | 'events',
    change: (json: any) => void,
  ) => {
    const decoded = envelope_decode(disk.read(file)!, kind)
    if (!decoded.ok) throw Error(decoded.reason)
    const json = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
    change(json)
    const payload = new TextEncoder().encode(JSON.stringify(json))
    disk.write_atomic(file, envelope_encode({ ...decoded.envelope, payload }))
  }
  edit(env.disk, 'sessions.registry', 'registry', (json) => {
    const session = json.sessions.find((one: { id: string }) => one.id === id)
    session.name = 'Ledger \u200f'
    session.named_by = 'person'
    json.projects.find((one: { id: string }) => one.id === project_id).name = 'Road\u200fmap'
    json.rosters[id].members[0].label = 'Bir\u200fch'
  })
  edit(env.disks.get(id)!, 'events.state', 'events', (json) => {
    json.events.find((one: { id: string }) => one.id === '1'.repeat(36)).claim.label = 'Bir\u200fch'
    json.agent_chat.messages[0].author.label = 'Bir\u200fch'
  })
  let reopened: BoardRegistry | null = null
  let failure: unknown = null
  try {
    reopened = BoardRegistry.open(env)
  } catch (error) {
    failure = error
  }
  expect(failure).toBe(null)
  if (reopened === null) return
  expect(reopened.find(id)?.name).toBe('Ledger')
  expect(reopened.projects().find((one) => one.id === project_id)?.name).toBe('Roadmap')
  expect(reopened.members(id).map((one) => one.label)).toEqual(['Agent', 'Birch'])
  const board = reopened.board(id)
  expect(board.kind).toBe('board')
  if (board.kind !== 'board') return
  const chat = board.board.events.chat()
  expect(chat.events.find((one) => one.id === '1'.repeat(36))?.claim?.label).toBe('Birch')
  expect(chat.messages[0]?.author?.label).toBe('Birch')
  reopened.close()
})

test('old member names that clean alike still open with every agent', () => {
  const { env, registry } = fixture()
  const key = 'a'.repeat(64)
  const listed = create(registry, 'Listed')
  const linked = registry.link('owner')
  if (linked.kind !== 'created') throw Error(linked.kind)
  const owned = linked.session.id
  for (const id of [listed, owned]) {
    const added = registry.change_members(key, id, 'Temp')
    if (typeof added === 'string' || added.member === null) throw Error('join failed')
  }
  registry.close()
  const members = (labels: readonly string[]) =>
    labels.map((label, index) => ({
      id: `m-${(index + 1).toString(16).padStart(16, '0')}-1`,
      label,
    }))
  const decoded = envelope_decode(env.disk.read('sessions.registry')!, 'registry')
  if (!decoded.ok) throw Error(decoded.reason)
  const json = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
  json.rosters[listed] = { version: 1, members: members(['A\u200fB', 'AB', 'AGENT']) }
  json.rosters[owned] = { version: 1, members: members(['Ag\u200fent', 'AB', 'aB']) }
  const payload = new TextEncoder().encode(JSON.stringify(json))
  env.disk.write_atomic('sessions.registry', envelope_encode({ ...decoded.envelope, payload }))
  let reopened: BoardRegistry | null = null
  let failure: unknown = null
  try {
    reopened = BoardRegistry.open(env)
  } catch (error) {
    failure = error
  }
  expect(failure).toBe(null)
  if (reopened === null) return
  expect(reopened.members(listed).map((one) => one.label)).toEqual(['AB', 'Member', 'AGENT'])
  expect(reopened.members(owned).map((one) => one.label)).toEqual([
    'Agent', 'Member', 'AB', 'aB',
  ])
  reopened.close()
})
test('a board removal whose workflow pruning fails stays pending until restart', async () => {
  const { agents_serve } = await import('./http_agents')
  const { Devices } = await import('./devices')
  agents_serve(
    Devices.open(new SimulatedDisk()),
    () => ({ ended: new Promise(() => {}) }),
    () => [],
  )
  const { env, registry } = fixture()
  const id = create(registry, 'Plans')
  const added = registry.workflows().add({
    name: 'Nightly',
    board: id,
    recipe: 'Check the builds.',
    schedule: null,
  })
  if (!added.ok || added.workflow === undefined) throw Error('workflow not added')
  const write = env.disk.write_atomic.bind(env.disk)
  let fail = true
  env.disk.write_atomic = (name, bytes, approval) => {
    if (fail && name === 'workflows.state') {
      fail = false
      throw new StorageError('The workflows file is full.')
    }
    return write(name, bytes, approval)
  }
  expect(() => registry.remove(id)).toThrow(StorageError)
  env.disk.write_atomic = write
  registry.destroy()
  const reopened = BoardRegistry.open(env)
  try {
    expect(reopened.find(id)).toBeNull()
    expect(reopened.workflows().read().workflows).toEqual([])
  } finally {
    reopened.destroy()
  }
})

test('a failed directory sync keeps saved changes and pending board data', async () => {
  const { spyOn } = await import('bun:test')
  const { disk_open, session_storage } = await import('./storage')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'registry-sync-')))
  let next = 0
  const storage = session_storage(root)
  const env = {
    time: new VirtualTime(),
    disk: disk_open(root),
    ...storage,
    id_create: () => (++next).toString(16).padStart(16, 'a'),
  }
  const key = '2'.repeat(64)
  const registry = BoardRegistry.open(env)
  let spy: ReturnType<typeof spyOn> | null = null
  let destroyed = false
  try {
    env.disk.write_atomic('whiteboard.key', Buffer.from(key))
    const linked = registry.link('owner')
    if (linked.kind !== 'created') throw Error(linked.kind)
    const id = linked.session.id
    expect(registry.board(id).kind).toBe('board')
    const sync = fs.fsyncSync.bind(fs)
    spy = spyOn(fs, 'fsyncSync').mockImplementation((fd, ...rest) => {
      if (fs.fstatSync(fd).isDirectory()) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return (sync as (fd: number, ...args: unknown[]) => number)(fd, ...rest)
    })
    let outcome: unknown
    let caught: unknown = null
    try {
      outcome = registry.change_members(key, id, 'Second')
    } catch (error) {
      caught = error
    }
    expect(caught).toBeNull()
    expect(typeof outcome).toBe('object')
    expect(registry.members(id).map((member) => member.label)).toEqual(['Agent', 'Second'])
    const saved = env.disk.read('sessions.registry')!
    expect(() => registry.remove(id)).toThrow(StorageError)
    expect(storage.disk_exists(id)).toBe(true)
    spy.mockRestore()
    spy = null
    env.disk.write_atomic('sessions.registry', saved)
    registry.destroy()
    destroyed = true
    const reopened = BoardRegistry.open(env)
    try {
      expect(reopened.find(id)).not.toBeNull()
      expect(storage.disk_exists(id)).toBe(true)
    } finally {
      reopened.destroy()
    }
  } finally {
    spy?.mockRestore()
    if (!destroyed) registry.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('agent labels that differ by invisible marks cannot share a board', () => {
  const { registry } = fixture()
  const linked = registry.link('owner')
  if (linked.kind !== 'created') throw Error(linked.kind)
  const id = linked.session.id
  const key = 'a'.repeat(64)
  const join = (label: string) =>
    registry.change_members(key, id, label, undefined, registry.membership_revision(key, id))

  expect(join('Birch')).toMatchObject({ member: { label: 'Birch' } })
  expect(join('Agent')).toBe('invalid_label')
  for (const mark of ['\u200b', '\u2060', '\u0301', '\u200d']) {
    expect(join(`Birch${mark}`)).toBe('invalid_label')
    expect(join(`Agent${mark}`)).toBe('invalid_label')
  }
  registry.close()
})

test('restored rosters fold invisible label twins and reserved Agent names', () => {
  const { env, registry } = fixture()
  const key = 'a'.repeat(64)
  const linked = registry.link('owner')
  if (linked.kind !== 'created') throw Error(linked.kind)
  const id = linked.session.id
  const added = registry.change_members(key, id, 'Birch')
  if (typeof added === 'string' || added.member === null) throw Error('join failed')
  registry.close()
  const decoded = envelope_decode(env.disk.read('sessions.registry')!, 'registry')
  if (!decoded.ok) throw Error(decoded.reason)
  const json = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
  const member = (n: number, label: string) => ({
    id: `m-${n.toString(16).padStart(16, '0')}-1`,
    label,
  })
  json.rosters[id] = {
    version: 1,
    members: [
      member(1, 'Agent\u2060'),
      member(2, 'Member\u200b'),
      member(3, 'Birch'),
      member(4, 'Birch\u200b'),
    ],
  }
  const payload = new TextEncoder().encode(JSON.stringify(json))
  env.disk.write_atomic('sessions.registry', envelope_encode({ ...decoded.envelope, payload }))
  const reopened = BoardRegistry.open(env)
  try {
    const labels = reopened.members(id).map((one) => one.label)
    const keys = labels.map((label) =>
      label.toLowerCase().replace(/[\s\p{M}\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, ''))
    expect(new Set(keys).size).toBe(keys.length)
    expect(labels).toEqual(['Agent', 'Member 2', 'Member\u200b', 'Birch', 'Member 3'])
  } finally {
    reopened.destroy()
  }
})

test('a first start that fails a directory sync can open again', async () => {
  const { spyOn } = await import('bun:test')
  const { disk_open, session_storage } = await import('./storage')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'registry-first-sync-')))
  const time = new VirtualTime()
  const storage = session_storage(root)
  let next_id = 0
  const env = {
    time,
    disk: disk_open(root),
    ...storage,
    id_create: () => (++next_id).toString(16).padStart(16, 'a'),
  }
  let opened: BoardRegistry | null = null
  try {
    const sync = fs.fsyncSync.bind(fs)
    const failing = spyOn(fs, 'fsyncSync').mockImplementation((fd: number, ...rest: unknown[]) => {
      if (fs.fstatSync(fd).isDirectory()) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return (sync as (fd: number, ...args: unknown[]) => number)(fd, ...rest)
    })
    try {
      opened = BoardRegistry.open(env)
    } catch {
      opened = null
    } finally {
      failing.mockRestore()
    }
    if (opened === null) {
      try {
        opened = BoardRegistry.open(env)
      } catch {
        opened = null
      }
    }
    expect(opened).not.toBeNull()
    if (opened !== null) {
      expect(opened.find('default')).not.toBeNull()
      expect(opened.board('default').kind).toBe('board')
    }
  } finally {
    opened?.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a fenced restart finishes an interrupted board deletion', () => {
  const { env, registry } = fixture()
  const id = create(registry, 'Plans')
  const lookup = registry.board(id)
  if (lookup.kind !== 'board') throw Error(lookup.kind)
  lookup.board.events.queue('sketch_notify', 'a'.repeat(16), 1, crypto.randomUUID())
  registry.workflows()
  const write = env.disk.write_atomic.bind(env.disk)
  let fail = true
  env.disk.write_atomic = (name, bytes, approval) => {
    if (fail && name === 'stream.state') {
      fail = false
      throw new SimulatedCrash()
    }
    return write(name, bytes, approval)
  }
  expect(() => registry.remove(id)).toThrow()
  env.disk.write_atomic = write
  registry.destroy()
  env.disk.write_atomic(
    'native.generation',
    Buffer.from('n1-0123456789abcdef0123456789abcdef'),
  )
  let outcome = 'opened'
  let reopened: BoardRegistry | null = null
  try {
    reopened = BoardRegistry.open(env)
  } catch {
    outcome = 'threw'
  }
  expect(outcome).toBe('opened')
  if (reopened === null) return
  try {
    expect(reopened.find(id)).toBeNull()
    expect(env.disk_exists(id)).toBe(false)
  } finally {
    reopened.destroy()
  }
})

async function bootstrap_foreign_kept() {
  const { disk_open, session_storage } = await import('./storage')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bootstrap-foreign-')))
  try {
    const disk = disk_open(root)
    const documents = [
      { state: { id: 'document:document', typeName: 'document' }, lastChangedClock: 0 },
      {
        state: { id: 'page:other', typeName: 'page', name: 'My page', index: 'a1' },
        lastChangedClock: 0,
      },
    ]
    const payload = new TextEncoder().encode(JSON.stringify({ clock: 0, documents }))
    disk.write_atomic('board.snapshot', envelope_encode({ kind: 'board', label: '-', payload }))
    const before = disk.read('board.snapshot')
    expect(() => BoardRegistry.open({
      time: new VirtualTime(),
      disk,
      ...session_storage(root),
      id_create: () => 'aaaaaaaaaaaaaaa1',
    })).toThrow(StorageError)
    expect(disk.read('board.snapshot')).toEqual(before)
    expect(disk.read('sessions.registry')).toBeNull()
    expect(disk.read('native.journal')).toBeNull()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

async function bootstrap_legacy_kept() {
  const { board_file_name } = await import('./board_file')
  const { disk_open, session_storage } = await import('./storage')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bootstrap-legacy-')))
  try {
    const disk = disk_open(root)
    Board.initialize_native(disk, '0000000000000001', '0000000000000002')
    Board.open({ time: new VirtualTime(), disk }).close()
    const database = path.join(root, board_file_name)
    const before = fs.readFileSync(database)
    expect(() => BoardRegistry.open({
      time: new VirtualTime(),
      disk,
      ...session_storage(root),
      id_create: () => 'aaaaaaaaaaaaaaa1',
    })).toThrow(StorageError)
    expect(fs.readFileSync(database)).toEqual(before)
    expect(fs.existsSync(path.join(root, 'sessions.registry'))).toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test('an interrupted first start finishes cleanup without replacing foreign ink', async () => {
  const { disk_open, session_storage } = await import('./storage')
  for (const marked of [false, true]) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bootstrap-reopen-')))
    let opened: BoardRegistry | null = null
    try {
      const disk = disk_open(root)
      if (marked) disk.write_atomic('native.generation', Buffer.from(`n1-${'a'.repeat(32)}`))
      const write = disk.write_atomic.bind(disk)
      let fail = true
      disk.write_atomic = (name, bytes, approval) => {
        if (fail && name === 'sessions.registry') {
          fail = false
          throw new StorageError('The disk is full.')
        }
        return write(name, bytes, approval)
      }
      let next = 0
      const open = () => BoardRegistry.open({
        time: new VirtualTime(),
        disk,
        ...session_storage(root),
        id_create: () => (++next).toString(16).padStart(16, 'a'),
      })
      expect(() => open()).toThrow(StorageError)
      for (const name of ['sessions.registry.tmp', 'board.snapshot.tmp', 'native.journal.tmp']) {
        fs.writeFileSync(path.join(root, name), 'unfinished')
      }
      try {
        opened = open()
      } catch {}
      expect(opened).not.toBeNull()
      if (opened === null) continue
      expect(room(opened, board_default_id).shapes()).toEqual([])
      for (const name of ['sessions.registry.tmp', 'board.snapshot.tmp', 'native.journal.tmp']) {
        expect(fs.existsSync(path.join(root, name))).toBe(false)
      }
      expect(fs.existsSync(path.join(root, 'native.generation'))).toBe(marked)
    } finally {
      opened?.destroy()
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
  await bootstrap_foreign_kept()
  await bootstrap_legacy_kept()
})

test('a registry read failure after a committed write is an ordinary error', () => {
  const { env, registry } = fixture()
  try {
    const id = create(registry, 'Plans')
    const read = env.disk.read.bind(env.disk)
    let failed = false
    env.disk.read = (name) => {
      if (!failed && name === 'sessions.registry') {
        failed = true
        throw new StorageError('Cannot read sessions.registry.')
      }
      return read(name)
    }
    try {
      expect(() => registry.rename(id, 'Renamed')).not.toThrow()
      expect(registry.find(id)?.name).toBe('Renamed')
    } finally {
      env.disk.read = read
    }
  } finally {
    registry.destroy()
  }
})

test('a forward wall-clock step does not close an idle board', async () => {
  const { time_real } = await import('../shared/time')
  const date_now = Date.now
  let wall_ms = date_now()
  Date.now = () => wall_ms
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  try {
    const created = registry.create('Quiet notes')
    if (created.kind !== 'created') throw new Error('expected a board')
    const session = created.session.id
    expect(registry.board(session).kind).toBe('board')
    expect(registry.boards_close_idle()).toEqual([])
    wall_ms += board_idle_close_ms + 1_000
    expect(registry.boards_close_idle()).toEqual([])
    expect(registry.board_open(session)).not.toBeNull()
  } finally {
    registry.destroy()
    Date.now = date_now
  }
})

test('an agent label that renders alike through Unicode forms cannot join the board', () => {
  const { registry } = fixture()
  const id = create(registry)
  const key = 'a'.repeat(64)
  const join = (label: string) =>
    registry.change_members(key, id, label, undefined, registry.membership_revision(key, id))

  expect(join('Caf\u00e9')).toMatchObject({ member: { label: 'Caf\u00e9' } })
  expect(join('Cafe\u0301')).toBe('invalid_label')
  expect(join('Cafe\u200b\u0301')).toBe('invalid_label')
  expect(join('Cafe \u0301')).toMatchObject({ member: { label: 'Cafe \u0301' } })
  expect(registry.members(id).map((member) => member.label)).toEqual(['Caf\u00e9', 'Cafe \u0301'])
  registry.close()
})

test('a legacy roster chat keeps the member whose raw label it names', () => {
  const { env, registry } = fixture()
  const linked = registry.link('owner')
  if (linked.kind !== 'created') throw Error(linked.kind)
  const id = linked.session.id
  registry.close()
  const decoded = envelope_decode(env.disk.read('sessions.registry')!, 'registry')
  if (!decoded.ok) throw Error(decoded.reason)
  const json = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
  const member = (n: number, label: string, chat?: string) => ({
    id: `m-${n.toString(16).padStart(16, '0')}-${n}`,
    label,
    ...(chat !== undefined && { chat }),
  })
  json.format = 'tldraw-sync.sessions.v7'
  json.rosters = {
    [id]: {
      version: 3,
      members: [
        member(1, 'Alice'),
        member(2, 'Al\u200fice'),
        member(3, 'Cedar', 'Al\u200fice'),
      ],
    },
  }
  const payload = new TextEncoder().encode(JSON.stringify(json))
  env.disk.write_atomic('sessions.registry', envelope_encode({ ...decoded.envelope, payload }))
  const reopened = BoardRegistry.open(env)
  try {
    const cedar = reopened.members(id).find((one) => one.label === 'Cedar')
    expect(cedar?.chat).toBe('m-0000000000000002-2')
  } finally {
    reopened.destroy()
  }
})
