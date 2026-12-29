// Agents asleep with no process: the record a host leaves, and the board that keeps the agent on,
// wakes it when asked, and lets it go with its member.
// Method: real files in a temporary agents' folder; a simulated registry driven at the routes a
// page sends requests by, with the host's start recorded.

import { afterEach, beforeEach, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { time_real } from '../shared/time'
import { VirtualTime } from '../simulation/virtual_time'
import {
  binding_file_of,
  sleep_claim,
  sleep_drop,
  sleep_file,
  sleep_read,
  sleep_write,
  sleepers,
  work_kept_file,
  type SleepRecord,
} from './agent_sleep'
import { retire_idle_ms_default } from '../shared/agent_idle'
import { whiteboard_protocol } from '../shared/whiteboard'
import { AgentsAsleep, wake_wait_ms } from './agents_asleep'
import { BoardRegistry } from './board_registry'
import { listener_names } from './http_sessions'
import { whiteboard_route } from './http_whiteboard'
import { RequestListener } from './request_listener'
import { StorageError } from './storage'

const key = '2'.repeat(64)
let directory: string

beforeEach(() => {
  directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'asleep-')))
})

afterEach(() => fs.rmSync(directory, { recursive: true, force: true }))

function binding_for(session: string) {
  const file = path.join(directory, `${session}-${crypto.randomUUID()}.binding`)
  fs.writeFileSync(file, '{}', { mode: 0o600 })
  return file
}

const record = (session: string, member: string, last_active_ms = 1): SleepRecord => ({
  session,
  member,
  agent: 'Claude',
  model: 'fable',
  effort: 'high',
  resume: crypto.randomUUID(),
  last_active_ms,
})

test('a record is written whole beside its binding, read back, and taken by one host only', () => {
  const session = 'a'.repeat(16)
  const binding = binding_for(session)
  const asleep = record(session, `m-${session}-1`)
  sleep_write(binding, asleep)
  const file = sleep_file(binding)
  expect(binding_file_of(file)).toBe(binding)
  expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  expect(sleep_read(file)).toEqual(asleep)
  expect([...sleepers(directory, session).values()]).toEqual([asleep])
  expect(sleepers(directory, 'b'.repeat(16)).size).toBe(0)

  // Two hosts woken on it: the first takes it, the second finds nothing to do.
  expect(sleep_claim(file)).toEqual(asleep)
  expect(sleep_claim(file)).toBeNull()
  expect(fs.existsSync(binding)).toBe(true)

  // One started from a workflow's panel wakes told which workflow, and run, it is for.
  const about = { workflow: 'c'.repeat(16), run: 'd'.repeat(16) }
  fs.writeFileSync(file, JSON.stringify({ ...asleep, about }))
  expect(sleep_read(file)).toEqual({ ...asleep, about })

  // One not a record is no agent asleep; one dropped takes its binding with it.
  fs.writeFileSync(file, JSON.stringify({ ...asleep, about: { workflow: 'one' } }))
  expect(sleep_read(file)).toBeNull()
  fs.writeFileSync(file, JSON.stringify({ ...asleep, owner: 'bad owner' }))
  expect(sleep_read(file)).toBeNull()
  fs.writeFileSync(file, JSON.stringify({ ...asleep, resume: '-bad' }))
  expect(sleep_read(file)).toBeNull()
  expect(sleepers(directory).size).toBe(0)
  sleep_drop(file)
  expect(fs.existsSync(binding)).toBe(false)
  expect(sleepers(path.join(directory, 'none')).size).toBe(0)
})

function board() {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const created = registry.create('Asleep')

  if (created.kind !== 'created') throw Error('expected a board')

  const session = created.session.id
  const join = (label: string) => {
    const joined = registry.change_members(key, session, label)

    if (typeof joined === 'string' || !joined.member) throw Error(`${label} did not join`)

    return joined.member.id
  }
  const woken: string[] = []
  let now_ms = 1_000
  const asleep = new AgentsAsleep(
    directory,
    registry,
    key,
    (_, agent, file) => woken.push(`${agent} ${path.basename(file)}`),
    { ...time_real, now_ms: () => now_ms, elapsed_ms: () => now_ms },
  )
  const send = async (text: string) => {
    // Its id carries when it was sent, by the board's own clock.
    const request_id = Bun.randomUUIDv7('hex', time.now_ms())
    const body = JSON.stringify({ kind: 'sketch_notify', text, request_id, include_sketch: false })
    const request = new Request(`http://mac.local/api/whiteboard/event/v2?session=${session}`, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json', 'content-length': `${body.length}` },
    })
    const response = await whiteboard_route(request, registry, session, key, false)
    expect(await response.json()).toMatchObject({ kind: 'sketch_notify' })
  }
  const later = (ms: number) => (now_ms += ms)
  return { registry, session, join, woken, asleep, send, later }
}

test('one asleep stays on the board, is woken when asked, and goes with its member', async () => {
  const { registry, session, join, woken, asleep, send, later } = board()
  const quill = join('Quill')
  const fern = join('Fern')
  const quill_binding = binding_for(session)
  const fern_binding = binding_for(session)
  sleep_write(quill_binding, record(session, quill, 10))
  sleep_write(fern_binding, record(session, fern, 20))

  // A record whose member is gone is cleared away at start.
  const stale = binding_for(session)
  sleep_write(stale, record(session, `m-${session}-99`))
  asleep.open()
  expect(fs.existsSync(stale)).toBe(false)
  expect(listener_names(registry, session)).toEqual({
    listening: ['Quill', 'Fern'],
    sleeping: ['Quill', 'Fern'],
  })

  // Named, Quill alone is woken, once while its host starts, and again if none took its record.
  await send('@Quill draw it')
  const quill_wake = `Claude ${path.basename(sleep_file(quill_binding))}`
  expect(woken).toEqual([quill_wake])
  await send('@Quill and this')
  expect(woken).toEqual([quill_wake])
  later(wake_wait_ms)
  await send('@Quill still there?')
  expect(woken).toEqual([quill_wake, quill_wake])

  // Named for no one, with no agent listening free: the one asleep last at work, Fern.
  woken.length = 0
  await send('anyone')
  expect(woken).toEqual([`Claude ${path.basename(sleep_file(fern_binding))}`])

  // Ended from the board, one asleep takes its record and binding with it.
  const roster = registry.members(session)
  expect(roster.some((m) => m.id === fern)).toBe(true)
  const revision = registry.membership_revision(key, session)
  expect(typeof registry.change_members(key, session, null, fern, revision)).toBe('object')
  expect(fs.existsSync(sleep_file(fern_binding))).toBe(false)
  expect(fs.existsSync(fern_binding)).toBe(false)
  expect(listener_names(registry, session).listening).toEqual(['Quill'])

  // One whose host took its record and listens is awake; when it goes, its new record is found.
  expect(sleep_claim(sleep_file(quill_binding))).not.toBeNull()
  const stop = registry.subscribe(session, () => {}, quill)!
  expect(registry.sleeping(session, quill)).toBe(false)
  sleep_write(quill_binding, record(session, quill, 30))
  stop()
  expect(registry.sleeping(session, quill)).toBe(true)
  expect(listener_names(registry, session)).toEqual({ listening: ['Quill'], sleeping: ['Quill'] })
})

test('one long asleep and not among the kept is retired, as its host would have retired it', () => {
  const floors = [process.env.TLDRAW_SYNC_WARM_AGENTS, process.env.TLDRAW_SYNC_KEPT_AGENTS]
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '0'

  try {
    const { registry, session, join, asleep, later } = board()
    const quill = join('Quill')
    const fern = join('Fern')
    const quill_binding = binding_for(session)
    const fern_binding = binding_for(session)
    sleep_write(quill_binding, record(session, quill, 0))
    asleep.open()
    later(retire_idle_ms_default)
    sleep_write(fern_binding, record(session, fern, retire_idle_ms_default))
    registry.subscribe(session, () => {}, fern)!()
    asleep.retire()
    expect(registry.members(session).map((m) => m.label)).toEqual(['Fern'])
    expect(fs.existsSync(quill_binding)).toBe(false)
    expect(fs.existsSync(sleep_file(fern_binding))).toBe(true)
  } finally {
    process.env.TLDRAW_SYNC_WARM_AGENTS = floors[0]
    process.env.TLDRAW_SYNC_KEPT_AGENTS = floors[1]

    if (floors[0] === undefined) delete process.env.TLDRAW_SYNC_WARM_AGENTS
    if (floors[1] === undefined) delete process.env.TLDRAW_SYNC_KEPT_AGENTS
  }
})

test('retirement keeps a waking sleeper during wake_wait_ms, then retires if lost', async () => {
  const floors = [process.env.TLDRAW_SYNC_WARM_AGENTS, process.env.TLDRAW_SYNC_KEPT_AGENTS]
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '0'

  try {
    const { registry, session, join, woken, asleep, send, later } = board()
    const quill = join('Quill')
    const quill_binding = binding_for(session)
    sleep_write(quill_binding, record(session, quill, 0))
    asleep.open()
    later(retire_idle_ms_default)

    await send('@Quill draw it')
    expect(woken).toHaveLength(1)
    asleep.retire()
    expect(registry.members(session).some((m) => m.id === quill)).toBe(true)
    expect(fs.existsSync(sleep_file(quill_binding))).toBe(true)
    expect(fs.existsSync(quill_binding)).toBe(true)

    // Still kept at the wake_wait_ms boundary; once past it without a host connecting, retired.
    later(wake_wait_ms)
    asleep.retire()
    expect(registry.members(session).some((m) => m.id === quill)).toBe(true)

    later(1)
    asleep.retire()
    expect(registry.members(session).some((m) => m.id === quill)).toBe(false)
    expect(fs.existsSync(sleep_file(quill_binding))).toBe(false)
    expect(fs.existsSync(quill_binding)).toBe(false)
  } finally {
    process.env.TLDRAW_SYNC_WARM_AGENTS = floors[0]
    process.env.TLDRAW_SYNC_KEPT_AGENTS = floors[1]

    if (floors[0] === undefined) delete process.env.TLDRAW_SYNC_WARM_AGENTS
    if (floors[1] === undefined) delete process.env.TLDRAW_SYNC_KEPT_AGENTS
  }
})

