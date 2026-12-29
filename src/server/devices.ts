// The person's own devices: the only ones that may open a board from anywhere but this Mac
// itself (http_gate.ts), and so read it, draw, talk to its agents, and start, end and allow
// them. A device is paired once. The Mac mints a code (its stage's QR, or `yink pair`),
// good for a few minutes; the device trades it for a token it keeps, in a cookie and in its own
// storage. Only a digest of each token is kept here. An icon saved to the home
// screen keeps its own storage, apart from the browser it was saved from, so a code pairs a few
// times: the browser that opens it, and the icon that opens it again.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { assert, AssertionError } from '../shared/assert'
import type { DeviceStore } from './home_file'
import { time_real, type Time } from '../shared/time'
import { board_name_given, board_name_saved } from '../shared/board_session'
import { envelope_decode, envelope_encode, StorageError, type Disk } from './storage'

export const device_code_ms = 10 * 60_000
export const devices_max = 32
export const device_name_length_max = 24
// How often, at most, the time a device was last seen is written to the disk.
export const seen_keep_ms = 60 * 60_000
const codes_max = 4
export const code_pairs_max = 3
const token_pattern = /^[0-9a-f]{64}$/
const code_pattern = /^[0-9a-f]{32}$/
const id_pattern = /^[0-9a-f]{16}$/
const name_unknown = 'Device'

const digest = (token: string) => createHash('sha256').update(token).digest('hex')

// A device as it is kept: the digest of its token, a name for the person to tell it by, when it
// paired and when it last came in. Elapsed readings belong to this process alone.
type KeptDevice = { digest: string; name: string; paired_ms: number; seen_ms: number }
type Device = KeptDevice & { seen_elapsed_ms: number; kept_elapsed_ms: number }

// A device as the person is shown it. `id` is a digest of the token's digest, cut short: it
// names an entry, and is no part of any token nor of what the handshake server admits by.
export type DeviceListed = {
  id: string
  name: string
  paired_ms: number
  seen_ms: number
  this: boolean
}

export function device_id(token_digest: string): string {
  assert(token_pattern.test(token_digest), 'an id is made from a digest')
  const id = digest(`device:${token_digest}`).slice(0, 16)
  assert(id_pattern.test(id), 'an id is 64 bits of hex')
  return id
}

const time_valid = (ms: unknown): ms is number => Number.isSafeInteger(ms) && (ms as number) >= 0

// One device read from the disk. A registry written before devices had names is a list of
// digests alone: each opens as a device with no name of its own and no times.
export function device_read(item: unknown): KeptDevice | null {
  if (typeof item === 'string') {
    if (!token_pattern.test(item)) return null
    return { digest: item, name: name_unknown, paired_ms: 0, seen_ms: 0 }
  }

  if (typeof item !== 'object' || item === null) return null

  const { digest: kept, name, paired_ms, seen_ms } = item as Record<string, unknown>

  if (typeof kept !== 'string' || !token_pattern.test(kept)) return null
  if (typeof name !== 'string') return null
  if (!time_valid(paired_ms) || !time_valid(seen_ms)) return null

  const saved = board_name_saved(name, device_name_length_max)
  if (saved === null) return null
  const name_kept = saved === '' ? name_unknown : saved

  assert(name_kept.length > 0 && name_kept.length <= device_name_length_max, 'a name is short')
  return { digest: kept, name: name_kept, paired_ms, seen_ms }
}

// What the registry holds, or undefined when it is no JSON at all.
function json_read(payload: Uint8Array): unknown {
  assert(payload instanceof Uint8Array, 'a payload is bytes')
  try {
    return JSON.parse(new TextDecoder().decode(payload)) as unknown
  } catch {
    return undefined
  }
}

export function registry_read(bytes: Uint8Array): KeptDevice[] {
  const decoded = envelope_decode(bytes, 'devices')

  if (!decoded.ok) throw new StorageError('Invalid device registry. Restore it before serving.')

  const items = json_read(decoded.envelope.payload)

  if (!Array.isArray(items) || items.length > devices_max) {
    throw new StorageError('Invalid device registry. Restore it before serving.')
  }

  const devices = items.map(device_read).filter((device) => device !== null)

  const digests = new Set(devices.map((d) => d.digest))
  if (devices.length !== items.length || digests.size !== devices.length) {
    throw new StorageError('Invalid device registry. Restore it before serving.')
  }

  assert(digests.size === devices.length, 'each device once')
  assert(devices.length <= devices_max, 'the devices kept are few')
  return devices
}

