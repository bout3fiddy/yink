// HomeFile.tla: one SQLite file for the Mac holding paired devices, owed router ports
// and settings. Drives the real Devices, PortMap, profile, server_run and HomeFile
// interfaces against temporary data directories.

import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { sqlite_open } from '../runtime/sqlite'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { Devices, devices_max, seen_keep_ms } from './devices'
import { settings_serve } from './http_settings'
import { port_map_deps, ways_file } from './port_ask'
import { PortMap, type PortMapDeps, type Way } from './port_map'
import { Router } from './port_router_fixture'
import { upnp_services } from './port_words'
import { profile_name_read, profile_name_write } from './profile'
import { server_run } from './server_run'
import { envelope_encode, StorageError, type Disk } from './storage'

// Exact interface the CODE role implements in src/server/home_file.ts.
export type HomeOpenOptions = {
  readonly home?: string
  readonly now_ms?: number
}

export type DeviceRecord = {
  readonly digest: string
  readonly name: string
  readonly paired_ms: number
  readonly seen_ms: number
}

export type OwedPort = {
  readonly id: number
  readonly way: Way
  readonly since_ms: number
}

export type DeviceStore = {
  devices_list(): DeviceRecord[]
  device_add(device: DeviceRecord): void
  device_rename(digest: string, name: string): boolean
  device_seen(digest: string, seen_ms: number): boolean
  device_remove(digest: string): boolean
  devices_clear(): void
}

export type PortStore = {
  ports_list(): OwedPort[]
  port_owe(way: Way, since_ms: number): number
  port_confirm(id: number, port: number, superseded_ids: readonly number[]): void
  port_touch(id: number, port: number, since_ms: number): void
  port_release(id: number): void
}

export type HomeFile = DeviceStore &
  PortStore & {
    readonly file: string
    setting_get(key: string): string | null
    setting_set(key: string, value: string): void
    setting_delete(key: string): void
    settings_all(): Record<string, string>
    close(): void
  }

type HomeFileModule = {
  readonly home_file_name: string
  readonly home_ports_max: number
  readonly home_setting_bytes_max: number
  readonly HomeFile: { open(directory: string, options?: HomeOpenOptions): HomeFile }
}

const home_file_module = './home_file'
const load_home_file = async (): Promise<HomeFileModule> =>
  (await import(home_file_module)) as HomeFileModule

// Target signature widenings on existing modules so typecheck stays green before CODE runs.
const devices_open = Devices.open as (store: Disk | DeviceStore) => Devices
const port_map_new = (deps: PortMapDeps & { readonly ports?: PortStore }) =>
  new PortMap(deps as PortMapDeps)
const port_deps_open = port_map_deps as (
  log: (line: string) => void,
  directory: string,
  ports?: PortStore,
) => PortMapDeps & { readonly ports?: PortStore }
const profile_read = profile_name_read as (
  home: string | null,
  store?: HomeFile | string,
) => string | null
const profile_write = profile_name_write as (
  home: string,
  raw: unknown,
  store?: HomeFile | string,
) => string | null

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const tick = () => new Promise((done) => setTimeout(done, 0))

let root: string
let data_dir: string
let home_dir: string
let static_dir: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'home-file-'))
  data_dir = path.join(root, 'data')
  home_dir = path.join(root, 'home')
  static_dir = path.join(root, 'static')
  fs.mkdirSync(data_dir, { recursive: true })
  fs.mkdirSync(home_dir, { recursive: true })
  fs.mkdirSync(static_dir, { recursive: true })
  fs.writeFileSync(path.join(static_dir, 'index.html'), '<!doctype html><title>Yink</title>')
})

afterEach(() => {
  settings_serve(null)
  fs.rmSync(root, { recursive: true, force: true })
})

