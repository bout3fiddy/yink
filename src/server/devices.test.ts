import { createHash } from 'node:crypto'
import { expect, test } from 'bun:test'
import { frame, frame_decode } from '../shared/relay_frames'
import { VirtualTime } from '../simulation/virtual_time'
import { SimulatedDisk } from '../simulation/simulated_disk'
import {
  code_pairs_max,
  device_code_ms,
  device_id,
  device_name_length_max,
  Devices,
  devices_max,
  seen_keep_ms,
} from './devices'
import { RelayClient } from './relay_client'
import { envelope_decode, envelope_encode, StorageError } from './storage'

const sha = (text: string) => createHash('sha256').update(text).digest('hex')

function registry_write(disk: SimulatedDisk, value: unknown): void {
  const payload = new TextEncoder().encode(JSON.stringify(value))
  disk.write_atomic('devices.registry', envelope_encode({ kind: 'devices', label: '-', payload }))
}

function registry_read(disk: SimulatedDisk): unknown {
  const decoded = envelope_decode(disk.read('devices.registry')!, 'devices')
  if (!decoded.ok) throw new Error('The registry does not open.')
  return JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
}

function registry_timed(disk = new SimulatedDisk()) {
  const time = new VirtualTime()
  time.wall_step(-time.now_ms())
  const devices = Devices.open(disk, time)
  const at_ms = (date: number) => {
    time.advance(Math.max(0, date - time.elapsed_ms()))
    time.wall_step(date - time.now_ms())
    return devices
  }
  return { devices, at_ms }
}

function pair(devices: Devices, name?: string): string {
  const token = devices.pair(devices.code(), name)
  if (token === null) throw new Error('Could not pair.')
  return token
}

test('a registry of bare digests, as an older Mac wrote it, still opens', () => {
  const disk = new SimulatedDisk()
  const old = 'ab'.repeat(32)
  registry_write(disk, [sha(old), sha('cd'.repeat(32))])
  const { devices, at_ms } = registry_timed(disk)

  expect(devices.paired(old)).toBe(true)
  expect(devices.list(old)).toEqual([
    { id: device_id(sha('cd'.repeat(32))), name: 'Device', paired_ms: 0, seen_ms: 0, this: false },
    { id: device_id(sha(old)), name: 'Device', paired_ms: 0, seen_ms: 0, this: true },
  ])

  const token = pair(at_ms(5000), 'iPad')
  const kept = registry_read(disk) as Record<string, unknown>[]
  expect(kept.map((device) => Object.keys(device))).toEqual(
    Array(3).fill(['digest', 'name', 'paired_ms', 'seen_ms']),
  )
  expect(kept[2]).toEqual({ digest: sha(token), name: 'iPad', paired_ms: 5000, seen_ms: 5000 })
  const again = Devices.open(disk)
  expect(again.paired(old) && again.paired(token)).toBe(true)
  expect(again.list(token)[0]).toMatchObject({ name: 'iPad', paired_ms: 5000, this: true })
})

test('a registry that is damaged, or holds what no Mac wrote, is refused', () => {
  const good = { digest: sha('a'), name: 'iPad', paired_ms: 1, seen_ms: 2 }
  for (const bad of [
    { devices: [] },
    ['not a digest'],
    [{ ...good, digest: 'zz' }],
    [{ ...good, name: 'x'.repeat(device_name_length_max + 1) }],
    [{ ...good, name: ' padded ' }],
    [{ ...good, name: 'two\nlines' }],
    [{ ...good, name: 7 }],
    [{ ...good, name: null }],
    [good, good],
    [{ ...good, paired_ms: -1 }],
    [{ ...good, seen_ms: 1.5 }],
    [{ ...good, seen_ms: '2' }],
    [null],
    Array.from({ length: devices_max + 1 }, (_, index) => sha(`${index}`)),
  ]) {
    const disk = new SimulatedDisk()
    registry_write(disk, bad)
    expect(() => Devices.open(disk)).toThrow(StorageError)
  }

  const torn = new SimulatedDisk()
  const payload = new TextEncoder().encode('[{"digest":')
  torn.write_atomic('devices.registry', envelope_encode({ kind: 'devices', label: '-', payload }))
  expect(() => Devices.open(torn)).toThrow(StorageError)

  const disk = new SimulatedDisk()
  registry_write(disk, [good])
  expect(Devices.open(disk).list(null)).toHaveLength(1)
})