test('more than 64 sleeping agents open cleanly and a 513th sleeper stays within budget', () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const boards: { session: string; members: string[] }[] = []

  // 32 boards x 16 agents = 512 sleeping agents, plus one extra member on the first board.
  for (let b = 0; b < 32; b++) {
    const created = registry.create(`B${b}`)
    if (created.kind !== 'created') throw Error('expected a board')
    const session = created.session.id
    const members: string[] = []
    for (let a = 0; a < 16; a++) {
      const joined = registry.change_members(key, session, `A${a}`)
      if (typeof joined === 'string' || !joined.member) throw Error('expected a member')
      members.push(joined.member.id)
      sleep_write(binding_for(session), record(session, joined.member.id, 10))
    }
    boards.push({ session, members })
  }

  const first = boards[0]!
  const extra_joined = registry.change_members(key, first.session, 'Extra')
  if (typeof extra_joined === 'string' || !extra_joined.member) throw Error('expected extra')
  const extra = extra_joined.member.id

  const asleep = new AgentsAsleep(directory, registry, key, () => {}, time)
  asleep.open()
  expect(registry.sleeping(first.session, first.members[0]!)).toBe(true)
  expect(registry.sleeping(boards[31]!.session, boards[31]!.members[15]!)).toBe(true)

  // At capacity (512), a 513th agent going to sleep at runtime must not crash the service.
  const stop = registry.subscribe(first.session, () => {}, extra)!
  const extra_binding = binding_for(first.session)
  sleep_write(extra_binding, record(first.session, extra, 20))
  expect(() => stop()).not.toThrow()
  expect(registry.sleeping(first.session, extra)).toBe(false)

  // Once a sleeping member is removed, the freed budget slot accepts the next sleeper.
  const revision = registry.membership_revision(key, first.session)
  const dropped = registry.change_members(key, first.session, null, first.members[0]!, revision)
  expect(typeof dropped).toBe('object')
  const stop_again = registry.subscribe(first.session, () => {}, extra)!
  stop_again()
  expect(registry.sleeping(first.session, extra)).toBe(true)

  // A sleeper rejected at the cap still loses its sleep and binding files when removed.
  const second_extra_joined = registry.change_members(key, first.session, 'Extra two')
  if (typeof second_extra_joined === 'string' || !second_extra_joined.member) {
    throw Error('expected second extra')
  }
  const second_extra = second_extra_joined.member.id
  const second_binding = binding_for(first.session)
  const stop_second = registry.subscribe(first.session, () => {}, second_extra)!
  sleep_write(second_binding, record(first.session, second_extra, 30))
  stop_second()
  expect(registry.sleeping(first.session, second_extra)).toBe(false)

  const rev_two = registry.membership_revision(key, first.session)
  expect(typeof registry.change_members(key, first.session, null, second_extra, rev_two)).toBe(
    'object',
  )
  expect(fs.existsSync(second_binding)).toBe(false)
  expect(fs.existsSync(sleep_file(second_binding))).toBe(false)
})

function sleepers_populated(count_extra: number) {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const entries = new Map<string, { session: string; member: string; binding: string }>()
  const now_ms = time.now_ms()
  let first_session = ''

  for (let b = 0; b < 32; b++) {
    const created = registry.create(`B${b}`)
    if (created.kind !== 'created') throw Error('expected a board')
    if (b === 0) first_session = created.session.id
    for (let a = 0; a < 16; a++) {
      const joined = registry.change_members(key, created.session.id, `A${a}`)
      if (typeof joined === 'string' || !joined.member) throw Error('expected a member')
      const file = binding_for(created.session.id)
      sleep_write(file, record(created.session.id, joined.member.id, now_ms))
      entries.set(path.basename(sleep_file(file)), {
        session: created.session.id,
        member: joined.member.id,
        binding: file,
      })
    }
  }

  for (let e = 0; e < count_extra; e++) {
    const joined = registry.change_members(key, first_session, `Extra ${e}`)
    if (typeof joined === 'string' || !joined.member) throw Error('expected an extra member')
    const file = binding_for(first_session)
    sleep_write(file, record(first_session, joined.member.id, now_ms))
    entries.set(path.basename(sleep_file(file)), {
      session: first_session,
      member: joined.member.id,
      binding: file,
    })
  }

  return { time, registry, entries }
}

test('retire sweeps a late removed-member sleep record beyond the 512-entry cap', () => {
  const { time, registry, entries } = sleepers_populated(1)
  const names = fs.readdirSync(directory).filter((name) => name.endsWith('.sleep'))
  expect(names).toHaveLength(513)
  const late = entries.get(names[512]!)!

  const asleep = new AgentsAsleep(directory, registry, key, () => {}, time)
  asleep.open()

  // Remove the member whose filename lands past 512, then simulate a late host sleep write.
  const rev = registry.membership_revision(key, late.session)
  expect(typeof registry.change_members(key, late.session, null, late.member, rev)).toBe('object')
  fs.writeFileSync(late.binding, '{}', { mode: 0o600 })
  sleep_write(late.binding, record(late.session, late.member, time.now_ms()))
  fs.writeFileSync(work_kept_file(late.binding), '{}', { mode: 0o600 })
  const after = fs.readdirSync(directory).filter((name) => name.endsWith('.sleep'))
  expect(after.indexOf(path.basename(sleep_file(late.binding)))).toBe(512)
  expect(sleepers(directory).size).toBe(512)
  expect(sleepers(directory, late.session, late.member).size).toBe(1)

  asleep.retire()
  expect(fs.existsSync(sleep_file(late.binding))).toBe(false)
  expect(fs.existsSync(late.binding)).toBe(false)
  expect(fs.existsSync(work_kept_file(late.binding))).toBe(false)
  expect(sleepers(directory).size).toBe(512)
  registry.close()
})

test('open sweeps stale records on both sides of the cap and keeps all 512 live sleepers', () => {
  const { time, registry, entries } = sleepers_populated(2)
  const names = fs.readdirSync(directory).filter((name) => name.endsWith('.sleep'))
  expect(names).toHaveLength(514)
  const early = entries.get(names[0]!)!
  const late = entries.get(names[513]!)!

  for (const stale of [early, late]) {
    const rev = registry.membership_revision(key, stale.session)
    expect(typeof registry.change_members(key, stale.session, null, stale.member, rev)).toBe(
      'object',
    )
    fs.writeFileSync(work_kept_file(stale.binding), '{}', { mode: 0o600 })
  }

  const asleep = new AgentsAsleep(directory, registry, key, () => {}, time)
  asleep.open()

  for (const stale of [early, late]) {
    expect(fs.existsSync(sleep_file(stale.binding))).toBe(false)
    expect(fs.existsSync(stale.binding)).toBe(false)
    expect(fs.existsSync(work_kept_file(stale.binding))).toBe(false)
  }
  for (let i = 1; i <= 512; i++) {
    const live = entries.get(names[i]!)!
    expect(registry.sleeping(live.session, live.member)).toBe(true)
  }
  registry.close()
})

function listener_admitted(registry: BoardRegistry, session: string, member: string) {
  const token = registry.credential(key, session, member)
  const request = new Request(
    `http://127.0.0.1/api/whiteboard/stream?session=${session}&protocol=${whiteboard_protocol}`,
    { headers: { authorization: `Bearer ${token}`, 'x-board-owner': member } },
  )
  const listener = RequestListener.admit(request, registry, key, true)
  if (listener === null) throw Error('expected an admitted request listener')
  return listener
}

test('late sleep record after member removal drops on unsubscribe, close, and retire', () => {
  const { registry, session, join, asleep } = board()
  asleep.open()

  // 1. Direct detached unsubscribe after a late sleep write drops sleep, binding, and work files.
  const quill = join('Quill')
  const stop_quill = registry.subscribe(session, () => {}, quill)!
  const quill_binding = binding_for(session)
  fs.writeFileSync(work_kept_file(quill_binding), '{}', { mode: 0o600 })
  const rev_one = registry.membership_revision(key, session)
  expect(typeof registry.change_members(key, session, null, quill, rev_one)).toBe('object')
  sleep_write(quill_binding, record(session, quill, 10))
  stop_quill()
  expect(fs.existsSync(sleep_file(quill_binding))).toBe(false)
  expect(fs.existsSync(quill_binding)).toBe(false)
  expect(fs.existsSync(work_kept_file(quill_binding))).toBe(false)

  // 2. Real RequestListener: detach closes the subscription before the host writes .sleep; the
  // subsequent WebSocket close still sweeps the late sleep record and binding.
  const fern = join('Fern')
  const fern_listener = listener_admitted(registry, session, fern)
  const closed: (number | undefined)[] = []
  fern_listener.open({ send: () => 1, close: (code) => closed.push(code) })
  const fern_binding = binding_for(session)
  fs.writeFileSync(work_kept_file(fern_binding), '{}', { mode: 0o600 })
  const rev_two = registry.membership_revision(key, session)
  expect(typeof registry.change_members(key, session, null, fern, rev_two)).toBe('object')
  expect(closed).toEqual([4403])
  sleep_write(fern_binding, record(session, fern, 20))
  fern_listener.close()
  expect(fs.existsSync(sleep_file(fern_binding))).toBe(false)
  expect(fs.existsSync(fern_binding)).toBe(false)
  expect(fs.existsSync(work_kept_file(fern_binding))).toBe(false)

  // 3. A sleep record written even after the socket already closed (or offline) is swept on retire,
  // while live members' sleep records and duplicate busy-listener closes keep live files intact.
  const moss = join('Moss')
  const wren = join('Wren')
  const moss_binding = binding_for(session)
  const wren_binding = binding_for(session)
  const wren_primary = listener_admitted(registry, session, wren)
  const wren_busy = listener_admitted(registry, session, wren)
  wren_primary.open({ send: () => 1, close: () => {} })
  wren_busy.open({ send: () => 1, close: () => {} })
  const rev_three = registry.membership_revision(key, session)
  expect(typeof registry.change_members(key, session, null, moss, rev_three)).toBe('object')
  sleep_write(moss_binding, record(session, moss, 30))
  sleep_write(wren_binding, record(session, wren, 40))
  wren_busy.close()
  asleep.retire()
  expect(fs.existsSync(sleep_file(moss_binding))).toBe(false)
  expect(fs.existsSync(moss_binding)).toBe(false)
  expect(fs.existsSync(sleep_file(wren_binding))).toBe(true)
  expect(fs.existsSync(wren_binding)).toBe(true)
  wren_primary.close()
  expect(registry.sleeping(session, wren)).toBe(true)
})