function sample_way(port = 50_000, nonce = 'ab'.repeat(12), by: 'upnp' | 'pcp' = 'upnp'): Way {
  const route = { gateway: '192.168.1.1', local: '192.168.1.20', mac: '0a:1b:2c:3d:4e:5f' }
  const via =
    by === 'upnp'
      ? {
          by: 'upnp' as const,
          route,
          address: '8.8.4.4',
          control: 'http://192.168.1.1:5000/ctl',
          service: upnp_services[1],
        }
      : { by: 'pcp' as const, route, address: null }
  return { address: '8.8.4.4', port, internal: port, via, nonce, renew_at_ms: 0 }
}

function envelope_file(file: string, kind: 'devices' | 'agents', payload: string): void {
  const bytes = new TextEncoder().encode(payload)
  fs.writeFileSync(file, envelope_encode({ kind, label: '-', payload: bytes }), { mode: 0o600 })
}

// Holds an ephemeral port so a test checking storage_damaged can never start a real server.
async function run_expecting_damage(directory: string) {
  const blocker = net.createServer()
  await new Promise<void>((resolve) => blocker.listen(0, '0.0.0.0', resolve))
  const port = (blocker.address() as net.AddressInfo).port
  try {
    return await server_run({ port, data_directory: directory, static_directory: static_dir })
  } finally {
    settings_serve(null)
    await new Promise<void>((resolve) => blocker.close(() => resolve()))
  }
}

function inspect_tables(file: string): { devices: number; ports: number; settings: number } {
  const db = sqlite_open(file)
  try {
    return {
      devices: db.prepare('SELECT digest, name, seen_ms FROM devices').all().length,
      ports: db.prepare('SELECT id, port, since_ms FROM ports').all().length,
      settings: db.prepare('SELECT key, value FROM settings').all().length,
    }
  } finally {
    db.close()
  }
}

// ---- Rules today's code already holds ----

test('Devices.open refuses damaged devices.registry payloads as StorageError', () => {
  const bad_json = new SimulatedDisk()
  const torn = envelope_encode({
    kind: 'devices',
    label: '-',
    payload: new TextEncoder().encode('not json'),
  })
  bad_json.write_atomic('devices.registry', torn)
  expect(() => Devices.open(bad_json)).toThrow(StorageError)

  const bad_row = new SimulatedDisk()
  const row = JSON.stringify([{ digest: 'ab'.repeat(32), name: null, paired_ms: 0, seen_ms: 0 }])
  const bytes = envelope_encode({
    kind: 'devices',
    label: '-',
    payload: new TextEncoder().encode(row),
  })
  bad_row.write_atomic('devices.registry', bytes)
  expect(() => Devices.open(bad_row)).toThrow(StorageError)
})

test('server_run reports damaged devices.registry without crashing startup', async () => {
  const row = JSON.stringify([{ digest: 'ab'.repeat(32), name: null, paired_ms: 0, seen_ms: 0 }])
  envelope_file(path.join(data_dir, 'devices.registry'), 'devices', row)
  const result = await run_expecting_damage(data_dir)
  expect(result.kind).toBe('storage_damaged')
})

test('PortMap keeps an owed forward when a same-port replacement fails to write', async () => {
  const router = new Router(['upnp'])
  const deps = router.deps()
  let fail_write = false
  const map = new PortMap({
    ...deps,
    kept: {
      read: () => router.kept,
      write: (text) => {
        if (fail_write) throw new Error('disk full')
        router.kept = text
      },
    },
  })
  await map.look()
  const old = await map.open(50_000, router.address)
  expect(old).not.toBeNull()
  router.silent = true
  await map.close(old!)
  expect(router.ways.size).toBe(1)

  fail_write = true
  expect(await map.open(50_000, router.address)).toBeNull()
  fail_write = false

  router.silent = false
  router.now_ms += 60_000
  await map.look()
  for (let i = 0; i < 20 && router.ways.size > 0; i++) await tick()
  expect(router.ways.size).toBe(0)
})

