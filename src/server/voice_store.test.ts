import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sqlite_open } from '../runtime/sqlite'
import { voice_bytes_max } from '../shared/chat_voice'
import { telemetry_day } from './telemetry_store'
import {
  VoiceKeep,
  type VoiceNote,
  voice_day_bytes_max,
  voice_days_kept,
  voice_kept_bytes_max,
  voice_prune,
  voice_queued_bytes_max,
} from './voice_keep'

const now = new Date(2026, 11, 17, 12).getTime()
const day_ms = 24 * 60 * 60 * 1000
const mib = 1024 * 1024
const other = '14e353d61400000c'
let directory: string
let errors: string[]
const log = (line: string) => errors.push(line)
const start = (at = now) => new VoiceKeep({ directory, now_ms: () => at, log })
const folder = (at = now) => path.join(directory, telemetry_day(at))
const notes = (at = now) => path.join(folder(at), 'notes.jsonl')
const blob = (n: VoiceNote) => path.join(directory, 'blobs', n.ref.sha256)

beforeEach(() => {
  directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-store-')))
  errors = []
})
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }))

function note(id: number, bytes = 64, at_ms = now, session = '14e353d61400000b'): VoiceNote {
  const audio = new Uint8Array(bytes)
  audio.set([0x1a, 0x45, 0xdf, 0xa3])
  new DataView(audio.buffer).setUint32(4, id)
  const sha256 = createHash('sha256').update(audio).digest('hex')
  const request_id = '01a2842e-0f13-7f76-89f9-' + id.toString(16).padStart(12, '0')
  return {
    session, request_id, at_ms, audio, page: 'page:one', transcript: 'één',
    ref: { session, type: 'audio/webm', seconds: 2.5, bytes, sha256 },
  }
}

async function offer(store: VoiceKeep, ...batch: VoiceNote[]) {
  for (const n of batch) expect(store.keep(n)).toBe(true)
  await store.settled()
  expect(errors).toEqual([])
}

function entry(n: VoiceNote) {
  const { session, request_id, page, transcript, at_ms: t } = n
  const { sha256, type, seconds, bytes } = n.ref
  const file = `${request_id}-${sha256}.webm`
  return { t, session, request_id, page, file, type, seconds, bytes, sha256, transcript }
}

const text = (n: VoiceNote) => JSON.stringify(entry(n)) + '\n'
const charge = (n: VoiceNote) => n.ref.bytes + Buffer.byteLength(text(n))

function legacy(n: VoiceNote, line = text(n)) {
  fs.mkdirSync(folder(n.at_ms), { recursive: true })
  const file = path.join(folder(n.at_ms), entry(n).file)
  fs.writeFileSync(file, n.audio.subarray(0, 12))
  fs.truncateSync(file, n.ref.bytes)
  fs.appendFileSync(notes(n.at_ms), line)
}

function fill(at: number, bytes: number) {
  const overhead = Buffer.byteLength(text(note(0, voice_bytes_max, at)))
  const count = Math.ceil(bytes / voice_bytes_max)
  for (let i = 0; i < count; i++) {
    const id = 10000 + ((now - at) / day_ms) * 1000 + i
    const n = note(id, Math.floor(bytes / (count - i)) - overhead, at)
    legacy(n)
    bytes -= charge(n)
  }
  expect(bytes).toBe(0)
}

function check_last(...expected: VoiceNote[]) {
  const lines = fs.readFileSync(notes(), 'utf8').trimEnd().split('\n').map(s => JSON.parse(s))
  expect(lines.slice(-expected.length)).toEqual(expected.map(entry))
  for (const n of expected) {
    expect(lines.filter(row => row.sha256 === n.ref.sha256)).toHaveLength(1)
    expect(fs.readFileSync(path.join(folder(), entry(n).file))).toEqual(Buffer.from(n.audio))
  }
}

test('two boards reuse one request id and replay both recordings after restart', async () => {
  const a = note(1)
  const b = { ...note(2, 64, now, other), request_id: a.request_id }
  await offer(start(), a, b)
  await offer(start(), b, a)
  check_last(a, b)
})