test('a deleted board sweeps late sleep records while server close keeps live sleepers', () => {
  const { registry, session, join, asleep } = board()
  asleep.open()

  const quill = join('Quill')
  const stop_quill = registry.subscribe(session, () => {}, quill)!
  const quill_binding = binding_for(session)
  expect(registry.remove(session)).toBe('removed')
  sleep_write(quill_binding, record(session, quill, 10))
  stop_quill()
  expect(fs.existsSync(sleep_file(quill_binding))).toBe(false)
  expect(fs.existsSync(quill_binding)).toBe(false)

  // Graceful registry shutdown detaches listeners without deleting live members' sleep records.
  const second = registry.create('Keep')
  if (second.kind !== 'created') throw Error('expected second board')
  const joined = registry.change_members(key, second.session.id, 'Fern')
  if (typeof joined === 'string' || !joined.member) throw Error('expected Fern')
  const fern = joined.member.id
  const stop_fern = registry.subscribe(second.session.id, () => {}, fern)!
  const fern_binding = binding_for(second.session.id)
  registry.close()
  sleep_write(fern_binding, record(second.session.id, fern, 20))
  stop_fern()
  expect(fs.existsSync(sleep_file(fern_binding))).toBe(true)
  expect(fs.existsSync(fern_binding)).toBe(true)
})

test('a displaced owner’s late sleep record is swept while the replacement’s survives', () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const linked = registry.link('old-owner')
  if (linked.kind !== 'created') throw Error('expected a linked board')
  const session = linked.session.id
  const asleep = new AgentsAsleep(directory, registry, key, () => {}, time)
  asleep.open()

  // Old owner is listening over RequestListener when the board is handed to new-owner.
  const old_listener = listener_admitted(registry, session, 'old-owner')
  old_listener.open({ send: () => 1, close: () => {} })
  const plan = registry.inspect_deliveries(key, session, 'new-owner')!.public
  expect(registry.attach(key, session, 'new-owner', { ...plan, interrupt: null })).toBe('attached')

  // Replacement connects, goes to sleep with its own owner-tagged record, and ignores busy closes.
  const replacement = binding_for(session)
  const stop_new = registry.subscribe(session, () => {}, 'initial')!
  const new_busy = listener_admitted(registry, session, 'new-owner')
  new_busy.open({ send: () => 1, close: () => {} })
  sleep_write(replacement, { ...record(session, 'initial', time.now_ms()), owner: 'new-owner' })
  stop_new()
  new_busy.close()
  expect(registry.sleeping(session, 'initial')).toBe(true)

  // Displaced host writes late after handoff; its detached close sweeps only its own files.
  const displaced = binding_for(session)
  fs.writeFileSync(work_kept_file(displaced), '{}', { mode: 0o600 })
  sleep_write(displaced, { ...record(session, 'initial', time.now_ms()), owner: 'old-owner' })
  old_listener.close()
  expect(fs.existsSync(sleep_file(displaced))).toBe(false)
  expect(fs.existsSync(displaced)).toBe(false)
  expect(fs.existsSync(work_kept_file(displaced))).toBe(false)
  expect(fs.existsSync(sleep_file(replacement))).toBe(true)
  expect(registry.sleeping(session, 'initial')).toBe(true)

  // A post-close or legacy ownerless initial record is swept on retire and open, keeping live.
  const orphan = binding_for(session)
  fs.writeFileSync(work_kept_file(orphan), '{}', { mode: 0o600 })
  sleep_write(orphan, record(session, 'initial', time.now_ms()))
  asleep.retire()
  expect(fs.existsSync(sleep_file(orphan))).toBe(false)
  expect(fs.existsSync(orphan)).toBe(false)
  expect(fs.existsSync(work_kept_file(orphan))).toBe(false)
  expect(fs.existsSync(sleep_file(replacement))).toBe(true)
  expect(registry.sleeping(session, 'initial')).toBe(true)
  registry.close()
})

test('handoff drops displaced and left sleepers immediately and restart keeps only live', () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const first = registry.link('old-owner')
  const second = registry.link('new-owner')
  if (first.kind !== 'created' || second.kind !== 'created') throw Error('expected linked boards')
  const [target, leave] = [first.session.id, second.session.id]

  const old_binding = binding_for(target)
  const left_binding = binding_for(leave)
  sleep_write(old_binding, { ...record(target, 'initial', time.now_ms()), owner: 'old-owner' })
  sleep_write(left_binding, { ...record(leave, 'initial', time.now_ms()), owner: 'new-owner' })
  const asleep = new AgentsAsleep(directory, registry, key, () => {}, time)
  asleep.open()
  expect(registry.sleeping(target, 'initial')).toBe(true)
  expect(registry.sleeping(leave, 'initial')).toBe(true)

  // Moving new-owner from leave to target drops both prior initial sleepers immediately.
  const plan = registry.inspect_deliveries(key, target, 'new-owner')!.public
  expect(registry.attach(key, target, 'new-owner', { ...plan, interrupt: null })).toBe('attached')
  expect(fs.existsSync(sleep_file(old_binding))).toBe(false)
  expect(fs.existsSync(old_binding)).toBe(false)
  expect(fs.existsSync(sleep_file(left_binding))).toBe(false)
  expect(fs.existsSync(left_binding)).toBe(false)
  expect(registry.present(target, 'initial')).toBe(false)
  expect(registry.present(leave, 'initial')).toBe(false)

  // Direct detached unsubscribe after a late handoff write sweeps the displaced owner's files.
  const stop_two = registry.subscribe(target, () => {}, 'initial')!
  const plan_three = registry.inspect_deliveries(key, target, 'third-owner')!.public
  expect(registry.attach(key, target, 'third-owner', { ...plan_three, interrupt: null })).toBe(
    'attached',
  )
  const late_two = binding_for(target)
  fs.writeFileSync(work_kept_file(late_two), '{}', { mode: 0o600 })
  sleep_write(late_two, { ...record(target, 'initial', time.now_ms()), owner: 'new-owner' })
  stop_two()
  expect(fs.existsSync(sleep_file(late_two))).toBe(false)
  expect(fs.existsSync(late_two)).toBe(false)
  expect(fs.existsSync(work_kept_file(late_two))).toBe(false)

  // Restart with both a displaced record and a replacement record keeps only the replacement.
  const restarted = BoardRegistry.open(registry_environment_simulated(time))
  const re_linked = restarted.link('new-owner')
  if (re_linked.kind !== 'created') throw Error('expected restarted board')
  const re_stale = binding_for(re_linked.session.id)
  const re_live = binding_for(re_linked.session.id)
  sleep_write(re_stale, { ...record(re_linked.session.id, 'initial', 10), owner: 'old-owner' })
  sleep_write(re_live, { ...record(re_linked.session.id, 'initial', 20), owner: 'new-owner' })
  new AgentsAsleep(directory, restarted, key, () => {}, time).open()
  expect(fs.existsSync(sleep_file(re_stale))).toBe(false)
  expect(fs.existsSync(re_stale)).toBe(false)
  expect(fs.existsSync(sleep_file(re_live))).toBe(true)
  expect(restarted.sleeping(re_linked.session.id, 'initial')).toBe(true)
  restarted.close()
  registry.close()
})

test('a request past wake_wait_ms retires a lost sleeper and wakes a healthy one', async () => {
  const floors = [process.env.TLDRAW_SYNC_WARM_AGENTS, process.env.TLDRAW_SYNC_KEPT_AGENTS]
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '0'

  try {
    // 1. Retirable sleeper claims its record, dies before listening, then a late request arrives.
    const { registry, session, join, woken, asleep, send, later } = board()
    const quill = join('Quill')
    const quill_binding = binding_for(session)
    sleep_write(quill_binding, record(session, quill, 0))
    asleep.open()
    later(retire_idle_ms_default)

    await send('@Quill draw it')
    expect(woken).toHaveLength(1)
    expect(sleep_claim(sleep_file(quill_binding))).not.toBeNull()

    // Still protected at the exact wake_wait_ms boundary.
    later(wake_wait_ms)
    await send('@Quill waiting?')
    expect(registry.members(session).some((m) => m.id === quill)).toBe(true)
    expect(fs.existsSync(quill_binding)).toBe(true)

    // Once past wake_wait_ms, the late request retires the lost sleeper and drops its binding.
    later(1)
    await send('@Quill still there?')
    asleep.retire()
    expect(registry.members(session).some((m) => m.id === quill)).toBe(false)
    expect(fs.existsSync(quill_binding)).toBe(false)

    // 2. A kept sleeper that dies after claiming does not stay sleeping or hijack open asks.
    process.env.TLDRAW_SYNC_KEPT_AGENTS = '5'
    const two = board()
    const moss = two.join('Moss')
    const fern = two.join('Fern')
    const moss_binding = binding_for(two.session)
    const fern_binding = binding_for(two.session)
    sleep_write(moss_binding, record(two.session, moss, 200))
    sleep_write(fern_binding, record(two.session, fern, 100))
    two.asleep.open()

    await two.send('@Moss start')
    expect(two.woken).toEqual([`Claude ${path.basename(sleep_file(moss_binding))}`])
    expect(sleep_claim(sleep_file(moss_binding))).not.toBeNull()
    two.later(wake_wait_ms + 1)
    two.woken.length = 0

    await two.send('anyone home?')
    expect(two.registry.sleeping(two.session, moss)).toBe(false)
    expect(two.registry.members(two.session).some((m) => m.id === moss)).toBe(false)
    expect(fs.existsSync(moss_binding)).toBe(false)
    expect(two.woken).toEqual([`Claude ${path.basename(sleep_file(fern_binding))}`])
  } finally {
    process.env.TLDRAW_SYNC_WARM_AGENTS = floors[0]
    process.env.TLDRAW_SYNC_KEPT_AGENTS = floors[1]

    if (floors[0] === undefined) delete process.env.TLDRAW_SYNC_WARM_AGENTS
    if (floors[1] === undefined) delete process.env.TLDRAW_SYNC_KEPT_AGENTS
  }
})

