import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { sqlite_open } from '../runtime/sqlite'
import { VirtualTime } from '../simulation/virtual_time'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { kept_read } from './agents_kept'
import { Devices, devices_max, registry_bytes, seen_keep_ms } from './devices'
import { settings_serve } from './http_settings'
import { port_map_deps, ways_file } from './port_ask'
import { PortMap, ways_read, type PortMapDeps, type Way } from './port_map'
import { Router } from './port_router_fixture'
import { upnp_services } from './port_words'
import { profile_name_read, profile_name_write } from './profile'
import { server_run } from './server_run'
import { disk_open, envelope_decode, envelope_encode, StorageError, type Disk } from './storage'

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

const devices_open = Devices.open as (
  store: Disk | DeviceStore, time?: VirtualTime,
) => Devices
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
const sha_bytes = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
function device_clock() {
  const time = new VirtualTime()
  time.wall_step(-time.now_ms())
  const at = (date: number) => {
    time.advance(Math.max(0, date - time.elapsed_ms()))
    time.wall_step(date - time.now_ms())
  }
  return { time, at }
}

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

function legacy_ways_kept(directory: string) {
  const file = path.join(directory, ways_file)
  return {
    read: () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null),
    write: (text: string) => {
      fs.writeFileSync(`${file}.tmp`, text, { mode: 0o600 })
      fs.renameSync(`${file}.tmp`, file)
    },
  }
}

function legacy_agents_read(directory: string): string | null {
  const bytes = disk_open(directory).read('agents.state')
  const decoded = bytes === null ? null : envelope_decode(bytes, 'agents')
  return decoded?.ok ? new TextDecoder().decode(decoded.envelope.payload) : null
}

function legacy_agents_write(directory: string, text: string): void {
  const payload = new TextEncoder().encode(text)
  disk_open(directory).write_atomic(
    'agents.state',
    envelope_encode({ kind: 'agents', label: '-', payload }),
  )
}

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

function inspect_tables(file: string) {
  const db = sqlite_open(file)
  try {
    return {
      devices: db.prepare('SELECT digest, name, seen_ms FROM devices').all().length,
      ports: db.prepare('SELECT id, port, since_ms FROM ports').all().length,
      settings: db.prepare('SELECT key, value FROM settings').all().length,
      stamps: db.prepare('SELECT name, stamp FROM stamps').all().length,
    }
  } finally {
    db.close()
  }
}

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

test('HomeFile.open creates one private SQLite file with devices, ports and settings', async () => {
  const mod = await load_home_file()
  expect([mod.home_file_name, mod.home_ports_max, mod.home_setting_bytes_max]).toEqual([
    'home.sqlite', 128, 512 * 1024,
  ])
  const d1: DeviceRecord = { digest: sha('t1'), name: 'iPad', paired_ms: 100, seen_ms: 100 }
  const d2: DeviceRecord = { digest: sha('t2'), name: 'iPhone', paired_ms: 200, seen_ms: 200 }
  const store = mod.HomeFile.open(data_dir)
  try {
    expect(store.file).toBe(path.join(data_dir, 'home.sqlite'))
    expect(fs.readFileSync(store.file).subarray(0, 15).toString()).toBe('SQLite format 3')
    expect(fs.statSync(store.file).mode & 0o777).toBe(0o600)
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
    store.port_confirm(p2, 50_007, [p1])
    store.port_touch(p2, 50_007, 3000)
    expect(store.ports_list().map((r) => [r.id, r.way.port, r.since_ms])).toEqual([
      [p2, 50_007, 3000],
    ])
    store.setting_set('profile_name', 'Maya')
    store.setting_set('agents_state', '{"work":{},"gauged":{}}')
    expect(store.settings_all()).toEqual({
      profile_name: 'Maya',
      agents_state: '{"work":{},"gauged":{}}',
    })
  } finally {
    store.close()
  }

  expect(inspect_tables(path.join(data_dir, 'home.sqlite'))).toEqual({
    devices: 2, ports: 1, settings: 2, stamps: 3,
  })
  for (const name of ['devices.registry', ways_file, 'agents.state']) {
    expect(fs.statSync(path.join(data_dir, name)).mode & 0o777).toBe(0o600)
  }
  expect(ways_read(fs.readFileSync(path.join(data_dir, ways_file), 'utf8'))).toHaveLength(1)
  expect(legacy_agents_read(data_dir)).toBe('{"work":{},"gauged":{}}')

  const reopened = mod.HomeFile.open(data_dir)
  try {
    expect([reopened.device_remove(sha('t1')), reopened.device_remove(sha('t1'))]).toEqual([
      true, false,
    ])
    reopened.devices_clear()
    reopened.port_release(reopened.ports_list()[0]!.id)
    reopened.setting_delete('profile_name')
    reopened.setting_delete('agents_state')
    expect([reopened.devices_list(), reopened.ports_list()]).toEqual([[], []])
    expect([reopened.setting_get('profile_name'), reopened.setting_get('agents_state')]).toEqual([
      null, null,
    ])
  } finally {
    reopened.close()
  }
  expect(Devices.open(disk_open(data_dir)).list(null)).toEqual([])
  expect(ways_read(fs.readFileSync(path.join(data_dir, ways_file), 'utf8'))).toEqual([])
  expect(legacy_agents_read(data_dir)).toBeNull()
})