test('all boards share the exact queue limit and regain the space after settlement', async () => {
  const store = start()
  const next = note(1, 12, now, other)
  let room = voice_queued_bytes_max
  for (let id = 2; room > 0; id++) {
    const n = note(id, Math.min(voice_bytes_max, room))
    expect(store.keep(n)).toBe(true)
    room -= n.ref.bytes
  }
  expect(store.keep(next)).toBe(false)
  await store.settled()
  await offer(store, next)
  check_last(next)
}, 30000)

test('one reservation for today survives restart, then the oldest day makes room', async () => {
  expect([voice_days_kept, voice_kept_bytes_max, voice_day_bytes_max, voice_queued_bytes_max])
    .toEqual([14, 512 * mib, 128 * mib, 32 * mib])
  for (const age of [3, 2, 1]) fill(now - age * day_ms, 120 * mib)
  fill(now, 32 * mib)
  await offer(start(), note(1))
  await offer(start(), note(2))
  for (const age of [3, 2, 1, 0]) expect(fs.existsSync(notes(now - age * day_ms))).toBe(true)
  await offer(start(now + day_ms), note(3, 64, now + day_ms))
  expect(fs.existsSync(notes(now - 3 * day_ms))).toBe(false)
  for (const age of [2, 1, 0]) expect(fs.existsSync(notes(now - age * day_ms))).toBe(true)
  check_last(note(1), note(2))
}, 30000)

for (const end of ['missing', 'cut']) {
  test(`a retry with a ${end} line and the next recording spend the day exactly once`, async () => {
    const retry = { ...note(1, 8192), transcript: 'é'.repeat(1500) }
    const next = note(2, 4096)
    fill(now, voice_day_bytes_max - charge(retry) - charge(next))
    legacy(retry, end === 'missing' ? '' : text(retry).slice(0, -2))
    const store = start()
    await offer(store, retry, next, note(3))
    check_last(retry, next)
    await offer(start(), next, retry, note(4))
    check_last(retry, next)
  }, 30000)
}

test('the first decision after opening uses only complete entries', async () => {
  const next = note(1, 4096)
  const part = { ...note(2), transcript: 'x'.repeat(2048) }
  fill(now, voice_day_bytes_max - charge(next) - part.ref.bytes)
  legacy(part, text(part).slice(0, -2))
  await offer(start(), next)
  check_last(next)
}, 30000)

test('a batch of fresh keys and replays reads the old entries only at opening', async () => {
  const first = Array.from({ length: 128 }, (_, i) => note(i, 12))
  for (const n of first) legacy(n)
  const store = start()
  await offer(store, first[0]!)
  const rest = first.slice(1).flatMap((n, i) => [n, note(128 + i, 12)])
  const parse = spyOn(JSON, 'parse')
  try {
    await offer(store, ...rest)
    expect(parse.mock.calls.length).toBeLessThanOrEqual(rest.length)
  } finally {
    parse.mockRestore()
  }
  expect(fs.readFileSync(notes(), 'utf8').trimEnd().split('\n')).toHaveLength(255)
})

function index() {
  const file = path.join(directory, 'notes.sqlite')
  expect(fs.existsSync(file), 'the Mac has a SQLite voice index').toBe(true)
  return sqlite_open(file)
}

function check_index(...expected: VoiceNote[]) {
  const db = index()
  try {
    const rows: Record<string, unknown>[] = db.prepare(`
      SELECT day, t, session, request_id, page, type, seconds, bytes, sha256, transcript, charged
      FROM notes
    `).all()
    expect(rows).toHaveLength(expected.length)
    for (const n of expected) {
      const { file, ...fields } = entry(n)
      expect(rows).toContainEqual({ ...fields, day: telemetry_day(n.at_ms), charged: charge(n) })
      expect(fs.readFileSync(blob(n))).toEqual(Buffer.from(n.audio))
    }
  } finally {
    db.close()
  }
}

test('a sound without a line still counts when the next line is one byte over', async () => {
  const bare = note(1)
  const fits = note(2)
  const over = note(3, fits.ref.bytes + 1)
  expect(charge(over)).toBe(charge(fits) + 1)
  fs.mkdirSync(folder())
  const sound = path.join(folder(), entry(bare).file)
  fs.writeFileSync(sound, bare.audio)
  const filler = path.join(folder(), 'filler.webm')
  const size = voice_day_bytes_max - bare.ref.bytes - charge(fits)
  fs.writeFileSync(filler, '')
  fs.truncateSync(filler, size)

  const store = start()
  await offer(store, over)
  expect(fs.readdirSync(folder()).sort()).toEqual([entry(bare).file, 'filler.webm'])
  expect(fs.existsSync(blob(over))).toBe(false)
  await offer(store, fits)
  await offer(start(), note(4))
  check_index(fits)
  expect(fs.readFileSync(notes(), 'utf8')).toBe(text(fits))
  expect(fs.readFileSync(sound)).toEqual(Buffer.from(bare.audio))
  expect(fs.statSync(filler).size).toBe(size)
})