export function registry_bytes(devices: readonly KeptDevice[]): Uint8Array {
  assert(devices.length <= devices_max, 'the devices kept are few')
  const kept = devices.map(({ digest, name, paired_ms, seen_ms }) => {
    assert(time_valid(paired_ms) && time_valid(seen_ms), 'stored device dates can be reopened')
    return { digest, name, paired_ms, seen_ms }
  })
  const payload = new TextEncoder().encode(JSON.stringify(kept))
  assert(payload.length > 0, 'a registry with no device is still a list')
  return envelope_encode({ kind: 'devices', label: '-', payload })
}

export class Devices {
  private readonly codes = new Map<string, { until_steady_ms: number; pairs: number }>()
  private readonly forgotten = new Set<string>()
  private listener: (() => void) | null = null

  private constructor(
    private readonly store: Disk | DeviceStore,
    readonly time: Time,
    private devices: readonly Device[],
  ) {}

  private static load(store: Disk | DeviceStore, time: Time): readonly Device[] {
    let devices: readonly KeptDevice[]
    if ('devices_list' in store) devices = store.devices_list()
    else {
      const bytes = store.read('devices.registry')
      devices = bytes === null ? [] : registry_read(bytes)
    }
    assert(devices.length <= devices_max, 'the store supplies at most one registry')
    // A restart loses the elapsed origin. Recover the remaining throttle once from the date.
    const wall = time.now_ms()
    const elapsed = time.elapsed_ms()
    const timed = devices.map((device) => {
      const age = Math.min(seen_keep_ms, Math.max(0, wall - device.seen_ms))
      const kept_elapsed_ms = elapsed - age
      return { ...device, seen_elapsed_ms: kept_elapsed_ms, kept_elapsed_ms }
    })
    assert(timed.every((d) => d.kept_elapsed_ms <= d.seen_elapsed_ms),
      'each pending sighting follows the last saved one')
    return timed
  }

  static open(store: Disk | DeviceStore, time: Time = time_real): Devices {
    return new Devices(store, time, Devices.load(store, time))
  }

  private write(devices: readonly Device[], change: (store: DeviceStore) => void): void {
    assert(devices.length <= devices_max, 'a write never needs to evict a device')
    assert(devices.every((d) => d.kept_elapsed_ms <= d.seen_elapsed_ms),
      'each pending sighting follows the last saved one')
    try {
      if ('devices_list' in this.store) change(this.store)
      else this.store.write_atomic('devices.registry', registry_bytes(devices))
    } catch (error) {
      const previous = this.devices
      this.devices = Devices.load(this.store, this.time).map((device) => {
        const old = previous.find((one) => one.digest === device.digest)
        if (!old) return device
        return {
          ...device,
          seen_ms: Math.max(device.seen_ms, old.seen_ms),
          seen_elapsed_ms: Math.max(device.seen_elapsed_ms, old.seen_elapsed_ms),
          kept_elapsed_ms: Math.max(device.kept_elapsed_ms, old.kept_elapsed_ms),
        }
      })
      throw error
    }
    for (const device of devices) device.kept_elapsed_ms = device.seen_elapsed_ms
  }

  // The device a token is kept for, or none. Every digest kept is compared, each in the same
  // time: how long it takes says nothing of which, if any, matched.
  private find(token: string | null): Device | null {
    assert(this.devices.length <= devices_max, 'the devices kept are few')

    if (token === null || !token_pattern.test(token)) return null

    const wanted = Buffer.from(digest(token), 'hex')
    assert(wanted.length === 32, 'a digest is 32 bytes')
    let found: Device | null = null
    for (const device of this.devices) {
      if (timingSafeEqual(Buffer.from(device.digest, 'hex'), wanted)) found = device
    }
    return found
  }

  private steady_now(): number {
    return this.time.steady_ms?.() ?? this.time.elapsed_ms()
  }

  // The same instant decides whether to advertise a code, spend it or free its place.
  private codes_sweep(): number {
    const steady = this.steady_now()
    assert(time_valid(steady), 'codes are swept at a whole elapsed millisecond')
    for (const [code, { until_steady_ms }] of this.codes) {
      assert(until_steady_ms <= steady + device_code_ms, 'a code cannot gain lifetime')
      if (until_steady_ms <= steady) this.codes.delete(code)
    }
    return steady
  }

