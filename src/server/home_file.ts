// HomeFile.tla. One writer owns this directory. SQLite commits the change and the
// expected stamp together. A 1.13.0 file still behind its stamp on restart wins,
// just as it does when 1.13.0 has run in the meantime.
import { createHash } from 'node:crypto'
import path from 'node:path'
import { sqlite_write, type Sqlite } from '../runtime/sqlite'
import { assert, AssertionError } from '../shared/assert'
import { person_name_clean } from '../shared/multiplayer'
import { time_real } from '../shared/time'
import { device_read, devices_max, registry_bytes, registry_read } from './devices'
import { ipv4, way_ok, ways_read, type Way } from './port_map'
import {
  envelope_decode, envelope_encode, home_database_open, home_mirrors, mirror_read, mirror_write,
  StorageError, type HomeMirror,
} from './storage'

export const home_file_name = 'home.sqlite'
export const home_ports_max = 128
export const home_setting_bytes_max = 512 * 1024

export type HomeOpenOptions = { readonly home?: string; readonly now_ms?: number }
export type DeviceRecord = {
  readonly digest: string
  readonly name: string
  readonly paired_ms: number
  readonly seen_ms: number
}
export type OwedPort = { readonly id: number; readonly way: Way; readonly since_ms: number }
export type DeviceStore = Pick<HomeFile,
  'devices_list' | 'device_add' | 'device_rename' | 'device_seen'
  | 'device_remove' | 'devices_clear'
>
export type PortStore = Pick<HomeFile,
  'ports_list' | 'port_owe' | 'port_confirm' | 'port_touch' | 'port_release'
>

const tables = [
  `CREATE TABLE devices (digest TEXT PRIMARY KEY, name TEXT NOT NULL,
    paired_ms INTEGER NOT NULL, seen_ms INTEGER NOT NULL)`,
  `CREATE TABLE ports (id INTEGER PRIMARY KEY AUTOINCREMENT, address TEXT NOT NULL,
    port INTEGER NOT NULL, internal INTEGER NOT NULL, via_by TEXT NOT NULL,
    gateway TEXT NOT NULL, local TEXT NOT NULL, mac TEXT, via_address TEXT,
    control TEXT, service TEXT, nonce TEXT NOT NULL,
    renew_at_ms INTEGER NOT NULL, since_ms INTEGER NOT NULL)`,
  'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE stamps (name TEXT PRIMARY KEY, stamp TEXT)',
]

export const stamp_of = (bytes: Uint8Array | null) =>
  bytes === null ? null : createHash('sha256').update(bytes).digest('hex')
const date_valid = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