test('a failed read leaves the old notes intact for the next recording', async () => {
  const older = note(1, 64, now - day_ms)
  const whole = note(2)
  const part = note(3)
  const failed = note(4)
  const next = note(5)
  const tail = text(part).slice(0, -2)
  legacy(older)
  legacy(whole)
  legacy(part, tail)

  const store = start()
  const readFile = fs.promises.readFile.bind(fs.promises)
  const read = spyOn(fs.promises, 'readFile').mockImplementation(((file: string, ...rest: []) => {
    if (String(file) === notes()) {
      return Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
    }
    return readFile(file, ...rest)
  }) as typeof fs.promises.readFile)
  try {
    expect(store.keep(failed)).toBe(true)
    await store.settled()
  } finally {
    read.mockRestore()
  }
  expect(errors).toHaveLength(1)
  expect(fs.existsSync(blob(failed))).toBe(false)
  expect(fs.existsSync(`${blob(failed)}.part`)).toBe(false)
  expect(fs.existsSync(path.join(folder(), entry(failed).file))).toBe(false)
  expect(fs.readFileSync(notes(), 'utf8')).toBe(text(whole) + tail)
  expect(fs.readFileSync(notes(older.at_ms), 'utf8')).toBe(text(older))
  for (const n of [older, whole, part]) {
    const sound = path.join(folder(n.at_ms), entry(n).file)
    expect(fs.readFileSync(sound)).toEqual(Buffer.from(n.audio))
  }
  if (fs.existsSync(path.join(directory, 'notes.sqlite'))) {
    const db = index()
    try {
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'notes'").get()) {
        expect(db.prepare('SELECT * FROM notes').all()).toEqual([])
      }
    } finally {
      db.close()
    }
  }

  errors = []
  await offer(store, next)
  expect(fs.readFileSync(notes(), 'utf8')).toBe(text(whole) + text(next))
  check_last(whole, next)
  check_index(older, whole, next)
})

test('one indexed row per sound across import, restart and next-day replay', async () => {
  const a = note(1, 64, now - day_ms)
  const b = { ...note(2, 64, now, other), request_id: a.request_id }
  const retry = note(3)
  legacy(a, text(a).trimEnd())
  legacy(retry, text(retry).slice(0, -2))
  await offer(start(), b)
  check_index(a, b)
  fs.rmSync(notes(a.at_ms), { force: true })
  await offer(start(), a, b)
  check_index(a, b)
  await offer(start(now + day_ms), a, b)
  check_index(a, b)
  const db = index()
  try {
    const plan = db.prepare('EXPLAIN QUERY PLAN SELECT 1 FROM notes WHERE sha256 = ?')
    expect(plan.get(a.ref.sha256)?.detail).toContain('SEARCH')
  } finally {
    db.close()
  }
  const later = { ...retry, at_ms: now + day_ms }
  await offer(start(later.at_ms), later)
  check_index(a, b, later)
})

