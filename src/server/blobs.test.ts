// VoiceKeep.tla. Exercise the real Disk and VoiceKeep interfaces. Observe the rows from
// another connection, so a staged file or an uncommitted row cannot count as success.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { png_make, red } from '../../tests/picture_file'
import { sqlite_open } from '../runtime/sqlite'
import { video_unsent_ms_max } from '../shared/chat_video'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardPictures } from './board_pictures'
import { BoardVideos } from './board_videos'
import { disk_open, session_storage, type Disk } from './storage'
import { telemetry_day } from './telemetry_store'
import { VoiceKeep, voice_day_bytes_max, voice_days_kept, type VoiceNote } from './voice_keep'

const a = '14e353d61400000b'
const b = '14e353d61400000c'
const now = new VirtualTime().now_ms()
const png = png_make(2, 1, () => red)
const webm = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(60, 1)])
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const blob = (bytes: Uint8Array) => path.join(root, 'blobs', hash(bytes))
const voice = () => path.join(root, 'telemetry', 'voice')
const today = () => path.join(voice(), telemetry_day(now))
let root: string
let errors: string[]

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sealed-'))
  errors = []
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

function recording(session: string, audio: Buffer): VoiceNote {
  return {
    session, request_id: '01a2842e-0f13-7f76-89f9-0123456789ab', at_ms: now, audio,
    transcript: 'één',
    ref: { session, type: 'audio/webm', bytes: audio.length, sha256: hash(audio), seconds: 1 },
  }
}

function entry(n: VoiceNote) {
  const { at_ms: t, session, request_id, transcript, ref: { type, seconds, bytes, sha256 } } = n
  const file = `${request_id}-${sha256}.webm`
  const row = { t, session, request_id, file, type, seconds, bytes, sha256, transcript }
  const line = JSON.stringify(row) + '\n'
  return { file, line, charged: bytes + Buffer.byteLength(line) }
}

function keeper(at = now) {
  // The host supplies its data root. A standalone keeper still defaults to its own directory.
  const deps = {
    directory: voice(), blob_root: root, now_ms: () => at, log: (line: string) => errors.push(line),
  }
  return new VoiceKeep(deps)
}

async function offer(store: VoiceKeep, ...notes: VoiceNote[]) {
  for (const n of notes) expect(store.keep(n)).toBe(true)
  await store.settled()
  expect(errors).toEqual([])
}

function leave_room(bytes: number) {
  fs.mkdirSync(today(), { recursive: true })
  const file = path.join(today(), 'earlier.webm')
  fs.writeFileSync(file, '')
  fs.truncateSync(file, voice_day_bytes_max - bytes)
  return file
}

const first = recording(a, webm)
const second = recording(b, Buffer.concat([webm, Buffer.of(2)]))
const notes = () => path.join(today(), 'notes.jsonl')

for (const end of ['lost', 'cut']) {
  test(`two boards fill one day exactly after a ${end} line and repeated delivery`, async () => {
    const one = entry(first)
    const two = entry(second)
    leave_room(one.charged + two.charged)
    fs.writeFileSync(path.join(today(), one.file), first.audio)
    if (end === 'cut') fs.writeFileSync(notes(), one.line.slice(0, -2))

    await offer(keeper(), first, second, recording(a, Buffer.concat([webm, Buffer.of(3)])))
    await offer(keeper(), second, first)
    expect(fs.readFileSync(notes(), 'utf8')).toBe(one.line + two.line)
    for (const n of [first, second]) {
      expect(fs.readFileSync(path.join(today(), entry(n).file))).toEqual(Buffer.from(n.audio))
    }
  })
}

