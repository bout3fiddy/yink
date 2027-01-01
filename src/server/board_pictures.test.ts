import { expect, test } from 'bun:test'
import { png_make, red } from '../../tests/picture_file'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry, board_idle_close_ms } from './board_registry'

const hour_ms = 60 * 60 * 1000
const picture = (shade: number) =>
  png_make(3, 2, () => [shade % 256, Math.floor(shade / 256), red[2]])

test('an unshown picture keeps its day across idle close and wall step', () => {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  try {
    const made = registry.create('A long-running board')
    if (made.kind !== 'created') throw new Error(made.kind)
    const session = made.session.id
    time.advance(25 * hour_ms)
    const opened = registry.board(session)
    if (opened.kind !== 'board') throw new Error(opened.kind)
    const kept = opened.board.picture_put(picture(1), null)
    if (typeof kept === 'string') throw new Error(kept)
    time.advance(board_idle_close_ms)
    expect(registry.boards_close_idle()).toEqual([])
    expect(registry.board_open(session)).toBeNull()
    time.wall_step(24 * hour_ms + 1)
    const reopened = registry.board(session)
    if (reopened.kind !== 'board') throw new Error(reopened.kind)
    expect(reopened.board.picture_info(kept.hash)).not.toBeNull()
    expect(reopened.board.picture_kept(kept.hash)).toBe(true)
    time.advance(24 * hour_ms)
    expect(registry.boards_close_idle()).toEqual([])
    expect(registry.board_open(session)).toBeNull()
    time.wall_step(-24 * hour_ms - 1)
    const later = registry.board(session)
    if (later.kind !== 'board') throw new Error(later.kind)
    expect(later.board.picture_info(kept.hash)).toBeNull()
  } finally {
    registry.destroy()
  }
})

test('a picture dropped unconfirmed is written again when it is put back', async () => {
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { BoardPictures } = await import('./board_pictures')
  const { StorageError } = await import('./storage')
  const disk = new SimulatedDisk()
  const remove = disk.picture_remove.bind(disk)
  let fail_next = false

  disk.picture_remove = (hash) => {
    remove(hash)
    if (fail_next) {
      fail_next = false
      throw new StorageError('directory sync failed')
    }
  }
  const pictures = BoardPictures.open(disk)
  const first = pictures.put(picture(0))
  const second = pictures.put(picture(1))
  if (typeof first === 'string' || typeof second === 'string') throw new Error('refused')

  fail_next = true
  expect(() => pictures.keep(new Set([first.hash]))).toThrow(StorageError)
  expect(pictures.info(second.hash)).toBeNull()
  expect(pictures.put(picture(1))).toEqual(second)
  expect(disk.picture_hashes()).toContain(second.hash)
  expect(Buffer.from(pictures.read(second.hash)!)).toEqual(picture(1))
})

test('an unconfirmed picture write cannot let later puts overfill the board', async () => {
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { BoardPictures } = await import('./board_pictures')
  const { StorageError } = await import('./storage')
  const { pictures_count_max } = await import('../shared/board_picture')
  const shade = (n: number) => png_make(3, 2, () => [n % 256, Math.floor(n / 256), red[2]])

  const disk = new SimulatedDisk()
  const write = disk.picture_write.bind(disk)
  let fail_next = false
  disk.picture_write = (hash: string, bytes: Uint8Array) => {
    write(hash, bytes)
    if (fail_next) {
      fail_next = false
      throw new StorageError('directory sync failed')
    }
  }
  const pictures = BoardPictures.open(disk)
  expect(typeof pictures.put(shade(0))).toBe('object')
  fail_next = true
  expect(() => pictures.put(shade(1))).toThrow(StorageError)
  for (let n = 2; n <= pictures_count_max; n++) {
    expect(typeof pictures.put(shade(n))).toBe('object')
  }
  expect(disk.picture_hashes()).toHaveLength(pictures_count_max)
  expect(() => BoardPictures.open(disk)).not.toThrow()

  const flaky = new SimulatedDisk()
  const read = flaky.picture_read.bind(flaky)
  const remove = flaky.picture_remove.bind(flaky)
  let read_failed = false
  let remove_failed = false
  flaky.picture_read = (hash: string) => {
    if (read_failed) {
      read_failed = false
      throw new StorageError('read failed')
    }
    return read(hash)
  }
  flaky.picture_remove = (hash: string) => {
    if (remove_failed) {
      remove_failed = false
      throw new StorageError('removal failed')
    }
    remove(hash)
  }
  const second = BoardPictures.open(flaky)
  expect(typeof second.put(shade(0))).toBe('object')
  const write_flaky = flaky.picture_write.bind(flaky)
  flaky.picture_write = (hash: string, bytes: Uint8Array) => {
    write_flaky(hash, bytes)
    remove_failed = true
    read_failed = true
    throw new StorageError('directory sync failed')
  }
  expect(() => second.put(shade(1))).toThrow(StorageError)
  flaky.picture_write = write_flaky
  expect(typeof second.put(shade(1))).toBe('object')
  for (let n = 2; n < pictures_count_max; n++) {
    expect(typeof second.put(shade(n))).toBe('object')
  }
  expect(second.put(shade(pictures_count_max))).toBe('full')
  expect(() => BoardPictures.open(flaky)).not.toThrow()
})