test('PortMap keeps an owed forward on route change or refusal at same port', async () => {
  for (const mode of ['route', 'refusal'] as const) {
    const router = new Router(['upnp'])
    const map = new PortMap(router.deps())
    await map.look()
    const old = await map.open(50_000, router.address)
    expect(old).not.toBeNull()
    router.silent = true
    await map.close(old!)
    router.silent = false

    if (mode === 'route') router.moved = { gateway: '10.0.0.1', local: '10.0.0.7' }
    else router.shift = 7
    expect(await map.open(50_000, router.address)).toBeNull()
    router.moved = null
    router.shift = 0

    await new PortMap(router.deps()).recover()
    expect(router.ways.size).toBe(0)
    expect(router.kept).toBe('[]')
  }
})

test('profile_name_read and profile_name_write validate, persist and clear owner name', () => {
  expect(profile_name_read(home_dir)).toBeNull()
  expect(profile_name_write(home_dir, '  Maya   Lin ')).toBe('Maya Lin')
  expect(profile_name_read(home_dir)).toBe('Maya Lin')
  expect(profile_name_write(home_dir, 'Bad\nName')).toBeNull()
  expect(profile_name_read(home_dir)).toBe('Maya Lin')
  expect(profile_name_write(home_dir, '   ')).toBe('')
  expect(profile_name_read(home_dir)).toBeNull()
})

// ---- New HomeFile SQLite design (fail until CODE builds src/server/home_file.ts) ----

test('HomeFile.open creates one private SQLite file with devices, ports and settings', async () => {
  const mod = await load_home_file()
  expect(mod.home_file_name).toBe('home.sqlite')
  expect(mod.home_ports_max).toBe(128)
  expect(mod.home_setting_bytes_max).toBe(512 * 1024)

  const store = mod.HomeFile.open(data_dir)
  try {
    expect(store.file).toBe(path.join(data_dir, 'home.sqlite'))
    expect(fs.readFileSync(store.file).subarray(0, 15).toString()).toBe('SQLite format 3')
    expect(fs.statSync(store.file).mode & 0o777).toBe(0o600)

    const d1: DeviceRecord = { digest: sha('t1'), name: 'iPad', paired_ms: 100, seen_ms: 100 }
    const d2: DeviceRecord = { digest: sha('t2'), name: 'iPhone', paired_ms: 200, seen_ms: 200 }
    store.device_add(d1)
    store.device_add(d2)
    expect(store.devices_list()).toEqual([d1, d2])
    expect(store.device_rename(d1.digest, 'Kitchen iPad')).toBe(true)
    expect(store.device_rename(sha('missing'), 'No')).toBe(false)
    expect(store.device_seen(d1.digest, 500)).toBe(true)
    expect(store.device_seen(d1.digest, 50)).toBe(true)
    expect(store.devices_list()[0]).toEqual({ ...d1, name: 'Kitchen iPad', seen_ms: 500 })

    const p1 = store.port_owe(sample_way(50_000, 'aa'.repeat(12)), 1000)
    const p2 = store.port_owe(sample_way(50_000, 'bb'.repeat(12)), 2000)
    expect(p1).toBeGreaterThan(0)
    expect(p2).toBeGreaterThan(p1)
    expect(store.ports_list().map((row) => row.id)).toEqual([p1, p2])
    store.port_confirm(p2, 50_007, [p1])
    expect(store.ports_list().map((row) => [row.id, row.way.port])).toEqual([[p2, 50_007]])
    store.port_touch(p2, 50_007, 3000)
    expect(store.ports_list()[0]?.since_ms).toBe(3000)

    store.setting_set('profile_name', 'Maya')
    store.setting_set('agents_state', '{"work":{},"gauged":{}}')
    expect(store.setting_get('profile_name')).toBe('Maya')
    expect(store.settings_all()).toEqual({
      profile_name: 'Maya',
      agents_state: '{"work":{},"gauged":{}}',
    })
  } finally {
    store.close()
  }

  expect(inspect_tables(path.join(data_dir, 'home.sqlite'))).toEqual({
    devices: 2,
    ports: 1,
    settings: 2,
  })

  const reopened = mod.HomeFile.open(data_dir)
  try {
    expect(reopened.device_remove(sha('t1'))).toBe(true)
    expect(reopened.device_remove(sha('t1'))).toBe(false)
    reopened.devices_clear()
    expect(reopened.devices_list()).toEqual([])
    reopened.port_release(reopened.ports_list()[0]!.id)
    expect(reopened.ports_list()).toEqual([])
    reopened.setting_delete('profile_name')
    expect(reopened.setting_get('profile_name')).toBeNull()
  } finally {
    reopened.close()
  }
})