test('a lost sleeper on an open board is retired on requests and retire ticks', async () => {
  const { registry, session, join, woken, asleep, send, later } = board()
  const quill = join('Quill')
  const fern = join('Fern')
  const moss = join('Moss')
  const quill_binding = binding_for(session)
  const fern_binding = binding_for(session)
  const moss_binding = binding_for(session)
  sleep_write(quill_binding, record(session, quill, 0))
  sleep_write(fern_binding, record(session, fern, 0))
  sleep_write(moss_binding, record(session, moss, 0))
  asleep.open()

  // Wake Quill and Fern; both hosts claim their sleep records and die before subscribing.
  await send('@Quill draw it')
  await send('@Fern sketch it')
  expect(woken).toHaveLength(2)
  expect(sleep_claim(sleep_file(quill_binding))).not.toBeNull()
  expect(sleep_claim(sleep_file(fern_binding))).not.toBeNull()
  later(wake_wait_ms + 1)

  // A viewer keeps the board open, so idle policy returns keep for healthy sleepers.
  const lookup = registry.board(session)
  if (lookup.kind !== 'board') throw Error('expected an open board')
  const socket = { send() {}, close() {}, readyState: 1 }
  expect(lookup.board.session_open('viewer', 'draw', socket)).toBe(true)

  // A follow-up request retires lost Quill instead of leaving it stranded on the roster.
  await send('@Quill still there?')
  expect(registry.members(session).some((m) => m.id === quill)).toBe(false)
  expect(fs.existsSync(quill_binding)).toBe(false)

  // A periodic retire tick retires lost Fern while keeping healthy idle sleeper Moss.
  asleep.retire()
  expect(registry.members(session).some((m) => m.id === fern)).toBe(false)
  expect(fs.existsSync(fern_binding)).toBe(false)
  expect(registry.members(session).some((m) => m.id === moss)).toBe(true)
  expect(fs.existsSync(sleep_file(moss_binding))).toBe(true)
  registry.close()
})

test('a host starting across a restart gets wake_wait_ms on requests and retire', async () => {
  const floors = [process.env.TLDRAW_SYNC_WARM_AGENTS, process.env.TLDRAW_SYNC_KEPT_AGENTS]
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '0'

  try {
    // 1. After restart scan, host claims record; a request grants wake_wait_ms instead of retiring.
    const one = board()
    const quill = one.join('Quill')
    const quill_binding = binding_for(one.session)
    sleep_write(quill_binding, record(one.session, quill, 0))
    one.asleep.open()
    one.later(retire_idle_ms_default)
    expect(sleep_claim(sleep_file(quill_binding))).not.toBeNull()

    await one.send('@Quill are you there?')
    expect(one.registry.members(one.session).some((m) => m.id === quill)).toBe(true)
    expect(fs.existsSync(quill_binding)).toBe(true)
    one.later(wake_wait_ms)
    await one.send('@Quill still starting?')
    expect(one.registry.members(one.session).some((m) => m.id === quill)).toBe(true)
    one.later(1)
    await one.send('@Quill lost')
    expect(one.registry.members(one.session).some((m) => m.id === quill)).toBe(false)
    expect(fs.existsSync(quill_binding)).toBe(false)

    // 2. A periodic retire tick after a post-restart claim also grants wake_wait_ms.
    const two = board()
    const fern = two.join('Fern')
    const fern_binding = binding_for(two.session)
    sleep_write(fern_binding, record(two.session, fern, 0))
    two.asleep.open()
    two.later(retire_idle_ms_default)
    expect(sleep_claim(sleep_file(fern_binding))).not.toBeNull()

    two.asleep.retire()
    expect(two.registry.members(two.session).some((m) => m.id === fern)).toBe(true)
    expect(fs.existsSync(fern_binding)).toBe(true)
    two.later(wake_wait_ms)
    two.asleep.retire()
    expect(two.registry.members(two.session).some((m) => m.id === fern)).toBe(true)
    two.later(1)
    two.asleep.retire()
    expect(two.registry.members(two.session).some((m) => m.id === fern)).toBe(false)
    expect(fs.existsSync(fern_binding)).toBe(false)
  } finally {
    process.env.TLDRAW_SYNC_WARM_AGENTS = floors[0]
    process.env.TLDRAW_SYNC_KEPT_AGENTS = floors[1]

    if (floors[0] === undefined) delete process.env.TLDRAW_SYNC_WARM_AGENTS
    if (floors[1] === undefined) delete process.env.TLDRAW_SYNC_KEPT_AGENTS
  }
})

test('sleep_read refuses oversized records without reading them wholly into memory', () => {
  const file = path.join(directory, `${'a'.repeat(16)}-${crypto.randomUUID()}.sleep`)
  fs.writeFileSync(file, 'x'.repeat(1_000_000))
  const original = fs.readFileSync
  let full_read_bytes = 0
  ;(fs as unknown as { readFileSync: (...args: unknown[]) => unknown }).readFileSync = (
    ...args: unknown[]
  ) => {
    const value = (original as (...a: unknown[]) => unknown)(...args)
    if (args[0] === file) full_read_bytes = Buffer.byteLength(value as string)
    return value
  }
  try {
    expect(sleep_read(file)).toBeNull()
    expect(full_read_bytes).toBeLessThanOrEqual(4097)
  } finally {
    fs.readFileSync = original
  }
})

async function queue_request(
  registry: BoardRegistry,
  session: string,
  text: string,
  time: VirtualTime,
) {
  const request_id = Bun.randomUUIDv7('hex', time.now_ms())
  const body = JSON.stringify({ kind: 'sketch_notify', text, request_id, include_sketch: false })
  const request = new Request(`http://mac.local/api/whiteboard/event/v2?session=${session}`, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', 'content-length': `${body.length}` },
  })
  const response = await whiteboard_route(request, registry, session, key, false)
  expect(response.status).toBe(200)
}

function board_with_members(registry: BoardRegistry, title: string, labels: readonly string[]) {
  const created = registry.create(title)
  if (created.kind !== 'created') throw Error(`expected board ${title}`)
  const session = created.session.id
  const members = labels.map((label) => {
    const joined = registry.change_members(key, session, label)
    if (typeof joined === 'string' || !joined.member) throw Error(`${label} did not join`)
    return joined.member
  })
  return { session, members }
}

test('restart recovery wakes sleepers for named and open requests cleanly', async () => {
  const time = new VirtualTime()
  const environment = registry_environment_simulated(time)
  const registry = BoardRegistry.open(environment)

  const named_board = board_with_members(registry, 'Named', ['Quill', 'Fern'])
  const open_board = board_with_members(registry, 'Open', ['Moss', 'Wren'])
  const quill_file = binding_for(named_board.session)
  const fern_file = binding_for(named_board.session)
  const moss_file = binding_for(open_board.session)
  const wren_file = binding_for(open_board.session)
  sleep_write(quill_file, record(named_board.session, named_board.members[0]!.id, 10))
  sleep_write(fern_file, record(named_board.session, named_board.members[1]!.id, 20))
  sleep_write(moss_file, record(open_board.session, open_board.members[0]!.id, 10))
  sleep_write(wren_file, record(open_board.session, open_board.members[1]!.id, 30))

  await queue_request(registry, named_board.session, '@Quill answer this after restart', time)
  await queue_request(registry, open_board.session, 'anyone around after restart', time)
  environment.disk.write_atomic('whiteboard.key', Buffer.from(key))
  registry.close()

  const restarted = BoardRegistry.open(environment)
  const woken: string[] = []
  const asleep = new AgentsAsleep(
    directory,
    restarted,
    key,
    (session, _, file) => woken.push(`${session}:${path.basename(file)}`),
    time,
  )
  asleep.open()

  expect(woken.sort()).toEqual(
    [
      `${named_board.session}:${path.basename(sleep_file(quill_file))}`,
      `${open_board.session}:${path.basename(sleep_file(wren_file))}`,
    ].sort(),
  )
  expect(restarted.board_open(named_board.session)).toBeNull()
  expect(restarted.board_open(open_board.session)).toBeNull()
  expect(restarted.board(named_board.session).kind).toBe('board')
  restarted.close()
})

test('restart recovery skips held runs, free listeners, and damaged journals', async () => {
  const time = new VirtualTime()
  const environment = registry_environment_simulated(time)
  const registry = BoardRegistry.open(environment)

  const [held, free, broken] = [
    board_with_members(registry, 'Held', ['Sage', 'Runner']),
    board_with_members(registry, 'Free', ['Lark', 'Reed']),
    board_with_members(registry, 'Damaged', ['Ash']),
  ]
  sleep_write(binding_for(held.session), record(held.session, held.members[0]!.id, 10))
  sleep_write(binding_for(free.session), record(free.session, free.members[0]!.id, 10))
  sleep_write(binding_for(broken.session), record(broken.session, broken.members[0]!.id, 10))

  const lookup = registry.board(held.session)
  if (lookup.kind !== 'board') throw Error('expected held board')
  const queued = lookup.board.queue_event(null, {
    request_id: Bun.randomUUIDv7('hex', time.now_ms()),
    text: 'run workflow only',
    include_sketch: false,
    workflow: { id: 'a'.repeat(16), name: 'Daily' },
    held_for: held.members[1]!,
  })
  expect(typeof queued).toBe('object')
  await queue_request(registry, free.session, 'open work for free listener', time)
  environment.disk_board(broken.session).write_atomic('events.state', Buffer.from('not-valid'))
  environment.disk.write_atomic('whiteboard.key', Buffer.from(key))
  registry.close()

  const restarted = BoardRegistry.open(environment)
  const stop = restarted.subscribe(free.session, () => {}, free.members[1]!.id)!
  const woken: string[] = []
  new AgentsAsleep(directory, restarted, key, (s, _, f) => woken.push(`${s}:${f}`), time).open()

  expect(woken).toEqual([])
  expect(restarted.board_open(held.session)).toBeNull()
  expect(restarted.board_open(free.session)).toBeNull()
  expect(restarted.board_open(broken.session)).toBeNull()
  stop()
  restarted.close()
})