test('old files are imported on open and read again only when a stamp differs', async () => {
  const { HomeFile } = await load_home_file()
  const old_digest = sha('legacy-bare')
  const new_device = { digest: sha('modern'), name: 'iPad', paired_ms: 1000, seen_ms: 2000 }
  const reg_file = path.join(data_dir, 'devices.registry')
  envelope_file(reg_file, 'devices', JSON.stringify([old_digest, new_device]))
  const reg_before = fs.readFileSync(reg_file)
  const w1 = { ...sample_way(50_000, 'ab'.repeat(12), 'upnp'), since_ms: 4000 }
  const w2 = { ...sample_way(50_001, 'ab'.repeat(12), 'pcp') }
  fs.writeFileSync(path.join(data_dir, ways_file), JSON.stringify([w1, { bad: true }, w2]))
  const kept_agents = JSON.stringify({ work: {}, gauged: {} })
  envelope_file(path.join(data_dir, 'agents.state'), 'agents', kept_agents)
  fs.writeFileSync(path.join(home_dir, 'profile.json'), JSON.stringify({ name: 'Maya Lin' }))

  let port_ids: number[]
  const first = HomeFile.open(data_dir, { home: home_dir, now_ms: 5000 })
  try {
    expect(first.devices_list()).toEqual([
      { digest: old_digest, name: 'Device', paired_ms: 0, seen_ms: 0 },
      new_device,
    ])
    const ports = first.ports_list()
    port_ids = ports.map((p) => p.id)
    expect(ports.map((p) => [p.way.port, p.way.via.by, p.since_ms])).toEqual([
      [50_000, 'upnp', 4000],
      [50_001, 'pcp', 5000],
    ])
    expect(first.setting_get('agents_state')).toBe(kept_agents)
    expect(first.setting_get('profile_name')).toBe('Maya Lin')
    expect(fs.readFileSync(reg_file)).toEqual(reg_before)
  } finally {
    first.close()
  }

  const db = sqlite_open(path.join(data_dir, 'home.sqlite'))
  try {
    db.prepare('UPDATE devices SET name = ? WHERE digest = ?').run('FromSqlite', old_digest)
  } finally {
    db.close()
  }
  const second = HomeFile.open(data_dir, { home: home_dir })
  try {
    expect(second.devices_list()[0]?.name).toBe('FromSqlite')
    expect(second.ports_list().map((p) => p.id)).toEqual(port_ids!)
  } finally {
    second.close()
  }

  fs.writeFileSync(reg_file, 'corrupted garbage')
  expect(() => HomeFile.open(data_dir, { home: home_dir })).toThrow(StorageError)

  const external = [{ digest: sha('from-113'), name: 'Fallback', paired_ms: 90, seen_ms: 90 }]
  envelope_file(reg_file, 'devices', JSON.stringify(external))
  const third = HomeFile.open(data_dir, { home: home_dir })
  try {
    expect(third.devices_list()).toEqual(external)
    expect(third.ports_list().map((p) => p.id)).toEqual(port_ids!)
    expect(third.setting_get('agents_state')).toBe(kept_agents)
    expect(third.setting_get('profile_name')).toBe('Maya Lin')
  } finally {
    third.close()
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

  const garbage_dir = path.join(root, 'dmg-garbage')
  fs.mkdirSync(garbage_dir)
  fs.writeFileSync(path.join(garbage_dir, 'home.sqlite'), 'not a sqlite file')
  expect(() => HomeFile.open(garbage_dir)).toThrow(StorageError)
  const started = await run_expecting_damage(garbage_dir)
  expect(started.kind).toBe('storage_damaged')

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

  const wal_dir = path.join(root, 'dmg-wal')
  fs.mkdirSync(wal_dir)
  HomeFile.open(wal_dir).close()
  const wal = path.join(wal_dir, 'home.sqlite-wal')
  fs.rmSync(wal, { force: true })
  fs.symlinkSync(target, wal)
  expect(() => HomeFile.open(wal_dir)).toThrow(StorageError)
})

test('home.sqlite with bad schema or invalid rows is refused as StorageError', async () => {
  const { HomeFile } = await load_home_file()

  const empty_dir = path.join(root, 'dmg-schema')
  fs.mkdirSync(empty_dir)
  const empty = sqlite_open(path.join(empty_dir, 'home.sqlite'))
  empty.exec('CREATE TABLE other (x INTEGER)')
  empty.close()
  expect(() => HomeFile.open(empty_dir)).toThrow(StorageError)

  const stamp_dir = path.join(root, 'dmg-stamps')
  fs.mkdirSync(stamp_dir)
  HomeFile.open(stamp_dir).close()
  const stamp_db = sqlite_open(path.join(stamp_dir, 'home.sqlite'))
  stamp_db.exec('DROP TABLE stamps')
  stamp_db.close()
  expect(() => HomeFile.open(stamp_dir)).toThrow(StorageError)

  const dev_dir = path.join(root, 'dmg-dev')
  fs.mkdirSync(dev_dir)
  HomeFile.open(dev_dir).close()
  const dev_db = sqlite_open(path.join(dev_dir, 'home.sqlite'))
  dev_db.exec('DROP TABLE devices')
  dev_db.exec('CREATE TABLE devices (digest TEXT, name TEXT, paired_ms INTEGER, seen_ms INTEGER)')
  dev_db.exec(`INSERT INTO devices VALUES ('${sha('x')}', NULL, 0, 0)`)
  dev_db.close()
  expect(() => HomeFile.open(dev_dir)).toThrow(StorageError)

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
  let ways_before_router = -1

  const map = port_map_new({
    ...base,
    kept: undefined,
    ports: store,
    fetch: async (url, init) => {
      if (String(init.body ?? '').includes('AddPortMapping')) {
        rows_before_router = inspect_tables(store.file).ports
        const text = fs.readFileSync(path.join(data_dir, ways_file), 'utf8')
        ways_before_router = ways_read(text).length
      }
      return base.fetch(url, init)
    },
  })

  try {
    await map.look()
    const old = await map.open(50_000, router.address)
    expect(old).not.toBeNull()
    expect(rows_before_router).toBe(1)
    expect(ways_before_router).toBe(1)

    router.silent = true
    await map.close(old!)
    expect(router.ways.size).toBe(1)
    expect(store.ports_list()).toHaveLength(1)

    const ways_before_fail = fs.readFileSync(path.join(data_dir, ways_file), 'utf8')
    const blocker = sqlite_open(store.file)
    try {
      blocker.exec(
        "CREATE TRIGGER stop_port BEFORE INSERT ON ports BEGIN SELECT RAISE(ABORT, 'full'); END",
      )
      const asked_before = router.asked.length
      expect(await map.open(50_000, router.address)).toBeNull()
      expect(router.asked.length).toBe(asked_before)
      expect(store.ports_list()).toHaveLength(1)
      expect(fs.readFileSync(path.join(data_dir, ways_file), 'utf8')).toBe(ways_before_fail)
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
    const { time, at } = device_clock()
    const devices = devices_open(store, time)
    at(1000)
    kept_token = devices.pair(devices.code(), 'iPad')!
    at(2000)
    gone_token = devices.pair(devices.code(), 'iPhone')!
    expect(devices.name(kept_token, 'Desk iPad')).toBe(true)
    at(1000 + seen_keep_ms)
    expect(devices.seen(kept_token)).toBe(true)
    expect(devices.forget_one(devices.id_of(gone_token)!)).toBe(true)

    expect(profile_write(home_dir, '  Maya   Lin ', store)).toBe('Maya Lin')
    expect(profile_read(home_dir, store)).toBe('Maya Lin')
    expect(profile_read(home_dir, data_dir)).toBe('Maya Lin')
    expect(profile_name_read(home_dir)).toBe('Maya Lin')
    const legacy = Devices.open(disk_open(data_dir))
    expect(legacy.paired(kept_token)).toBe(true)
    expect(legacy.paired(gone_token)).toBe(false)

    const wired = port_deps_open(() => undefined, data_dir, store)
    expect(wired.ports).toBe(store)
    expect(wired.kept).toBeUndefined()
  } finally {
    store.close()
  }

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
    expect(profile_name_read(home_dir)).toBeNull()
  } finally {
    again.close()
  }
})

test('devices round trip across upgrade, downgrade to 1.13.0 and re-upgrade', async () => {
  const { HomeFile } = await load_home_file()

  const { time, at } = device_clock()
  const start = Devices.open(disk_open(data_dir), time)
  at(1000)
  const t1 = start.pair(start.code(), 'Old iPad')!
  at(2000)
  const t2 = start.pair(start.code(), 'Old iPhone')!

  let t3: string
  const up = HomeFile.open(data_dir)
  try {
    const dev = devices_open(up, time)
    expect(dev.paired(t1)).toBe(true)
    expect(dev.paired(t2)).toBe(true)
    expect(dev.forget_one(dev.id_of(t1)!)).toBe(true)
    expect(dev.name(t2, 'Studio iPhone')).toBe(true)
    at(2000 + seen_keep_ms)
    expect(dev.seen(t2)).toBe(true)
    at(5000)
    t3 = dev.pair(dev.code(), 'New iPad')!
  } finally {
    up.close()
  }

  const back = Devices.open(disk_open(data_dir), time)
  expect(back.paired(t1)).toBe(false)
  expect(back.paired(t2)).toBe(true)
  expect(back.paired(t3!)).toBe(true)
  expect(back.list(t2).find((d) => d.this)).toMatchObject({
    name: 'Studio iPhone',
    seen_ms: 2000 + seen_keep_ms,
  })
  expect(back.forget_one(back.id_of(t2)!)).toBe(true)
  at(8000)
  const t4 = back.pair(back.code(), 'Fallback Mac')!

  const again = HomeFile.open(data_dir)
  try {
    const dev = devices_open(again)
    expect(dev.paired(t1)).toBe(false)
    expect(dev.paired(t2)).toBe(false)
    expect(dev.paired(t3!)).toBe(true)
    expect(dev.paired(t4)).toBe(true)
    expect(dev.list(t4).find((d) => d.this)?.name).toBe('Fallback Mac')
    dev.forget_all()
  } finally {
    again.close()
  }

  const cleared = Devices.open(disk_open(data_dir))
  expect(cleared.paired(t3!)).toBe(false)
  expect(cleared.paired(t4)).toBe(false)
  expect(cleared.list(null)).toEqual([])
})

test('ports round trip across upgrade, downgrade to 1.13.0 and re-upgrade', async () => {
  const { HomeFile } = await load_home_file()
  const router = new Router(['upnp'])
  const kept = legacy_ways_kept(data_dir)

  const old_map = new PortMap({ ...router.deps(), kept })
  await old_map.look()
  const w1 = await old_map.open(50_000, router.address)
  expect(w1).not.toBeNull()
  router.silent = true
  await old_map.close_all()

  const up = HomeFile.open(data_dir)
  try {
    expect(up.ports_list().map((row) => row.way.port)).toEqual([50_000])
    router.silent = false
    const new_map = port_map_new({ ...router.deps(), kept: undefined, ports: up })
    await new_map.look()
    const w2 = await new_map.open(50_001, router.address)
    expect(w2).not.toBeNull()
    router.silent = true
    await new_map.close_all()
    const ports = ways_read(kept.read()!).map((w) => w.port)
    expect(ports.sort((a, b) => a - b)).toEqual([50_000, 50_001])
  } finally {
    up.close()
  }

  router.silent = false
  const back_map = new PortMap({ ...router.deps(), kept })
  await back_map.recover()
  expect(router.ways.size).toBe(0)
  expect(ways_read(kept.read()!)).toEqual([])

  await back_map.look()
  const w3 = await back_map.open(50_002, router.address)
  expect(w3).not.toBeNull()
  router.silent = true
  await back_map.close_all()

  router.silent = false
  const again = HomeFile.open(data_dir)
  try {
    expect(again.ports_list().map((row) => row.way.port)).toEqual([50_002])
    await port_map_new({ ...router.deps(), kept: undefined, ports: again }).recover()
    expect(router.ways.size).toBe(0)
    expect(again.ports_list()).toEqual([])
    expect(ways_read(kept.read()!)).toEqual([])
  } finally {
    again.close()
  }
})

test('settings round trip (profile.json and agents.state) across 1.13.0 and HomeFile', async () => {
  const { HomeFile } = await load_home_file()
  const first_agents = JSON.stringify({
    work: { '0123456789abcdef': { initial: { agent: 'claude' } } },
    gauged: {},
  })
  const mid_agents = JSON.stringify({
    work: { '0123456789abcdef': { initial: { agent: 'codex' } } },
    gauged: {},
  })
  const back_agents = JSON.stringify({
    work: { '0123456789abcdef': { initial: { agent: 'gemini' } } },
    gauged: {},
  })

  expect(profile_name_write(home_dir, 'Maya Lin')).toBe('Maya Lin')
  legacy_agents_write(data_dir, first_agents)

  const up = HomeFile.open(data_dir, { home: home_dir })
  try {
    expect(profile_read(home_dir, up)).toBe('Maya Lin')
    expect(up.setting_get('agents_state')).toBe(first_agents)
    expect(profile_write(home_dir, 'Nanda', up)).toBe('Nanda')
    up.setting_set('agents_state', mid_agents)
  } finally {
    up.close()
  }

  expect(profile_name_read(home_dir)).toBe('Nanda')
  expect(legacy_agents_read(data_dir)).toBe(mid_agents)
  const parsed_mid = kept_read({ read: () => legacy_agents_read(data_dir), write: () => undefined })
  expect(parsed_mid.at_work.get('0123456789abcdef')?.get('initial')?.agent).toBe('codex')

  expect(profile_name_write(home_dir, 'Fallback Name')).toBe('Fallback Name')
  legacy_agents_write(data_dir, back_agents)

  const again = HomeFile.open(data_dir, { home: home_dir })
  try {
    expect(profile_read(home_dir, again)).toBe('Fallback Name')
    expect(again.setting_get('agents_state')).toBe(back_agents)
    expect(profile_write(home_dir, '   ', again)).toBe('')
    again.setting_delete('agents_state')
  } finally {
    again.close()
  }
  expect(profile_name_read(home_dir)).toBeNull()
  expect(legacy_agents_read(data_dir)).toBeNull()
})

test('failed SQLite commits never mirror to old files', async () => {
  const { HomeFile } = await load_home_file()
  const store = HomeFile.open(data_dir, { home: home_dir })
  const d1: DeviceRecord = { digest: sha('keep'), name: 'iPad', paired_ms: 10, seen_ms: 10 }
  const d2: DeviceRecord = { digest: sha('ghost'), name: 'Ghost', paired_ms: 20, seen_ms: 20 }
  const reg_file = path.join(data_dir, 'devices.registry')
  const port_file = path.join(data_dir, ways_file)
  const agents_file = path.join(data_dir, 'agents.state')
  const profile_file = path.join(home_dir, 'profile.json')

  try {
    store.device_add(d1)
    store.port_owe(sample_way(50_000), 100)
    store.setting_set('profile_name', 'Maya')
    store.setting_set('agents_state', '{"work":{},"gauged":{}}')

    const before = {
      reg: fs.readFileSync(reg_file),
      ports: fs.readFileSync(port_file),
      agents: fs.readFileSync(agents_file),
      profile: fs.readFileSync(profile_file),
    }

    const blocker = sqlite_open(store.file)
    try {
      blocker.exec(`
        CREATE TRIGGER t_di BEFORE INSERT ON devices BEGIN SELECT RAISE(ABORT, 'fail'); END;
        CREATE TRIGGER t_dd BEFORE DELETE ON devices BEGIN SELECT RAISE(ABORT, 'fail'); END;
        CREATE TRIGGER t_pi BEFORE INSERT ON ports BEGIN SELECT RAISE(ABORT, 'fail'); END;
        CREATE TRIGGER t_si BEFORE INSERT ON settings BEGIN SELECT RAISE(ABORT, 'fail'); END;
        CREATE TRIGGER t_su BEFORE UPDATE ON settings BEGIN SELECT RAISE(ABORT, 'fail'); END;
      `)
      expect(() => store.device_remove(d1.digest)).toThrow()
      expect(() => store.device_add(d2)).toThrow()
      expect(() => store.port_owe(sample_way(50_001), 200)).toThrow()
      expect(() => store.setting_set('profile_name', 'Broken')).toThrow()
      expect(() => store.setting_set('agents_state', '{"broken":true}')).toThrow()

      expect(fs.readFileSync(reg_file)).toEqual(before.reg)
      expect(fs.readFileSync(port_file)).toEqual(before.ports)
      expect(fs.readFileSync(agents_file)).toEqual(before.agents)
      expect(fs.readFileSync(profile_file)).toEqual(before.profile)
    } finally {
      blocker.exec(`
        DROP TRIGGER t_di; DROP TRIGGER t_dd; DROP TRIGGER t_pi;
        DROP TRIGGER t_si; DROP TRIGGER t_su;
      `)
      blocker.close()
    }
  } finally {
    store.close()
  }

  const reopened = HomeFile.open(data_dir, { home: home_dir })
  try {
    expect(reopened.devices_list()).toEqual([d1])
    expect(reopened.ports_list()).toHaveLength(1)
    expect(reopened.setting_get('profile_name')).toBe('Maya')
    expect(reopened.setting_get('agents_state')).toBe('{"work":{},"gauged":{}}')
  } finally {
    reopened.close()
  }
})

test('crash after SQLite commit and before mirror rolls back to old files on reopen', async () => {
  const { HomeFile } = await load_home_file()
  const d1: DeviceRecord = { digest: sha('confirmed'), name: 'iPad', paired_ms: 10, seen_ms: 10 }
  const d2: DeviceRecord = { digest: sha('unmirrored'), name: 'Crash', paired_ms: 20, seen_ms: 20 }

  const store = HomeFile.open(data_dir, { home: home_dir })
  try {
    store.device_add(d1)
    store.setting_set('profile_name', 'Maya')
  } finally {
    store.close()
  }

  const ghost_reg = envelope_encode({
    kind: 'devices',
    label: '-',
    payload: new TextEncoder().encode(JSON.stringify([d2])),
  })
  const ghost_profile = new TextEncoder().encode(`${JSON.stringify({ name: 'Unmirrored' })}\n`)
  const db = sqlite_open(path.join(data_dir, 'home.sqlite'))
  try {
    db.exec('DELETE FROM devices')
    db.prepare('INSERT INTO devices VALUES (?, ?, ?, ?)').run(
      d2.digest,
      d2.name,
      d2.paired_ms,
      d2.seen_ms,
    )
    db.prepare("UPDATE stamps SET stamp = ? WHERE name = 'devices.registry'").run(
      sha_bytes(ghost_reg),
    )
    db.prepare("UPDATE settings SET value = 'Unmirrored' WHERE key = 'profile_name'").run()
    db.prepare("UPDATE stamps SET stamp = ? WHERE name = 'profile.json'").run(
      sha_bytes(ghost_profile),
    )
  } finally {
    db.close()
  }

  const recovered = HomeFile.open(data_dir, { home: home_dir })
  try {
    expect(recovered.devices_list()).toEqual([d1])
    expect(recovered.setting_get('profile_name')).toBe('Maya')
  } finally {
    recovered.close()
  }
})

test('a failed mirror restores the committed rows, port ids and stamps', async () => {
  const { HomeFile } = await load_home_file()
  const store = HomeFile.open(data_dir, { home: home_dir })
  const device = { digest: sha('first'), name: 'Desk', paired_ms: 10, seen_ms: 10 }
  const db = sqlite_open(store.file)
  const stamps = () => db.prepare('SELECT * FROM stamps ORDER BY name').all()
  try {
    store.device_add(device)
    const old = store.port_owe(sample_way(), 50)
    const newer = store.port_owe(sample_way(50_001), 60)
    store.setting_set('profile_name', 'Maya')
    store.setting_set('agents_state', '{}')
    const before = stamps()
    const ports = store.ports_list()
    for (const file of ['devices.registry', ways_file, 'agents.state', 'profile.json']) {
      const dir = file === 'profile.json' ? home_dir : data_dir
      fs.mkdirSync(path.join(dir, file + '.tmp'))
    }
    expect(() => store.device_remove(device.digest)).toThrow()
    expect(() => store.port_confirm(newer, 50_002, [old])).toThrow()
    expect(() => store.setting_delete('profile_name')).toThrow()
    expect(() => store.setting_set('agents_state', '{"work":{}}')).toThrow()
    expect(stamps()).toEqual(before)
    expect(store.devices_list()).toEqual([device])
    expect(store.ports_list()).toEqual(ports)
    expect(store.settings_all()).toEqual({ profile_name: 'Maya', agents_state: '{}' })
  } finally {
    db.close()
    store.close()
  }
})

test('the first release cannot erase a port while renewal is in flight', async () => {
  const { HomeFile } = await load_home_file()
  const file = HomeFile.open(data_dir)
  const router = new Router(['pcp'])
  const base = router.deps()
  const asked = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<void>()
  let renewing = false
  const map = port_map_new({
    ...base, kept: undefined, ports: file,
    udp: async (...args) => {
      if (renewing) {
        renewing = false
        asked.resolve()
        await answer.promise
      }
      return base.udp(...args)
    },
  })
  try {
    await map.look()
    const way = (await map.open(50_000, router.address))!
    const id = file.ports_list()[0]!.id
    router.now_ms = way.renew_at_ms
    renewing = true
    const renewal = map.renew(way)
    await asked.promise
    await map.close(way)
    expect(router.ways.size).toBe(0)
    expect(file.ports_list().map((row) => row.id)).toEqual([id])
    expect(ways_read(legacy_ways_kept(data_dir).read()!)).toHaveLength(1)
    answer.resolve()
    expect(await renewal).toBe(false)
    await map.close_all()
    expect(router.ways.size).toBe(0)
    expect(file.ports_list()).toEqual([])
  } finally {
    answer.resolve()
    await map.close_all()
    file.close()
  }
})

test('a late import failure leaves every changed domain and stamp ready to retry', async () => {
  const { HomeFile } = await load_home_file()
  const file = HomeFile.open(data_dir, { home: home_dir })
  const device = { digest: sha('confirmed'), name: 'Desk', paired_ms: 10, seen_ms: 10 }
  file.device_add(device)
  file.setting_set('profile_name', 'Maya')
  file.close()

  Devices.open(disk_open(data_dir)).forget_all()
  profile_name_write(home_dir, 'Lin')
  const db = sqlite_open(file.file)
  try {
    const stamps = () => db.prepare('SELECT * FROM stamps ORDER BY name').all()
    const before = stamps()
    db.exec(`CREATE TRIGGER stop_import BEFORE INSERT ON settings
      BEGIN SELECT RAISE(ABORT, 'full'); END`)
    expect(() => HomeFile.open(data_dir, { home: home_dir })).toThrow(StorageError)
    expect(db.prepare('SELECT * FROM devices').all()).toEqual([device])
    expect(db.prepare('SELECT value FROM settings').get()).toEqual({ value: 'Maya' })
    expect(stamps()).toEqual(before)
    db.exec('DROP TRIGGER stop_import')
  } finally {
    db.close()
  }
  const again = HomeFile.open(data_dir, { home: home_dir })
  try {
    expect(again.devices_list()).toEqual([])
    expect(again.setting_get('profile_name')).toBe('Lin')
  } finally {
    again.close()
  }
})

test('a long running meeting owes its port from recovery, only once', async () => {
  const { HomeFile } = await load_home_file()
  const file = HomeFile.open(data_dir)
  const router = new Router(['pcp'])
  const open = () => port_map_new({ ...router.deps(), kept: undefined, ports: file })
  try {
    const first = open()
    await first.look()
    const way = await first.open(50_000, router.address)
    expect(way).not.toBeNull()
    for (let n = 0; n < 5; n++) {
      router.now_ms += 60_000
      expect(await first.renew(way!)).toBe(true)
    }
    const stopped = router.now_ms
    router.silent = true
    const restart = open()
    await restart.recover()
    await restart.close_all()
    expect(file.ports_list()[0]?.since_ms).toBe(stopped)
    router.now_ms += 239_999
    const retry = open()
    await retry.recover()
    await retry.close_all()
    expect(file.ports_list()[0]?.since_ms).toBe(stopped)
    router.silent = false
    await open().recover()
    expect(router.ways.size).toBe(0)
    expect(file.ports_list()).toEqual([])
  } finally {
    file.close()
  }
})

test('an oversized owner-name file does not stop Yink from starting', async () => {
  const { HomeFile } = await load_home_file()
  const page = path.resolve(import.meta.dir, '../../index.html')
  fs.copyFileSync(page, path.join(static_dir, 'index.html'))
  for (const [label, size] of [['just over', 513], ['huge', 513 * 1024]] as const) {
    const dir = path.join(root, `profile-${label.replace(' ', '-')}`)
    const home = path.join(dir, 'home')
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(path.join(home, 'profile.json'), 'x'.repeat(size))

    const store = HomeFile.open(dir, { home })
    try {
      expect(store.setting_get('profile_name'), label).toBeNull()
      expect(profile_read(home, dir), label).toBeNull()
    } finally {
      store.close()
    }

    const result = await run_expecting_damage(dir)
    expect(result.kind, label).toBe('port_busy')
  }

  const replaced = path.join(root, 'profile-replaced')
  const replaced_home = path.join(replaced, 'home')
  fs.mkdirSync(replaced_home, { recursive: true })
  const first = HomeFile.open(replaced, { home: replaced_home })
  try {
    expect(profile_write(replaced_home, 'Maya', first)).toBe('Maya')
  } finally {
    first.close()
  }
  fs.writeFileSync(path.join(replaced_home, 'profile.json'), 'x'.repeat(513 * 1024))
  const reopened = HomeFile.open(replaced, { home: replaced_home })
  try {
    expect(reopened.setting_get('profile_name')).toBeNull()
    expect(profile_write(replaced_home, 'Lin', reopened)).toBe('Lin')
    expect(profile_read(replaced_home, reopened)).toBe('Lin')
  } finally {
    reopened.close()
  }
})

test('a home file from a newer layout is refused without touching it', async () => {
  const { HomeFile } = await load_home_file()
  const dir = path.join(root, 'home-newer')
  const home = path.join(dir, 'home')
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(path.join(home, 'profile.json'), JSON.stringify({ name: 'Maya' }) + '\n')

  const file = path.join(dir, 'home.sqlite')
  const future = sqlite_open(file)
  future.exec('CREATE TABLE future (id INTEGER PRIMARY KEY); PRAGMA user_version = 2;')
  future.close()
  const before = fs.readFileSync(file)

  expect(() => HomeFile.open(dir, { home })).toThrow(StorageError)
  expect(fs.readFileSync(file)).toEqual(before)
  expect(profile_read(home, dir)).toBe('Maya')
})

test('imported files are synced so a power cut keeps the owner name', async () => {
  const { HomeFile } = await load_home_file()
  const profile = path.join(home_dir, 'profile.json')
  const originals = {
    openSync: fs.openSync, closeSync: fs.closeSync, fsyncSync: fs.fsyncSync,
    renameSync: fs.renameSync,
  }
  const changed = fs as unknown as Record<string, unknown>
  const fds = new Map<number, string>()
  const synced = new Set<string>()
  const renamed = new Map<string, string>()
  const at = (name: unknown) => (typeof name === 'string' ? path.resolve(name) : '')
  try {
    fs.writeFileSync(profile, JSON.stringify({ name: 'Maya Lin' }) + '\n')
    changed.openSync = (file: unknown, ...rest: unknown[]) => {
      const fd = (originals.openSync as (...args: unknown[]) => number)(file, ...rest)
      const name = at(file)
      if (name) fds.set(fd, name)
      return fd
    }
    changed.closeSync = (fd: number) => {
      try {
        return originals.closeSync(fd)
      } finally {
        fds.delete(fd)
      }
    }
    changed.fsyncSync = (fd: number) => {
      const name = fds.get(fd)
      const result = originals.fsyncSync(fd)
      if (name && fs.statSync(name).isDirectory()) {
        for (const [to, from] of renamed) {
          if (path.dirname(to) === name && synced.has(from)) synced.add(to)
        }
      } else if (name) synced.add(name)
      return result
    }
    changed.renameSync = (from: unknown, to: unknown) => {
      const result = originals.renameSync(from as string, to as string)
      renamed.set(at(to), at(from))
      return result
    }
    const first = HomeFile.open(data_dir, { home: home_dir })
    try {
      expect(first.setting_get('profile_name')).toBe('Maya Lin')
    } finally {
      first.close()
    }
    if (!synced.has(profile)) fs.truncateSync(profile, 0)
    const reopened = HomeFile.open(data_dir, { home: home_dir })
    try {
      expect(reopened.setting_get('profile_name')).toBe('Maya Lin')
      expect(profile_read(home_dir, reopened)).toBe('Maya Lin')
    } finally {
      reopened.close()
    }
  } finally {
    changed.openSync = originals.openSync
    changed.closeSync = originals.closeSync
    changed.fsyncSync = originals.fsyncSync
    changed.renameSync = originals.renameSync
  }
})

function refuses_all(
  store: HomeFile, failure: unknown, device: DeviceRecord, other: DeviceRecord,
): void {
  const refused = (run: () => unknown) => {
    let error: unknown = null
    try {
      run()
    } catch (caught) {
      error = caught
    }
    expect(error).toBe(failure)
  }
  refused(() => store.devices_list())
  refused(() => store.device_add(other))
  refused(() => store.device_rename(device.digest, 'Desk'))
  refused(() => store.device_seen(device.digest, 30))
  refused(() => store.device_remove(device.digest))
  refused(() => store.devices_clear())
  refused(() => store.ports_list())
  refused(() => store.port_owe(sample_way(), 1))
  refused(() => store.port_confirm(1, 50_000, []))
  refused(() => store.port_touch(1, 50_000, 1))
  refused(() => store.port_release(1))
  refused(() => store.setting_get('profile_name'))
  refused(() => store.settings_all())
  refused(() => store.setting_set('profile_name', 'Maya'))
  refused(() => store.setting_delete('profile_name'))
}

for (const edited of [false, true]) {
  const kept_words = edited ? 'an older release’s later save' : 'the device forgotten'
  test(`a home file that cannot roll back asks to restart, then keeps ${kept_words}`, () =>
    removal_cut_short(edited))
}

async function removal_cut_short(edited: boolean): Promise<void> {
  const { HomeFile } = await load_home_file()
  const store = HomeFile.open(data_dir, { home: home_dir })
  const device: DeviceRecord = { digest: sha('kept'), name: 'iPad', paired_ms: 10, seen_ms: 10 }
  const other: DeviceRecord = { digest: sha('other'), name: 'iPhone', paired_ms: 20, seen_ms: 20 }
  const temporary = path.join(data_dir, 'devices.registry.tmp')
  try {
    store.device_add(device)
    fs.mkdirSync(temporary)
    const blocker = sqlite_open(store.file)
    try {
      blocker.exec(`CREATE TRIGGER stop_home_rollback BEFORE INSERT ON devices
        BEGIN SELECT RAISE(ABORT, 'storage fault'); END`)
    } finally {
      blocker.close()
    }
    let failure: unknown = null
    try {
      store.device_remove(device.digest)
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(StorageError)
    expect((failure as Error).message).toBe('Cannot restore the home file. Restart Yink.')
    fs.rmdirSync(temporary)
    const repaired = sqlite_open(store.file)
    try {
      repaired.exec('DROP TRIGGER stop_home_rollback')
    } finally {
      repaired.close()
    }

    refuses_all(store, failure, device, other)
    expect(() => store.close()).not.toThrow()
    expect(() => store.close()).not.toThrow()
  } finally {
    try { store.close() } catch {}
    fs.rmSync(temporary, { recursive: true, force: true })
  }

  const mirror = path.join(data_dir, 'devices.registry')
  const kept = edited ? [device, other] : []
  if (edited) fs.writeFileSync(mirror, registry_bytes(kept))
  for (let i = 0; i < 2; i++) {
    const reopened = HomeFile.open(data_dir, { home: home_dir })
    try {
      expect(reopened.devices_list()).toEqual(kept)
      expect(fs.readFileSync(mirror)).toEqual(Buffer.from(registry_bytes(kept)))
    } finally {
      reopened.close()
    }
  }
}

test('a cut-short ways_open.json keeps the owed ports the home file holds', async () => {
  const { HomeFile } = await load_home_file()
  const seeded = HomeFile.open(data_dir)
  seeded.port_owe(sample_way(50_000), 1_000)
  const owed = seeded.ports_list()
  seeded.close()
  expect(owed).toHaveLength(1)

  const file = path.join(data_dir, ways_file)
  const whole = fs.readFileSync(file)
  expect(whole.byteLength).toBeGreaterThan(4)
  fs.writeFileSync(file, whole.subarray(0, Math.floor(whole.length / 2)))
  const cut = HomeFile.open(data_dir)
  try {
    expect(cut.ports_list()).toEqual(owed)
  } finally {
    cut.close()
  }

  fs.writeFileSync(file, '{"owed": 0}')
  const foreign = HomeFile.open(data_dir)
  try {
    expect(foreign.ports_list()).toEqual(owed)
  } finally {
    foreign.close()
  }

  fs.writeFileSync(file, '[]')
  const released = HomeFile.open(data_dir)
  try {
    expect(released.ports_list()).toEqual([])
  } finally {
    released.close()
  }
})

test('old saved profile name with a bidi mark keeps its name on upgrade', async () => {
  const { HomeFile } = await load_home_file()
  fs.writeFileSync(
    path.join(home_dir, 'profile.json'),
    JSON.stringify({ name: 'Maya\u200fLin\u{e0001}' }),
  )
  const store = HomeFile.open(data_dir, { home: home_dir })
  try {
    expect(store.setting_get('profile_name')).toBe('MayaLin')
    expect(profile_read(home_dir, store)).toBe('MayaLin')
    expect(profile_read(home_dir, data_dir)).toBe('MayaLin')
    expect(profile_name_read(home_dir)).toBe('MayaLin')
    expect(profile_write(home_dir, 'Maya\u200fLin', store)).toBeNull()
  } finally {
    store.close()
  }
})

test('a damaged ways mirror is rebuilt for the previous release', async () => {
  const { HomeFile, home_ports_max } = await load_home_file()
  const seeded = HomeFile.open(data_dir)
  seeded.port_owe(sample_way(50_000), 1_000)
  const owed = seeded.ports_list()
  seeded.close()

  const file = path.join(data_dir, ways_file)
  const whole = fs.readFileSync(file)
  const damaged = [whole.subarray(0, Math.floor(whole.length / 2)), Buffer.from('{"owed":0}')]
  for (const bytes of damaged) {
    fs.writeFileSync(file, bytes)
    const repaired = HomeFile.open(data_dir)
    try {
      expect(repaired.ports_list()).toEqual(owed)
      const mirrored = ways_read(fs.readFileSync(file, 'utf8'), home_ports_max)
      expect(mirrored.map((way) => [way.port, way.since_ms])).toEqual([[50_000, 1_000]])
    } finally {
      repaired.close()
    }
  }
})

test('a cut-short ways_open.json on first import is refused', async () => {
  const { HomeFile } = await load_home_file()
  const file = path.join(data_dir, ways_file)
  const words = JSON.stringify([{ ...sample_way(50_000), since_ms: 1_000 }])
  for (const bad of [words.slice(0, Math.floor(words.length / 2)), '{"owed": 0}']) {
    fs.writeFileSync(file, bad, { mode: 0o600 })
    expect(() => HomeFile.open(data_dir)).toThrow(StorageError)
    expect(() => HomeFile.open(data_dir)).toThrow(StorageError)
    expect(fs.existsSync(path.join(data_dir, 'home.sqlite'))).toBe(false)
  }
  fs.writeFileSync(file, '[]', { mode: 0o600 })
  const opened = HomeFile.open(data_dir)
  try {
    expect(opened.ports_list()).toEqual([])
  } finally {
    opened.close()
  }
})

test('a damaged ways mirror with an unreadable entry keeps the owed ports', async () => {
  const { HomeFile, home_ports_max } = await load_home_file()
  const seeded = HomeFile.open(data_dir)
  seeded.port_owe(sample_way(50_000), 1_000)
  seeded.port_owe(sample_way(50_001), 2_000)
  const owed = seeded.ports_list()
  seeded.close()

  const file = path.join(data_dir, ways_file)
  const entries = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>[]
  const damaged = [
    JSON.stringify([entries[0], { ...entries[1], port: 0 }]),
    JSON.stringify(Array.from({ length: home_ports_max + 1 }, (_, i) => entries[i % 2])),
  ]
  for (const text of damaged) {
    fs.writeFileSync(file, text)
    const reopened = HomeFile.open(data_dir)
    try {
      expect(reopened.ports_list()).toEqual(owed)
      const mirrored = ways_read(fs.readFileSync(file, 'utf8'), home_ports_max)
      expect(mirrored.map((way) => [way.port, way.since_ms])).toEqual([
        [50_000, 1_000], [50_001, 2_000],
      ])
    } finally {
      reopened.close()
    }
  }
})

test('a damaged agents state mirror keeps the state the home file holds', async () => {
  const { HomeFile } = await load_home_file()
  const kept = '{"work":{"s1":{"a1":{"agent":"Moss"}}},"gauged":{}}'
  const dir = path.join(root, 'agents-damaged')
  fs.mkdirSync(dir)
  const seeded = HomeFile.open(dir)
  seeded.setting_set('agents_state', kept)
  seeded.close()

  const file = path.join(dir, 'agents.state')
  const whole = fs.readFileSync(file)
  fs.writeFileSync(file, whole.subarray(0, Math.floor(whole.length / 2)))
  const reopened = HomeFile.open(dir)
  try {
    expect(reopened.setting_get('agents_state')).toBe(kept)
  } finally {
    reopened.close()
  }
  expect(legacy_agents_read(dir)).toBe(kept)

  const next = '{"work":{"s1":{"a1":{"agent":"Pip"}}},"gauged":{}}'
  envelope_file(file, 'agents', next)
  const again = HomeFile.open(dir)
  try {
    expect(again.setting_get('agents_state')).toBe(next)
  } finally {
    again.close()
  }
})

test('a torn profile mirror keeps the owner name the home file holds', async () => {
  const { HomeFile } = await load_home_file()
  const seeded = HomeFile.open(data_dir, { home: home_dir })
  seeded.setting_set('profile_name', 'Maya Lin')
  seeded.close()
  const file = path.join(home_dir, 'profile.json')
  fs.writeFileSync(file, '{"name":"Maya ')
  const reopened = HomeFile.open(data_dir, { home: home_dir })
  try {
    expect(reopened.setting_get('profile_name')).toBe('Maya Lin')
  } finally {
    reopened.close()
  }
  expect(profile_name_read(home_dir)).toBe('Maya Lin')

  const next = JSON.stringify({ name: 'Nanda' })
  fs.writeFileSync(file, next)
  const again = HomeFile.open(data_dir, { home: home_dir })
  try {
    expect(again.setting_get('profile_name')).toBe('Nanda')
  } finally {
    again.close()
  }
})

test('a damaged agents state file is refused on the first upgrade', async () => {
  const { HomeFile } = await load_home_file()
  const dir = path.join(root, 'agents-first-damaged')
  fs.mkdirSync(dir)
  const file = path.join(dir, 'agents.state')
  const whole = envelope_encode({
    kind: 'agents', label: '-', payload: new TextEncoder().encode('{"work":{}}'),
  })
  fs.writeFileSync(file, whole.subarray(0, Math.floor(whole.length / 2)))
  expect(() => HomeFile.open(dir)).toThrow(StorageError)
  expect(() => HomeFile.open(dir)).toThrow(StorageError)
  envelope_file(file, 'agents', '{"work":{}}')
  const fixed = HomeFile.open(dir)
  try {
    expect(fixed.setting_get('agents_state')).toBe('{"work":{}}')
  } finally {
    fixed.close()
  }
})

test('a missing devices registry mirror keeps the paired devices', async () => {
  const { HomeFile } = await load_home_file()
  const store = HomeFile.open(data_dir, { home: home_dir })
  const first: DeviceRecord = { digest: sha('first'), name: 'iPad', paired_ms: 10, seen_ms: 10 }
  const second: DeviceRecord = { digest: sha('second'), name: 'iPhone', paired_ms: 20, seen_ms: 20 }
  store.device_add(first)
  store.device_add(second)
  store.close()

  const mirror = path.join(data_dir, 'devices.registry')
  fs.rmSync(mirror)
  const reopened = HomeFile.open(data_dir, { home: home_dir })
  try {
    expect(reopened.devices_list()).toEqual([first, second])
  } finally {
    reopened.close()
  }
  expect(fs.existsSync(mirror)).toBe(true)
})

test('home.sqlite with a damaged settings index is refused as StorageError', async () => {
  const { HomeFile } = await load_home_file()
  const dir = path.join(root, 'dmg-index')
  fs.mkdirSync(dir)
  const store = HomeFile.open(dir)
  store.setting_set('voice_keep', 'off')
  store.close()
  const file = path.join(dir, 'home.sqlite')
  const clean = sqlite_open(file)
  clean.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const rootpage = Number(clean.prepare(
    "SELECT rootpage FROM sqlite_master WHERE name = 'sqlite_autoindex_settings_1'",
  ).get()?.rootpage)
  clean.close()
  for (const suffix of ['-wal', '-shm', '-journal']) fs.rmSync(file + suffix, { force: true })
  expect(rootpage).toBeGreaterThanOrEqual(2)
  const bytes = fs.readFileSync(file)
  const start = (rootpage - 1) * 4096
  const at = bytes.indexOf(Buffer.from('voice_keep', 'latin1'), start)
  expect(at).toBeGreaterThanOrEqual(start)
  bytes[at + 6] = bytes[at + 6]! ^ 1
  fs.rmSync(file)
  fs.writeFileSync(file, bytes)
  expect(() => HomeFile.open(dir)).toThrow(StorageError)
})

test('a parseable damaged profile mirror keeps the owner name the home file holds', async () => {
  const { HomeFile } = await load_home_file()
  const seeded = HomeFile.open(data_dir, { home: home_dir })
  seeded.setting_set('profile_name', 'Maya Lin')
  seeded.close()
  const file = path.join(home_dir, 'profile.json')
  const damaged = [
    JSON.stringify({ name: 123 }),
    JSON.stringify({ name: 'Bad\nName' }),
    JSON.stringify({ name: 'a'.repeat(25) }),
    JSON.stringify({ name: '\u200f' }),
    JSON.stringify({}),
    '[]',
    'null',
  ]
  for (const text of damaged) {
    fs.writeFileSync(file, text)
    const reopened = HomeFile.open(data_dir, { home: home_dir })
    try {
      expect(reopened.setting_get('profile_name')).toBe('Maya Lin')
    } finally {
      reopened.close()
    }
    expect(profile_name_read(home_dir)).toBe('Maya Lin')
  }

  fs.writeFileSync(file, JSON.stringify({ name: '' }))
  const cleared = HomeFile.open(data_dir, { home: home_dir })
  try {
    expect(cleared.setting_get('profile_name')).toBeNull()
  } finally {
    cleared.close()
  }
})

test('a blank or undecodable damaged profile mirror also keeps the owner name', async () => {
  const { HomeFile } = await load_home_file()
  const seeded = HomeFile.open(data_dir, { home: home_dir })
  seeded.setting_set('profile_name', 'Maya Lin')
  seeded.close()
  const file = path.join(home_dir, 'profile.json')
  const damaged = [
    Buffer.from(JSON.stringify({ name: '   ' })),
    Buffer.concat([
      Buffer.from(JSON.stringify({ name: 'Maya' })),
      Buffer.from([0xff]),
      Buffer.from('Lin"}'),
    ]),
  ]
  for (const bytes of damaged) {
    fs.writeFileSync(file, bytes)
    const reopened = HomeFile.open(data_dir, { home: home_dir })
    try {
      expect(reopened.setting_get('profile_name')).toBe('Maya Lin')
    } finally {
      reopened.close()
    }
    expect(profile_name_read(home_dir)).toBe('Maya Lin')
  }

  fs.writeFileSync(file, JSON.stringify({ name: 'Nanda' }))
  const whole = HomeFile.open(data_dir, { home: home_dir })
  try {
    expect(whole.setting_get('profile_name')).toBe('Nanda')
  } finally {
    whole.close()
  }
})

test('a downgrade releases a long running way from a committed or repaired mirror', async () => {
  const { HomeFile } = await load_home_file()
  for (const torn of [false, true]) {
    const directory = path.join(root, torn ? 'mirror-torn' : 'mirror-whole')
    fs.mkdirSync(directory, { recursive: true })
    const router = new Router(['pcp'])
    router.lifetime_s = 3600
    const store = HomeFile.open(directory)
    try {
      const map = port_map_new({ ...router.deps(), kept: undefined, ports: store })
      await map.look()
      const way = await map.open(50_000, router.address)
      expect(way).not.toBeNull()
      for (let n = 0; n < 5; n++) {
        router.now_ms += 60_000
        expect(await map.renew(way!)).toBe(true)
      }
    } finally {
      store.close()
    }
    expect(router.ways.size).toBe(1)
    if (torn) {
      const ways = path.join(directory, ways_file)
      fs.writeFileSync(ways, fs.readFileSync(ways).subarray(0, 32))
      const repaired = HomeFile.open(directory)
      try {
        expect(repaired.ports_list()[0]?.way.renew_at_ms).toBeGreaterThan(0)
      } finally {
        repaired.close()
      }
    }
    const kept = legacy_ways_kept(directory)
    await new PortMap({ ...router.deps(), kept }).recover()
    expect(router.ways.size).toBe(0)
  }
})

test('a damaged home file does not change the owner name the string store serves', async () => {
  const { HomeFile } = await load_home_file()
  const store = HomeFile.open(data_dir, { home: home_dir })
  store.setting_set('profile_name', 'Maya Lin')
  store.close()
  const file = path.join(data_dir, 'home.sqlite')
  const clean = sqlite_open(file)
  clean.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  clean.close()
  for (const suffix of ['-wal', '-shm', '-journal']) fs.rmSync(file + suffix, { force: true })
  const bytes = fs.readFileSync(file)
  const at = bytes.indexOf(Buffer.from('Maya Lin'))
  expect(at).toBeGreaterThanOrEqual(0)
  bytes[at] = 0x20
  fs.writeFileSync(file, bytes)
  expect(() => HomeFile.open(data_dir, { home: home_dir })).toThrow(StorageError)
  expect(profile_read(home_dir, data_dir)).toBe('Maya Lin')
})

test('a home file that cannot be opened leaves the owner name of its mirror', async () => {
  const { HomeFile } = await load_home_file()
  const store = HomeFile.open(data_dir, { home: home_dir })
  store.setting_set('profile_name', 'Maya Lin')
  store.close()
  const file = path.join(data_dir, 'home.sqlite')
  fs.chmodSync(file, 0o000)
  try {
    expect(() => sqlite_open(file).prepare('SELECT * FROM settings').all()).toThrow()
    expect(profile_read(home_dir, data_dir)).toBe('Maya Lin')
  } finally {
    fs.chmodSync(file, 0o600)
  }
  expect(profile_read(home_dir, data_dir)).toBe('Maya Lin')
})

test('an overlong terminal line does not become the next answer', async () => {
  const { answer_bytes_max, terminal_open } = await import('../cli/install_terminal')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-line-'))
  const tty = path.join(dir, 'tty')
  fs.writeFileSync(tty, '', { mode: 0o600 })
  const real = fs as unknown as Record<string, unknown>
  const raw_open = fs.openSync
  const raw_read = fs.readSync
  const opened = (content: string) => {
    const original_open = raw_open.bind(fs) as (
      file: unknown, flags: unknown, mode?: unknown
    ) => number
    const original_read = raw_read.bind(fs) as (
      fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null
    ) => number
    let tty_fd = -1
    let at = 0
    real.openSync = (file: unknown, flags: unknown, mode?: unknown) => {
      if (file !== '/dev/tty') return original_open(file, flags, mode)
      tty_fd = original_open(tty, 'r+')
      return tty_fd
    }
    real.readSync = (
      fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null
    ) => {
      if (fd !== tty_fd) return original_read(fd, buffer, offset, length, position)
      if (at >= content.length) return 0
      const rest = content.slice(at)
      const newline = rest.indexOf('\n')
      const take = newline !== -1 && newline < length ? newline + 1 : length
      const bytes = Buffer.from(rest.slice(0, take))
      buffer.set(bytes, offset)
      at += bytes.length
      return bytes.length
    }
    return {
      terminal: terminal_open(),
      restore: () => {
        real.openSync = raw_open
        real.readSync = raw_read
      },
    }
  }
  try {
    const overlong = opened(`${'x'.repeat(answer_bytes_max)}3\n1\n`)
    try {
      expect(overlong.terminal).not.toBeNull()
      expect([overlong.terminal!.line(), overlong.terminal!.line()]).toEqual([null, '1'])
    } finally {
      overlong.terminal?.close()
      overlong.restore()
    }

    const ordinary = opened('1\n3\n')
    try {
      expect(ordinary.terminal).not.toBeNull()
      expect([ordinary.terminal!.line(), ordinary.terminal!.line()]).toEqual(['1', '3'])
    } finally {
      ordinary.terminal?.close()
      ordinary.restore()
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a missing profile mirror keeps the owner name the home file holds', async () => {
  const { HomeFile } = await load_home_file()
  const seeded = HomeFile.open(data_dir, { home: home_dir })
  seeded.setting_set('profile_name', 'Maya Lin')
  seeded.close()
  const file = path.join(home_dir, 'profile.json')
  fs.rmSync(file)
  const reopened = HomeFile.open(data_dir, { home: home_dir })
  try {
    expect(reopened.setting_get('profile_name')).toBe('Maya Lin')
  } finally {
    reopened.close()
  }
  expect(profile_name_read(home_dir)).toBe('Maya Lin')
})

test('a whole agents.state envelope with a damaged payload keeps the saved state', async () => {
  const { HomeFile } = await load_home_file()
  const kept = '{"work":{"s1":{"a1":{"agent":"Moss"}}},"gauged":{}}'
  const dir = path.join(root, 'whole-damaged-agents')
  const file = path.join(dir, 'agents.state')
  fs.mkdirSync(dir)
  try {
    const seeded = HomeFile.open(dir)
    seeded.setting_set('agents_state', kept)
    seeded.close()
    for (const damaged of [
      '{"work":',
      '{}',
      '{"work":{"not-a-board":{"initial":{"agent":"Pip"}}},"gauged":{}}',
      '{"work":{"s1":{}},"gauged":{}}',
      '{"work":{"s1":{"bogus":{"agent":"Pip"}}},"gauged":{}}',
    ]) {
      envelope_file(file, 'agents', damaged)
      const opened = HomeFile.open(dir)
      try {
        expect(opened.setting_get('agents_state')).toBe(kept)
      } finally {
        opened.close()
      }
    }
    envelope_file(file, 'agents', kept)
    const whole = HomeFile.open(dir)
    try {
      expect(whole.setting_get('agents_state')).toBe(kept)
    } finally {
      whole.close()
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a home file saved with a bidi mark keeps its owner name on update', async () => {
  const { HomeFile } = await load_home_file()
  const cases = [
    ['Maya\u200fLin', 'MayaLin'],
    ['Maya \u200f', 'Maya'],
    ['\u200fMaya', 'Maya'],
    ['Maya \u200f Lin', 'Maya Lin'],
    ['\u200f', null],
    ['\u200f ', null],
  ] as const
  for (const [index, [saved, expected]] of cases.entries()) {
    const directory = path.join(root, `bidi-${index}`)
    const data = path.join(directory, 'data')
    const home = path.join(directory, 'home')
    fs.mkdirSync(data, { recursive: true })
    fs.mkdirSync(home, { recursive: true })
    const first = HomeFile.open(data, { home })
    try {
      first.setting_set('profile_name', 'Maya Lin')
    } finally {
      first.close()
    }
    const mirror = Buffer.from(`${JSON.stringify({ name: saved })}\n`)
    fs.writeFileSync(path.join(home, 'profile.json'), mirror)
    const db = sqlite_open(path.join(data, 'home.sqlite'))
    try {
      db.prepare("UPDATE settings SET value=? WHERE key='profile_name'").run(saved)
      db.prepare("UPDATE stamps SET stamp=? WHERE name='profile.json'")
        .run(createHash('sha256').update(mirror).digest('hex'))
    } finally {
      db.close()
    }
    let outcome: string | null
    try {
      const reopened = HomeFile.open(data, { home })
      try {
        outcome = reopened.setting_get('profile_name')
      } finally {
        reopened.close()
      }
    } catch (error) {
      outcome = error instanceof Error ? error.message : String(error)
    }
    expect(outcome).toBe(expected)
    expect(profile_name_read(home)).toBe(expected)
  }
})

test('a terminal answer of exactly the byte limit is returned whole', async () => {
  const { answer_bytes_max, terminal_open } = await import('../cli/install_terminal')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-limit-'))
  const tty = path.join(dir, 'tty')
  fs.writeFileSync(tty, '', { mode: 0o600 })
  const real = fs as unknown as Record<string, unknown>
  const raw_open = fs.openSync
  const raw_read = fs.readSync
  const content = `${'x'.repeat(answer_bytes_max)}\n1\n`
  const original_open = raw_open.bind(fs) as (
    file: unknown, flags: unknown, mode?: unknown
  ) => number
  const original_read = raw_read.bind(fs) as (
    fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null
  ) => number
  let tty_fd = -1
  let at = 0
  real.openSync = (file: unknown, flags: unknown, mode?: unknown) => {
    if (file !== '/dev/tty') return original_open(file, flags, mode)
    tty_fd = original_open(tty, 'r+')
    return tty_fd
  }
  real.readSync = (
    fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null
  ) => {
    if (fd !== tty_fd) return original_read(fd, buffer, offset, length, position)
    if (at >= content.length) return 0
    const rest = content.slice(at)
    const newline = rest.indexOf('\n')
    const take = newline !== -1 && newline < length ? newline + 1 : length
    const bytes = Buffer.from(rest.slice(0, take))
    buffer.set(bytes, offset)
    at += bytes.length
    return bytes.length
  }
  try {
    const terminal = terminal_open()
    try {
      expect(terminal).not.toBeNull()
      expect([terminal!.line(), terminal!.line()]).toEqual([
        'x'.repeat(answer_bytes_max),
        '1',
      ])
    } finally {
      terminal?.close()
    }
  } finally {
    real.openSync = raw_open
    real.readSync = raw_read
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