export function profile_decode(bytes: Uint8Array | null): string | null {
  if (!bytes || bytes.length > 512) return null
  try {
    return person_name_clean(JSON.parse(text(bytes))?.name)
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

export const profile_bytes = (name: string) => Buffer.from(JSON.stringify({ name }) + '\n')

function setting_valid(key: unknown, value: unknown): boolean {
  if (typeof key !== 'string' || !key || typeof value !== 'string') return false
  if (Buffer.byteLength(value) > home_setting_bytes_max) return false
  return key !== 'profile_name' || person_name_clean(value) === value
}

function device_insert(db: Sqlite, device: DeviceRecord): void {
  if (!device_read(device)) throw new StorageError('Invalid device.')
  db.prepare('INSERT INTO devices VALUES(?, ?, ?, ?)')
    .run(device.digest, device.name, device.paired_ms, device.seen_ms)
}

function port_insert(db: Sqlite, way: Way, since_ms: number, id: number | null): number {
  const { via, nonce, renew_at_ms } = way
  if (!way_ok(way) || !date_valid(renew_at_ms) || !date_valid(since_ms)) {
    throw new StorageError('Invalid port mapping.')
  }
  const upnp = via.by === 'upnp' ? via : null
  const row = db.prepare(`
    INSERT INTO ports VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `).get(id, way.address, way.port, way.internal, via.by, via.route.gateway, via.route.local,
    via.route.mac ?? null, via.address ?? null, upnp?.control ?? null, upnp?.service ?? null,
    nonce, renew_at_ms, since_ms)
  if (!date_valid(row?.id) || !row.id) throw new StorageError('Invalid port id.')
  assert(id === null || id === row.id, 'restoring a port preserves its id')
  return row.id
}

function setting_store(db: Sqlite, key: string, value: string | null): void {
  if (value === null) {
    db.prepare('DELETE FROM settings WHERE key=?').run(key)
    return
  }
  if (!setting_valid(key, value)) throw new StorageError('Invalid home setting.')
  db.prepare('INSERT OR REPLACE INTO settings VALUES(?, ?)').run(key, value)
}

type Data =
  | { name: 'devices.registry'; devices: DeviceRecord[] }
  | { name: 'ways_open.json'; ports: OwedPort[] }
  | { name: 'agents.state' | 'profile.json'; value: string | null }

function replace(db: Sqlite, data: Data, stamp: string | null): void {
  switch (data.name) {
    case 'devices.registry':
      db.exec('DELETE FROM devices')
      for (const device of data.devices) device_insert(db, device)
      break
    case 'ways_open.json':
      db.exec('DELETE FROM ports')
      for (const row of data.ports) port_insert(db, row.way, row.since_ms, row.id || null)
      break
    case 'agents.state':
      setting_store(db, 'agents_state', data.value)
      break
    case 'profile.json':
      setting_store(db, 'profile_name', data.value)
      break
  }
  db.prepare('INSERT OR REPLACE INTO stamps VALUES(?, ?)').run(data.name, stamp)
}

export class HomeFile {
  private constructor(
    readonly file: string,
    private readonly db: Sqlite,
    private readonly home?: string,
  ) {}

  static open(directory: string, options: HomeOpenOptions = {}): HomeFile {
    assert(path.isAbsolute(directory), 'the Mac has a definite data directory')
    const { home, now_ms = time_real.now_ms() } = options
    assert(home === undefined || path.isAbsolute(home), 'the profile has a definite home')
    const file = path.join(directory, home_file_name)
    let db: Sqlite | undefined
    try {
      let created = false
      db = home_database_open(file, (staging) => {
        const store = new HomeFile(file, staging, home)
        const changes = store.imports(new Map(), now_ms)
        sqlite_write(staging, () => {
          for (const sql of tables) staging.exec(sql)
          staging.exec('PRAGMA user_version=1')
          for (const { data, stamp } of changes) replace(staging, data, stamp)
        })
        created = true
      })
      const store = new HomeFile(file, db, home)
      if (!created) {
        const version = db.prepare('PRAGMA user_version').get()?.user_version
        const schema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table'").all()
        if (version !== 1 || !tables.every((sql) => schema.some((row) => row.sql === sql)) ||
            db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') {
          throw new StorageError('Invalid home database. Restore it before serving.')
        }
        store.devices_list()
        store.ports_list()
        store.settings_all()
        const changes = store.imports(store.stamps(), now_ms)
        if (changes.length) sqlite_write(db, () => {
          for (const { data, stamp } of changes) replace(db!, data, stamp)
        })
      }
      db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
      return store
    } catch (cause) {
      db?.close()
      if (cause instanceof StorageError || cause instanceof AssertionError) throw cause
      throw new StorageError('Cannot open home.sqlite. Check home storage.', { cause })
    }
  }

  private stamps(): Map<string, string | null> {
    const stamps = new Map<string, string | null>()
    for (const { name, stamp } of this.db.prepare('SELECT * FROM stamps LIMIT 5').all()) {
      if (!home_mirrors.some((file) => file === name) || typeof name !== 'string' ||
          (stamp !== null && (typeof stamp !== 'string' || !/^[0-9a-f]{64}$/.test(stamp)))) {
        throw new StorageError('Invalid home file stamp.')
      }
      stamps.set(name, stamp)
    }
    for (const name of home_mirrors) {
      if (name !== 'profile.json' && !stamps.has(name)) {
        throw new StorageError('Missing home file stamp.')
      }
    }
    return stamps
  }

  private imports(stamps: Map<string, string | null>, now_ms: number) {
    const changes: { data: Data; stamp: string | null }[] = []
    for (const name of home_mirrors) {
      const directory = name === 'profile.json' ? this.home : path.dirname(this.file)
      if (directory === undefined) continue
      const bytes = mirror_read(directory, name)
      const stamp = stamp_of(bytes)
      if (stamp === stamps.get(name)) continue

      let data: Data
      if (name === 'devices.registry') {
        data = { name, devices: bytes === null ? [] : registry_read(bytes) }
      } else if (name === 'ways_open.json') {
        const ways = bytes === null ? [] : ways_read(text(bytes))
        const ports = ways.map((way) => ({
          id: 0,
          way: { ...way, renew_at_ms: date_valid(way.renew_at_ms) ? way.renew_at_ms : 0 },
          since_ms: date_valid(way.since_ms) ? way.since_ms : now_ms,
        }))
        data = { name, ports }
      } else if (name === 'profile.json') {
        data = { name, value: profile_decode(bytes) }
      } else {
        const decoded = bytes && envelope_decode(bytes, 'agents')
        data = { name, value: decoded?.ok ? text(decoded.envelope.payload) : null }
      }
      changes.push({ data, stamp })
    }
    return changes
  }

  private snapshot(name: HomeMirror): Data {
    if (name === 'devices.registry') return { name, devices: this.devices_list() }
    if (name === 'ways_open.json') return { name, ports: this.ports_list() }
    const key = name === 'agents.state' ? 'agents_state' : 'profile_name'
    return { name, value: this.setting_get(key) }
  }

  private commit(name: HomeMirror, change: () => void): void {
    const directory = name === 'profile.json' ? this.home : path.dirname(this.file)
    assert(directory !== undefined, 'only a tracked file is mirrored')
    const db = this.db
    const before = this.snapshot(name)
    const previous = this.stamps().get(name)
    assert(previous !== undefined, 'every mirror has an original stamp')
    let bytes: Uint8Array | null = null
    sqlite_write(db, () => {
      change()
      const after = this.snapshot(name)
      switch (after.name) {
        case 'devices.registry':
          bytes = registry_bytes(after.devices)
          break
        case 'ways_open.json':
          bytes = Buffer.from(JSON.stringify(after.ports.map(({ way, since_ms }) =>
            ({ ...way, since_ms }))))
          break
        case 'agents.state':
          bytes = after.value === null ? null : envelope_encode({
            kind: 'agents', label: '-', payload: Buffer.from(after.value),
          })
          break
        case 'profile.json':
          bytes = profile_bytes(after.value ?? '')
      }
      db.prepare('UPDATE stamps SET stamp=? WHERE name=?').run(stamp_of(bytes), name)
    })
    try {
      mirror_write(directory, name, bytes)
    } catch (error) {
      if (error instanceof AssertionError) throw error
      // A directory sync can fail after rename. Never refuse a change already
      // visible to the other release.
      let mirrored = false
      try {
        mirrored = stamp_of(mirror_read(directory, name)) === stamp_of(bytes)
      } finally {
        if (!mirrored) sqlite_write(db, () => replace(db, before, previous))
      }
      if (mirrored) return
      throw error
    }
  }

  devices_list(): DeviceRecord[] {
    const rows = this.db.prepare('SELECT * FROM devices ORDER BY rowid LIMIT ?')
      .all(devices_max + 1)
    if (rows.length > devices_max) throw new StorageError('Too many paired devices.')
    return rows.map((row) => {
      const device = device_read(row)
      if (!device) throw new StorageError('Invalid paired device.')
      return device
    })
  }

  // The registry used to carry every pending sighting along on any device write.
  // Keep the same hourly throttle and crash window, even for the other devices.
  private change_devices(seen: readonly DeviceRecord[], change: () => void): void {
    assert(seen.length <= devices_max, 'only paired devices can have a sighting')
    this.commit('devices.registry', () => {
      change()
      const touch = this.db.prepare('UPDATE devices SET seen_ms=? WHERE digest=? AND seen_ms<?')
      for (const device of seen) touch.run(device.seen_ms, device.digest, device.seen_ms)
    })
  }

  device_add(device: DeviceRecord, seen: readonly DeviceRecord[] = []): void {
    this.change_devices(seen, () => device_insert(this.db, device))
  }

  device_rename(digest: string, name: string, seen: readonly DeviceRecord[] = []): boolean {
    return this.update_device(seen, 'UPDATE devices SET name=? WHERE digest=?', name, digest)
  }

  device_seen(digest: string, seen_ms: number, seen: readonly DeviceRecord[] = []): boolean {
    if (!date_valid(seen_ms)) throw new StorageError('Invalid device date.')
    return this.update_device(seen, 'UPDATE devices SET seen_ms=max(seen_ms,?) WHERE digest=?',
      seen_ms, digest)
  }

  device_remove(digest: string, seen: readonly DeviceRecord[] = []): boolean {
    return this.update_device(seen, 'DELETE FROM devices WHERE digest=?', digest)
  }

  private update_device(
    seen: readonly DeviceRecord[], sql: string, ...args: (string | number)[]
  ): boolean {
    let found = false
    this.change_devices(seen, () => {
      found = !!this.db.prepare(sql + ' RETURNING digest').get(...args)
    })
    return found
  }

  devices_clear(): void {
    this.commit('devices.registry', () => this.db.exec('DELETE FROM devices'))
  }

  ports_list(): OwedPort[] {
    const rows = this.db.prepare('SELECT * FROM ports ORDER BY id LIMIT ?').all(home_ports_max + 1)
    if (rows.length > home_ports_max) throw new StorageError('Too many router ports.')
    return rows.map((row) => {
      const { id, address, port, internal, gateway, local, mac, nonce, renew_at_ms, since_ms } = row
      const route = { gateway, local, ...mac === null ? {} : { mac } }
      const { via_by: by, via_address, control, service } = row
      const via = by === 'upnp'
        ? { by, address: via_address, route, control, service }
        : { by, route, address: via_address }
      const way = { address, port, internal, via, nonce, renew_at_ms }
      if (!date_valid(id) || !id || !way_ok(way) || !date_valid(renew_at_ms) ||
          !date_valid(since_ms) || (via_address !== null && !ipv4(via_address)) ||
          (by !== 'upnp' && (control !== null || service !== null))) {
        throw new StorageError('Invalid router port.')
      }
      return { id, way, since_ms }
    })
  }

  port_owe(way: Way, since_ms: number): number {
    let id = 0
    this.commit('ways_open.json', () => { id = port_insert(this.db, way, since_ms, null) })
    assert(id > 0, 'a new debt has a distinct id')
    return id
  }

  port_confirm(id: number, port: number, superseded_ids: readonly number[]): void {
    this.commit('ways_open.json', () => {
      const update = this.db.prepare('UPDATE ports SET port=? WHERE id=? RETURNING id')
      if (!update.get(port, id)) throw new StorageError('Missing router port.')
      const remove = this.db.prepare('DELETE FROM ports WHERE id=?')
      for (const old of superseded_ids) {
        assert(id !== old, 'a new mapping never replaces itself')
        remove.run(old)
      }
    })
  }

  port_touch(id: number, port: number, since_ms: number): void {
    this.commit('ways_open.json', () => {
      const update = this.db.prepare(`
        UPDATE ports SET port=?, since_ms=?, renew_at_ms=0 WHERE id=? RETURNING id
      `)
      if (!update.get(port, since_ms, id)) throw new StorageError('Missing router port.')
    })
  }

  port_release(id: number): void {
    this.commit('ways_open.json', () => this.db.prepare('DELETE FROM ports WHERE id=?').run(id))
  }

  setting_get(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key=?').get(key)
    if (!row) return null
    if (!setting_valid(key, row.value)) throw new StorageError('Invalid home setting.')
    return row.value as string
  }

  settings_all(): Record<string, string> {
    const rows = this.db.prepare('SELECT * FROM settings').all()
    for (const { key, value } of rows) {
      if (!setting_valid(key, value)) throw new StorageError('Invalid home setting.')
    }
    return Object.fromEntries(rows.map(({ key, value }) => [key, value]))
  }

  setting_set(key: string, value: string): void {
    const change = () => setting_store(this.db, key, value)
    if (key === 'agents_state') return this.commit('agents.state', change)
    if (key === 'profile_name' && this.home) return this.commit('profile.json', change)
    sqlite_write(this.db, change)
  }

  setting_delete(key: string): void {
    const change = () => setting_store(this.db, key, null)
    if (key === 'agents_state') return this.commit('agents.state', change)
    if (key === 'profile_name' && this.home) return this.commit('profile.json', change)
    sqlite_write(this.db, change)
  }

  close(): void {
    this.db.close()
  }
}