test('a sleeper refused at the 512 cap wakes once removal or reconnect frees a slot', async () => {
  const { time, registry, entries } = sleepers_populated(0)
  const first_entry = [...entries.values()][0]!
  const second_entry = [...entries.values()][1]!
  const session = first_entry.session
  const extra_a = registry.change_members(key, session, 'Extra A')
  const extra_b = registry.change_members(key, session, 'Extra B')
  if (typeof extra_a === 'string' || !extra_a.member) throw Error('expected Extra A')
  if (typeof extra_b === 'string' || !extra_b.member) throw Error('expected Extra B')

  const woken: string[] = []
  const asleep = new AgentsAsleep(directory, registry, key, (_, __, f) => woken.push(f), time)
  asleep.open()

  // Both extra sleepers are refused at the 512 cap, keeping their valid .sleep files on disk.
  const binding_a = binding_for(session)
  const binding_b = binding_for(session)
  const stop_a = registry.subscribe(session, () => {}, extra_a.member.id)!
  sleep_write(binding_a, record(session, extra_a.member.id, time.now_ms()))
  stop_a()
  const stop_b = registry.subscribe(session, () => {}, extra_b.member.id)!
  sleep_write(binding_b, record(session, extra_b.member.id, time.now_ms()))
  stop_b()
  expect(registry.sleeping(session, extra_a.member.id)).toBe(false)
  expect(registry.sleeping(session, extra_b.member.id)).toBe(false)

  // Removing a tracked sleeper frees one slot; reconnecting another frees the second slot.
  const rev = registry.membership_revision(key, first_entry.session)
  expect(typeof registry.change_members(key, first_entry.session, null, first_entry.member, rev))
    .toBe('object')
  const wake_sub = registry.subscribe(second_entry.session, () => {}, second_entry.member)!
  expect(registry.sleeping(session, extra_a.member.id)).toBe(true)
  expect(registry.sleeping(session, extra_b.member.id)).toBe(true)

  await queue_request(registry, session, '@Extra A please continue', time)
  await queue_request(registry, session, '@Extra B please continue', time)
  expect(woken).toEqual([sleep_file(binding_a), sleep_file(binding_b)])
  wake_sub()
  registry.close()
})

test('a woken sleeper blocked by the 64-listener cap is kept until capacity opens', async () => {
  const floors = [process.env.TLDRAW_SYNC_WARM_AGENTS, process.env.TLDRAW_SYNC_KEPT_AGENTS]
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '0'
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))

  try {
    const subs: (() => void)[] = []
    let first_session = ''
    for (let b = 0; b < 8; b++) {
      const board_made = board_with_members(
        registry,
        `Full ${b}`,
        Array.from({ length: 8 }, (_, a) => `Live ${a}`),
      )
      if (b === 0) first_session = board_made.session
      for (const m of board_made.members) {
        subs.push(registry.subscribe(board_made.session, () => {}, m.id)!)
      }
    }

    const joined = registry.change_members(key, first_session, 'Sleeper')
    if (typeof joined === 'string' || !joined.member) throw Error('expected Sleeper')
    const sleeper = joined.member.id
    const binding = binding_for(first_session)
    fs.writeFileSync(work_kept_file(binding), '{}', { mode: 0o600 })
    sleep_write(binding, record(first_session, sleeper, 0))

    const asleep = new AgentsAsleep(directory, registry, key, (_, __, file) => {
      expect(sleep_claim(file)).not.toBeNull()
    }, time)
    // Start Sleeper already idle past retire_idle_ms_default, then wake while 64/64 are busy.
    time.advance(retire_idle_ms_default)
    asleep.open()

    await queue_request(registry, first_session, '@Sleeper please continue', time)
    expect(registry.subscribe(first_session, () => {}, sleeper)).toBeNull()

    time.advance(wake_wait_ms + 1)
    asleep.retire()
    await queue_request(registry, first_session, '@Sleeper still waiting', time)
    expect(registry.members(first_session).some((m) => m.id === sleeper)).toBe(true)
    expect(registry.sleeping(first_session, sleeper)).toBe(true)
    expect(fs.existsSync(binding)).toBe(true)
    expect(fs.existsSync(work_kept_file(binding))).toBe(true)

    // Once a listener slot opens (even after wake_wait_ms with no prior retire tick), the host
    // gets a fresh wake_wait_ms to reconnect before being treated as lost.
    time.advance(wake_wait_ms + 1)
    subs[0]!()
    asleep.retire()
    expect(registry.members(first_session).some((m) => m.id === sleeper)).toBe(true)
    time.advance(wake_wait_ms)
    asleep.retire()
    expect(registry.members(first_session).some((m) => m.id === sleeper)).toBe(true)
    time.advance(1)
    asleep.retire()
    expect(registry.members(first_session).some((m) => m.id === sleeper)).toBe(false)
    expect(fs.existsSync(binding)).toBe(false)
    expect(fs.existsSync(work_kept_file(binding))).toBe(false)
  } finally {
    registry.close()
    if (floors[0] === undefined) delete process.env.TLDRAW_SYNC_WARM_AGENTS
    else process.env.TLDRAW_SYNC_WARM_AGENTS = floors[0]
    if (floors[1] === undefined) delete process.env.TLDRAW_SYNC_KEPT_AGENTS
    else process.env.TLDRAW_SYNC_KEPT_AGENTS = floors[1]
  }
})

test('open and retire sweep malformed sleep files without touching companion bindings', () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const first = registry.create('Invalid records')
  const other = registry.create('Other')
  if (first.kind !== 'created' || other.kind !== 'created') throw Error('expected boards')
  const session = first.session.id
  const joined = registry.change_members(key, session, 'Quill')
  if (typeof joined === 'string' || !joined.member) throw Error('expected a member')
  const member = joined.member.id

  try {
    const binding = binding_for(session)
    const work = work_kept_file(binding)
    fs.writeFileSync(work, '{}', { mode: 0o600 })
    const malformed = sleep_file(binding)
    fs.writeFileSync(malformed, '{"session":"not-a-session"}', { mode: 0o600 })

    const mismatched_binding = binding_for(session)
    const mismatched = sleep_file(mismatched_binding)
    fs.writeFileSync(mismatched, JSON.stringify(record(other.session.id, member, 1)), {
      mode: 0o600,
    })

    // Read-only sleepers() skips invalid files without mutating disk.
    expect(sleepers(directory).size).toBe(0)
    expect(fs.existsSync(malformed)).toBe(true)
    expect(fs.existsSync(mismatched)).toBe(true)

    const asleep = new AgentsAsleep(directory, registry, key, () => {}, time)
    asleep.open()
    expect(fs.existsSync(malformed)).toBe(false)
    expect(fs.existsSync(mismatched)).toBe(false)
    expect(fs.existsSync(binding)).toBe(true)
    expect(fs.existsSync(work)).toBe(true)
    expect(fs.existsSync(mismatched_binding)).toBe(true)

    // Oversized or corrupt files appearing later are swept on retire without dropping bindings.
    fs.writeFileSync(malformed, 'x'.repeat(5000), { mode: 0o600 })
    asleep.retire()
    expect(fs.existsSync(malformed)).toBe(false)
    expect(fs.existsSync(binding)).toBe(true)
    expect(fs.existsSync(work)).toBe(true)
  } finally {
    registry.close()
  }
})

test('a cap-refused sleeper preserves tracked sleepers across restart and refills when open',
  () => {
  const time = new VirtualTime()
  const environment = registry_environment_simulated(time)
  let registry = BoardRegistry.open(environment)
  environment.disk.write_atomic('whiteboard.key', Buffer.from(key))
  let seq = 0
  const ordered_binding = (session: string) => {
    const id = (seq++).toString(16).padStart(36, '0')
    const file = path.join(directory, `${session}-${id}.binding`)
    fs.writeFileSync(file, '{}', { mode: 0o600 })
    return file
  }
  const join = (session: string, label: string) => {
    const joined = registry.change_members(key, session, label)
    if (typeof joined === 'string' || !joined.member) throw Error('expected member')
    return joined.member.id
  }

  try {
    const first = registry.create('B0')
    if (first.kind !== 'created') throw Error('expected board')
    const extra = join(first.session.id, 'Extra')
    const extra_binding = ordered_binding(first.session.id)
    const tracked: { session: string; member: string }[] = []
    for (let b = 0; b < 32; b++) {
      const created = b === 0 ? first : registry.create(`B${b}`)
      if (created.kind !== 'created') throw Error('expected board')
      for (let a = 0; a < 16; a++) {
        const member = join(created.session.id, `A${b}-${a}`)
        sleep_write(ordered_binding(created.session.id), record(created.session.id, member, 1))
        tracked.push({ session: created.session.id, member })
      }
    }

    new AgentsAsleep(directory, registry, key, () => {}, time).open()
    sleep_write(extra_binding, record(first.session.id, extra, 2))
    registry.subscribe(first.session.id, () => {}, extra)!()
    expect(registry.sleeping(first.session.id, extra)).toBe(false)
    expect(sleep_read(sleep_file(extra_binding))?.budget_refused).toBe(true)

    // Restart with full 512 tracked: Extra sorts first in readdir, yet must not displace any.
    registry.close()
    registry = BoardRegistry.open(environment)
    new AgentsAsleep(directory, registry, key, () => {}, time).open()
    expect(tracked.every(({ session, member }) => registry.present(session, member))).toBe(true)
    expect(registry.sleeping(first.session.id, extra)).toBe(false)

    // Removing one tracked sleeper before a restart admits Extra on open and clears its marker.
    const victim = tracked[0]!
    const rev = registry.membership_revision(key, victim.session)
    expect(typeof registry.change_members(key, victim.session, null, victim.member, rev)).toBe(
      'object',
    )
    registry.close()
    registry = BoardRegistry.open(environment)
    new AgentsAsleep(directory, registry, key, () => {}, time).open()
    expect(registry.sleeping(first.session.id, extra)).toBe(true)
    expect(sleep_read(sleep_file(extra_binding))?.budget_refused).toBeUndefined()
  } finally {
    registry.close()
  }
})

test('a request exposed to a listener announcing sleep wakes the sleeper on close and replays',
  async () => {
    const time = new VirtualTime()
    const registry = BoardRegistry.open(registry_environment_simulated(time))
    const created = registry.create('SleepWindow')
    if (created.kind !== 'created') throw Error('expected board')
    const session = created.session.id
    const joined = registry.change_members(key, session, 'Quill')
    if (typeof joined === 'string' || !joined.member) throw Error('expected Quill')
    const member = joined.member.id

    try {
      const binding = binding_for(session)
      const rec = { ...record(session, member, 1), owner: member }
      const file = sleep_file(binding)
      const woken: string[] = []
      const asleep = new AgentsAsleep(directory, registry, key, (_, __, f) => woken.push(f), time)
      asleep.open()

      // Live hibernated listener announces sleep and still receives a request when it stays open.
      const open_listener = listener_admitted(registry, session, member)
      const delivered: string[] = []
      const peer = { send: (frame: string) => (delivered.push(frame), 1), close: () => {} }
      open_listener.open(peer)
      open_listener.next(peer, 'sleep')
      expect(registry.sleeping(session, member)).toBe(true)

      // Host writes its sleep record and exits; a request arrives in the sleep/close window.
      sleep_write(binding, rec)
      await queue_request(registry, session, '@Quill draw it', time)
      expect(delivered).toHaveLength(1)
      expect(woken).toEqual([])

      // Closing the dying listener tracks the record and wakes Quill for its held work.
      open_listener.close()
      expect(registry.sleeping(session, member)).toBe(true)
      expect(woken).toEqual([file])

      // Later requests_ready does not double-wake; a fresh host claims and receives it.
      registry.requests_ready(session)
      expect(woken).toEqual([file])
      expect(sleep_claim(file)).toEqual(rec)

      const replayed: string[] = []
      const fresh = listener_admitted(registry, session, member)
      fresh.open({ send: (frame: string) => (replayed.push(frame), 1), close: () => {} })
      expect(replayed).toHaveLength(1)
      expect(JSON.parse(replayed[0]!).text).toBe('@Quill draw it')
      fresh.close()
    } finally {
      registry.close()
    }
  })