test('old files are read once and imported atomically into home.sqlite', async () => {
  const { HomeFile } = await load_home_file()
  const old_digest = sha('legacy-bare')
  const new_device = { digest: sha('modern'), name: 'iPad', paired_ms: 1000, seen_ms: 2000 }
  envelope_file(
    path.join(data_dir, 'devices.registry'),
    'devices',
    JSON.stringify([old_digest, new_device]),
  )
  const w1 = { ...sample_way(50_000, 'ab'.repeat(12), 'upnp'), since_ms: 4000 }
  const w2 = { ...sample_way(50_001, 'ab'.repeat(12), 'pcp') }
  fs.writeFileSync(path.join(data_dir, ways_file), JSON.stringify([w1, { bad: true }, w2]))
  const kept_agents = JSON.stringify({ work: {}, gauged: {} })
  envelope_file(path.join(data_dir, 'agents.state'), 'agents', kept_agents)
  fs.writeFileSync(path.join(home_dir, 'profile.json'), JSON.stringify({ name: 'Maya Lin' }))

  const first = HomeFile.open(data_dir, { home: home_dir, now_ms: 5000 })
  try {
    expect(first.devices_list()).toEqual([
      { digest: old_digest, name: 'Device', paired_ms: 0, seen_ms: 0 },
      new_device,
    ])
    const ports = first.ports_list()
    expect(ports).toHaveLength(2)
    expect(ports.map((p) => [p.way.port, p.way.via.by, p.since_ms])).toEqual([
      [50_000, 'upnp', 4000],
      [50_001, 'pcp', 5000],
    ])
    expect(first.setting_get('agents_state')).toBe(kept_agents)
    expect(first.setting_get('profile_name')).toBe('Maya Lin')
    first.setting_set('profile_name', 'Nanda')
  } finally {
    first.close()
  }

  // Corrupt or delete every old file: the next open must never read them again.
  fs.writeFileSync(path.join(data_dir, 'devices.registry'), 'corrupted garbage')
  fs.rmSync(path.join(data_dir, ways_file))
  fs.rmSync(path.join(data_dir, 'agents.state'))
  fs.rmSync(path.join(home_dir, 'profile.json'))

  const second = HomeFile.open(data_dir, { home: home_dir })
  try {
    expect(second.devices_list()).toHaveLength(2)
    expect(second.ports_list()).toHaveLength(2)
    expect(second.setting_get('agents_state')).toBe(kept_agents)
    expect(second.setting_get('profile_name')).toBe('Nanda')
  } finally {
    second.close()
  }
})

