// The `/api/follow` route and durable FollowStore: gated behind the `follow` flag, persists one
// small state across restarts, wakes long-polling readers immediately, and prunes deleted boards.

import { afterAll, afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { feature_switch } from '../cli/features_kept'
import { FollowHub } from '../client/follow_client'
import { follow_state_bytes_max, path_follow } from '../shared/follow_state'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { follow_route } from './http_follow'
import { server_start, static_files_load } from './http'
import { settings_serve } from './http_settings'
import { pairing_create } from './pairing'
import { disk_open, session_storage } from './storage'

const writer_a = 'tab_11111111aaaaaaaa'
const writer_b = 'tab_22222222bbbbbbbb'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'follow-http-'))
const statics = path.join(root, 'static')
fs.mkdirSync(statics)
const page_html = '<!doctype html><html><title>Board</title></html>'
fs.writeFileSync(path.join(statics, 'index.html'), page_html)

let server: Awaited<ReturnType<typeof server_start>> | null = null
let registry: BoardRegistry | null = null

async function setup(enabled: boolean) {
  const home = path.join(fs.mkdtempSync(path.join(root, 'run-')), 'home')
  settings_serve(home)
  feature_switch(home, 'follow', enabled)
  const env = registry_environment_simulated(time_real)
  registry = BoardRegistry.open(env)
  server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    static_files: static_files_load(statics),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  return { origin: `http://127.0.0.1:${server.port}`, env }
}