test('a workflow-held listener does not count as free for open requests on restart or after end',
  async () => {
    const time = new VirtualTime()
    const environment = registry_environment_simulated(time)
    let registry = BoardRegistry.open(environment)
    const { session, members } = board_with_members(registry, 'HeldRunner', ['Sage', 'Runner'])
    const sage = members[0]!
    const runner = members[1]!
    const lookup = registry.board(session)
    if (lookup.kind !== 'board') throw Error('expected open board')
    const held = lookup.board.queue_event(null, {
      request_id: Bun.randomUUIDv7('hex', time.now_ms()),
      text: 'run workflow only',
      include_sketch: false,
      workflow: { id: 'a'.repeat(16), name: 'Daily' },
      held_for: runner,
    })
    if (typeof held === 'string') throw Error(held)

    await queue_request(registry, session, 'anyone can take this', time)
    registry.close()

    const binding = binding_for(session)
    sleep_write(binding, record(session, sage.id, 10))
    environment.disk.write_atomic('whiteboard.key', Buffer.from(key))

    registry = BoardRegistry.open(environment)
    const stop = registry.subscribe(session, () => {}, runner.id)!
    const woken: string[] = []
    new AgentsAsleep(directory, registry, key, (_, __, f) => woken.push(f), time).open()
    expect(woken).toEqual([sleep_file(binding)])

    // Even after the workflow event finishes, BoardEvents.held still excludes Runner.
    const opened = registry.board(session)
    if (opened.kind !== 'board') throw Error('expected open board')
    const polled = opened.board.events.poll(runner)
    expect(polled.map((e) => e.id)).toEqual([held.id])
    expect(typeof opened.board.events.ack(held.id, 'received', undefined, undefined, runner.id))
      .toBe('object')
    const ended = opened.board.events.ack(held.id, 'updated', 'Done', undefined, runner.id)
    expect(typeof ended).toBe('object')
    expect(opened.board.events.poll(runner)).toEqual([])
    stop()
    registry.close()

    registry = BoardRegistry.open(environment)
    const stop2 = registry.subscribe(session, () => {}, runner.id)!
    const woken2: string[] = []
    new AgentsAsleep(directory, registry, key, (_, __, f) => woken2.push(f), time).open()
    expect(woken2).toEqual([sleep_file(binding)])
    stop2()
    registry.close()
  })

test('retiring or removing a woken sleeper hands a waiting open request to another sleeper',
  async () => {
    const { registry, session, join, woken, asleep, send, later } = board()
    const quill = join('Quill')
    const fern = join('Fern')
    const moss = join('Moss')
    const quill_binding = binding_for(session)
    const fern_binding = binding_for(session)
    const moss_binding = binding_for(session)
    sleep_write(quill_binding, record(session, quill, 300))
    sleep_write(fern_binding, record(session, fern, 200))
    sleep_write(moss_binding, record(session, moss, 100))
    asleep.open()

    await send('anyone can take this')
    const wake_name = (b: string) => `Claude ${path.basename(sleep_file(b))}`
    expect(woken).toEqual([wake_name(quill_binding)])

    // Quill claims its record and dies; retiring Quill wakes Fern instead of stranding the ask.
    fs.unlinkSync(sleep_file(quill_binding))
    later(wake_wait_ms + 1)
    asleep.retire()
    expect(registry.members(session).some((m) => m.id === quill)).toBe(false)
    expect(woken).toEqual([wake_name(quill_binding), wake_name(fern_binding)])

    // Manually removing the woken Fern hands the open request to Moss immediately.
    const rev = registry.membership_revision(key, session)
    expect(typeof registry.change_members(key, session, null, fern, rev)).toBe('object')
    expect(woken).toEqual([
      wake_name(quill_binding),
      wake_name(fern_binding),
      wake_name(moss_binding),
    ])

    // Deleting a board while an open request and sleeper remain cleans up without throwing.
    expect(registry.remove(session)).toBe('removed')
    expect(woken).toHaveLength(3)
    registry.close()
  })

test('unrelated listener churn does not extend a dead woken host’s capacity window', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const subs: (() => void)[] = []
    const first = board_with_members(
      registry,
      'Churn 0',
      Array.from({ length: 8 }, (_, a) => `Live ${a}`),
    )
    for (const m of first.members) subs.push(registry.subscribe(first.session, () => {}, m.id)!)
    for (let b = 1; b < 8; b++) {
      const made = board_with_members(
        registry,
        `Churn ${b}`,
        Array.from({ length: 8 }, (_, a) => `Live ${a}`),
      )
      for (const m of made.members) subs.push(registry.subscribe(made.session, () => {}, m.id)!)
    }
    expect(subs).toHaveLength(64)

    const sleeper_a = registry.change_members(key, first.session, 'SleeperA')
    const sleeper_b = registry.change_members(key, first.session, 'SleeperB')
    if (typeof sleeper_a === 'string' || !sleeper_a.member) throw Error('expected SleeperA')
    if (typeof sleeper_b === 'string' || !sleeper_b.member) throw Error('expected SleeperB')
    sleep_write(binding_for(first.session), record(first.session, sleeper_a.member.id))
    sleep_write(binding_for(first.session), record(first.session, sleeper_b.member.id))

    const asleep = new AgentsAsleep(
      directory,
      registry,
      key,
      (_, __, file) => {
        expect(sleep_claim(file)).not.toBeNull()
      },
      time,
    )
    asleep.open()

    // Both wake while 64/64 full, claim their records, and die.
    await queue_request(registry, first.session, '@SleeperA continue', time)
    await queue_request(registry, first.session, '@SleeperB continue', time)
    time.advance(wake_wait_ms + 1)
    asleep.retire()
    expect(registry.members(first.session).some((m) => m.id === sleeper_a.member!.id)).toBe(true)

    // Open one slot for a full wake_wait_ms, then churn 63->64->63 with no retire in between
    // for SleeperB (and after a boundary retire for SleeperA). Both must retire at +1ms.
    subs[0]!()
    time.advance(wake_wait_ms)
    const churn = registry.subscribe(first.session, () => {}, first.members[0]!.id)
    expect(churn).not.toBeNull()
    subs[1]!()
    time.advance(1)
    asleep.retire()
    expect(registry.members(first.session).some((m) => m.id === sleeper_a.member!.id)).toBe(false)
    expect(registry.members(first.session).some((m) => m.id === sleeper_b.member!.id)).toBe(false)
    churn?.()
  } finally {
    registry.close()
  }
})

test('a host listening before open frees budget for a cap-refused sleeper and wakes its ask',
  async () => {
    const time = new VirtualTime()
    const environment = registry_environment_simulated(time)
    let registry = BoardRegistry.open(environment)
    environment.disk.write_atomic('whiteboard.key', Buffer.from(key))
    try {
      const boards: { session: string; first: string }[] = []
      for (let b = 0; b < 32; b++) {
        const made = registry.create(`Cap ${b}`)
        if (made.kind !== 'created') throw Error('expected board')
        let first = ''
        for (let a = 0; a < 16; a++) {
          const joined = registry.change_members(key, made.session.id, `Agent ${a}`)
          if (typeof joined === 'string' || !joined.member) throw Error('expected member')
          sleep_write(binding_for(made.session.id), record(made.session.id, joined.member.id, 1))
          if (a === 0) first = joined.member.id
        }
        boards.push({ session: made.session.id, first })
      }

      new AgentsAsleep(directory, registry, key, () => {}, time).open()

      const busy = boards[0]!
      const extra_joined = registry.change_members(key, busy.session, 'Extra')
      if (typeof extra_joined === 'string' || !extra_joined.member) throw Error('expected Extra')
      const extra = extra_joined.member.id
      const extra_binding = binding_for(busy.session)
      const stop_extra = registry.subscribe(busy.session, () => {}, extra)!
      sleep_write(extra_binding, record(busy.session, extra, time.now_ms()))
      stop_extra()
      await queue_request(registry, busy.session, '@Extra continue', time)
      expect(registry.sleeping(busy.session, extra)).toBe(false)

      // Restart with one of the 512 already listening before AgentsAsleep.open().
      registry.close()
      registry = BoardRegistry.open(environment)
      const reconnecting = boards[1]!
      const stop = registry.subscribe(reconnecting.session, () => {}, reconnecting.first)!
      const woken: string[] = []
      new AgentsAsleep(directory, registry, key, (_, __, f) => woken.push(f), time).open()

      expect(registry.sleeping(reconnecting.session, reconnecting.first)).toBe(false)
      expect(registry.sleeping(busy.session, extra)).toBe(true)
      expect(woken).toContain(sleep_file(extra_binding))
      stop()
    } finally {
      registry.close()
    }
  })

test('an open or @-mentioned request skips a workflow-dedicated sleeper for a generic sleeper',
  async () => {
    const time = new VirtualTime()
    const registry = BoardRegistry.open(registry_environment_simulated(time))
    try {
      const { session, members } = board_with_members(registry, 'HeldSleeper', ['Sage', 'Runner'])
      const sage = members[0]!
      const runner = members[1]!
      const lookup = registry.board(session)
      if (lookup.kind !== 'board') throw Error('expected open board')
      const held = lookup.board.queue_event(null, {
        request_id: Bun.randomUUIDv7('hex', time.now_ms()),
        text: 'run workflow only',
        include_sketch: false,
        workflow: { id: 'a'.repeat(16), name: 'Daily' },
        held_for: runner,
      })
      if (typeof held === 'string') throw Error(held)
      expect(lookup.board.events.poll(runner).map((e) => e.id)).toEqual([held.id])
      expect(typeof lookup.board.events.ack(held.id, 'received', undefined, undefined, runner.id))
        .toBe('object')
      expect(typeof lookup.board.events.ack(held.id, 'updated', 'Done', undefined, runner.id))
        .toBe('object')

      const sage_binding = binding_for(session)
      const runner_binding = binding_for(session)
      sleep_write(sage_binding, record(session, sage.id, 10))
      sleep_write(runner_binding, record(session, runner.id, 20))

      const woken: string[] = []
      new AgentsAsleep(directory, registry, key, (_, __, f) => woken.push(f), time).open()

      await queue_request(registry, session, '@Runner draw this', time)
      expect(woken).toEqual([])

      await queue_request(registry, session, 'anyone can take this', time)
      expect(woken).toEqual([sleep_file(sage_binding)])
    } finally {
      registry.close()
    }
  })