test('a name is bounded and cleaned, and a device names only itself', () => {
  const disk = new SimulatedDisk()
  const { devices, at_ms } = registry_timed(disk)
  const first = pair(at_ms(1000), 'x'.repeat(device_name_length_max + 1))
  const second = pair(at_ms(2000), 'iPhone')
  const names = () => devices.list(first).map((device) => device.name)

  expect(names()).toEqual(['iPhone', 'Device'])

  expect(devices.name(first, '  Kitchen   iPad ')).toBe(true)
  expect(names()).toEqual(['iPhone', 'Kitchen iPad'])
  expect(devices.name(first, 'x'.repeat(device_name_length_max))).toBe(true)

  const long = 'x'.repeat(device_name_length_max + 1)
  for (const bad of [long, '', '   ', 'a\nb', 'a\u0000b', 7, null]) {
    expect(devices.name(first, bad)).toBe(false)
  }
  expect(names()).toEqual(['iPhone', 'x'.repeat(device_name_length_max)])

  const id = devices.list(second)[0]!.id
  for (const shown of [null, 'f'.repeat(64), id, id.repeat(4), sha(second)]) {
    expect(devices.name(shown, 'Mine now')).toBe(false)
  }
  expect(names()).toEqual(['iPhone', 'x'.repeat(device_name_length_max)])
  expect(Devices.open(disk).list(null).map((device) => device.name)).toEqual(names())
})

test('the list is newest first, marks this device, and holds nothing to come in with', () => {
  const { devices, at_ms } = registry_timed()
  const tokens = [pair(at_ms(1000), 'iPad'), pair(at_ms(3000), 'Mac'), pair(at_ms(2000))]
  const listed = devices.list(tokens[0]!)

  expect(listed.map((device) => [device.name, device.paired_ms, device.this])).toEqual([
    ['Mac', 3000, false],
    ['Device', 2000, false],
    ['iPad', 1000, true],
  ])
  expect(devices.list(null).some((device) => device.this)).toBe(false)
  expect(devices.list('f'.repeat(64)).some((device) => device.this)).toBe(false)
  expect(new Set(listed.map((device) => device.id)).size).toBe(3)

  const text = JSON.stringify(listed)
  for (const token of tokens) {
    const id = devices.id_of(token)!
    expect(id).toMatch(/^[0-9a-f]{16}$/)
    expect(id).toBe(device_id(sha(token)))
    expect(token.includes(id) || sha(token).includes(id)).toBe(false)
    expect(text.includes(token) || text.includes(sha(token))).toBe(false)
    for (const shown of [id, id.repeat(4), device_id(sha(token)).padEnd(64, '0')]) {
      expect(devices.paired(shown)).toBe(false)
      expect(at_ms(4000).seen(shown)).toBe(false)
    }
    expect(at_ms(4000).admitted().devices).not.toContain(id)
  }
  expect(devices.id_of(null)).toBeNull()
  expect(devices.id_of('f'.repeat(64))).toBeNull()
})

test('one device forgotten is refused at once; the others stay, and the disk agrees', () => {
  const disk = new SimulatedDisk()
  const { devices, at_ms } = registry_timed(disk)
  const tokens = [pair(at_ms(1000)), pair(at_ms(2000)), pair(at_ms(3000))]
  const [kept, gone, other] = tokens as [string, string, string]
  const id = devices.id_of(gone)!
  let told = 0
  devices.on_change(() => (told += 1))

  for (const bad of [null, 7, '', 'zz', gone, sha(gone), id.slice(1), `${id}0`, '0'.repeat(16)]) {
    expect(devices.forget_one(bad)).toBe(false)
  }
  expect(told).toBe(0)
  expect(devices.list(null)).toHaveLength(3)

  expect(devices.forget_one(id)).toBe(true)
  expect(told).toBe(1)
  expect(devices.paired(gone)).toBe(false)
  expect(at_ms(4000).seen(gone)).toBe(false)
  expect(devices.id_of(gone)).toBeNull()
  expect(devices.paired(kept) && devices.paired(other)).toBe(true)
  expect(devices.list(kept).map((device) => device.id)).toEqual([
    devices.id_of(other)!,
    devices.id_of(kept)!,
  ])
  expect(at_ms(4000).admitted().devices).toEqual([sha(kept), sha(other)])
  expect(devices.forget_one(id)).toBe(false)
  expect(told).toBe(1)

  const again = Devices.open(disk)
  expect(again.paired(gone)).toBe(false)
  expect(again.paired(kept) && again.paired(other)).toBe(true)

  expect(devices.forget_one(devices.id_of(kept)!)).toBe(true)
  expect(devices.forget_one(devices.id_of(other)!)).toBe(true)
  expect(at_ms(4000).admitted().devices).toEqual([])
  expect(Devices.open(disk).list(null)).toEqual([])
})