for (const operation of ['stat', 'readdir'] as const) {
  test(`day admission waits for a complete inventory (${operation})`, async () => {
    const file = leave_room(entry(first).charged)
    expect(entry(second).charged).toBe(entry(first).charged + 1)
    const store = keeper()
    const target = operation === 'stat' ? file : today()
    const failing = <T extends Function>(fn: T) => new Proxy(fn, {
      apply(read, receiver, args) {
        if (String(args[0]) === target) {
          return Promise.reject(Object.assign(new Error('I/O'), { code: 'EIO' }))
        }
        return Reflect.apply(read, receiver, args)
      },
    })
    const { stat, readdir } = fs.promises
    const fault = operation === 'stat'
      ? spyOn(fs.promises, 'stat').mockImplementation(failing(stat))
      : spyOn(fs.promises, 'readdir').mockImplementation(failing(readdir))
    try {
      expect(store.keep(second)).toBe(true)
      await store.settled()
    } finally {
      fault.mockRestore()
    }
    expect(fs.readdirSync(today())).toEqual(['earlier.webm'])
    expect(fs.existsSync(blob(second.audio))).toBe(false)
    expect(errors).toHaveLength(1)
    errors = []
    await offer(store, second, first)
    expect(fs.readFileSync(notes(), 'utf8')).toBe(entry(first).line)
    expect(fs.statSync(file).size + entry(first).charged).toBe(voice_day_bytes_max)
  })
}

async function send(disk: Disk, bytes = webm, at = now) {
  const upload = await disk.video_upload(at)
  try {
    await upload.write(bytes.subarray(0, 7))
    await upload.write(bytes.subarray(7))
    await upload.keep(hash(bytes), at)
  } catch (error) {
    await upload.discard()
    throw error
  }
}

async function read(disk: Disk, bytes = webm) {
  const kept = await disk.video_blob(hash(bytes))
  expect(kept?.size).toBe(bytes.length)
  expect(Buffer.from(await kept!.arrayBuffer())).toEqual(bytes)
}

function index() {
  const file = path.join(root, 'blobs.sqlite')
  expect(fs.existsSync(file), 'board media has a committed index').toBe(true)
  return sqlite_open(file)
}

function rows() {
  const db = index()
  try {
    return db.prepare('SELECT session, kind, sha256, bytes FROM media ORDER BY session, kind').all()
  } finally {
    db.close()
  }
}

const picture = { kind: 'picture', sha256: hash(png), bytes: png.length }
const video = { kind: 'video', sha256: hash(webm), bytes: webm.length }
const details = { hash: picture.sha256, width: 2, height: 1, bytes: png.length }

function same_file(bytes: Buffer, name: string) {
  const file = blob(bytes)
  expect(fs.existsSync(file), 'whole bytes are published under their digest').toBe(true)
  expect(fs.readFileSync(file)).toEqual(Buffer.from(bytes))
  const { dev, ino } = fs.statSync(file)
  expect(fs.statSync(name)).toMatchObject({ dev, ino })
}

test('a partial cannot be served or charged, and discard releases it', async () => {
  const disk = disk_open(root)
  const upload = await disk.video_upload(now)
  try {
    await upload.write(webm.subarray(0, 7))
    expect(disk.video_info(video.sha256)).toBeNull()
    expect(await disk.video_blob(video.sha256)).toBeNull()
    expect(new BoardVideos(disk, new VirtualTime(), () => new Set()).bytes_kept()).toBe(0)
    expect(fs.existsSync(blob(webm))).toBe(false)
  } finally {
    await upload.discard()
  }
  expect(disk.video_files()).toEqual([])
})

function legacy() {
  for (const [folder, bytes] of [['pictures', png], ['videos', webm]] as const) {
    const file = path.join(root, folder, hash(bytes))
    fs.mkdirSync(path.dirname(file))
    fs.writeFileSync(file, bytes)
    fs.utimesSync(file, now / 1000, now / 1000)
  }
}

test('old pictures, videos and their remaining grace survive reopening', async () => {
  legacy()
  for (let i = 0; i < 2; i++) {
    const disk = disk_open(root)
    const pictures = BoardPictures.open(disk)
    expect(pictures.info(picture.sha256)).toEqual(details)
    expect(Buffer.from(pictures.read(picture.sha256)!)).toEqual(png)
    expect(disk.video_info(video.sha256)?.modified_ms).toBe(now)
    await read(disk)
  }
})

test('legacy files acquire one row each and share the store with new uploads', async () => {
  legacy()
  const disk = disk_open(root)
  expect(disk.picture_hashes()).toEqual([picture.sha256])
  await read(disk)
  const expected = [{ session: 'default', ...picture }, { session: 'default', ...video }]
  expect(rows()).toEqual(expected)
  same_file(png, path.join(root, 'pictures', picture.sha256))
  same_file(webm, path.join(root, 'videos', video.sha256))
  await send(disk)
  expect(BoardPictures.open(disk).put(png)).toEqual(details)
  expect(rows()).toEqual(expected)
})