function post(origin: string, body: unknown) {
  return fetch(`${origin}${path_follow}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(body),
  })
}

afterEach(() => {
  server?.stop(true)
  server = null
  registry?.destroy()
  registry = null
  settings_serve(null)
})

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

test('refuses /api/follow with 404 when the follow flag is off', async () => {
  const { origin } = await setup(false)
  const response = await fetch(`${origin}${path_follow}`)
  expect(response.status).toBe(404)
  expect(await response.json()).toMatchObject({ code: 'feature_off' })
})

test('persists place, reads and drafts, wakes long-pollers, and prunes boards', async () => {
  const { origin, env } = await setup(true)
  const created = registry!.create('Second')
  expect(created.kind).toBe('created')
  const board = created.kind === 'created' ? created.session.id : ''

  const initial = await (await fetch(`${origin}${path_follow}`)).json()
  expect(initial).toMatchObject({ version: 0, place: { board: null, seq: 0 } })

  // Start a long-poll at version 0, then POST from another device and verify instant wake.
  const waited = fetch(`${origin}${path_follow}?since=0`)
  await new Promise((resolve) => setTimeout(resolve, 30))

  const place = {
    board,
    page: 'page:page',
    chat_open: true,
    lane: 'Cairn',
    writer: writer_a,
  }
  expect((await post(origin, { kind: 'place', ...place })).status).toBe(200)
  expect(await (await waited).json()).toMatchObject({ version: 1, place })

  expect(
    (await post(origin, { kind: 'read', board, all: 3, chat: 'Cairn', seq: 4, writer: writer_b }))
      .status,
  ).toBe(200)
  expect(
    (await post(origin, { kind: 'draft', board, text: 'half typed', writer: writer_a })).status,
  ).toBe(200)

  const reopened = BoardRegistry.open(env)
  try {
    expect(reopened.follow.read()).toMatchObject({
      version: 3,
      place: { board, page: 'page:page', chat_open: true, lane: 'Cairn' },
      reads: { [board]: { all: 3, lanes: { Cairn: 4 } } },
      drafts: { [board]: { text: 'half typed' } },
    })
  } finally {
    reopened.destroy()
  }

  expect(registry!.remove(board)).toBe('removed')
  const after = await (await fetch(`${origin}${path_follow}`)).json()
  expect(after.place.board).toBeNull()
  expect(after.reads[board]).toBeUndefined()
  expect(after.drafts[board]).toBeUndefined()
})

test('rejects unknown boards and invalid patches cleanly', async () => {
  const { origin } = await setup(true)
  const bad = await post(origin, {
    kind: 'draft',
    board: 'ffffffffffffffff',
    text: 'hi',
    writer: writer_a,
  })
  expect(bad.status).toBe(404)

  const malformed = await post(origin, { kind: 'nope', writer: writer_a })
  expect(malformed.status).toBe(400)
})

test('a failed save returns an error without advancing the shared version', async () => {
  const { origin, env } = await setup(true)
  const draft = { kind: 'draft', board: 'default', text: 'Still here', writer: writer_a }
  env.disk.write_fault_armed = true
  const refused = await post(origin, draft)
  expect(refused.status).toBe(503)
  expect(await refused.json()).toMatchObject({ code: 'storage_failure' })
  expect(registry!.follow.read().version).toBe(0)
  expect(await (await post(origin, draft)).json()).toMatchObject({ version: 1, changed: true })
})

async function wait_until(ready: () => boolean, timeout_ms = 1500): Promise<boolean> {
  const deadline = Date.now() + timeout_ms
  while (!ready() && Date.now() < deadline) await new Promise((done) => setTimeout(done, 5))
  return ready()
}

function browser_stub(send: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const previous = ['window', 'document'].map((key) => ({
    key, descriptor: Object.getOwnPropertyDescriptor(globalThis, key),
  }))
  const document = Object.assign(new EventTarget(), { hidden: false })
  const window = Object.assign(new EventTarget(), {
    document, location: { protocol: 'https:', host: 'board.example' }, setTimeout, clearTimeout,
  })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
  const before = globalThis.fetch
  globalThis.fetch = Object.assign(send, { preconnect: before.preconnect })
  return () => {
    globalThis.fetch = before
    for (const { key, descriptor } of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}

test('an open FollowHub receives updates after oversized follow.state recovery', async () => {
  const dir = fs.mkdtempSync(path.join(root, 'recover-'))
  let seq = 0
  const env = {
    time: time_real,
    disk: disk_open(dir),
    ...session_storage(dir),
    id_create: () => (++seq).toString(16).padStart(16, 'a'),
  }
  let active = BoardRegistry.open(env)
  const hub = new FollowHub()
  const restore = browser_stub(async (input, init) => {
    const raw = typeof input === 'string'
      ? input : input instanceof URL ? input.pathname + input.search : input.url
    const url = new URL(raw, 'https://board.example')
    return follow_route(new Request(url, init), url, active, 100)
  })

  try {
    active.follow.apply({ kind: 'place', board: null, place: 'settings', writer: writer_a })
    active.follow.apply({ kind: 'place', board: null, place: 'home', writer: writer_b })
    hub.enable(true)
    expect(await wait_until(() => hub.latest()?.version === 2)).toBe(true)
    expect(hub.latest_place()?.place).toBe('home')

    // Corrupt follow.state past its size limit and restart the host; recovered version is 0.
    active.destroy()
    fs.writeFileSync(path.join(dir, 'follow.state'), Buffer.alloc(follow_state_bytes_max + 1, 1))
    active = BoardRegistry.open(env)

    // 1. Before any post-recovery write, an epoched poll waits cleanly instead of busy-looping.
    const prior_epoch = hub.latest()!.epoch!
    const waiting_url = new URL(
      `https://board.example${path_follow}?since=2&epoch=${prior_epoch}`,
    )
    const waited = await follow_route(new Request(waiting_url), waiting_url, active, 30)
    expect(await waited.json()).toEqual({ version: 2, epoch: prior_epoch, unchanged: true })

    // 2. Lower version (1 < 2) and lower place.seq (1 < 2) must reach the open tab.
    active.follow.apply({ kind: 'place', board: null, place: 'settings', writer: writer_a })
    expect(await wait_until(() => hub.latest_place()?.place === 'settings', 600)).toBe(true)

    // 3. A second recovery that reaches the exact same version (1 === 1) must still sync.
    active.destroy()
    fs.writeFileSync(path.join(dir, 'follow.state'), Buffer.alloc(follow_state_bytes_max + 1, 1))
    active = BoardRegistry.open(env)
    active.follow.apply({ kind: 'place', board: null, place: 'home', writer: writer_b })
    expect(await wait_until(() => hub.latest_place()?.place === 'home', 600)).toBe(true)
  } finally {
    hub.enable(false)
    restore()
    active.destroy()
  }
})

function recover_env(dir: string) {
  let seq = 0
  return {
    time: time_real,
    disk: disk_open(dir),
    ...session_storage(dir),
    id_create: () => (++seq).toString(16).padStart(16, 'a'),
  }
}

function recover_restart(dir: string, active: BoardRegistry, env: ReturnType<typeof recover_env>) {
  active.destroy()
  fs.writeFileSync(path.join(dir, 'follow.state'), Buffer.alloc(follow_state_bytes_max + 1, 1))
  return BoardRegistry.open(env)
}