  // A code for one device to pair with, until it is used or its minutes run out.
  code(): string {
    const steady = this.codes_sweep()
    if (this.codes.size >= codes_max) this.codes.delete(this.codes.keys().next().value!)

    const code = randomBytes(16).toString('hex')
    assert(!this.codes.has(code), 'a fresh code cannot restore a previous pairing budget')
    this.codes.set(code, { until_steady_ms: steady + device_code_ms, pairs: 0 })
    assert(this.codes.size <= codes_max, 'few codes wait at a time')
    this.listener?.()
    return code
  }

  // The token a device keeps, for a code still good; after its last pairing the code is spent.
  // It is named by a guess of what it is, until it names itself (`name`).
  pair(code: unknown, guess: string = name_unknown): string | null {
    if (typeof code !== 'string' || !code_pattern.test(code)) return null

    // Spend before enrolment. A failed disk write cannot restore a use.
    const at = this.codes_sweep()
    const minted = this.codes.get(code)
    if (!minted) return null
    assert(minted.until_steady_ms > at, 'only a live code can enrol a device')
    const pairs = ++minted.pairs
    assert(pairs > 0 && pairs <= code_pairs_max, 'a code pairs only a few times')
    if (pairs === code_pairs_max) this.codes.delete(code)
    assert(this.codes.has(code) === (pairs < code_pairs_max), 'only uses left keep a code')

    // A full list takes no one more: a device once put out the oldest to make room, and a
    // device let in could so put out all the others. One is forgotten first, by the person.
    if (this.devices.length >= devices_max) {
      if (pairs === code_pairs_max) this.listener?.()
      return null
    }

    const token = randomBytes(32).toString('hex')
    const name = board_name_given(guess, device_name_length_max) ?? name_unknown
    const at_ms = Math.floor(this.time.now_ms())
    const elapsed = this.time.elapsed_ms()
    const device = {
      digest: digest(token), name, paired_ms: at_ms, seen_ms: at_ms,
      seen_elapsed_ms: elapsed, kept_elapsed_ms: elapsed,
    }
    const devices = [...this.devices, device]
    assert(devices.length <= devices_max, 'the devices kept are few')
    this.write(devices, (store) => store.device_add(device, devices))
    this.devices = devices
    assert(this.paired(token), 'a paired device is known at once')
    this.listener?.()
    return token
  }

  // Withdraw the token and all pending codes together before notifying live connections.
  private withdraw(remaining: readonly Device[], removed?: Device) {
    assert(remaining.length <= this.devices.length, 'withdrawal adds no devices')
    assert(removed ? !remaining.includes(removed) : !remaining.length,
      'the new list omits every withdrawn device')
    const before = this.devices
    try {
      this.write(remaining, (store) => {
        if (!removed) return store.devices_clear()
        const forgotten = store.device_remove(removed.digest, remaining)
        assert(forgotten, 'only a kept device can be forgotten')
      })
    } catch (error) {
      const gone = removed
        ? !this.devices.some((device) => device.digest === removed.digest)
        : this.devices.length === 0
      if (gone) {
        for (const device of removed ? [removed] : before) {
          const id = device_id(device.digest)
          if (this.forgotten.size >= devices_max) {
            this.forgotten.delete(this.forgotten.values().next().value!)
          }
          this.forgotten.add(id)
        }
        this.codes.clear()
        this.listener?.()
      }
      throw error
    }
    this.devices = remaining
    this.codes.clear()
    assert(this.codes.size === 0, 'a forgotten device cannot use an old code')
    this.listener?.()
  }

  // Every device is forgotten: each must pair again. For a device lost, or one no longer trusted.
  forget_all(): void {
    assert(this.devices.length <= devices_max, 'the devices kept are few')
    assert(this.codes.size <= codes_max, 'the codes waiting are few')
    this.withdraw([])
  }

  // One device is forgotten, named by its id: its token opens nothing from now on, here or at
  // the handshake server. Whether there was such a device.
  forget_one(id: unknown): boolean {
    assert(this.devices.length <= devices_max, 'the devices kept are few')

    if (typeof id !== 'string' || !id_pattern.test(id)) return false
    if (this.forgotten.delete(id)) return true

    const removed = this.devices.find((device) => device_id(device.digest) === id)
    if (!removed) return false
    const devices = this.devices.filter((device) => device !== removed)

    assert(devices.length === this.devices.length - 1, 'an id names one device')
    this.withdraw(devices, removed)
    return true
  }