test('pictures and videos keep one row per board through retry, release and deletion', async () => {
  const storage = session_storage(root)
  const disk = storage.disk_board(a)
  const other = storage.disk_board(b)
  const pictures = BoardPictures.open(disk)
  expect(pictures.put(png)).toEqual(details)
  expect(pictures.put(png)).toEqual(details)
  await send(disk)
  await send(disk)
  expect(other.picture_read(picture.sha256)).toBeNull()
  expect(await other.video_blob(video.sha256)).toBeNull()
  expect(BoardPictures.open(other).put(png)).toEqual(details)
  await send(other)
  const expected = [a, b].flatMap(session => [{ session, ...picture }, { session, ...video }])
  expect(rows()).toEqual(expected)
  for (const id of [a, b]) {
    const folder = path.join(root, 'sessions', id)
    same_file(png, path.join(folder, 'pictures', picture.sha256))
    same_file(webm, path.join(folder, 'videos', video.sha256))
  }
  storage.disk_remove(a)
  expect(rows()).toEqual([{ session: b, ...picture }, { session: b, ...video }])
  const reopened = storage.disk_board(b)
  await read(reopened)
  expect(BoardPictures.open(reopened).keep(new Set())).toBe(1)
  expect(fs.existsSync(blob(png))).toBe(false)
  reopened.video_remove(video.sha256)
  expect(rows()).toEqual([])
  expect(fs.existsSync(blob(webm))).toBe(false)
})

test('a previously indexed sound joins the host store without another charge', async () => {
  const log = (line: string) => errors.push(line)
  await offer(new VoiceKeep({ directory: voice(), now_ms: () => now, log }), first)
  expect(fs.readFileSync(path.join(voice(), 'blobs', video.sha256))).toEqual(webm)
  await offer(keeper(), first)
  expect(fs.readFileSync(notes(), 'utf8')).toBe(entry(first).line)
  same_file(webm, path.join(today(), entry(first).file))
  const disk = disk_open(root)
  expect(await disk.video_blob(video.sha256)).toBeNull()
  await send(disk)
  disk.video_remove(video.sha256)
  same_file(webm, path.join(today(), entry(first).file))
})

test('one sound and two boards release identical bytes independently', async () => {
  const storage = session_storage(root)
  const left = storage.disk_board(a)
  const right = storage.disk_board(b)
  await offer(keeper(), first)
  await send(left)
  await send(right)
  const shown = path.join(today(), entry(first).file)
  same_file(webm, shown)
  left.video_remove(video.sha256)
  same_file(webm, shown)
  const later = now + voice_days_kept * 86_400_000
  await offer(keeper(later), { ...second, at_ms: later })
  expect(fs.existsSync(shown)).toBe(false)
  same_file(webm, path.join(root, 'sessions', b, 'videos', video.sha256))
  await read(right)
  storage.disk_remove(b)
  expect(fs.existsSync(blob(webm))).toBe(false)
  expect(fs.readFileSync(blob(second.audio))).toEqual(Buffer.from(second.audio))
})

test('retry renews only its board’s grace, and a named video survives the sweep', async () => {
  const time = new VirtualTime()
  const storage = session_storage(root)
  const left = storage.disk_board(a)
  const right = storage.disk_board(b)
  const named = new Set<string>()
  const videos = new BoardVideos(left, time, () => named)
  const other = new BoardVideos(right, time, () => new Set())
  await send(left)
  await send(right)
  await send(left, webm, now + 1000)
  expect(videos.bytes_kept()).toBe(webm.length)
  time.run_next(now + video_unsent_ms_max)
  expect(other.sweep()).toBe(1)
  expect(videos.sweep()).toBe(0)
  named.add(video.sha256)
  time.run_next(time.now_ms() + 1000)
  expect(videos.sweep()).toBe(0)
  await read(left)
  named.clear()
  expect(videos.sweep()).toBe(1)
  expect(videos.bytes_kept()).toBe(0)
})