test('an expired picture is collected after a cold board reopen', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { BoardPictures } = await import('./board_pictures')
  const { picture_ages_forget, session_storage } = await import('./storage')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'picture-cold-'))
  const session = '14e353d61400000b'
  const time = new VirtualTime()
  const disk = session_storage(root).disk_board(session)

  try {
    const pictures = BoardPictures.open(disk, time)
    const first = pictures.put(picture(1), time.now_ms())
    if (typeof first === 'string') throw new Error(first)
    expect(pictures.unexpired().has(first.hash)).toBe(true)
    time.wall_step(25 * hour_ms)
    picture_ages_forget(disk.board_directory!())
    const cold = BoardPictures.open(disk, time)
    expect(cold.unexpired().has(first.hash)).toBe(false)
    expect(cold.keep(new Set())).toBe(1)
    expect(cold.info(first.hash)).toBeNull()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('queued conversions stay within the copy memory budget', async () => {
  const { PictureCopies, copies_kept_bytes_max } = await import('./picture_copies')
  const input_bytes = 4 * 1024 * 1024
  const inputs_max = Math.ceil((copies_kept_bytes_max * 2) / input_bytes)
  const copies = new PictureCopies()
  const png = new Uint8Array(input_bytes)
  const read = () => png
  const pending = Array.from({ length: inputs_max }, (_, index) => {
    const hash = index.toString(16).padStart(64, '0')
    return copies.copy(hash, 64, read)
  })
  const results = await Promise.all(pending)
  expect(results).toContain('busy')
})

test('putting a known picture again repairs its damaged blob and mirror', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { BoardPictures, sha256 } = await import('./board_pictures')
  const { session_storage } = await import('./storage')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'picture-kept-repair-')))
  const session = '14e353d61400000b'
  try {
    const bytes = png_make(4, 3, () => red)
    const disk = session_storage(root).disk_board(session)
    const pictures = BoardPictures.open(disk)
    const kept = pictures.put(bytes)
    if (typeof kept === 'string') throw new Error(kept)
    const hash = sha256(bytes)
    const blob = path.join(root, 'blobs', hash)
    const mirror = path.join(root, 'sessions', session, 'pictures', hash)
    expect(fs.statSync(blob).ino).toBe(fs.statSync(mirror).ino)
    const damaged = Buffer.from(bytes)
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1
    fs.writeFileSync(blob, damaged)
    expect(pictures.put(bytes)).toMatchObject({ hash, bytes: bytes.length })
    expect(fs.readFileSync(blob)).toEqual(bytes)
    expect(fs.readFileSync(mirror)).toEqual(bytes)

    fs.rmSync(mirror)
    fs.writeFileSync(mirror, damaged)
    expect(pictures.put(bytes)).toMatchObject({ hash, bytes: bytes.length })
    expect(fs.readFileSync(mirror)).toEqual(bytes)
    expect(fs.statSync(mirror).ino).toBe(fs.statSync(blob).ino)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a picture put again keeps its whole day on a host up more than a day', async () => {
  const { SimulatedDisk } = await import('../simulation/simulated_disk')
  const { BoardPictures } = await import('./board_pictures')
  const { time_real } = await import('../shared/time')
  const disk = new SimulatedDisk()
  const time = { ...time_real, steady_ms: () => 25 * 60 * 60 * 1000 }
  const pictures = BoardPictures.open(disk, time)
  const bytes = picture(1)
  const first = pictures.put(bytes, time.now_ms())
  if (typeof first === 'string') throw new Error(first)
  expect(pictures.unexpired().has(first.hash)).toBe(true)
  const again = pictures.put(bytes, time.now_ms())
  if (typeof again === 'string') throw new Error(again)
  expect(pictures.unexpired().has(first.hash)).toBe(true)
  const reopened = BoardPictures.open(disk, time)
  expect(reopened.unexpired().has(first.hash)).toBe(true)
})