test('damaged legacy devices.registry is refused without committing home.sqlite', async () => {
  const { HomeFile } = await load_home_file()
  const bad_cases = [
    'not json at all',
    JSON.stringify([{ digest: 'ab'.repeat(32), name: null, paired_ms: 0, seen_ms: 0 }]),
    JSON.stringify(Array.from({ length: devices_max + 1 }, (_, i) => sha(`d-${i}`))),
  ]
  for (const [index, payload] of bad_cases.entries()) {
    const dir = path.join(root, `legacy-bad-${index}`)
    fs.mkdirSync(dir)
    envelope_file(path.join(dir, 'devices.registry'), 'devices', payload)
    expect(() => HomeFile.open(dir)).toThrow(StorageError)
    // A second open must still refuse instead of silently starting empty.
    expect(() => HomeFile.open(dir)).toThrow(StorageError)

    const valid = [{ digest: sha('repaired'), name: 'iPad', paired_ms: 10, seen_ms: 10 }]
    envelope_file(path.join(dir, 'devices.registry'), 'devices', JSON.stringify(valid))
    const fixed = HomeFile.open(dir)
    try {
      expect(fixed.devices_list()).toEqual(valid)
    } finally {
      fixed.close()
    }
  }
})

test('damaged home.sqlite is reported as StorageError and stops server_run cleanly', async () => {
  const { HomeFile } = await load_home_file()

  // 1. Non-SQLite garbage bytes and server_run startup reporting.
  const garbage_dir = path.join(root, 'dmg-garbage')
  fs.mkdirSync(garbage_dir)
  fs.writeFileSync(path.join(garbage_dir, 'home.sqlite'), 'not a sqlite file')
  expect(() => HomeFile.open(garbage_dir)).toThrow(StorageError)
  const started = await run_expecting_damage(garbage_dir)
  expect(started.kind).toBe('storage_damaged')

  // 2. Truncated SQLite file and symlink.
  const trunc_dir = path.join(root, 'dmg-trunc')
  fs.mkdirSync(trunc_dir)
  HomeFile.open(trunc_dir).close()
  fs.truncateSync(path.join(trunc_dir, 'home.sqlite'), 64)
  expect(() => HomeFile.open(trunc_dir)).toThrow(StorageError)

  const link_dir = path.join(root, 'dmg-link')
  fs.mkdirSync(link_dir)
  const target = path.join(root, 'real.sqlite')
  fs.writeFileSync(target, 'not ours')
  fs.symlinkSync(target, path.join(link_dir, 'home.sqlite'))
  expect(() => HomeFile.open(link_dir)).toThrow(StorageError)
})

test('home.sqlite with bad schema or invalid rows is refused as StorageError', async () => {
  const { HomeFile } = await load_home_file()

  // Missing required tables / wrong user_version.
  const empty_dir = path.join(root, 'dmg-schema')
  fs.mkdirSync(empty_dir)
  const empty = sqlite_open(path.join(empty_dir, 'home.sqlite'))
  empty.exec('CREATE TABLE other (x INTEGER)')
  empty.close()
  expect(() => HomeFile.open(empty_dir)).toThrow(StorageError)

  // Valid SQLite file containing a device row with a NULL name.
  const dev_dir = path.join(root, 'dmg-dev')
  fs.mkdirSync(dev_dir)
  HomeFile.open(dev_dir).close()
  const dev_db = sqlite_open(path.join(dev_dir, 'home.sqlite'))
  dev_db.exec('DROP TABLE devices')
  dev_db.exec('CREATE TABLE devices (digest TEXT, name TEXT, paired_ms INTEGER, seen_ms INTEGER)')
  dev_db.exec(`INSERT INTO devices VALUES ('${sha('x')}', NULL, 0, 0)`)
  dev_db.close()
  expect(() => HomeFile.open(dev_dir)).toThrow(StorageError)

  // Valid SQLite file containing a port row pointing at a public gateway.
  const port_dir = path.join(root, 'dmg-port')
  fs.mkdirSync(port_dir)
  const port_store = HomeFile.open(port_dir)
  port_store.port_owe(sample_way(50_000), 100)
  port_store.close()
  const port_db = sqlite_open(path.join(port_dir, 'home.sqlite'))
  port_db.exec("UPDATE ports SET gateway = '8.8.8.8'")
  port_db.close()
  expect(() => HomeFile.open(port_dir)).toThrow(StorageError)
})

