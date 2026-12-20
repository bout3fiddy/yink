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
  type SleepRecord,
} from './agent_sleep'
import { retire_idle_ms_default } from '../shared/agent_idle'
import { AgentsAsleep, wake_wait_ms } from './agents_asleep'
import { BoardRegistry } from './board_registry'
import { listener_names } from './http_sessions'
import { whiteboard_route } from './http_whiteboard'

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