  // A device names itself: the token it shows picks the entry, so it can name no other.
  name(token: string | null, name: unknown): boolean {
    const device = this.find(token)
    const cleaned = board_name_given(name, device_name_length_max)

    if (device === null || cleaned === null) return false

    assert(cleaned.length > 0 && cleaned.length <= device_name_length_max, 'a name is short')
    const next = this.devices.map((d) => d === device ? { ...d, name: cleaned } : d)
    this.write(next, (store) => {
      const renamed = store.device_rename(device.digest, cleaned, next)
      assert(renamed, 'a named device was already paired')
    })
    this.devices = next
    assert(this.find(token)?.name === cleaned, 'a committed name is visible')
    return true
  }

  // The devices as the person is shown them, the newest paired first. `this` marks the one the
  // token shown belongs to. No digest and no token is among what is listed.
  list(token: string | null): DeviceListed[] {
    const own = this.find(token)
    const listed = this.devices.map((device, index) => {
      const { name, paired_ms, seen_ms } = device
      const shown = { id: device_id(device.digest), name, paired_ms, seen_ms, this: device === own }
      return { shown, index }
    })
    listed.sort((a, b) => b.shown.paired_ms - a.shown.paired_ms || b.index - a.index)
    assert(listed.length <= devices_max, 'the devices listed are few')
    assert(listed.filter(({ shown }) => shown.this).length <= 1, 'one device at most is this one')
    return listed.map(({ shown }) => shown)
  }

  // The id of the device a token is kept for: what its live connections are known by.
  id_of(token: string | null): string | null {
    const device = this.find(token)
    const id = device === null ? null : device_id(device.digest)
    assert(id === null || id_pattern.test(id), 'an id is 64 bits of hex')
    assert(id === null || token !== null, 'only a token shown has an id')
    return id
  }

  // Told whenever the devices or the codes change: the handshake server keeps the same list
  // (relay_client). What it returns ends the hearing, so the one that listened may stop and another
  // begin.
  on_change(listener: () => void): () => void {
    assert(this.listener === null, 'one listener hears the devices')
    this.listener = listener
    assert(this.listener === listener, 'the listener is kept')
    return () => {
      if (this.listener === listener) this.listener = null
    }
  }

  // The digests of the devices' tokens, and of the codes still good: whom the handshake server may
  // let in. Neither a token nor a code leaves this Mac; only their digests do.
  admitted(): { devices: string[]; codes: [string, number][] } {
    const steady = this.codes_sweep()
    const wall = Math.floor(this.time.now_ms())
    const codes: [string, number][] = []
    for (const [code, { until_steady_ms }] of this.codes) {
      const left = until_steady_ms - steady
      assert(left > 0 && left <= device_code_ms, 'only a live code is advertised')
      codes.push([digest(code), wall + left])
    }
    assert(codes.length <= codes_max, 'few codes wait at a time')
    return { devices: this.devices.map((device) => device.digest), codes }
  }

  // Whether a device is still kept, named by its id: what a live connection knows it by.
  kept(id: string): boolean {
    assert(id_pattern.test(id), 'a device is named by its id')
    const kept = this.devices.some((device) => device_id(device.digest) === id)
    assert(!kept || this.devices.length > 0, 'a kept device is among those kept')
    return kept
  }

  paired(token: string | null): boolean {
    const paired = this.find(token) !== null
    assert(!paired || token !== null, 'only a token shown is paired')
    assert(this.devices.length > 0 || !paired, 'no device is paired when none is kept')
    return paired
  }

  // Whether a token is paired, noting that its device came in now. The time is kept in memory
  // and written at most once an hour for each device: a crash may lose the last hour of it. A
  // disk that will not take it refuses no one.
  seen(token: string | null): boolean {
    const device = this.find(token)

    if (device === null) return false

    device.seen_ms = Math.max(device.seen_ms, Math.floor(this.time.now_ms()))
    const elapsed = this.time.elapsed_ms()
    assert(elapsed >= device.seen_elapsed_ms, 'a sighting follows the previous sighting')
    device.seen_elapsed_ms = elapsed

    if (device.seen_elapsed_ms - device.kept_elapsed_ms < seen_keep_ms) return true

    try {
      this.write(this.devices, (store) => {
        const seen = store.device_seen(device.digest, device.seen_ms, this.devices)
        assert(seen, 'only a paired device can be seen')
      })
    } catch (error) {
      if (error instanceof AssertionError) throw error

      const current = this.find(token) ?? device
      current.kept_elapsed_ms = current.seen_elapsed_ms
      device.kept_elapsed_ms = device.seen_elapsed_ms
    }

    assert(device.kept_elapsed_ms === device.seen_elapsed_ms, 'a time just kept is fresh')
    return true
  }
}
