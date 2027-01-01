import { createHash } from 'node:crypto'
import path from 'node:path'
import { sqlite_write, type Sqlite } from '../runtime/sqlite'
import { kept_whole } from './agents_kept'
import { assert, AssertionError } from '../shared/assert'
import { person_name_clean, person_name_length_max } from '../shared/multiplayer'
import { time_real } from '../shared/time'
import { device_read, devices_max, registry_bytes, registry_read } from './devices'
import { way_ok, ways_kept_max, ways_read, type Way } from './port_map'
import {
  envelope_decode, envelope_encode, home_database_open, home_mirrors, home_working_copies_sweep,
  mirror_present, mirror_read, mirror_write, profile_bytes_max, StorageError, type HomeMirror,
} from './storage'

export const home_file_name = 'home.sqlite'
export const home_ports_max = ways_kept_max
export const home_setting_bytes_max = 512 * 1024

export class HomeFileBroken extends StorageError {}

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
const ways_cut_short = (bytes: Uint8Array | null): boolean => {
  if (bytes === null) return false
  try {
    return !Array.isArray(JSON.parse(text(bytes)))
  } catch {
    return true
  }
}

const ways_damaged = (bytes: Uint8Array | null, limit: number): boolean => {
  if (bytes === null) return true
  try {
    const list: unknown = JSON.parse(text(bytes))
    return !Array.isArray(list) || list.length > limit || !list.every(way_ok)
  } catch {
    return true
  }
}

const profile_refused = /[\p{Bidi_Control}\u{e0000}-\u{e007f}\p{Cs}]/gu

const profile_shown = (bytes: Uint8Array): string | null => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

const profile_whole = (bytes: Uint8Array): boolean => {
  const shown = profile_shown(bytes)
  if (shown === null) return false
  let saved: unknown
  try {
    const parsed: unknown = JSON.parse(shown)
    saved = parsed !== null && typeof parsed === 'object'
      ? (parsed as { name?: unknown }).name
      : undefined
  } catch {
    return false
  }
  if (typeof saved !== 'string') return false
  if (saved === '') return true
  return profile_decode(bytes) !== null
}