test('when a device was last seen is kept in memory, and on the disk once an hour', () => {
  const disk = new SimulatedDisk()
  const { devices, at_ms } = registry_timed(disk)
  const token = pair(at_ms(1000))
  const other = pair(at_ms(1000))
  let writes = 0
  const write = disk.write_atomic.bind(disk)
  disk.write_atomic = (name, bytes) => {
    writes += 1
    write(name, bytes)
  }
  const seen_ms = (from: Devices) => from.list(token).find((device) => device.this)!.seen_ms

  expect(devices.paired(token)).toBe(true)
  expect(seen_ms(devices)).toBe(1000)
  expect(at_ms(5000).seen('f'.repeat(64))).toBe(false)
  for (const at of [2000, 1000 + seen_keep_ms - 1]) expect(at_ms(at).seen(token)).toBe(true)
  expect(seen_ms(devices)).toBe(1000 + seen_keep_ms - 1)
  expect(writes).toBe(0)
  expect(seen_ms(Devices.open(disk))).toBe(1000)

  expect(at_ms(1000 + seen_keep_ms).seen(token)).toBe(true)
  expect(writes).toBe(1)
  expect(seen_ms(Devices.open(disk))).toBe(1000 + seen_keep_ms)
  for (let at = 1; at < 100; at += 1) at_ms(1000 + seen_keep_ms + at).seen(token)
  expect(writes).toBe(1)

  at_ms(500).seen(token)
  expect(seen_ms(devices)).toBe(1000 + seen_keep_ms + 99)
  expect(devices.list(other).find((device) => device.this)!.seen_ms).toBe(1000)

  disk.write_atomic = () => {
    writes += 1
    throw new Error('disk full')
  }
  const late = 1000 + 3 * seen_keep_ms
  expect(at_ms(late).seen(token)).toBe(true)
  expect(at_ms(late + 1).seen(token)).toBe(true)
  expect(writes).toBe(2)
  expect(at_ms(late + seen_keep_ms).seen(token)).toBe(true)
  expect(writes).toBe(3)
})

test('the limits on codes and on devices are as they were', () => {
  const { devices, at_ms } = registry_timed()
  const codes = [1, 2, 3, 4, 5].map((at) => at_ms(at).code())

  expect(at_ms(10).admitted().codes).toHaveLength(4)
  expect(at_ms(10).pair(codes[0])).toBeNull()

  for (let pairs = 0; pairs < code_pairs_max; pairs += 1) {
    expect(at_ms(10).pair(codes[1])).toMatch(/^[0-9a-f]{64}$/)
  }
  expect(at_ms(10).pair(codes[1])).toBeNull()
  expect(at_ms(3 + device_code_ms - 1).pair(codes[2])).not.toBeNull()
  expect(at_ms(3 + device_code_ms).pair(codes[2])).toBeNull()
  expect(at_ms(4 + device_code_ms).pair(codes[3])).toBeNull()

  const first = pair(at_ms(20))
  while (devices.list(null).length < devices_max) pair(at_ms(21))
  const code = at_ms(100).code()
  expect(at_ms(100).pair(code)).toBeNull()
  expect(devices.list(null)).toHaveLength(devices_max)
  expect(devices.paired(first)).toBe(true)
  expect(devices.forget_one(devices.list(first).find((device) => device.this)!.id)).toBe(true)
  expect(at_ms(101).pair(devices.code())).not.toBeNull()
})