test('publish whole sound before the insert, roll back on failure, then retry once', async () => {
  const a = note(1)
  const b = note(2)
  const store = start()
  await offer(store, a)
  const db = index()
  const staged: Buffer[] = []
  function observe<T>(move: (from: fs.PathLike, to: fs.PathLike) => T) {
    return (from: fs.PathLike, to: fs.PathLike) => {
      if (from !== to && to === blob(b)) staged.push(fs.readFileSync(from))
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
    db.exec(`CREATE TRIGGER stop AFTER INSERT ON notes
             BEGIN SELECT RAISE(ABORT, 'stop the write'); END`)
    expect(store.keep(b)).toBe(true)
    await store.settled()
    expect(errors).toHaveLength(1)
    const published = moves.flatMap(move => move.mock.calls)
      .filter(([from, to]) => from !== to && to === blob(b))
    expect(published).toHaveLength(1)
    expect(staged).toEqual([Buffer.from(b.audio)])
    check_index(a)
    db.exec('DROP TRIGGER stop')
  } finally {
    for (const move of moves) move.mockRestore()
    db.close()
  }
  errors = []
  await offer(start(), b)
  await offer(start(), b)
  check_index(a, b)
})

test('pruning collects loose blobs and releases exactly the expired day', async () => {
  const oldest = now - (voice_days_kept - 1) * day_ms
  const a = note(1, 64, oldest)
  const b = note(2)
  const loose = note(3)
  await offer(start(oldest), a)
  await offer(start(), b)
  fs.mkdirSync(path.dirname(blob(loose)), { recursive: true })
  fs.writeFileSync(blob(loose), loose.audio)
  await voice_prune(directory, telemetry_day(now), log)
  expect(fs.existsSync(blob(loose))).toBe(false)
  check_index(a, b)
  await voice_prune(directory, telemetry_day(now + day_ms), log)
  expect(fs.existsSync(blob(a))).toBe(false)
  check_index(b)
  expect(errors).toEqual([])
})

test('unversioned voice index migrates and newer layouts are refused untouched', async () => {
  const first = note(1)
  const second = note(2)
  await offer(start(), first)
  const file = path.join(directory, 'notes.sqlite')

  const db = sqlite_open(file)
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA user_version = 0;')
  } finally {
    db.close()
  }

  await offer(start(), first, second)
  check_index(first, second)
  const upgraded = sqlite_open(file)
  try {
    expect(upgraded.prepare('PRAGMA user_version').get()?.user_version).toBe(1)
  } finally {
    upgraded.close()
  }

  const newer_dir = path.join(directory, 'newer-voice')
  fs.mkdirSync(newer_dir)
  const newer_file = path.join(newer_dir, 'notes.sqlite')
  const future = sqlite_open(newer_file)
  future.exec('CREATE TABLE future (id INTEGER PRIMARY KEY); PRAGMA user_version = 2;')
  future.close()
  const before = fs.readFileSync(newer_file)
  const newer_errors: string[] = []
  const keep = new VoiceKeep({
    directory: newer_dir,
    now_ms: () => now,
    log: (line) => newer_errors.push(line),
  })
  expect(keep.keep(note(3))).toBe(true)
  await keep.settled()
  expect(newer_errors).toHaveLength(1)
  expect(fs.readFileSync(newer_file)).toEqual(before)
})

test('a complete standalone recording migrates over a damaged blob owned by a board', async () => {
  const root = directory
  const voice = path.join(root, 'telemetry', 'voice')
  const first = note(1)
  const audio = first.audio
  const hash = first.ref.sha256
  const standalone = new VoiceKeep({
    directory: voice, now_ms: () => now, log: () => undefined,
  })
  expect(standalone.keep(first)).toBe(true)
  await standalone.settled()

  fs.mkdirSync(path.join(root, 'blobs'), { recursive: true })
  const damaged = Buffer.from(audio)
  damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1
  fs.writeFileSync(path.join(root, 'blobs', hash), damaged)
  const media = sqlite_open(path.join(root, 'blobs.sqlite'))
  try {
    media.exec(`CREATE TABLE media (
      session TEXT NOT NULL, kind TEXT NOT NULL, sha256 TEXT NOT NULL,
      bytes INTEGER NOT NULL, modified_ms INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (session, kind, sha256)
    )`)
    media.prepare(
      'INSERT INTO media (session, kind, sha256, bytes, modified_ms) VALUES (?,?,?,?,?)',
    ).run('default', 'video', hash, audio.length, now)
  } finally {
    media.close()
  }

  const host = new VoiceKeep({
    directory: voice, blob_root: root, now_ms: () => now, log: () => undefined,
  })
  expect(host.keep(note(2))).toBe(true)
  await host.settled()
  expect(fs.readFileSync(path.join(root, 'blobs', hash))).toEqual(Buffer.from(audio))
  const db = sqlite_open(path.join(root, 'blobs.sqlite'))
  try {
    expect(db.prepare('SELECT 1 FROM notes WHERE sha256 = ?').get(hash)).not.toBeNull()
  } finally {
    db.close()
  }
})