export function profile_decode(bytes: Uint8Array | null): string | null {
  if (!bytes || bytes.length > profile_bytes_max) return null
  try {
    const saved = JSON.parse(text(bytes))?.name
    const name = typeof saved === 'string'
      ? person_name_clean(saved.replace(profile_refused, ''))
      : null
    assert(name === null || name.length <= person_name_length_max, 'a kept name is bounded')
    return name
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

export const profile_bytes = (name: string) => {
  assert(name === '' || name === person_name_clean(name), 'only plain names are mirrored')
  const bytes = Buffer.from(JSON.stringify({ name }) + '\n')
  assert(bytes.length <= profile_bytes_max, '1.13.0 can read the entire profile')
  return bytes
}

const ways_bytes = (ports: readonly OwedPort[]) =>
  Buffer.from(JSON.stringify(ports.map(({ way, since_ms }) =>
    way.renew_at_ms > 0 ? way : { ...way, since_ms })))

const profile_stored = (value: string): string | null =>
  person_name_clean(value.replace(profile_refused, ''))

function setting_valid(key: unknown, value: unknown): boolean {
  if (typeof key !== 'string' || !key || typeof value !== 'string') return false
  if (Buffer.byteLength(value) > home_setting_bytes_max) return false
  if (key === 'voice_keep') return value === 'off'
  if (key !== 'profile_name') return true
  const shown = value.replace(profile_refused, '')
  if (shown === value) return person_name_clean(value) === value
  return shown.trim() === '' || person_name_clean(shown) !== null
}

function settings_rows_valid(db: Sqlite): boolean {
  assert(db !== null, 'a home database holds settings')
  const rows = db.prepare('SELECT * FROM settings').all()
  assert(rows.length >= 0, 'settings are counted')
  return rows.every(({ key, value }) => setting_valid(key, value))
}

function devices_rows_valid(db: Sqlite): boolean {
  assert(db !== null, 'a home database holds devices')
  const rows = db.prepare('SELECT * FROM devices ORDER BY rowid LIMIT ?').all(devices_max + 1)
  assert(rows.length <= devices_max + 1, 'paired devices are bounded while read')
  if (rows.length > devices_max) return false
  const devices = rows.map((row) => device_read(row))
  if (devices.some((device) => device === null)) return false
  const digests = new Set(devices.map((device) => device!.digest))
  assert(digests.size <= rows.length, 'checked devices have distinct digests')
  return digests.size === rows.length
}

function ports_rows_valid(db: Sqlite): boolean {
  assert(db !== null, 'a home database holds ports')
  const rows = db.prepare('SELECT * FROM ports ORDER BY id LIMIT ?').all(home_ports_max + 1)
  assert(rows.length <= home_ports_max + 1, 'router ports are bounded while read')
  if (rows.length > home_ports_max) return false
  for (const [index, row] of rows.entries()) {
    const { id, address, port, internal, gateway, local, mac, nonce, renew_at_ms, since_ms } = row
    const route = mac === null ? { gateway, local } : { gateway, local, mac }
    const { via_by: by, via_address, control, service } = row
    const via = by === 'upnp'
      ? { by, address: via_address, route, control, service }
      : { by, route, address: via_address }
    const way = { address, port, internal, via, nonce, renew_at_ms }
    if (!date_valid(id) || !id || !way_ok(way) || !date_valid(renew_at_ms) ||
        !date_valid(since_ms) || (by !== 'upnp' && (control !== null || service !== null))) {
      return false
    }
    if (index > 0 && Number(rows[index - 1]!.id) >= id) return false
  }
  return true
}

function stamp_rows_valid(db: Sqlite): boolean {
  assert(db !== null, 'a home database holds stamps')
  const rows = db.prepare('SELECT * FROM stamps LIMIT 5').all()
  assert(rows.length <= 5, 'a home database has a bounded stamp list')
  const names = new Set<string>()
  for (const { name, stamp } of rows) {
    if (!home_mirrors.some((file) => file === name) || typeof name !== 'string' ||
        (stamp !== null && (typeof stamp !== 'string' || !/^[0-9a-f]{64}$/.test(stamp)))) {
      return false
    }
    names.add(name)
  }
  assert(names.size === rows.length, 'each mirror has one stamp')
  for (const name of home_mirrors) {
    if (name !== 'profile.json' && !names.has(name)) return false
  }
  return true
}

export function home_database_valid(db: Sqlite): boolean {
  assert(db !== null, 'a home database is checked')
  const version = db.prepare('PRAGMA user_version').get()?.user_version
  const schema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table'").all()
  if (version !== 1 || !tables.every((sql) => schema.some((row) => row.sql === sql)) ||
      db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok') return false
  return settings_rows_valid(db) && devices_rows_valid(db) &&
    ports_rows_valid(db) && stamp_rows_valid(db)
}

function device_insert(db: Sqlite, device: DeviceRecord): void {
  if (!device_read(device)) throw new StorageError('Invalid device.')
  const saved = db.prepare('INSERT INTO devices VALUES(?, ?, ?, ?) RETURNING digest')
    .get(device.digest, device.name, device.paired_ms, device.seen_ms)
  assert(saved?.digest === device.digest, 'a pairing is recorded under its own digest')
}

function port_insert(db: Sqlite, way: Way, since_ms: number, id: number | null): number {
  assert(id === null || (date_valid(id) && id > 0), 'only rollback supplies an existing id')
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
  const saved = db.prepare('INSERT OR REPLACE INTO settings VALUES(?, ?) RETURNING key')
    .get(key, value)
  assert(saved?.key === key, 'a setting replaces only its own row')
}

type Data =
  | { name: 'devices.registry'; devices: DeviceRecord[] }
  | { name: 'ways_open.json'; ports: OwedPort[] }
  | { name: 'agents.state' | 'profile.json'; value: string | null }

const agents_kept_text = (bytes: Uint8Array): string | null => {
  const decoded = envelope_decode(bytes, 'agents')
  if (!decoded.ok) return null
  try {
    const shown = new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload)
    return kept_whole(JSON.parse(shown)) ? shown : null
  } catch {
    return null
  }
}

function replace(db: Sqlite, data: Data, stamp: string | null): void {
  switch (data.name) {
    case 'devices.registry':
      assert(data.devices.length <= devices_max, 'a registry fits before replacing devices')
      assert(stamp !== null || !data.devices.length, 'an absent registry admits nobody')
      db.exec('DELETE FROM devices')
      for (const device of data.devices) device_insert(db, device)
      break
    case 'ways_open.json':
      assert(data.ports.length <= home_ports_max, 'the entire router history fits')
      assert(stamp !== null || !data.ports.length, 'an absent port file has no debts')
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
  const saved = db.prepare('INSERT OR REPLACE INTO stamps VALUES(?, ?) RETURNING name')
    .get(data.name, stamp)
  assert(saved?.name === data.name, 'the stamp and rows identify the same file')
}

export class HomeFile {
  private failure: StorageError | null = null
  private closed = false

  private constructor(
    readonly file: string,
    private readonly database: Sqlite,
    private readonly home?: string,
  ) {}

  private check(): void {
    assert(
      this.failure === null || this.failure instanceof StorageError,
      'a broken home file keeps its storage error',
    )
    assert(this.failure === null || this.closed, 'a failed home file is closed')
    if (this.failure !== null) throw this.failure
    if (this.closed) throw new StorageError('The home file is closed.')
  }

  private get db(): Sqlite {
    this.check()
    return this.database
  }

  static open(directory: string, options: HomeOpenOptions = {}): HomeFile {
    assert(path.isAbsolute(directory), 'the Mac has a definite data directory')
    const { home, now_ms = time_real.now_ms() } = options
    assert(home === undefined || path.isAbsolute(home), 'the profile has a definite home')
    assert(date_valid(now_ms), 'the import date can be recovered at the next start')
    const file = path.join(directory, home_file_name)
    let db: Sqlite | undefined
    try {
      if (home !== undefined) home_working_copies_sweep(home)
      let created = false
      db = home_database_open(file, (staging) => {
        const store = new HomeFile(file, staging, home)
        const changes = store.imports(new Map(), now_ms)
        const count = home_mirrors.length - (home === undefined ? 1 : 0)
        assert(changes.length === count, 'the initial import includes even absent files')
        sqlite_write(staging, () => {
          for (const sql of tables) staging.exec(sql)
          staging.exec('PRAGMA user_version=1')
          for (const { data, stamp } of changes) replace(staging, data, stamp)
        })
        created = true
      })
      const store = new HomeFile(file, db, home)
      if (!created) {
        if (!home_database_valid(db)) {
          throw new StorageError('Invalid home database. Restore it before serving.')
        }
        const changes = store.imports(store.stamps(), now_ms)
        if (changes.length) sqlite_write(db, () => {
          for (const { data, stamp } of changes) replace(db!, data, stamp)
        })
        store.removal_settled()
      }
      if (db.prepare('PRAGMA journal_mode=WAL').get()?.journal_mode !== 'wal') {
        throw new StorageError('Cannot enable the home file journal.')
      }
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
      if (name === 'ways_open.json' &&
          (ways_cut_short(bytes) || (stamps.has(name) && ways_damaged(bytes, home_ports_max)))) {
        if (!stamps.has(name)) throw new StorageError('Invalid ways_open.json file.')
        const ports = this.ports_list()
        const repaired = ways_bytes(ports)
        mirror_write(directory, name, repaired)
        const stamp = stamp_of(repaired)
        if (stamp !== stamps.get(name)) changes.push({ data: { name, ports }, stamp })
        continue
      }

      if (name === 'devices.registry' && stamps.has(name) && this.mirror_outdated(stamp)) {
        const devices = this.devices_list()
        const repaired = registry_bytes(devices)
        mirror_write(directory, name, repaired)
        const stamp = stamp_of(repaired)
        if (stamp !== stamps.get(name)) changes.push({ data: { name, devices }, stamp })
        continue
      }

      if (name === 'agents.state' && stamps.has(name) &&
          (bytes === null || agents_kept_text(bytes) === null)) {
        const change = this.rebuild_kept(name, directory, stamps)
        if (change) changes.push(change)
        continue
      }
      if (name === 'profile.json' && this.profile_damaged(stamps, bytes, directory)) {
        const change = this.rebuild_kept(name, directory, stamps)
        if (change) changes.push(change)
        continue
      }

      let data: Data
      if (name === 'devices.registry') {
        data = { name, devices: bytes === null ? [] : registry_read(bytes) }
      } else if (name === 'ways_open.json') {
        const ways = bytes === null ? [] : ways_read(text(bytes), home_ports_max)
        const ports = ways.map((way) => ({
          id: 0,
          way: { ...way, renew_at_ms: date_valid(way.renew_at_ms) ? way.renew_at_ms : 0 },
          since_ms: date_valid(way.since_ms) ? way.since_ms : now_ms,
        }))
        data = { name, ports }
      } else if (name === 'profile.json') {
        data = { name, value: profile_decode(bytes) }
      } else {
        const shown = bytes === null ? null : agents_kept_text(bytes)
        if (bytes !== null && shown === null) {
          throw new StorageError('Invalid agents.state file.')
        }
        data = { name, value: shown }
      }
      if (bytes !== null && bytes.length > 0) mirror_write(directory, name, bytes)
      changes.push({ data, stamp })
    }
    assert(changes.length <= home_mirrors.length, 'each domain imports at most once')
    assert(changes.every(({ data, stamp }) => stamps.get(data.name) !== stamp),
      'unchanged files never replace committed rows')
    return changes
  }

  private profile_damaged(
    stamps: Map<string, string | null>, bytes: Uint8Array | null, directory: string,
  ): boolean {
    assert(path.isAbsolute(directory), 'a profile mirror has a definite directory')
    if (!stamps.has('profile.json') || this.setting_get('profile_name') === null) return false
    return bytes === null ? !mirror_present(directory, 'profile.json') : !profile_whole(bytes)
  }

  private rebuild_kept(
    name: 'agents.state' | 'profile.json', directory: string,
    stamps: Map<string, string | null>,
  ): { data: Data; stamp: string | null } | null {
    const kept = this.setting_get(name === 'agents.state' ? 'agents_state' : 'profile_name')
    if (kept === null && name === 'profile.json') return null
    let rebuilt: Uint8Array | null
    if (name === 'agents.state') {
      rebuilt = kept === null ? null : envelope_encode({
        kind: 'agents', label: '-', payload: Buffer.from(kept),
      })
    } else {
      rebuilt = profile_bytes(kept ?? '')
    }
    mirror_write(directory, name, rebuilt)
    const kept_stamp = stamp_of(rebuilt)
    if (kept_stamp === stamps.get(name)) return null
    return { data: { name, value: kept }, stamp: kept_stamp }
  }

  private mirror_outdated(stamp: string | null): boolean {
    assert(stamp === null || stamp.length === 64, 'a list of devices is known by its sha256')
    if (stamp === null) return true
    const kept = this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='devices_removal'").get()
    if (!kept) return false
    const before = this.db.prepare('SELECT stamp FROM devices_removal').get()?.stamp
    assert(typeof before === 'string' || before === null, 'a removal keeps the list it replaced')
    return stamp === before
  }

  private removal_settled(): void {
    assert(!this.closed, 'a removal is settled in an open home file')
    try {
      this.db.exec('DROP TABLE IF EXISTS devices_removal')
    } catch (error) {
      if (error instanceof AssertionError) throw error
    }
  }

  private remove_devices(change: () => void): void {
    assert(!this.closed, 'devices are removed from an open home file')
    const marked = () => {
      this.db.exec(`DROP TABLE IF EXISTS devices_removal;
        CREATE TABLE devices_removal AS SELECT stamp FROM stamps WHERE name='devices.registry'`)
      change()
      const mark = this.db.prepare('SELECT count(*) AS n FROM devices_removal').get()
      assert(mark?.n === 1, 'a removal remembers the one list it replaces')
    }
    try {
      this.commit('devices.registry', marked)
    } finally {
      if (!this.closed) this.removal_settled()
    }
  }

  private snapshot(name: HomeMirror): Data {
    if (name === 'devices.registry') return { name, devices: this.devices_list() }
    if (name === 'ways_open.json') return { name, ports: this.ports_list() }
    const key = name === 'agents.state' ? 'agents_state' : 'profile_name'
    return { name, value: this.setting_get(key) }
  }

  private commit(name: HomeMirror, change: () => void): void {
    this.check()
    const directory = name === 'profile.json' ? this.home : path.dirname(this.file)
    assert(directory !== undefined, 'only a tracked file is mirrored')
    const db = this.db
    const before = this.snapshot(name)
    const previous = db.prepare('SELECT stamp FROM stamps WHERE name=?').get(name)?.stamp
    assert(previous === null || typeof previous === 'string', 'a mirror has a stamp')
    let bytes: Uint8Array | null = null
    sqlite_write(db, () => {
      change()
      const after = this.snapshot(name)
      assert(after.name === before.name, 'a change and its rollback cover the same rows')
      switch (after.name) {
        case 'devices.registry':
          bytes = registry_bytes(after.devices)
          break
        case 'ways_open.json':
          bytes = ways_bytes(after.ports)
          break
        case 'agents.state':
          bytes = after.value === null ? null : envelope_encode({
            kind: 'agents', label: '-', payload: Buffer.from(after.value),
          })
          break
        case 'profile.json':
          bytes = profile_bytes(after.value ?? '')
      }
      assert(bytes !== null || name === 'agents.state', 'only agent state can be absent')
      const expected = stamp_of(bytes)
      const saved = db.prepare('UPDATE stamps SET stamp=? WHERE name=? RETURNING stamp')
        .get(expected, name)
      assert(saved?.stamp === expected, 'the transaction contains the expected file stamp')
    })
    try {
      mirror_write(directory, name, bytes)
    } catch (error) {
      if (error instanceof AssertionError) throw error
      let mirrored = false
      try {
        mirrored = stamp_of(mirror_read(directory, name)) === stamp_of(bytes)
      } catch (cause) {
        if (cause instanceof AssertionError) throw cause
      } finally {
        if (!mirrored) {
          try {
            sqlite_write(db, () => replace(db, before, previous))
          } catch (cause) {
            const failure = new HomeFileBroken(
              'Cannot restore the home file. Restart Yink.', { cause },
            )
            this.failure = failure
            this.closed = true
            try { db.close() } catch {}
            throw failure
          }
        }
      }
      if (mirrored) return
      throw new StorageError(`Cannot write ${name}. Check storage and retry.`, { cause: error })
    }
  }

  devices_list(): DeviceRecord[] {
    this.check()
    const rows = this.db.prepare('SELECT * FROM devices ORDER BY rowid LIMIT ?')
      .all(devices_max + 1)
    if (rows.length > devices_max) throw new StorageError('Too many paired devices.')
    const devices = rows.map((row) => {
      const device = device_read(row)
      if (!device) throw new StorageError('Invalid paired device.')
      return device
    })
    const digests = new Set(devices.map((device) => device.digest))
    assert(digests.size === devices.length, 'a device has a single place in pairing order')
    return devices
  }

  private change_devices(
    seen: readonly DeviceRecord[], change: () => void, removes = false,
  ): void {
    assert(seen.length <= devices_max, 'only paired devices can have a sighting')
    const work = () => {
      change()
      const touch = this.db.prepare('UPDATE devices SET seen_ms=? WHERE digest=? AND seen_ms<?')
      for (const device of seen) {
        assert(date_valid(device.seen_ms), 'pending sightings are dates, never elapsed times')
        touch.run(device.seen_ms, device.digest, device.seen_ms)
      }
    }
    if (removes) this.remove_devices(work)
    else this.commit('devices.registry', work)
  }

  device_add(device: DeviceRecord, seen: readonly DeviceRecord[] = []): void {
    this.check()
    assert(!seen.length || seen.at(-1)?.digest === device.digest, 'pairings append in order')
    this.change_devices(seen, () => device_insert(this.db, device))
  }

  device_rename(digest: string, name: string, seen: readonly DeviceRecord[] = []): boolean {
    this.check()
    assert(!seen.length || seen.some((d) => d.digest === digest && d.name === name),
      'a rename and the name shown agree')
    return this.update_device(seen, 'UPDATE devices SET name=? WHERE digest=?', name, digest)
  }

  device_seen(digest: string, seen_ms: number, seen: readonly DeviceRecord[] = []): boolean {
    this.check()
    if (!date_valid(seen_ms)) throw new StorageError('Invalid device date.')
    assert(!seen.length || seen.some((d) => d.digest === digest && d.seen_ms === seen_ms),
      'a sighting is for the same device and date')
    return this.update_device(seen, 'UPDATE devices SET seen_ms=max(seen_ms,?) WHERE digest=?',
      seen_ms, digest)
  }

  device_remove(digest: string, seen: readonly DeviceRecord[] = []): boolean {
    this.check()
    assert(!seen.some((d) => d.digest === digest), 'a forgotten device leaves no pending date')
    return this.update_device(seen, 'DELETE FROM devices WHERE digest=?', digest)
  }

  private update_device(
    seen: readonly DeviceRecord[], sql: string, ...args: (string | number)[]
  ): boolean {
    assert(/^(UPDATE|DELETE FROM) devices /.test(sql), 'only a device row changes')
    assert(sql.endsWith('WHERE digest=?') && args.length > 0, 'one device is named')
    let found = false
    this.change_devices(seen, () => {
      const row = this.db.prepare(sql + ' RETURNING digest').get(...args)
      found = !!row
      assert(!row || row.digest === args.at(-1), 'the change reached the requested device')
    }, sql.startsWith('DELETE'))
    return found
  }

  devices_clear(): void {
    this.check()
    this.remove_devices(() => this.db.exec('DELETE FROM devices'))
    assert(this.devices_list().length === 0, 'no device is left')
  }

  ports_list(): OwedPort[] {
    this.check()
    const rows = this.db.prepare('SELECT * FROM ports ORDER BY id LIMIT ?').all(home_ports_max + 1)
    if (rows.length > home_ports_max) throw new StorageError('Too many router ports.')
    return rows.map((row, index) => {
      const { id, address, port, internal, gateway, local, mac, nonce, renew_at_ms, since_ms } = row
      const route = mac === null ? { gateway, local } : { gateway, local, mac }
      const { via_by: by, via_address, control, service } = row
      const via = by === 'upnp'
        ? { by, address: via_address, route, control, service }
        : { by, route, address: via_address }
      const way = { address, port, internal, via, nonce, renew_at_ms }
      if (!date_valid(id) || !id || !way_ok(way) || !date_valid(renew_at_ms) ||
          !date_valid(since_ms) ||
          (by !== 'upnp' && (control !== null || service !== null))) {
        throw new StorageError('Invalid router port.')
      }
      assert(index === 0 || Number(rows[index - 1]!.id) < id, 'port ids are in commit order')
      return { id, way, since_ms }
    })
  }

  port_owe(way: Way, since_ms: number): number {
    this.check()
    let id = 0
    this.commit('ways_open.json', () => { id = port_insert(this.db, way, since_ms, null) })
    assert(id > 0, 'a new debt has a distinct id')
    return id
  }

  port_confirm(
    id: number, port: number, superseded_ids: readonly number[], renew_at_ms?: number,
  ): void {
    assert(superseded_ids.length < home_ports_max, 'the new mapping has its own slot')
    assert(new Set(superseded_ids).size === superseded_ids.length, 'each old debt retires once')
    this.commit('ways_open.json', () => {
      const update = this.db.prepare(`
        UPDATE ports SET port=?, renew_at_ms=coalesce(?, renew_at_ms) WHERE id=? RETURNING id
      `)
      const saved = update.get(port, renew_at_ms ?? null, id)
      if (!saved) throw new StorageError('Missing router port.')
      assert(saved.id === id, 'confirmation preserves the original debt id')
      const remove = this.db.prepare('DELETE FROM ports WHERE id=?')
      for (const old of superseded_ids) {
        assert(id !== old, 'a new mapping never replaces itself')
        remove.run(old)
      }
    })
  }

  port_touch(id: number, port: number, since_ms: number): void {
    this.check()
    this.commit('ways_open.json', () => {
      const update = this.db.prepare(`
        UPDATE ports SET port=?, since_ms=?, renew_at_ms=0 WHERE id=? RETURNING id
      `)
      const saved = update.get(port, since_ms, id)
      if (!saved) throw new StorageError('Missing router port.')
      assert(saved.id === id, 'an updated debt keeps its original id')
    })
  }

  port_release(id: number): void {
    this.check()
    assert(id > 0 && Number.isSafeInteger(id), 'only a recorded mapping can be released')
    this.commit('ways_open.json', () => {
      const row = this.db.prepare('DELETE FROM ports WHERE id=? RETURNING id').get(id)
      assert(!row || row.id === id, 'release targets one mapping even at a shared port')
    })
  }

  setting_get(key: string): string | null {
    this.check()
    const row = this.db.prepare('SELECT value FROM settings WHERE key=?').get(key)
    if (!row) return null
    if (!setting_valid(key, row.value)) throw new StorageError('Invalid home setting.')
    return key === 'profile_name' ? profile_stored(row.value as string) : row.value as string
  }

  settings_all(): Record<string, string> {
    this.check()
    const rows = this.db.prepare('SELECT * FROM settings').all()
    for (const { key, value } of rows) {
      if (!setting_valid(key, value)) throw new StorageError('Invalid home setting.')
    }
    const settings = Object.fromEntries(rows.map(({ key, value }) => [key, value]))
    assert(Object.keys(settings).length === rows.length, 'a setting has a single value')
    return settings
  }

  private setting_write(key: string, value: string | null): void {
    this.check()
    const change = () => setting_store(this.db, key, value)
    if (key === 'agents_state') return this.commit('agents.state', change)
    if (key === 'profile_name' && this.home) return this.commit('profile.json', change)
    sqlite_write(this.db, change)
  }

  setting_set(key: string, value: string): void {
    this.check()
    this.setting_write(key, value)
  }

  setting_delete(key: string): void {
    this.check()
    this.setting_write(key, null)
  }

  close(): void {
    if (this.closed) return
    try { this.database.close() } finally { this.closed = true }
  }
}