for (const kind of ['picture', 'video']) {
  test(`${kind} publishes whole before insert and retries after rollback`, async () => {
    const disk = disk_open(root)
    const seed = png_make(1, 1, () => red)
    const pictures = BoardPictures.open(disk)
    pictures.put(seed)
    const bytes = kind === 'picture' ? png : webm
    const put = async (target: Disk) => {
      if (kind === 'picture') expect(BoardPictures.open(target).put(png)).toEqual(details)
      else await send(target)
    }
    const db = index()
    const staged: Buffer[] = []
    function observe<T>(move: (from: fs.PathLike, to: fs.PathLike) => T) {
      return (from: fs.PathLike, to: fs.PathLike) => {
        if (to === blob(bytes) && from !== to) staged.push(fs.readFileSync(from))
        return move(from, to)
      }
    }
    const { renameSync, linkSync, promises: { rename, link } } = fs
    const moves = [
      spyOn(fs, 'renameSync').mockImplementation(observe(renameSync)),
      spyOn(fs, 'linkSync').mockImplementation(observe(linkSync)),
      spyOn(fs.promises, 'rename').mockImplementation(observe(rename)),
      spyOn(fs.promises, 'link').mockImplementation(observe(link)),
    ]
    try {
      db.exec(`CREATE TRIGGER stop BEFORE INSERT ON media
               BEGIN SELECT RAISE(ABORT, 'stop the write'); END`)
      await expect(put(disk)).rejects.toThrow()
      expect(staged).toEqual([bytes])
      expect(rows()).toEqual([{
        session: 'default', kind: 'picture', sha256: hash(seed), bytes: seed.length,
      }])
      expect(disk.picture_read(picture.sha256)).toBeNull()
      expect(await disk.video_blob(video.sha256)).toBeNull()
      db.exec('DROP TRIGGER stop')
    } finally {
      for (const move of moves) move.mockRestore()
      db.close()
    }
    const reopened = disk_open(root)
    expect(reopened.picture_hashes()).toEqual([hash(seed)])
    expect(reopened.video_files()).toEqual([])
    expect(fs.existsSync(blob(bytes))).toBe(false)
    await put(reopened)
    await put(reopened)
    expect(fs.readFileSync(blob(bytes))).toEqual(bytes)
    expect(rows().filter(r => r.sha256 === hash(bytes))).toEqual([
      { session: 'default', ...(kind === 'picture' ? picture : video) },
    ])
  })
}

test('opening collects loose bytes and leaves a live upload alone', async () => {
  const disk = disk_open(root)
  expect(BoardPictures.open(disk).put(png)).toEqual(details)
  const upload = await disk.video_upload(now)
  let kept = false
  try {
    await upload.write(webm)
    const lost = Buffer.concat([webm, Buffer.of(3)])
    fs.mkdirSync(path.dirname(blob(lost)), { recursive: true })
    fs.writeFileSync(blob(lost), lost)
    fs.linkSync(blob(lost), path.join(root, 'videos', hash(lost)))
    const reopened = disk_open(root)
    expect(reopened.picture_hashes()).toEqual([picture.sha256])
    expect(reopened.video_info(hash(lost))).toBeNull()
    expect(fs.existsSync(blob(lost))).toBe(false)
    expect(fs.existsSync(path.join(root, 'videos', hash(lost)))).toBe(false)
    await upload.keep(video.sha256, now)
    kept = true
    await read(reopened)
  } finally {
    if (!kept) await upload.discard()
  }
})

test('blob store marks a root used and default removal preserves other owners', async () => {
  const storage = session_storage(root)
  expect(storage.root_unused()).toBe(true)
  const home = disk_open(root)
  home.board_active?.(true)
  try {
    expect(BoardPictures.open(home).put(png)).toEqual(details)
    await send(home)
    expect(storage.root_unused()).toBe(false)
    await offer(keeper(), first)
    const other = storage.disk_board(b)
    expect(BoardPictures.open(other).put(png)).toEqual(details)
  } finally {
    home.board_active?.(false)
  }
  storage.disk_remove('default')
  expect(rows()).toEqual([{ session: b, ...picture }])
  same_file(png, path.join(root, 'sessions', b, 'pictures', picture.sha256))
  same_file(webm, path.join(today(), entry(first).file))
})