test('PortMap writes each port row before asking router and keeps owed on SQL fail', async () => {
  const { HomeFile } = await load_home_file()
  const store = HomeFile.open(data_dir)
  const router = new Router(['upnp'])
  const base = router.deps()
  let rows_before_router = -1

  const map = port_map_new({
    ...base,
    kept: undefined,
    ports: store,
    fetch: async (url, init) => {
      if (String(init.body ?? '').includes('AddPortMapping')) {
        rows_before_router = inspect_tables(store.file).ports
      }
      return base.fetch(url, init)
    },
  })

  try {
    await map.look()
    const old = await map.open(50_000, router.address)
    expect(old).not.toBeNull()
    expect(rows_before_router).toBe(1)

    router.silent = true
    await map.close(old!)
    expect(router.ways.size).toBe(1)
    expect(store.ports_list()).toHaveLength(1)

    // Inject a SQLite insert failure while replacing the same port: router is never asked
    // and the old owed row stays committed in home.sqlite.
    const blocker = sqlite_open(store.file)
    try {
      blocker.exec(
        "CREATE TRIGGER stop_port BEFORE INSERT ON ports BEGIN SELECT RAISE(ABORT, 'full'); END",
      )
      const asked_before = router.asked.length
      expect(await map.open(50_000, router.address)).toBeNull()
      expect(router.asked.length).toBe(asked_before)
      expect(store.ports_list()).toHaveLength(1)
      blocker.exec('DROP TRIGGER stop_port')
    } finally {
      blocker.close()
    }
  } finally {
    store.close()
  }

  router.silent = false
  const reopened = HomeFile.open(data_dir)
  try {
    await port_map_new({ ...router.deps(), kept: undefined, ports: reopened }).recover()
    expect(router.ways.size).toBe(0)
    expect(reopened.ports_list()).toEqual([])
  } finally {
    reopened.close()
  }
})

test('PortMap with HomeFile keeps owed rows on route change, refusal and replace', async () => {
  const { HomeFile } = await load_home_file()

  // 1. UPnP route change preserves the old owed row so restart recovery releases it.
  const moved_dir = path.join(root, 'pm-moved')
  const moved_router = new Router(['upnp'])
  const s0 = HomeFile.open(moved_dir)
  try {
    const map = port_map_new({ ...moved_router.deps(), kept: undefined, ports: s0 })
    await map.look()
    const old = await map.open(50_000, moved_router.address)
    expect(old).not.toBeNull()
    moved_router.silent = true
    await map.close(old!)
    moved_router.silent = false
    moved_router.moved = { gateway: '10.0.0.1', local: '10.0.0.7' }
    expect(await map.open(50_000, moved_router.address)).toBeNull()
    expect(s0.ports_list()).toHaveLength(1)
    moved_router.moved = null
  } finally {
    s0.close()
  }
  const s0_re = HomeFile.open(moved_dir)
  try {
    await port_map_new({ ...moved_router.deps(), kept: undefined, ports: s0_re }).recover()
    expect(moved_router.ways.size).toBe(0)
    expect(s0_re.ports_list()).toEqual([])
  } finally {
    s0_re.close()
  }

  // 2. UPnP refusal preserves the old owed row; confirmed open replaces it atomically.
  const upnp = new Router(['upnp'])
  const s1 = HomeFile.open(path.join(root, 'pm-upnp'))
  try {
    const map = port_map_new({ ...upnp.deps(), kept: undefined, ports: s1 })
    await map.look()
    const old = await map.open(50_000, upnp.address)
    expect(old).not.toBeNull()
    upnp.silent = true
    await map.close(old!)
    upnp.silent = false

    upnp.shift = 7
    expect(await map.open(50_000, upnp.address)).toBeNull()
    expect(s1.ports_list()).toHaveLength(1)
    upnp.shift = 0

    const newer = await map.open(50_000, upnp.address)
    expect(newer).not.toBeNull()
    expect(s1.ports_list()).toHaveLength(1)
    await map.close_all()
    expect(upnp.ways.size).toBe(0)
    expect(s1.ports_list()).toEqual([])
  } finally {
    s1.close()
  }
})