test('restart dispatch retries a temporarily unreadable journal before idle retirement',
  async () => {
  const floors = [process.env.TLDRAW_SYNC_WARM_AGENTS, process.env.TLDRAW_SYNC_KEPT_AGENTS]
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '0'
  const time = new VirtualTime()
  const environment = registry_environment_simulated(time)
  let registry = BoardRegistry.open(environment)

  try {
    const { session, members } = board_with_members(registry, 'Recovery', ['Quill', 'Fern'])
    const quill = members[0]!.id
    const binding = binding_for(session)
    sleep_write(binding, record(session, quill, 0))
    await queue_request(registry, session, '@Quill finish the restart work', time)
    environment.disk.write_atomic('whiteboard.key', Buffer.from(key))
    registry.close()

    const disk = environment.disk_board(session)
    const read = disk.read.bind(disk)
    let failures = 1
    let reads = 0
    disk.read = (name) => {
      if (name === 'events.state') {
        reads++
        if (failures > 0) {
          failures--
          throw new StorageError('Temporary journal read failure.')
        }
      }
      return read(name)
    }

    // Advance past retire_idle_ms_default before opening so Quill is immediately eligible for
    // idle retirement on the first retire tick if journal retry does not run first.
    time.advance(retire_idle_ms_default)
    registry = BoardRegistry.open(environment)
    const woken: string[] = []
    const asleep = new AgentsAsleep(directory, registry, key, (_, __, f) => woken.push(f), time)
    asleep.open()
    expect(woken).toEqual([])

    asleep.retire()
    expect(woken).toEqual([sleep_file(binding)])
    expect(registry.members(session).some((m) => m.id === quill)).toBe(true)

    // Once its sleeper reconnects, later ticks do not re-read the board's journal.
    const stop = registry.subscribe(session, () => {}, quill)!
    reads = 0
    asleep.retire()
    expect(reads).toBe(0)
    stop()
  } finally {
    process.env.TLDRAW_SYNC_WARM_AGENTS = floors[0]
    process.env.TLDRAW_SYNC_KEPT_AGENTS = floors[1]
    if (floors[0] === undefined) delete process.env.TLDRAW_SYNC_WARM_AGENTS
    if (floors[1] === undefined) delete process.env.TLDRAW_SYNC_KEPT_AGENTS
    registry.close()
  }
})

test('journal retry entries are pruned when sleepers leave or their board is removed', async () => {
  const time = new VirtualTime()
  const environment = registry_environment_simulated(time)
  let registry = BoardRegistry.open(environment)

  try {
    const removed_board = board_with_members(registry, 'PrunedMember', ['Quill', 'Fern'])
    const deleted_board = board_with_members(registry, 'DeletedBoard', ['Ash'])
    const quill = removed_board.members[0]!.id
    const ash = deleted_board.members[0]!.id
    sleep_write(binding_for(removed_board.session), record(removed_board.session, quill, 10))
    sleep_write(binding_for(deleted_board.session), record(deleted_board.session, ash, 10))
    await queue_request(registry, removed_board.session, '@Quill work', time)
    await queue_request(registry, deleted_board.session, '@Ash work', time)
    environment.disk.write_atomic('whiteboard.key', Buffer.from(key))
    registry.close()

    let fail = true
    const reads = { removed: 0, deleted: 0 }
    for (const [label, session] of [
      ['removed', removed_board.session],
      ['deleted', deleted_board.session],
    ] as const) {
      const disk = environment.disk_board(session)
      const read = disk.read.bind(disk)
      disk.read = (name) => {
        if (name === 'events.state') {
          reads[label]++
          if (fail) throw new StorageError('Temporary journal read failure.')
        }
        return read(name)
      }
    }

    registry = BoardRegistry.open(environment)
    const asleep = new AgentsAsleep(directory, registry, key, () => {}, time)
    asleep.open()
    expect(reads).toEqual({ removed: 1, deleted: 1 })

    const stop = registry.subscribe(removed_board.session, () => {}, quill)!
    expect(registry.remove(deleted_board.session)).toBe('removed')

    fail = false
    reads.removed = 0
    reads.deleted = 0
    asleep.retire()
    expect(reads).toEqual({ removed: 0, deleted: 0 })
    stop()
  } finally {
    registry.close()
  }
})

test('a wake whose host never claims its record is tried again after wake_wait_ms', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const { session, members } = board_with_members(registry, 'RetryWake', ['Quill'])
    const quill = members[0]!.id
    const binding = binding_for(session)
    sleep_write(binding, record(session, quill, time.now_ms()))
    const woken: string[] = []
    const asleep = new AgentsAsleep(
      directory,
      registry,
      key,
      (_, __, file) => woken.push(file),
      time,
    )
    asleep.open()

    await queue_request(registry, session, '@Quill finish the waiting request', time)
    const file = sleep_file(binding)
    expect(woken).toEqual([file])
    expect(registry.sleeping(session, quill)).toBe(true)

    time.advance(wake_wait_ms - 1)
    expect(woken).toEqual([file])

    time.advance(wake_wait_ms * 2)
    expect(woken.length).toBeGreaterThanOrEqual(2)
    expect(woken.every((one) => one === file)).toBe(true)
    expect(registry.members(session).some((m) => m.id === quill)).toBe(true)
    expect(fs.existsSync(file)).toBe(true)
  } finally {
    registry.close()
  }
})

test('the board sweeps orphaned host files and keeps live members ones', async () => {
  const { binding_install } = await import('../cli/whiteboard_file')
  const { work_store } = await import('../cli/work_kept')
  const { port_file } = await import('../cli/drawer_port')
  const { registry, session, join, asleep } = board()
  const quill = join('Quill')
  const sage = join('Sage')
  const fern = join('Fern')
  const binding_of = () => path.join(directory, `${session}-${crypto.randomUUID()}.binding`)
  const quill_binding = binding_of()
  const sage_binding = binding_of()
  const fern_binding = binding_of()
  const files = (binding: string, owner: string) => {
    binding_install(binding, { session, owner, token: registry.credential(key, session, owner) })
    work_store(work_kept_file(binding)).write([])
    fs.writeFileSync(port_file(binding), JSON.stringify({ port: 4321, token: 'drawer' }), {
      mode: 0o600,
    })
  }
  files(quill_binding, quill)
  files(sage_binding, sage)
  files(fern_binding, fern)

  const sage_rev = registry.membership_revision(key, session)
  expect(typeof registry.change_members(key, session, null, sage, sage_rev)).toBe('object')
  asleep.open()

  const quill_rev = registry.membership_revision(key, session)
  expect(typeof registry.change_members(key, session, null, quill, quill_rev)).toBe('object')
  asleep.retire()

  for (const binding of [quill_binding, sage_binding]) {
    expect(fs.existsSync(binding)).toBe(false)
    expect(fs.existsSync(work_kept_file(binding))).toBe(false)
    expect(fs.existsSync(port_file(binding))).toBe(false)
  }
  expect(fs.existsSync(fern_binding)).toBe(true)
  expect(fs.existsSync(work_kept_file(fern_binding))).toBe(true)
  expect(fs.existsSync(port_file(fern_binding))).toBe(true)
  registry.close()
})


test('asleep sweeps survive a non-directory agents folder and keep the sleeper', () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  let now_ms = 1_000
  const clock = { ...time_real, now_ms: () => now_ms, elapsed_ms: () => now_ms }

  try {
    const created = registry.create('Damaged')
    if (created.kind !== 'created') throw Error('expected a board')
    const session = created.session.id
    const joined = registry.change_members(key, session, 'Quill')
    if (typeof joined === 'string' || !joined.member) throw Error('expected Quill')
    const quill = joined.member.id
    const agents = path.join(directory, 'agents')
    fs.mkdirSync(agents)
    const binding = path.join(agents, `${session}-${crypto.randomUUID()}.binding`)
    fs.writeFileSync(binding, '{}', { mode: 0o600 })
    sleep_write(binding, record(session, quill, now_ms))
    const asleep = new AgentsAsleep(agents, registry, key, () => {}, clock)
    asleep.open()
    const moved = path.join(directory, 'moved')
    fs.renameSync(agents, moved)
    fs.writeFileSync(agents, 'not a folder')

    try {
      expect(() => asleep.retire()).not.toThrow()
      now_ms += wake_wait_ms + 1
      expect(() => asleep.retire()).not.toThrow()
      now_ms += wake_wait_ms + 1
      expect(() => asleep.retire()).not.toThrow()
      expect(registry.sleeping(session, quill)).toBe(true)
      const revision = registry.membership_revision(key, session)
      expect(() => registry.change_members(key, session, null, quill, revision)).not.toThrow()
      expect(() => registry.requests_ready(session)).not.toThrow()
      expect(registry.sleeping(session, quill)).toBe(false)
    } finally {
      fs.rmSync(agents, { force: true })
      fs.renameSync(moved, agents)
    }
    expect(() => asleep.retire()).not.toThrow()
    expect(fs.existsSync(sleep_file(binding))).toBe(false)
    expect(fs.existsSync(binding)).toBe(false)
  } finally {
    registry.close()
  }
})