test('the handshake server hears one device forgotten, and is sent only digests', () => {
  const sent: Uint8Array[] = []
  const socket = {
    readyState: 0,
    binaryType: 'blob',
    send: (bytes: Uint8Array) => sent.push(bytes),
    close: () => undefined,
    onopen: null as null | (() => void),
  }
  const { devices, at_ms } = registry_timed()
  const kept = pair(at_ms(1000), 'iPad')
  const gone = pair(at_ms(2000), 'iPhone')
  at_ms(3000)
  let changes = 0
  const unlisten = devices.on_change(() => (changes += 1))
  const client = new RelayClient({
    handshake_url: 'wss://handshake.example/.relay/mac',
    secret: 'a'.repeat(64),
    local: 'http://127.0.0.1:1',
    time: devices.time,
    app: { id: 'e'.repeat(64), generation: null },
    log: () => undefined,
    connect: () => socket as unknown as WebSocket,
  })
  socket.readyState = WebSocket.OPEN
  socket.onopen!()

  expect(devices.admitted().devices).toEqual([sha(kept), sha(gone)])
  expect(sent.map((bytes) => (frame_decode(bytes) as { type: number }).type)).toEqual([frame.app])
  expect(devices.forget_one(devices.id_of(gone)!)).toBe(true)
  expect(changes).toBe(1)
  expect(devices.admitted().devices).toEqual([sha(kept)])
  expect(devices.paired(gone)).toBe(false)
  expect(sent).toHaveLength(1)
  const told = JSON.stringify(devices.admitted()) + sent.map((b) => JSON.stringify(frame_decode(b)))
  expect(told.includes(kept) || told.includes(gone) || told.includes('iPad')).toBe(false)

  expect(devices.name(kept, 'Kitchen iPad')).toBe(true)
  expect(changes).toBe(1)
  expect(sent).toHaveLength(1)
  unlisten()
  client.stop()
})

test('a forgotten device does not come back with a code it made before', () => {
  const { devices, at_ms } = registry_timed()
  const owner = pair(at_ms(1))
  const intruder = pair(at_ms(2))
  const kept = at_ms(3).code()
  expect(at_ms(4).admitted().codes.length).toBeGreaterThan(0)

  expect(devices.forget_one(devices.list(intruder).find((device) => device.this)!.id)).toBe(true)
  expect(at_ms(4).admitted().codes).toEqual([])
  expect(at_ms(4).pair(kept)).toBeNull()
  expect(devices.paired(intruder)).toBe(false)
  expect(devices.paired(owner)).toBe(true)
})

test('a code that has ended stays ended', () => {
  const { at_ms } = registry_timed()
  const code = at_ms(1_000_000).code()
  expect(at_ms(1_000_000 + device_code_ms).admitted().codes).toEqual([])
  expect(at_ms(1_000_000 - 60_000).pair(code)).toBeNull()
  expect(at_ms(1_000_000 - 60_000).admitted().codes).toEqual([])
})

test('a name given now holds no half a sign, while a stored one keeps it', () => {
  const disk = new SimulatedDisk()
  const { devices, at_ms } = registry_timed(disk)
  const half = 'Kitchen\ud800iPad'
  const token = pair(at_ms(1000), half)
  const this_name = () => devices.list(token).find((device) => device.this)!.name

  expect(this_name()).toBe('Device')
  expect(devices.name(token, `${half}\ud83d`)).toBe(false)
  expect(devices.name(token, '   ')).toBe(false)
  expect(this_name()).toBe('Device')
  expect(devices.name(token, 'Plan \u{1f469}\u200d\u{1f4bb}')).toBe(true)
  expect(this_name()).toBe('Plan \u{1f469}\u200d\u{1f4bb}')
  expect(Devices.open(disk).list(token).find((device) => device.this)!.name).toBe(this_name())

  const held = new SimulatedDisk()
  registry_write(held, [{ digest: sha('b'.repeat(64)), name: half, paired_ms: 500, seen_ms: 500 }])
  expect(Devices.open(held).list(null).map((device) => device.name)).toEqual([half])
})