test('PortMap with HomeFile keeps an owed PCP nonce when replacement is rejected', async () => {
  const { HomeFile } = await load_home_file()
  const pcp = new Router(['pcp'])
  const pcp_dir = path.join(root, 'pm-pcp')
  const s2 = HomeFile.open(pcp_dir)
  let old_nonce: string
  try {
    const map = port_map_new({ ...pcp.deps(), kept: undefined, ports: s2 })
    await map.look()
    const old = await map.open(50_000, pcp.address)
    expect(old).not.toBeNull()
    old_nonce = old!.nonce
    pcp.silent = true
    await map.close(old!)
    pcp.silent = false
    expect(await map.open(50_000, pcp.address)).toBeNull()
    expect(s2.ports_list().some((row) => row.way.nonce === old_nonce)).toBe(true)
  } finally {
    s2.close()
  }

  const s3 = HomeFile.open(pcp_dir)
  try {
    await port_map_new({ ...pcp.deps(), kept: undefined, ports: s3 }).recover()
    expect(pcp.ways.size).toBe(0)
    expect(s3.ports_list().some((row) => row.way.nonce === old_nonce)).toBe(false)
  } finally {
    s3.close()
  }
})

test('Devices, profile and port_map_deps persist through HomeFile across restarts', async () => {
  const { HomeFile } = await load_home_file()
  const store = HomeFile.open(data_dir, { home: home_dir })
  let kept_token: string
  let gone_token: string
  try {
    const devices = devices_open(store)
    kept_token = devices.pair(devices.code(1000), 1000, 'iPad')!
    gone_token = devices.pair(devices.code(2000), 2000, 'iPhone')!
    expect(devices.name(kept_token, 'Desk iPad')).toBe(true)
    expect(devices.seen(kept_token, 1000 + seen_keep_ms)).toBe(true)
    expect(devices.forget_one(devices.id_of(gone_token)!)).toBe(true)

    expect(profile_write(home_dir, '  Maya   Lin ', store)).toBe('Maya Lin')
    expect(profile_read(home_dir, store)).toBe('Maya Lin')
    expect(profile_read(home_dir, data_dir)).toBe('Maya Lin')

    const wired = port_deps_open(() => undefined, data_dir, store)
    expect(wired.ports).toBe(store)
    expect(wired.kept).toBeUndefined()
  } finally {
    store.close()
  }

  // Raw tokens never reach home.sqlite; only digests do.
  const db = sqlite_open(path.join(data_dir, 'home.sqlite'))
  try {
    const rows = db.prepare('SELECT digest, name, seen_ms FROM devices').all()
    const expected_seen = 1000 + seen_keep_ms
    expect(rows).toEqual([{ digest: sha(kept_token), name: 'Desk iPad', seen_ms: expected_seen }])
    const setting = db.prepare("SELECT value FROM settings WHERE key = 'profile_name'").get()
    expect(setting).toEqual({ value: 'Maya Lin' })
  } finally {
    db.close()
  }

  const again = HomeFile.open(data_dir, { home: home_dir })
  try {
    const devices = devices_open(again)
    expect(devices.paired(kept_token)).toBe(true)
    expect(devices.paired(gone_token)).toBe(false)
    expect(devices.list(kept_token)[0]).toMatchObject({
      name: 'Desk iPad',
      seen_ms: 1000 + seen_keep_ms,
      this: true,
    })
    expect(profile_read(home_dir, again)).toBe('Maya Lin')
    expect(profile_write(home_dir, '   ', again)).toBe('')
    expect(profile_read(home_dir, again)).toBeNull()
  } finally {
    again.close()
  }
})