test('a delayed poll from a skipped recovery epoch cannot roll back live epoch', async () => {
  const dir = fs.mkdtempSync(path.join(root, 'skipped-epoch-'))
  const env = recover_env(dir)
  let active = BoardRegistry.open(env)
  const hub = new FollowHub()
  let hold_reply = false
  let held_response: Response | null = null
  let held: ReturnType<typeof Promise.withResolvers<Response>> | null = null
  const restore = browser_stub(async (input, init) => {
    const raw = typeof input === 'string'
      ? input : input instanceof URL ? input.pathname + input.search : input.url
    const url = new URL(raw, 'https://board.example')
    const headers = new Headers(init?.headers)
    if (typeof init?.body === 'string') {
      headers.set('content-length', String(Buffer.byteLength(init.body)))
    }
    const response = await follow_route(new Request(url, { ...init, headers }), url, active, 100)
    if (hold_reply && init?.method !== 'POST') {
      hold_reply = false
      held_response = response
      held = Promise.withResolvers<Response>()
      return held.promise
    }
    return response
  })

  try {
    active.follow.apply({ kind: 'place', board: null, place: 'settings', writer: writer_a })
    active.follow.apply({ kind: 'place', board: null, place: 'home', writer: writer_b })
    const epoch_a = active.follow.read().epoch!
    hub.enable(true)
    expect(await wait_until(() => hub.latest()?.version === 2)).toBe(true)

    // First recovery starts epoch B; hold the poll response carrying epoch B.
    active = recover_restart(dir, active, env)
    active.follow.apply({ kind: 'place', board: null, place: 'settings', writer: writer_a })
    const epoch_b = active.follow.read().epoch!
    hold_reply = true
    expect(await wait_until(() => held !== null)).toBe(true)

    // Second recovery starts epoch C; a local write moves the tab straight to epoch C.
    active = recover_restart(dir, active, env)
    active.follow.apply({ kind: 'place', board: null, place: 'home', writer: writer_b })
    const epoch_c = active.follow.read().epoch!
    expect(new Set([epoch_a, epoch_b, epoch_c]).size).toBe(3)
    hub.push_place({ board: null, place: 'home' })
    expect(await wait_until(() => hub.latest()?.epoch === epoch_c)).toBe(true)

    // Delivering the delayed epoch B poll must neither roll back nor retire epoch C.
    held!.resolve(held_response!)
    await new Promise((done) => setTimeout(done, 20))
    expect(hub.latest()?.epoch).toBe(epoch_c)
    expect(hub.latest_place()?.place).toBe('home')

    active.follow.apply({ kind: 'place', board: null, place: 'settings', writer: writer_a })
    const latest_c = active.follow.read()
    expect(await wait_until(() => hub.latest()?.version === latest_c.version)).toBe(true)
    expect(hub.latest()?.epoch).toBe(epoch_c)
  } finally {
    hub.enable(false)
    restore()
    active.destroy()
  }
})

test('bound agents cannot read or write follow state across boards', async () => {
  const home = path.join(fs.mkdtempSync(path.join(root, 'run-')), 'home')
  settings_serve(home)
  feature_switch(home, 'follow', true)
  const env = registry_environment_simulated(time_real)
  registry = BoardRegistry.open(env)
  const machine_key = 'a'.repeat(64)
  server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    machine_key,
    static_files: static_files_load(statics),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  const origin = `http://127.0.0.1:${server.port}`
  const made_a = registry.create('Alpha')
  const made_b = registry.create('Beta')
  if (made_a.kind !== 'created' || made_b.kind !== 'created') throw new Error('boards')
  const board_a = made_a.session.id
  const board_b = made_b.session.id
  const joined = registry.change_members(machine_key, board_a, 'Wren')
  if (typeof joined === 'string' || joined.member === null) throw new Error('member')
  const authorization = `Bearer ${registry.credential(machine_key, board_a, joined.member.id)}`
  const agent = { 'x-board-owner': joined.member.id, authorization }

  expect(
    (await post(origin, { kind: 'draft', board: board_b, text: 'secret B', writer: writer_b }))
      .status,
  ).toBe(200)

  const read = await fetch(`${origin}${path_follow}?session=${board_a}`, { headers: agent })
  expect(read.status).toBe(403)
  expect(await read.json()).toMatchObject({ code: 'agent_forbidden' })

  const write = await fetch(`${origin}${path_follow}?session=${board_a}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, ...agent },
    body: JSON.stringify({
      kind: 'draft',
      board: board_b,
      text: 'agent overwrite',
      writer: writer_a,
    }),
  })
  expect(write.status).toBe(403)
  expect(await write.json()).toMatchObject({ code: 'agent_forbidden' })

  const bare = await fetch(`${origin}${path_follow}?session=${board_a}`, {
    headers: { authorization },
  })
  expect(bare.status).toBe(403)
  expect(await bare.json()).toMatchObject({ code: 'unauthorized_agent' })

  const owner = await fetch(`${origin}${path_follow}`)
  expect(owner.status).toBe(200)
  const state = (await owner.json()) as { drafts?: Record<string, { text: string }> }
  expect(state.drafts?.[board_b]?.text).toBe('secret B')
})