test('the retire sweep reads its clock after the journal retry that wakes the sleeper',
  async () => {
  const time = new VirtualTime()
  const environment = registry_environment_simulated(time)
  let registry = BoardRegistry.open(environment)

  try {
    const { session, members } = board_with_members(registry, 'Recovery', ['Quill'])
    const quill = members[0]!.id
    const binding = binding_for(session)
    sleep_write(binding, record(session, quill, 0))
    await queue_request(registry, session, '@Quill finish the restart work', time)
    environment.disk.write_atomic('whiteboard.key', Buffer.from(key))
    registry.close()

    const disk = environment.disk_board(session)
    const read = disk.read.bind(disk)
    let failures = 1
    let drift = 0
    disk.read = (name) => {
      if (name === 'events.state') {
        if (failures > 0) {
          failures--
          throw new StorageError('Temporary journal read failure.')
        }
        drift = 1
      }
      return read(name)
    }

    registry = BoardRegistry.open(environment)
    const clock = {
      now_ms: () => time.now_ms() + drift,
      elapsed_ms: () => time.elapsed_ms() + drift,
      order_next: () => time.order_next(),
      timeout_set: (callback: () => void, delay_ms: number, unref?: boolean) =>
        time.timeout_set(callback, delay_ms, unref),
      timeout_clear: (handle: Parameters<typeof time.timeout_clear>[0]) =>
        time.timeout_clear(handle),
    }
    const woken: string[] = []
    const asleep = new AgentsAsleep(directory, registry, key, (_, __, f) => woken.push(f), clock)
    asleep.open()
    expect(woken).toEqual([])

    expect(() => asleep.retire()).not.toThrow()
    expect(woken).toEqual([sleep_file(binding)])
    expect(registry.sleeping(session, quill)).toBe(true)
  } finally {
    registry.close()
  }
})

test('a sleeper is retired by elapsed time and never by a wall clock step', () => {
  const floors = [
    process.env.TLDRAW_SYNC_WARM_AGENTS,
    process.env.TLDRAW_SYNC_KEPT_AGENTS,
    process.env.TLDRAW_SYNC_IDLE_RETIRE_MS,
  ]
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '0'
  process.env.TLDRAW_SYNC_IDLE_RETIRE_MS = '1000'
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))

  try {
    const created = registry.create('Clock')
    if (created.kind !== 'created') throw Error('expected a board')
    const session = created.session.id
    const joined = registry.change_members(key, session, 'Quill')
    if (typeof joined === 'string' || !joined.member) throw Error('expected Quill')
    const quill = joined.member.id
    const binding = binding_for(session)
    sleep_write(binding, record(session, quill, time.now_ms()))

    // The machine's clock is corrected days forward while the host sleeps, and the record's
    // date then lies far beyond the elapsed time this process has seen.
    time.wall_step(3 * 24 * 60 * 60_000)
    const asleep = new AgentsAsleep(directory, registry, key, () => {}, time)
    asleep.open()
    asleep.retire()
    expect(registry.members(session).some((m) => m.id === quill)).toBe(true)

    // Retirement still happens once the sleeper's own idle time has really elapsed.
    time.advance(1000)
    asleep.retire()
    expect(registry.members(session).some((m) => m.id === quill)).toBe(false)
    expect(fs.existsSync(sleep_file(binding))).toBe(false)
    expect(fs.existsSync(binding)).toBe(false)
  } finally {
    registry.close()
    process.env.TLDRAW_SYNC_WARM_AGENTS = floors[0]
    process.env.TLDRAW_SYNC_KEPT_AGENTS = floors[1]
    process.env.TLDRAW_SYNC_IDLE_RETIRE_MS = floors[2]

    if (floors[0] === undefined) delete process.env.TLDRAW_SYNC_WARM_AGENTS
    if (floors[1] === undefined) delete process.env.TLDRAW_SYNC_KEPT_AGENTS
    if (floors[2] === undefined) delete process.env.TLDRAW_SYNC_IDLE_RETIRE_MS
  }
})

test('a retired sleeper whose record cannot be removed does not crash the board', () => {
  const floors = [process.env.TLDRAW_SYNC_WARM_AGENTS, process.env.TLDRAW_SYNC_KEPT_AGENTS]
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '0'

  try {
    const { registry, session, join, asleep, later } = board()
    const quill = join('Quill')
    const quill_binding = binding_for(session)
    sleep_write(quill_binding, record(session, quill, 0))
    asleep.open()

    // The tracked record's path becomes a folder: no removal sweep can take it.
    const file = sleep_file(quill_binding)
    fs.rmSync(file)
    fs.mkdirSync(file)
    fs.writeFileSync(path.join(file, 'x'), 'x')

    later(retire_idle_ms_default)
    expect(() => asleep.retire()).not.toThrow()
    expect(registry.members(session).some((m) => m.id === quill)).toBe(false)
    expect(fs.existsSync(quill_binding)).toBe(false)
    expect(fs.existsSync(file)).toBe(true)

    // A later sweep leaves what it cannot remove and keeps the board healthy.
    later(1)
    expect(() => asleep.retire()).not.toThrow()
  } finally {
    process.env.TLDRAW_SYNC_WARM_AGENTS = floors[0]
    process.env.TLDRAW_SYNC_KEPT_AGENTS = floors[1]

    if (floors[0] === undefined) delete process.env.TLDRAW_SYNC_WARM_AGENTS
    if (floors[1] === undefined) delete process.env.TLDRAW_SYNC_KEPT_AGENTS
  }
})

test('open starts with malformed and over-budget records in an unwritable folder', () => {
  const time = new VirtualTime()
  const first = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const created = first.create('ReadOnly')
    if (created.kind !== 'created') throw Error('expected a board')
    const session = created.session.id
    const joined = first.change_members(key, session, 'Quill')
    if (typeof joined === 'string' || !joined.member) throw Error('expected Quill')
    const quill = joined.member.id
    const binding = binding_for(session)
    sleep_write(binding, { ...record(session, quill, 1), budget_refused: true })
    const malformed = path.join(directory, `${session}-${crypto.randomUUID()}.sleep`)
    fs.writeFileSync(malformed, JSON.stringify({ session: 'not-a-session' }), { mode: 0o600 })
    fs.chmodSync(directory, 0o500)
    const asleep = new AgentsAsleep(directory, first, key, () => {}, time)
    expect(() => asleep.open()).not.toThrow()
    expect(first.sleeping(session, quill)).toBe(true)
    expect(fs.existsSync(malformed)).toBe(true)
  } finally {
    fs.chmodSync(directory, 0o700)
    first.close()
  }

  for (const name of fs.readdirSync(directory)) {
    fs.rmSync(path.join(directory, name), { force: true })
  }
  const second = BoardRegistry.open(registry_environment_simulated(time))
  try {
    const members: { session: string; member: string }[] = []
    let first_session = ''
    for (let b = 0; b < 32; b++) {
      const created = second.create(`Cap ${b}`)
      if (created.kind !== 'created') throw Error('expected a board')
      if (b === 0) first_session = created.session.id
      for (let a = 0; a < 16; a++) {
        const joined = second.change_members(key, created.session.id, `A${a}`)
        if (typeof joined === 'string' || !joined.member) throw Error('expected a member')
        members.push({ session: created.session.id, member: joined.member.id })
        const binding = binding_for(created.session.id)
        sleep_write(binding, record(created.session.id, joined.member.id, 1))
      }
    }
    const joined = second.change_members(key, first_session, 'Extra')
    if (typeof joined === 'string' || !joined.member) throw Error('expected an extra member')
    members.push({ session: first_session, member: joined.member.id })
    sleep_write(binding_for(first_session), record(first_session, joined.member.id, 1))

    fs.chmodSync(directory, 0o500)
    const asleep = new AgentsAsleep(directory, second, key, () => {}, time)
    expect(() => asleep.open()).not.toThrow()
    const sleeping = members.filter(({ session, member }) => second.sleeping(session, member))
    expect(sleeping).toHaveLength(512)
  } finally {
    fs.chmodSync(directory, 0o700)
    second.close()
  }
})

test('unread answer age survives a wall step across a restart', () => {
  const floors = [
    process.env.TLDRAW_SYNC_WARM_AGENTS,
    process.env.TLDRAW_SYNC_KEPT_AGENTS,
    process.env.TLDRAW_SYNC_IDLE_RETIRE_MS,
  ]
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '0'
  process.env.TLDRAW_SYNC_IDLE_RETIRE_MS = '1000'
  const day_ms = 24 * 60 * 60_000
  const time = new VirtualTime()
  const environment = registry_environment_simulated(time)
  let registry = BoardRegistry.open(environment)

  try {
    const { session, members } = board_with_members(registry, 'Unread', ['Quill'])
    const quill = members[0]!
    const lookup = registry.board(session)
    if (lookup.kind !== 'board') throw Error('expected an open board')
    const queued = lookup.board.queue_event(null, {
      request_id: Bun.randomUUIDv7('hex', time.now_ms()),
      text: 'hello',
      include_sketch: false,
    })
    if (typeof queued === 'string') throw Error('the request was refused')
    lookup.board.events.poll(quill)
    lookup.board.event_ack(queued.id, 'received', undefined, quill.id)
    lookup.board.event_ack(queued.id, 'updated', 'Done.', quill.id)
    registry.follow.apply({ kind: 'read', board: session, all: 0, writer: 'device-1234' })
    sleep_write(binding_for(session), record(session, quill.id, time.now_ms()))
    environment.disk.write_atomic('whiteboard.key', Buffer.from(key))
    registry.close()

    time.wall_step(-day_ms)
    registry = BoardRegistry.open(environment)
    time.wall_step(9 * day_ms)
    const asleep = new AgentsAsleep(directory, registry, key, () => {}, time)
    asleep.open()
    time.advance(2000)
    asleep.retire()
    expect(registry.members(session).some((m) => m.id === quill.id)).toBe(true)

    registry.close()
    const later = new VirtualTime()
    later.wall_step(time.now_ms() + 8 * day_ms - later.now_ms())
    registry = BoardRegistry.open({ ...environment, time: later })
    const stale = new AgentsAsleep(directory, registry, key, () => {}, later)
    stale.open()
    later.advance(2000)
    stale.retire()
    expect(registry.members(session).some((m) => m.id === quill.id)).toBe(false)
  } finally {
    registry.close()
    process.env.TLDRAW_SYNC_WARM_AGENTS = floors[0]
    process.env.TLDRAW_SYNC_KEPT_AGENTS = floors[1]
    process.env.TLDRAW_SYNC_IDLE_RETIRE_MS = floors[2]
    if (floors[0] === undefined) delete process.env.TLDRAW_SYNC_WARM_AGENTS
    if (floors[1] === undefined) delete process.env.TLDRAW_SYNC_KEPT_AGENTS
    if (floors[2] === undefined) delete process.env.TLDRAW_SYNC_IDLE_RETIRE_MS
  }
})