test('a saved device name with a refused sign opens, its name repaired', () => {
  const disk = new SimulatedDisk()
  registry_write(disk, [
    { digest: sha('b'.repeat(64)), name: 'Kitchen\u200fiPad', paired_ms: 500, seen_ms: 500 },
    { digest: sha('c'.repeat(64)), name: 'Tag\u{e0041}', paired_ms: 600, seen_ms: 600 },
    { digest: sha('d'.repeat(64)), name: '\u200b', paired_ms: 700, seen_ms: 700 },
  ])
  let names: string[] | null = null
  try {
    names = Devices.open(disk).list(null).map((device) => device.name)
  } catch {
    names = null
  }
  expect(names).toEqual(['Device', 'Tag', 'KitcheniPad'])
})

import { spyOn } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { disk_open } from './storage'

test('a failed directory sync does not bring a forgotten device back', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'devices-forget-sync-'))
  const sync = fs.fsyncSync.bind(fs)
  let failing: ReturnType<typeof spyOn> | null = null
  const fail_directory_sync = () => spyOn(fs, 'fsyncSync').mockImplementation(
    (fd: number, ...rest: unknown[]) => {
      if (fs.fstatSync(fd).isDirectory()) throw new Error('EIO')
      return (sync as (fd: number, ...rest: unknown[]) => number)(fd, ...rest)
    },
  )
  try {
    const disk = disk_open(directory)
    const time = new VirtualTime()
    const devices = Devices.open(disk, time)
    const gone = pair(devices, 'Phone')
    const kept = pair(devices, 'Laptop')
    const gone_id = devices.id_of(gone)!

    failing = fail_directory_sync()
    expect(() => devices.forget_one(gone_id)).toThrow()
    failing.mockRestore()
    failing = null

    expect(devices.paired(gone)).toBe(false)
    expect(devices.paired(kept)).toBe(true)
    expect(devices.admitted().devices).toEqual([sha(kept)])
    expect(devices.forget_one(gone_id)).toBe(true)
    expect(devices.forget_one(gone_id)).toBe(false)
    expect(devices.pair(devices.code(), 'Tablet')).not.toBeNull()
    const reopened = Devices.open(disk)
    expect(reopened.paired(gone)).toBe(false)
    expect(reopened.paired(kept)).toBe(true)

    failing = fail_directory_sync()
    expect(() => devices.forget_all()).toThrow()
    failing.mockRestore()
    failing = null

    expect(() => devices.forget_all()).not.toThrow()
    expect(devices.admitted().devices).toEqual([])
    expect(devices.list(null)).toEqual([])
    expect(Devices.open(disk).list(null)).toEqual([])
  } finally {
    if (failing !== null) failing.mockRestore()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('an old saved device name that was only refused signs opens as Device', () => {
  const disk = new SimulatedDisk()
  registry_write(disk, [
    { digest: sha('a'.repeat(64)), name: 'iPad', paired_ms: 1000, seen_ms: 1000 },
    { digest: sha('b'.repeat(64)), name: '\u200f', paired_ms: 2000, seen_ms: 2000 },
    { digest: sha('c'.repeat(64)), name: '\u{e0001}', paired_ms: 3000, seen_ms: 3000 },
    { digest: sha('d'.repeat(64)), name: '\udb40\u200f\udc00', paired_ms: 4000, seen_ms: 4000 },
  ])
  let names: string[] | null = null
  try {
    names = Devices.open(disk).list(null).map((device) => device.name)
  } catch {
    names = null
  }
  expect(names).toEqual(['Device', 'Device', 'Device', 'iPad'])

  for (const name of [' \u200f ', `${' '.repeat(100)}\u200f`, `${'a'.repeat(25)}\u200f`]) {
    const damaged = new SimulatedDisk()
    registry_write(damaged, [{ digest: sha('e'.repeat(64)), name, paired_ms: 10, seen_ms: 10 }])
    expect(() => Devices.open(damaged)).toThrow(StorageError)
  }
})

test('a refused pairing at the device limit spends a use of the code', () => {
  const { devices, at_ms } = registry_timed()
  while (devices.list(null).length < devices_max - 2) pair(at_ms(10))
  const code = at_ms(20).code()
  expect(at_ms(20).pair(code)).not.toBeNull()
  expect(at_ms(20).pair(code)).not.toBeNull()
  expect(devices.list(null)).toHaveLength(devices_max)
  expect(at_ms(20).pair(code)).toBeNull()
  expect(at_ms(20).admitted().codes.some(([digest]) => digest === sha(code))).toBe(false)
})

test('an expired pairing code swept by pair or admitted tells the listener', () => {
  const { devices, at_ms } = registry_timed()
  const first = at_ms(1000).code()
  let changes = 0
  devices.on_change(() => (changes += 1))

  expect(at_ms(1000 + device_code_ms).pair(first)).toBeNull()
  expect(changes).toBe(1)
  expect(devices.admitted().codes).toEqual([])
  expect(changes).toBe(1)

  at_ms(1000 + device_code_ms + 10).code()
  expect(changes).toBe(2)
  expect(at_ms(1000 + 2 * device_code_ms + 10).admitted().codes).toEqual([])
  expect(changes).toBe(3)

  const last = at_ms(1000 + 3 * device_code_ms).code()
  expect(changes).toBe(4)
  expect(at_ms(1000 + 4 * device_code_ms).admitted().codes).toEqual([])
  expect(changes).toBe(5)
  expect(devices.pair(last)).toBeNull()
  expect(changes).toBe(5)
})

test('a failed pairing write still tells the listener of an expired code', () => {
  const disk = new SimulatedDisk()
  const { devices, at_ms } = registry_timed(disk)
  const old = at_ms(1000).code()
  const live = at_ms(1000 + device_code_ms - 1).code()
  let changes = 0
  devices.on_change(() => (changes += 1))
  const write = disk.write_atomic.bind(disk)
  disk.write_atomic = () => {
    throw new Error('disk full')
  }

  expect(() => at_ms(1000 + device_code_ms).pair(live)).toThrow('disk full')
  expect(old).not.toBe(live)
  expect(changes).toBe(1)
  expect(devices.admitted().codes).toHaveLength(1)
  expect(changes).toBe(1)

  disk.write_atomic = write
  expect(at_ms(1000 + device_code_ms).pair(live)).toMatch(/^[0-9a-f]{64}$/)
  expect(changes).toBe(2)
})

test('a pairing whose directory sync fails returns the token for the saved device', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'devices-pair-sync-'))
  try {
    const disk = disk_open(directory)
    const devices = Devices.open(disk, new VirtualTime())
    const code = devices.code()
    const sync = fs.fsyncSync.bind(fs)
    const failing = spyOn(fs, 'fsyncSync').mockImplementation(
      (fd: number, ...rest: unknown[]) => {
        if (fs.fstatSync(fd).isDirectory()) {
          const error = new Error('EIO') as NodeJS.ErrnoException
          error.code = 'EIO'
          throw error
        }
        return (sync as (fd: number, ...rest: unknown[]) => number)(fd, ...rest)
      },
    )
    let token: string | null = null
    let threw = false
    try {
      token = devices.pair(code, 'Phone')
    } catch {
      threw = true
    } finally {
      failing.mockRestore()
    }
    expect(threw).toBe(false)
    expect(token).toEqual(expect.any(String))
    expect(devices.list(token).some((device) => device.name === 'Phone' && device.this)).toBe(true)
    expect(Devices.open(disk).list(token).some((device) => device.name === 'Phone')).toBe(true)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('naming a paired device while a directory sync fails still succeeds', () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'devices-name-sync-')))
  let failing: ReturnType<typeof spyOn> | null = null
  try {
    const disk = disk_open(directory)
    const devices = Devices.open(disk, new VirtualTime())
    const token = pair(devices, 'Phone')
    const sync = fs.fsyncSync.bind(fs)
    failing = spyOn(fs, 'fsyncSync').mockImplementation(
      (fd: number, ...rest: unknown[]) => {
        if (fs.fstatSync(fd).isDirectory()) {
          throw Object.assign(new Error('EIO'), { code: 'EIO' })
        }
        return (sync as (fd: number, ...rest: unknown[]) => number)(fd, ...rest)
      },
    )
    let named: boolean | null = null
    try {
      named = devices.name(token, 'Tablet')
    } catch {
      named = null
    } finally {
      failing.mockRestore()
      failing = null
    }
    expect(devices.list(token).map((one) => one.name)).toEqual(['Tablet'])
    expect(Devices.open(disk).list(token).map((one) => one.name)).toEqual(['Tablet'])
    expect(named).toBe(true)
  } finally {
    if (failing !== null) failing.mockRestore()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
