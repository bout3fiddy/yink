import { expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { blob_files } from './storage'
import { telemetry_day } from './telemetry_store'
import {
  VoiceKeep,
  voice_day_bytes_max,
  voice_days_kept,
  voice_kept_bytes_max,
  voice_prune,
  type VoiceNote,
} from './voice_keep'

const folder = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-keep-')))
const now = new Date(2026, 11, 17, 12).getTime()
const day_ms = 24 * 60 * 60 * 1000

function note(sha: string, bytes = 64) {
  return {
    session: '14e353d61400000b',
    request_id: `01a2842e-0f13-7f76-89f9-${sha.slice(0, 12)}`,
    page: 'page:one',
    at_ms: now,
    ref: {
      session: '14e353d61400000b', type: 'audio/webm' as const,
      seconds: 2.5, bytes, sha256: sha
    },
    audio: new Uint8Array(bytes).fill(7),
  }
}

test('a recording is kept beside a line that names it, once', async () => {
  const directory = folder()
  const keep = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
  const sha = 'a'.repeat(64)
  expect(keep.keep(note(sha))).toBe(true)
  expect(keep.keep(note(sha))).toBe(false)
  await keep.settled()
  const day = path.join(directory, telemetry_day(now))
  const lines = fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8').trim().split('\n')
  expect(lines).toHaveLength(1)
  const line = JSON.parse(lines[0]!)
  expect(line).toMatchObject({ request_id: note(sha).request_id, page: 'page:one', seconds: 2.5 })
  expect(fs.statSync(path.join(day, line.file)).size).toBe(64)
})

test('a recording sent again after a restart is kept once', async () => {
  const directory = folder()
  const sha = 'd'.repeat(64)
  const started_and_sent = async () => {
    const keep = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
    expect(keep.keep(note(sha))).toBe(true)
    await keep.settled()
  }
  await started_and_sent()
  await started_and_sent()
  const day = path.join(directory, telemetry_day(now))
  const lines = fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8').trim().split('\n')
  expect(lines).toHaveLength(1)
})

test('a recording sent again after a restart is kept once, though a read failed', async () => {
  const directory = folder()
  const sha = 'e'.repeat(64)
  const first = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
  expect(first.keep(note(sha))).toBe(true)
  await first.settled()
  const notes = path.join(directory, telemetry_day(now), 'notes.jsonl')
  const read = fs.promises.readFile.bind(fs.promises)
  let reads = 0
  const failing = spyOn(fs.promises, 'readFile').mockImplementation(((file: string, ...rest: []) =>
    String(file) === notes && ++reads === 1
      ? Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
      : read(file, ...rest)) as typeof fs.promises.readFile)
  try {
    const restarted = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
    expect(restarted.keep(note(sha))).toBe(true)
    await restarted.settled()
  } finally {
    failing.mockRestore()
  }
  expect(fs.readFileSync(notes, 'utf8').trim().split('\n')).toHaveLength(1)
})

test('a recording sent again after its write failed is kept', async () => {
  const directory = folder()
  const first = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
  expect(first.keep(note('a'.repeat(64)))).toBe(true)
  await first.settled()
  const notes = path.join(directory, telemetry_day(now), 'notes.jsonl')
  const read = fs.promises.readFile.bind(fs.promises)
  let reads = 0
  const failing = spyOn(fs.promises, 'readFile').mockImplementation(((file: string, ...rest: []) =>
    String(file) === notes && ++reads === 1
      ? Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
      : read(file, ...rest)) as typeof fs.promises.readFile)
  const errors: string[] = []
  const log = (line: string) => errors.push(line)
  const restarted = new VoiceKeep({ directory, now_ms: () => now, log })
  try {
    expect(restarted.keep(note('b'.repeat(64)))).toBe(true)
    await restarted.settled()
    expect(errors).toHaveLength(1)
  } finally {
    failing.mockRestore()
  }
  expect(restarted.keep(note('b'.repeat(64)))).toBe(true)
  await restarted.settled()
  const lines = fs.readFileSync(notes, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  expect(lines.map((line) => line.sha256)).toEqual(['a'.repeat(64), 'b'.repeat(64)])
})

test('a recording sent again mid-write is kept when that write fails', async () => {
  const directory = folder()
  const sha = 'b'.repeat(64)
  const notes = path.join(directory, telemetry_day(now), 'notes.jsonl')
  const read = fs.promises.readFile.bind(fs.promises)
  let fail!: (error: Error) => void
  let reads = 0
  const held = new Promise<string>((_, reject) => { fail = reject })
  const failing = spyOn(fs.promises, 'readFile').mockImplementation(((file: string, ...rest: []) =>
    String(file) === notes && ++reads === 1
      ? held
      : read(file, ...rest)) as typeof fs.promises.readFile)
  const errors: string[] = []
  const keep = new VoiceKeep({ directory, now_ms: () => now, log: (line) => errors.push(line) })
  try {
    expect(keep.keep(note(sha))).toBe(true)
    while (reads === 0) await new Promise((resolve) => setTimeout(resolve, 0))
    expect(keep.keep(note(sha))).toBe(false)
    fail(Object.assign(new Error('EIO'), { code: 'EIO' }))
    await keep.settled()
    await keep.settled()
    expect(errors).toHaveLength(1)
  } finally {
    failing.mockRestore()
  }
  const lines = fs.readFileSync(notes, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  expect(lines.map((line) => line.sha256)).toEqual([sha])
})

test('a recording sent again twice mid-write is kept when two writes fail', async () => {
  const directory = folder()
  const sha = 'c'.repeat(64)
  const notes = path.join(directory, telemetry_day(now), 'notes.jsonl')
  const read = fs.promises.readFile.bind(fs.promises)
  const eio = () => Object.assign(new Error('EIO'), { code: 'EIO' })
  let fail!: (error: Error) => void
  let reads = 0
  const held = new Promise<string>((_, reject) => { fail = reject })
  const failing = spyOn(fs.promises, 'readFile').mockImplementation(((file: string, ...rest: []) =>
    String(file) !== notes ? read(file, ...rest)
      : ++reads === 1 ? held
      : reads === 2 ? Promise.reject(eio())
      : read(file, ...rest)) as typeof fs.promises.readFile)
  const keep = new VoiceKeep({ directory, now_ms: () => now, log: () => {} })
  try {
    expect(keep.keep(note(sha))).toBe(true)
    while (reads === 0) await new Promise((resolve) => setTimeout(resolve, 0))
    expect(keep.keep(note(sha))).toBe(false)
    expect(keep.keep(note(sha))).toBe(false)
    fail(eio())
    for (let at = 0; at < 4; at += 1) await keep.settled()
  } finally {
    failing.mockRestore()
  }
  const lines = fs.readFileSync(notes, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  expect(lines.map((line) => line.sha256)).toEqual([sha])
})

test('a recording sent again after a restart gets the line its first write lost', async () => {
  const directory = folder()
  const sha = 'f'.repeat(64)
  const day = path.join(directory, telemetry_day(now))
  const notes = path.join(day, 'notes.jsonl')
  fs.mkdirSync(notes, { recursive: true })
  const errors: string[] = []
  const first = new VoiceKeep({ directory, now_ms: () => now, log: (line) => errors.push(line) })
  expect(first.keep(note(sha))).toBe(true)
  await first.settled()
  expect(errors).toHaveLength(1)
  fs.rmdirSync(notes)

  const restarted = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
  expect(restarted.keep(note(sha))).toBe(true)
  await restarted.settled()
  const lines = fs.readFileSync(notes, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  expect(lines).toHaveLength(1)
  expect(fs.existsSync(path.join(day, lines[0].file))).toBe(true)
})

test('recordings sent again after a restart are counted once against the day', async () => {
  const directory = folder()
  const day = path.join(directory, telemetry_day(now))
  const size = 24 * 1024 * 1024
  const shas = ['a', 'b', 'c'].map((sha) => sha.repeat(64))
  fs.mkdirSync(day, { recursive: true })
  for (const sha of shas) {
    const audio = path.join(day, `${note(sha, size).request_id}-${sha}.webm`)
    fs.writeFileSync(audio, '')
    fs.truncateSync(audio, size)
  }

  const keep = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
  for (const sha of [...shas, 'e'.repeat(64)]) {
    expect(keep.keep(note(sha, size))).toBe(true)
    await keep.settled()
  }
  const lines = fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8').trim().split('\n')
  expect(lines.map((line) => JSON.parse(line).sha256)).toEqual([...shas, 'e'.repeat(64)])
})

test('a recording sent again after a restart mends the line an append cut short', async () => {
  const directory = folder()
  const notes = path.join(directory, telemetry_day(now), 'notes.jsonl')
  const first = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
  expect(first.keep(note('a'.repeat(64)))).toBe(true)
  expect(first.keep(note('f'.repeat(64)))).toBe(true)
  await first.settled()
  const written = fs.readFileSync(notes, 'utf8')
  fs.writeFileSync(notes, written.slice(0, written.lastIndexOf('"type"')))

  const restarted = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
  expect(restarted.keep(note('f'.repeat(64)))).toBe(true)
  await restarted.settled()
  const lines = fs.readFileSync(notes, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  expect(lines.map((line) => line.sha256)).toEqual(['a'.repeat(64), 'f'.repeat(64)])
})

test('the part of a line mended away is not counted against the day', async () => {
  const directory = folder()
  const day = path.join(directory, telemetry_day(now))
  fs.mkdirSync(day, { recursive: true })
  const filler = path.join(day, 'filler.webm')
  fs.writeFileSync(filler, '')
  fs.truncateSync(filler, voice_day_bytes_max - 1_000_000)
  const notes = path.join(day, 'notes.jsonl')
  fs.writeFileSync(notes, `{"t":${'9'.repeat(3995)}`)

  const keep = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
  expect(keep.keep(note('a'.repeat(64), 1))).toBe(true)
  await keep.settled()
  const sizes = fs.readdirSync(day).map((name) => fs.statSync(path.join(day, name)).size)
  const used = sizes.reduce((sum, size) => sum + size, 0)
  expect(keep.keep(note('b'.repeat(64), voice_day_bytes_max - used - 2400))).toBe(true)
  await keep.settled()
  const lines = fs.readFileSync(notes, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  expect(lines.map((line) => line.sha256)).toEqual(['a'.repeat(64), 'b'.repeat(64)])
})

test('a recording that fits once the part of a line goes is kept', async () => {
  const directory = folder()
  const day = path.join(directory, telemetry_day(now))
  fs.mkdirSync(day, { recursive: true })
  const filler = path.join(day, 'filler.webm')
  fs.writeFileSync(filler, '')
  fs.truncateSync(filler, voice_day_bytes_max - 1_000_000)
  const notes = path.join(day, 'notes.jsonl')
  fs.writeFileSync(notes, `{"t":${'9'.repeat(3995)}`)

  const keep = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
  expect(keep.keep(note('b'.repeat(64), 1_000_000 - 2400))).toBe(true)
  await keep.settled()
  const lines = fs.readFileSync(notes, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  expect(lines.map((line) => line.sha256)).toEqual(['b'.repeat(64)])
})

test('recordings that do not fit a full day read the kept notes once', async () => {
  const directory = folder()
  const day = path.join(directory, telemetry_day(now))
  fs.mkdirSync(day, { recursive: true })
  const filler = path.join(day, 'filler.webm')
  fs.writeFileSync(filler, '')
  fs.truncateSync(filler, voice_day_bytes_max)
  fs.writeFileSync(path.join(day, 'notes.jsonl'), '{"file":"filler.webm"}\n')

  const keep = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
  const read = spyOn(fs.promises, 'readFile')
  try {
    for (let n = 0; n < 50; n += 1) {
      expect(keep.keep(note(n.toString(16).padStart(64, '0')))).toBe(true)
    }
    await keep.settled()
    const notes = read.mock.calls.filter(([file]) => String(file).endsWith('notes.jsonl'))
    expect(notes.length).toBeLessThanOrEqual(2)
  } finally {
    read.mockRestore()
  }
})

test('notes that could not be read are mended at the next recording', async () => {
  const directory = folder()
  const day = path.join(directory, telemetry_day(now))
  fs.mkdirSync(day, { recursive: true })
  const notes = path.join(day, 'notes.jsonl')
  fs.writeFileSync(notes, '{"t":9')
  const errors: string[] = []
  const keep = new VoiceKeep({ directory, now_ms: () => now, log: (line) => errors.push(line) })
  const readFile = fs.promises.readFile.bind(fs.promises)
  let reads = 0
  const read = spyOn(fs.promises, 'readFile').mockImplementation(((file: string, ...rest: []) => {
    if (String(file).endsWith('notes.jsonl') && ++reads === 1) {
      return Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
    }
    return readFile(file, ...rest)
  }) as typeof fs.promises.readFile)
  try {
    expect(keep.keep(note('a'.repeat(64)))).toBe(true)
    await keep.settled()
    expect(errors).toHaveLength(1)
    expect(keep.keep(note('b'.repeat(64)))).toBe(true)
    await keep.settled()
  } finally {
    read.mockRestore()
  }
  const lines = fs.readFileSync(notes, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  expect(lines.map((line) => line.sha256)).toEqual(['b'.repeat(64)])
})

test('a recording fits the day with its line, or is not kept', async () => {
  const directory = folder()
  const day = path.join(directory, telemetry_day(now))
  fs.mkdirSync(day, { recursive: true })
  const filler = path.join(day, 'filler.webm')
  fs.writeFileSync(filler, '')
  fs.truncateSync(filler, voice_day_bytes_max - 1000)

  const keep = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
  expect(keep.keep(note('a'.repeat(64), 900))).toBe(true)
  await keep.settled()
  expect(fs.existsSync(path.join(day, 'notes.jsonl'))).toBe(false)
  expect(fs.readdirSync(day)).toEqual(['filler.webm'])
})

test('many recordings read the kept notes once', async () => {
  const directory = folder()
  const keep = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
  const read = spyOn(fs.promises, 'readFile')
  try {
    for (let n = 0; n < 50; n += 1) {
      expect(keep.keep(note(n.toString(16).padStart(64, '0')))).toBe(true)
    }
    await keep.settled()
    const notes = read.mock.calls.filter(([file]) => String(file).endsWith('notes.jsonl'))
    expect(notes.length).toBeLessThanOrEqual(2)
  } finally {
    read.mockRestore()
  }
  const day = path.join(directory, telemetry_day(now))
  expect(fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8').trim().split('\n')).toHaveLength(50)
})

test('two boards that give a recording the same request id each keep their own', async () => {
  const directory = folder()
  const keep = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
  const first = note('b'.repeat(64))
  const second = { ...note('c'.repeat(64)), session: '14e353d61400000c' }
  second.audio.fill(9)
  expect(keep.keep(first)).toBe(true)
  expect(keep.keep({ ...second, request_id: first.request_id })).toBe(true)
  await keep.settled()
  const day = path.join(directory, telemetry_day(now))
  const lines = fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8').trim().split('\n')
  const kept = lines.map((line) => JSON.parse(line) as { file: string })
  expect(new Set(kept.map((line) => line.file)).size).toBe(2)
  expect([...fs.readFileSync(path.join(day, kept[0]!.file))]).toEqual([...first.audio])
  expect([...fs.readFileSync(path.join(day, kept[1]!.file))]).toEqual([...second.audio])
})

test('days past those kept go, and today stays', async () => {
  const directory = folder()
  const today = telemetry_day(now)
  const old = telemetry_day(now - voice_days_kept * day_ms)
  const recent = telemetry_day(now - 2 * day_ms)
  for (const day of [old, recent, today]) {
    fs.mkdirSync(path.join(directory, day))
    fs.writeFileSync(path.join(directory, day, 'notes.jsonl'), 'x\n')
  }
  await voice_prune(directory, today, () => undefined)
  expect(fs.readdirSync(directory).sort()).toEqual([recent, today])
})

test('turned off, no recording is kept, and those kept before still go in time', async () => {
  const directory = folder()
  let on = true
  let at = now
  const keep = new VoiceKeep({ directory, now_ms: () => at, log: () => undefined, on: () => on })
  expect(keep.keep(note('1'.repeat(64)))).toBe(true)
  on = false
  expect(keep.keep(note('2'.repeat(64)))).toBe(false)
  keep.tidy()
  await keep.settled()
  const day = path.join(directory, telemetry_day(now))
  expect(fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1)
  at = now + (voice_days_kept - 1) * day_ms
  keep.tidy()
  await keep.settled()
  expect(fs.existsSync(day)).toBe(true)
  at += day_ms
  keep.tidy()
  await keep.settled()
  expect(fs.existsSync(day)).toBe(false)
  expect(fs.readdirSync(path.join(directory, 'blobs'))).toEqual([])
  on = true
  expect(keep.keep(note('2'.repeat(64)))).toBe(true)
  await keep.settled()
  expect(fs.existsSync(path.join(directory, telemetry_day(at), 'notes.jsonl'))).toBe(true)
})

test('a tidy that failed is tried again the same day', async () => {
  const directory = folder()
  const old = path.join(directory, telemetry_day(now - voice_days_kept * day_ms))
  fs.mkdirSync(old)
  const lines: string[] = []
  const keep = new VoiceKeep({ directory, now_ms: () => now, log: (line) => lines.push(line) })
  const failing = spyOn(blob_files, 'readdir_async').mockRejectedValueOnce(new Error('EIO'))
  try {
    keep.tidy()
    await keep.settled()
    expect(lines).toEqual(['voice keep: not tidied: EIO'])
    expect(fs.existsSync(old)).toBe(true)
    keep.tidy()
    await keep.settled()
  } finally {
    failing.mockRestore()
  }
  expect(fs.existsSync(old)).toBe(false)
})

test('a day that fits beside a full today stays, whatever today holds already', async () => {
  const directory = folder()
  const today = telemetry_day(now)
  const days = [3, 2, 1].map((n) => telemetry_day(now - n * day_ms))
  for (const day of [...days, today]) {
    fs.mkdirSync(path.join(directory, day))
    const file = path.join(directory, day, 'big.webm')
    fs.writeFileSync(file, '')
    fs.truncateSync(file, 100 * 1024 * 1024)
  }
  expect(300 * 1024 * 1024 + voice_day_bytes_max).toBeLessThanOrEqual(voice_kept_bytes_max)
  await voice_prune(directory, today, () => undefined)
  expect(fs.readdirSync(directory).sort()).toEqual([...days, today])
})

test('over its bytes, the oldest days go first', async () => {
  const directory = folder()
  const today = telemetry_day(now)
  const days = [3, 2, 1].map((n) => telemetry_day(now - n * day_ms))
  for (const day of [...days, today]) fs.mkdirSync(path.join(directory, day))
  for (const day of days) {
    const file = path.join(directory, day, 'big.webm')
    fs.writeFileSync(file, '')
    fs.truncateSync(file, 200 * 1024 * 1024)
  }
  expect(voice_day_bytes_max).toBeLessThan(200 * 1024 * 1024)
  await voice_prune(directory, today, () => undefined)
  expect(fs.readdirSync(directory).sort()).toEqual([days[2]!, today])
})

test('a recording sent again while many others wait is still passed by', async () => {
  const refused = spyOn(blob_files, 'mkdir_async').mockRejectedValue(new Error('no disk'))
  const keep = new VoiceKeep({
    directory: '/dev/null/voice',
    now_ms: () => now,
    log: () => undefined,
  })
  const queued = (n: number) => note(n.toString(16).padStart(64, '0'), 1)

  const first = queued(1)
  expect(keep.keep(first)).toBe(true)
  let last = first
  for (let n = 2; n <= 4097; n += 1) {
    last = queued(n)
    expect(keep.keep(last)).toBe(true)
  }

  expect(keep.keep(first)).toBe(false)
  expect(keep.keep(last)).toBe(false)
  try {
    await keep.settled()
    expect(refused).toHaveBeenCalled()
  } finally {
    refused.mockRestore()
  }
})

test(
  'a recording sent again is not kept twice when an expired day could not be removed',
  async () => {
  const directory = folder()
  const first_day = new Date(2026, 11, 1, 12).getTime()
  const later = first_day + voice_days_kept * day_ms
  const errors: string[] = []
  const recording = (marker: number, at_ms: number): VoiceNote => {
    const audio = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, marker])
    const sha256 = createHash('sha256').update(audio).digest('hex')
    return {
      session: '14e353d61400000b', request_id: `request-${marker}`, at_ms, audio,
      ref: {
        session: '14e353d61400000b', type: 'audio/webm', seconds: 1,
        bytes: audio.length, sha256,
      },
    }
  }
  const original = recording(1, first_day)
  const keeper = (at: number) => new VoiceKeep({
    directory, now_ms: () => at, log: (line) => errors.push(line),
  })
  const old_day = path.join(directory, telemetry_day(first_day))
  const today_notes = path.join(directory, telemetry_day(later), 'notes.jsonl')
  const remove = fs.promises.rm.bind(fs.promises)
  const failed = spyOn(fs.promises, 'rm').mockImplementation(((
    target: fs.PathLike,
    options: fs.RmOptions,
  ) =>
    path.resolve(String(target)) === old_day
      ? Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }))
      : remove(target, options)) as typeof fs.promises.rm)
  try {
    const first_keeper = keeper(first_day)
    expect(first_keeper.keep(original)).toBe(true)
    await first_keeper.settled()

    const later_keeper = keeper(later)
    expect(later_keeper.keep(recording(2, later))).toBe(true)
    await later_keeper.settled()
    expect(fs.existsSync(path.join(old_day, 'notes.jsonl'))).toBe(true)
    expect(errors.some((line) => line.includes('was left'))).toBe(true)

    const replay_keeper = keeper(later)
    expect(replay_keeper.keep(original)).toBe(true)
    await replay_keeper.settled()
    const lines = fs.readFileSync(today_notes, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(lines.filter((line) => line.sha256 === original.ref.sha256)).toHaveLength(0)
  } finally {
    failed.mockRestore()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('reopening keeps today’s replayed note when pruning its older copy', async () => {
  const root = folder()
  const directory = path.join(root, 'voice')
  const today_ms = Date.UTC(2026, 11, 18, 12)
  const old_ms = today_ms - voice_days_kept * day_ms
  const audio = Buffer.from('a complete recording shared by both deliveries')
  const sha256 = createHash('sha256').update(audio).digest('hex')
  const make = (at_ms: number, request_id: string, sound = audio): VoiceNote => {
    const digest = createHash('sha256').update(sound).digest('hex')
    return {
      session: '14e353d61400000b', request_id, at_ms, audio: sound,
      ref: {
        session: '14e353d61400000b', type: 'audio/webm', seconds: 1,
        bytes: sound.length, sha256: digest,
      },
    }
  }
  const old = make(old_ms, 'old-delivery')
  const replay = make(today_ms, 'new-delivery')
  const other = make(today_ms + 1, 'another-recording', Buffer.from('a different recording'))
  const keeper = (at_ms: number) => new VoiceKeep({
    directory, blob_root: root, now_ms: () => at_ms,
    log: (line) => { throw new Error(line) },
  })
  const line = (item: VoiceNote) => JSON.stringify({
    t: item.at_ms, session: item.session, request_id: item.request_id,
    file: `${item.request_id}-${item.ref.sha256}.webm`, type: item.ref.type,
    seconds: item.ref.seconds, bytes: item.ref.bytes, sha256: item.ref.sha256,
  }) + '\n'
  try {
    const initial = keeper(old_ms)
    expect(initial.keep(old)).toBe(true)
    await initial.settled()

    const today = path.join(directory, telemetry_day(today_ms))
    fs.mkdirSync(today, { recursive: true })
    fs.writeFileSync(path.join(today, `new-delivery-${sha256}.webm`), audio)
    fs.writeFileSync(path.join(today, 'notes.jsonl'), line(replay))

    const reopened = keeper(today_ms)
    expect(reopened.keep(other)).toBe(true)
    await reopened.settled()
    expect(fs.readFileSync(path.join(today, 'notes.jsonl'), 'utf8'))
      .toBe(line(replay) + line(other))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a cut-short standalone recording is not migrated as whole', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-migrate-'))
  const directory = path.join(root, 'telemetry', 'voice')
  const audio = new Uint8Array(64)
  audio.set([0x1a, 0x45, 0xdf, 0xa3])
  const sha256 = createHash('sha256').update(audio).digest('hex')
  const session = '14e353d61400000b'
  const first = {
    session, request_id: '01a2842e-0f13-7f76-89f9-000000000001', at_ms: now, audio,
    ref: { session, type: 'audio/webm' as const, seconds: 2.5, bytes: audio.length, sha256 },
  }
  try {
    const standalone = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
    expect(standalone.keep(first)).toBe(true)
    await standalone.settled()
    const wrong = Buffer.from(audio)
    wrong.fill(0xff, 0, 1)
    fs.writeFileSync(path.join(directory, 'blobs', sha256), wrong)
    const host = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: () => undefined,
    })
    const next = new Uint8Array(audio.length + 1).fill(1)
    const next_sha = createHash('sha256').update(next).digest('hex')
    expect(host.keep({
      session, request_id: '01a2842e-0f13-7f76-89f9-000000000002', at_ms: now, audio: next,
      ref: { session, type: 'audio/webm', seconds: 2.5, bytes: next.length, sha256: next_sha },
    })).toBe(true)
    await host.settled()
    expect(host.keep(first)).toBe(true)
    await host.settled()
    expect(fs.readFileSync(path.join(root, 'blobs', sha256))).toEqual(Buffer.from(audio))
    expect(fs.existsSync(path.join(directory, 'notes.sqlite'))).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('voice notes stay out of linked files and day folders', async () => {
  const directory = folder()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-links-'))
  try {
    const keep = (log: (line: string) => void = () => undefined) =>
      new VoiceKeep({ directory, now_ms: () => now, log })
    const day = path.join(directory, telemetry_day(now))
    const notes = path.join(day, 'notes.jsonl')
    const a = note('a'.repeat(64))
    const b = note('b'.repeat(64))
    const c = note('c'.repeat(64))
    const d = note('d'.repeat(64))
    const first = keep()
    expect(first.keep(a)).toBe(true)
    await first.settled()

    const outside = path.join(root, 'outside.jsonl')
    fs.copyFileSync(notes, outside)
    const initial = fs.readFileSync(outside, 'utf8')
    fs.unlinkSync(notes)
    fs.symlinkSync(outside, notes)
    const second = keep()
    expect(second.keep(b)).toBe(true)
    await second.settled()
    expect(fs.readFileSync(outside, 'utf8')).toBe(initial)
    expect(fs.lstatSync(notes).isSymbolicLink()).toBe(false)

    const own = path.join(root, 'own.jsonl')
    fs.copyFileSync(notes, own)
    const before_link = fs.readFileSync(own, 'utf8')
    fs.unlinkSync(notes)
    fs.linkSync(own, notes)
    const third = keep()
    expect(third.keep(c)).toBe(true)
    await third.settled()
    expect(fs.readFileSync(own, 'utf8')).toBe(before_link)
    expect(fs.statSync(notes).nlink).toBe(1)

    fs.renameSync(day, path.join(root, 'saved'))
    const elsewhere = path.join(root, 'elsewhere')
    fs.mkdirSync(elsewhere)
    fs.writeFileSync(path.join(elsewhere, 'notes.jsonl'), 'outside\n')
    fs.symlinkSync(elsewhere, day)
    expect(third.keep(d)).toBe(true)
    await third.settled()
    expect(fs.readdirSync(elsewhere)).toEqual(['notes.jsonl'])
    expect(fs.readFileSync(path.join(elsewhere, 'notes.jsonl'), 'utf8')).toBe('outside\n')
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a standalone migration keeps its mirror out of a linked day folder', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-migrate-links-')))
  const directory = path.join(root, 'telemetry', 'voice')
  const old_ms = now - 2 * day_ms
  const old = {
    ...note(createHash('sha256').update(new Uint8Array(64).fill(7)).digest('hex')),
    at_ms: old_ms,
  }
  try {
    const standalone = new VoiceKeep({ directory, now_ms: () => old_ms, log: () => undefined })
    expect(standalone.keep(old)).toBe(true)
    await standalone.settled()
    const day = path.join(directory, telemetry_day(old_ms))
    const entry = JSON.parse(fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8')) as {
      file: string
    }
    const outside = path.join(root, 'outside')
    fs.mkdirSync(outside)
    const victim = path.join(outside, entry.file)
    fs.writeFileSync(victim, 'kept outside')
    fs.renameSync(day, path.join(root, 'saved'))
    fs.symlinkSync(outside, day)

    const host = new VoiceKeep({
      directory,
      blob_root: root,
      now_ms: () => now,
      log: () => undefined,
    })
    const next_sha = createHash('sha256').update(new Uint8Array(64).fill(8)).digest('hex')
    expect(host.keep({ ...note(next_sha), at_ms: now })).toBe(true)
    await host.settled()
    expect(fs.readFileSync(victim, 'utf8')).toBe('kept outside')
    expect(fs.readdirSync(outside)).toEqual([entry.file])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a voice note whose day append fails can be sent again without loss', async () => {
  const directory = folder()
  let at_ms = now
  const errors: string[] = []
  const keep = new VoiceKeep({ directory, now_ms: () => at_ms, log: (line) => errors.push(line) })
  const sha = 'a'.repeat(64)
  const fault = spyOn(blob_files, 'append_text_async').mockRejectedValueOnce(new Error('EIO'))
  try {
    expect(keep.keep(note(sha))).toBe(true)
    await keep.settled()
  } finally {
    fault.mockRestore()
  }
  expect(errors).toHaveLength(1)
  const first_day = path.join(directory, telemetry_day(now))
  expect(fs.existsSync(path.join(directory, 'blobs', sha))).toBe(false)
  const first_lines = fs.existsSync(path.join(first_day, 'notes.jsonl'))
    ? fs.readFileSync(path.join(first_day, 'notes.jsonl'), 'utf8') : ''
  expect(first_lines).not.toContain(sha)

  at_ms += day_ms
  const next_sha = 'b'.repeat(64)
  expect(keep.keep(note(next_sha))).toBe(true)
  await keep.settled()
  expect(fs.readFileSync(path.join(directory, telemetry_day(at_ms), 'notes.jsonl'), 'utf8'))
    .toContain(next_sha)

  at_ms = now
  expect(keep.keep(note(sha))).toBe(true)
  await keep.settled()
  const lines = fs.readFileSync(path.join(first_day, 'notes.jsonl'), 'utf8').trim().split('\n')
  expect(lines.map((line) => JSON.parse(line).sha256)).toEqual([sha])
  const audio = path.join(first_day, `${note(sha).request_id}-${sha}.webm`)
  expect(fs.readFileSync(audio)).toHaveLength(64)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('pruning ignores a linked day folder and linked files inside real days', async () => {
  const root = folder()
  const directory = path.join(root, 'voice')
  const outside = path.join(root, 'outside')
  const legit = path.join(directory, telemetry_day(now - 3 * day_ms))
  const linked = path.join(directory, telemetry_day(now - 2 * day_ms))
  const recent = path.join(directory, telemetry_day(now - day_ms))
  const big = path.join(outside, 'big.bin')
  try {
    fs.mkdirSync(legit, { recursive: true })
    fs.writeFileSync(path.join(legit, 'notes.jsonl'), 'kept\n')
    fs.mkdirSync(recent)
    fs.mkdirSync(outside)
    fs.writeFileSync(big, 'outside\n')
    fs.truncateSync(big, 600 * 1024 * 1024)
    fs.symlinkSync(outside, linked)
    fs.symlinkSync(big, path.join(recent, 'notes.jsonl'))
    fs.linkSync(big, path.join(recent, 'filler.webm'))

    const keep = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
    keep.tidy()
    await keep.settled()

    expect(fs.existsSync(legit)).toBe(true)
    expect(fs.readFileSync(path.join(legit, 'notes.jsonl'), 'utf8')).toBe('kept\n')
    expect(fs.lstatSync(linked).isSymbolicLink()).toBe(true)
    expect(fs.lstatSync(big).size).toBe(600 * 1024 * 1024)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a failed save leaves a surviving day file for a cut-short note', async () => {
  const root = folder()
  const directory = path.join(root, 'telemetry', 'voice')
  const day = path.join(directory, telemetry_day(now))
  const audio = new Uint8Array(64).fill(7)
  const sha = createHash('sha256').update(audio).digest('hex')
  const item = note(sha)
  const file = path.join(day, `${item.request_id}-${sha}.webm`)
  const line = JSON.stringify({
    t: item.at_ms, session: item.session, request_id: item.request_id, page: item.page,
    file: path.basename(file), type: item.ref.type, seconds: item.ref.seconds,
    bytes: item.ref.bytes, sha256: sha,
  })
  const errors: string[] = []
  try {
    fs.mkdirSync(day, { recursive: true })
    fs.writeFileSync(file, item.audio)
    fs.writeFileSync(path.join(day, 'notes.jsonl'), line.slice(0, -2))
    const keep = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: (text) => errors.push(text),
    })
    const link = blob_files.link_async
    const failing = spyOn(blob_files, 'link_async').mockImplementation((from, to) => {
      if (path.basename(String(to)).startsWith('.link-')) {
        return Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
      }
      return link(from, to)
    })
    try {
      expect(keep.keep(item)).toBe(true)
      await keep.settled()
    } finally {
      failing.mockRestore()
    }
    expect(errors).toHaveLength(1)
    expect(fs.existsSync(file)).toBe(true)
    expect(fs.readFileSync(file)).toEqual(Buffer.from(item.audio))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a lost day folder restores today’s kept recordings on the next save', async () => {
  const directory = folder()
  const first = note('a'.repeat(64))
  const second = note('b'.repeat(64))
  const day = path.join(directory, telemetry_day(now))
  const blob = path.join(directory, 'blobs', first.ref.sha256)
  const initial = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
  expect(initial.keep(first)).toBe(true)
  await initial.settled()
  fs.rmSync(day, { recursive: true, force: true })
  const later = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
  expect(later.keep(second)).toBe(true)
  await later.settled()
  expect(fs.existsSync(blob)).toBe(true)
  const lines = fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8').trim().split('\n')
  expect(lines.map((line) => JSON.parse(line).sha256)).toEqual([
    first.ref.sha256, second.ref.sha256,
  ])
})

test('opening a voice day does not replace a whole recording with a damaged blob', async () => {
  const root = folder()
  const directory = path.join(root, 'telemetry', 'voice')
  const audio = new Uint8Array(64).fill(7)
  const sha = createHash('sha256').update(audio).digest('hex')
  const recording = { ...note(sha), audio }
  try {
    const first = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: () => undefined,
    })
    expect(first.keep(recording)).toBe(true)
    await first.settled()

    const day = path.join(directory, telemetry_day(now))
    const shown = path.join(day, `${recording.request_id}-${sha}.webm`)
    const blob = path.join(root, 'blobs', sha)
    expect(fs.statSync(shown).ino).toBe(fs.statSync(blob).ino)
    fs.rmSync(shown)
    fs.writeFileSync(shown, audio)
    const damaged = Buffer.from(audio)
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1
    fs.writeFileSync(blob, damaged)

    const reopened = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: () => undefined,
    })
    expect(reopened.keep(recording)).toBe(true)
    await reopened.settled()

    expect(fs.readFileSync(shown)).toEqual(Buffer.from(audio))
    expect(fs.readFileSync(blob)).toEqual(Buffer.from(audio))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an unreadable shared blob does not stop a day from opening', async () => {
  const root = folder()
  const directory = path.join(root, 'telemetry', 'voice')
  const audio = new Uint8Array(64).fill(7)
  const sha = createHash('sha256').update(audio).digest('hex')
  const recording = { ...note(sha), audio }
  try {
    const first = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: () => undefined,
    })
    expect(first.keep(recording)).toBe(true)
    await first.settled()

    const day = path.join(directory, telemetry_day(now))
    const shown = path.join(day, `${recording.request_id}-${sha}.webm`)
    fs.rmSync(shown)
    fs.writeFileSync(shown, audio)
    const blob = path.join(root, 'blobs', sha)
    fs.chmodSync(blob, 0o000)

    const errors: string[] = []
    const reopened = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: (line) => errors.push(line),
    })
    expect(reopened.keep(note('b'.repeat(64), 16))).toBe(true)
    await reopened.settled()
    expect(errors).toEqual([])

    let kept: Buffer | null = null
    try {
      kept = fs.readFileSync(shown)
    } catch {
      kept = null
    }
    expect(kept).toEqual(Buffer.from(audio))

    const lines = fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8').trim().split('\n')
    expect(lines).toHaveLength(2)
    fs.chmodSync(blob, 0o644)
    expect(fs.readFileSync(blob)).toEqual(Buffer.from(audio))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('pruning removes oldest day when one day notes cannot be read', async () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-prune-probe-')))
  const today = telemetry_day(now)
  const size = 120 * 1024 * 1024
  const days = [4, 3, 2, 1].map((n) => telemetry_day(now - n * day_ms))
  try {
    fs.mkdirSync(path.join(directory, 'blobs'), { recursive: true })
    for (const [index, day] of days.entries()) {
      const day_folder = path.join(directory, day)
      fs.mkdirSync(day_folder)
      const sha = (index + 1).toString(16).padStart(64, '0')
      const blob = path.join(directory, 'blobs', sha)
      fs.writeFileSync(blob, '')
      fs.truncateSync(blob, size)
      const file = `request-${index}-${sha}.webm`
      fs.linkSync(blob, path.join(day_folder, file))
      const line = JSON.stringify({
        t: now,
        session: '14e353d61400000b',
        request_id: `request-${index}`,
        file,
        type: 'audio/webm',
        seconds: 1,
        bytes: size,
        sha256: sha,
      })
      fs.writeFileSync(path.join(day_folder, 'notes.jsonl'), line + '\n')
    }
    const oldest = path.join(directory, days[0]!)
    const notes = path.join(oldest, 'notes.jsonl')
    const read = fs.promises.readFile.bind(fs.promises)
    const failing = spyOn(fs.promises, 'readFile').mockImplementation(
      ((file: string, ...rest: []) =>
        String(file) === notes
          ? Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
          : read(file, ...rest)) as typeof fs.promises.readFile,
    )
    try {
      await voice_prune(directory, today, () => undefined)
      expect(fs.existsSync(oldest)).toBe(false)
    } finally {
      failing.mockRestore()
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
test('a linked surviving day file counts against the day for the next recording', async () => {
  const directory = folder()
  const day = path.join(directory, telemetry_day(now))
  const sha = 'a'.repeat(64)
  const size = voice_day_bytes_max - 64
  const file = `request-1-${sha}.webm`
  try {
    fs.mkdirSync(path.join(directory, 'blobs'), { recursive: true })
    fs.mkdirSync(day, { recursive: true })
    const blob = path.join(directory, 'blobs', sha)
    fs.writeFileSync(blob, '')
    fs.truncateSync(blob, size)
    fs.linkSync(blob, path.join(day, file))
    const line = JSON.stringify({
      t: now,
      session: '14e353d61400000b',
      request_id: 'request-1',
      file,
      type: 'audio/webm',
      seconds: 1,
      bytes: size,
      sha256: sha,
    })
    fs.writeFileSync(path.join(day, 'notes.jsonl'), line.slice(0, -2))
    const next = {
      session: '14e353d61400000b',
      request_id: 'request-2',
      at_ms: now,
      audio: new Uint8Array(64).fill(7),
      ref: {
        session: '14e353d61400000b',
        type: 'audio/webm' as const,
        seconds: 1,
        bytes: 64,
        sha256: 'b'.repeat(64),
      },
    }
    const keep = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
    expect(keep.keep(next)).toBe(true)
    await keep.settled()
    expect(fs.existsSync(path.join(day, `request-2-${'b'.repeat(64)}.webm`))).toBe(false)
    const total = fs.readdirSync(day)
      .reduce((sum, name) => sum + fs.statSync(path.join(day, name)).size, 0)
    expect(total).toBeLessThanOrEqual(voice_day_bytes_max)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a complete day file survives a damaged media-owned shared blob', async () => {
  const root = folder()
  const directory = path.join(root, 'telemetry', 'voice')
  const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(60, 5)])
  const sha = createHash('sha256').update(audio).digest('hex')
  const { disk_open } = await import('./storage')
  try {
    const disk = disk_open(root)
    const upload = await disk.video_upload(now)
    await upload.write(audio)
    await upload.keep(sha, now)
    const blob = path.join(root, 'blobs', sha)
    const damaged = Buffer.from(audio)
    damaged[0] = damaged[0]! ^ 1
    fs.writeFileSync(path.join(root, 'blobs', 'damaged.tmp'), damaged)
    fs.renameSync(path.join(root, 'blobs', 'damaged.tmp'), blob)
    const day = path.join(directory, telemetry_day(now))
    fs.mkdirSync(day, { recursive: true })
    const file = `request-1-${sha}.webm`
    fs.writeFileSync(path.join(day, file), audio)
    const line = {
      t: now, session: '14e353d61400000b', request_id: 'request-1', file,
      type: 'audio/webm', seconds: 1, bytes: audio.length, sha256: sha,
    }
    fs.writeFileSync(path.join(day, 'notes.jsonl'), JSON.stringify(line) + '\n')
    const errors: string[] = []
    const keep = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: (text) => errors.push(text),
    })
    expect(keep.keep(note('b'.repeat(64)))).toBe(true)
    await keep.settled()
    expect(errors).toEqual([])
    const lines = fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8').trim().split('\n')
    expect(lines.map((text) => JSON.parse(text).sha256)).toEqual([sha, 'b'.repeat(64)])
    expect(fs.readFileSync(blob)).toEqual(audio)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a linked voice folder leaves the notes and days it leads to untouched', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-root-link-')))
  try {
    const directory = path.join(root, 'telemetry', 'voice')
    fs.mkdirSync(path.dirname(directory), { recursive: true })
    const outside = path.join(root, 'outside')
    fs.mkdirSync(outside)
    const today = path.join(outside, telemetry_day(now))
    fs.mkdirSync(today)
    const notes = path.join(today, 'notes.jsonl')
    fs.writeFileSync(notes, 'kept outside\n')
    const old = path.join(outside, telemetry_day(now - voice_days_kept * day_ms))
    fs.mkdirSync(old)
    fs.writeFileSync(path.join(old, 'notes.jsonl'), 'old outside\n')
    fs.symlinkSync(outside, directory)

    const keep = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
    expect(keep.keep(note('a'.repeat(64)))).toBe(true)
    await keep.settled()
    keep.tidy()
    await keep.settled()

    expect(fs.readFileSync(notes, 'utf8')).toBe('kept outside\n')
    expect(fs.existsSync(old)).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a lost day file is restored from its complete shared voice blob', async () => {
  for (const damaged of [false, true]) {
    const root = folder()
    const directory = path.join(root, 'telemetry', 'voice')
    const day = path.join(directory, telemetry_day(now))
    const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(60, 5)])
    const sha = createHash('sha256').update(audio).digest('hex')
    const file = `request-1-${sha}.webm`
    try {
      fs.mkdirSync(path.join(root, 'blobs'), { recursive: true })
      fs.writeFileSync(path.join(root, 'blobs', sha), audio)
      fs.mkdirSync(day, { recursive: true })
      const line = {
        t: now, session: '14e353d61400000b', request_id: 'request-1', file,
        type: 'audio/webm', seconds: 1, bytes: audio.length, sha256: sha,
      }
      fs.writeFileSync(path.join(day, 'notes.jsonl'), JSON.stringify(line) + '\n')
      if (damaged) {
        const broken = Buffer.from(audio)
        broken[broken.length - 1] = broken[broken.length - 1]! ^ 1
        fs.writeFileSync(path.join(day, file), broken)
      }
      const next_audio = new Uint8Array(16).fill(damaged ? 8 : 7)
      const next_sha = createHash('sha256').update(next_audio).digest('hex')
      const next: VoiceNote = {
        session: '14e353d61400000b',
        request_id: 'request-2',
        at_ms: now,
        audio: next_audio,
        ref: {
          session: '14e353d61400000b', type: 'audio/webm', seconds: 1,
          bytes: next_audio.length, sha256: next_sha,
        },
      }
      const errors: string[] = []
      const keep = new VoiceKeep({
        directory, blob_root: root, now_ms: () => now, log: (text) => errors.push(text),
      })
      expect(keep.keep(next)).toBe(true)
      await keep.settled()
      expect(errors).toEqual([])
      const lines = fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8').trim().split('\n')
      expect(lines.map((text) => JSON.parse(text).sha256)).toEqual([sha, next_sha])
      expect(fs.readFileSync(path.join(day, file))).toEqual(audio)
      expect(fs.readFileSync(path.join(root, 'blobs', sha))).toEqual(audio)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
})

test('an unreadable older day folder does not stop a new recording being kept', async () => {
  const root = folder()
  const directory = path.join(root, 'telemetry', 'voice')
  const prev = new Date(2026, 11, 16, 12).getTime()
  const old_day = path.join(directory, telemetry_day(prev))
  const make = (request_id: string, at_ms: number, sound: Uint8Array): VoiceNote => {
    const sha256 = createHash('sha256').update(sound).digest('hex')
    return {
      session: '14e353d61400000b', request_id, at_ms, audio: sound,
      ref: {
        session: '14e353d61400000b', type: 'audio/webm', seconds: 1,
        bytes: sound.length, sha256,
      },
    }
  }
  const errors: string[] = []
  try {
    const first = new VoiceKeep({
      directory, blob_root: root, now_ms: () => prev, log: (line) => errors.push(line),
    })
    expect(first.keep(make('request-1', prev, new Uint8Array(64).fill(5)))).toBe(true)
    await first.settled()
    fs.chmodSync(old_day, 0o000)

    const later = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: (line) => errors.push(line),
    })
    expect(later.keep(make('request-2', now, new Uint8Array(16).fill(7)))).toBe(true)
    await later.settled()
    expect(errors).toEqual([])
    const today = path.join(directory, telemetry_day(now), 'notes.jsonl')
    expect(fs.readFileSync(today, 'utf8')).toContain('request-2')
  } finally {
    fs.chmodSync(old_day, 0o700)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an unreadable older notes file does not stop today recording', async () => {
  const root = folder()
  const directory = path.join(root, 'telemetry', 'voice')
  const old_notes = path.join(directory, telemetry_day(now - day_ms), 'notes.jsonl')
  const old_audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 5)])
  const errors: string[] = []
  try {
    const first = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now - day_ms, log: (line) => errors.push(line),
    })
    expect(first.keep(note(createHash('sha256').update(old_audio).digest('hex')))).toBe(true)
    await first.settled()
    fs.chmodSync(old_notes, 0o000)

    const next = new Uint8Array(16).fill(7)
    const next_sha = createHash('sha256').update(next).digest('hex')
    const later = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: (line) => errors.push(line),
    })
    expect(later.keep({
      session: '14e353d61400000b', request_id: 'request-2', at_ms: now, audio: next,
      ref: {
        session: '14e353d61400000b', type: 'audio/webm', seconds: 1, bytes: 16, sha256: next_sha,
      },
    })).toBe(true)
    await later.settled()
    expect(errors).toEqual([])
    const today_notes = path.join(directory, telemetry_day(now), 'notes.jsonl')
    expect(fs.readFileSync(today_notes, 'utf8')).toContain(next_sha)
  } finally {
    if (fs.existsSync(old_notes)) fs.chmodSync(old_notes, 0o600)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an unreadable shared blob does not stop a day with no index row from opening', async () => {
  const root = folder()
  const directory = path.join(root, 'telemetry', 'voice')
  const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(60, 5)])
  const sha = createHash('sha256').update(audio).digest('hex')
  const { disk_open } = await import('./storage')
  try {
    const disk = disk_open(root)
    const upload = await disk.video_upload(now)
    await upload.write(audio)
    await upload.keep(sha, now)
    const blob = path.join(root, 'blobs', sha)
    const day = path.join(directory, telemetry_day(now))
    fs.mkdirSync(day, { recursive: true })
    const file = `request-1-${sha}.webm`
    fs.writeFileSync(path.join(day, file), audio)
    const line = {
      t: now, session: '14e353d61400000b', request_id: 'request-1', file,
      type: 'audio/webm', seconds: 1, bytes: audio.length, sha256: sha,
    }
    fs.writeFileSync(path.join(day, 'notes.jsonl'), JSON.stringify(line) + '\n')
    fs.chmodSync(blob, 0o000)
    const errors: string[] = []
    const keep = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: (text) => errors.push(text),
    })
    expect(keep.keep(note('b'.repeat(64)))).toBe(true)
    await keep.settled()
    expect(errors).toEqual([])
    const lines = fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8').trim().split('\n')
    expect(lines.map((text) => JSON.parse(text).sha256)).toEqual([sha, 'b'.repeat(64)])
    expect(fs.readFileSync(blob)).toEqual(audio)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('opening a later day repairs a damaged shared blob of an older day', async () => {
  const root = folder()
  const directory = path.join(root, 'telemetry', 'voice')
  const yesterday = now - day_ms
  const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(60, 5)])
  const sha = createHash('sha256').update(audio).digest('hex')
  try {
    const first = new VoiceKeep({
      directory, blob_root: root, now_ms: () => yesterday, log: () => undefined,
    })
    expect(first.keep({ ...note(sha), audio, at_ms: yesterday })).toBe(true)
    await first.settled()

    const day = path.join(directory, telemetry_day(yesterday))
    const shown = path.join(day, `${note(sha).request_id}-${sha}.webm`)
    const blob = path.join(root, 'blobs', sha)
    expect(fs.statSync(shown).ino).toBe(fs.statSync(blob).ino)
    const damaged = Buffer.from(audio)
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1
    fs.writeFileSync(path.join(root, 'blobs', 'damaged.tmp'), damaged)
    fs.renameSync(path.join(root, 'blobs', 'damaged.tmp'), blob)
    expect(fs.statSync(shown).ino).not.toBe(fs.statSync(blob).ino)

    const later = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: () => undefined,
    })
    expect(later.keep({ ...note('b'.repeat(64)), at_ms: now })).toBe(true)
    await later.settled()

    expect(fs.readFileSync(shown)).toEqual(audio)
    expect(fs.readFileSync(blob)).toEqual(audio)
    expect(fs.statSync(shown).ino).toBe(fs.statSync(blob).ino)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an older day’s stale notes working copy is swept on restart', async () => {
  const root = folder()
  const directory = path.join(root, 'telemetry', 'voice')
  try {
    const first = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
    expect(first.keep(note('a'.repeat(64)))).toBe(true)
    await first.settled()
    const old_day = path.join(directory, telemetry_day(now))
    const stale = path.join(old_day, 'notes.jsonl.tmp')
    fs.writeFileSync(stale, 'partial notes line\n', { mode: 0o600 })
    const restarted = new VoiceKeep({
      directory, now_ms: () => now + day_ms, log: () => undefined,
    })
    restarted.tidy()
    await restarted.settled()
    expect(fs.existsSync(stale)).toBe(false)
    expect(fs.existsSync(path.join(old_day, 'notes.jsonl'))).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('standalone migration takes no recording through a linked blobs folder', async () => {
  const root = folder()
  const directory = path.join(root, 'telemetry', 'voice')
  const day = path.join(directory, telemetry_day(now))
  const outside = path.join(root, 'outside')
  const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(60, 5)])
  const sha = createHash('sha256').update(audio).digest('hex')
  const file = `request-1-${sha}.webm`
  const recording = (request_id: string, sound: Uint8Array): VoiceNote => {
    const sha256 = createHash('sha256').update(sound).digest('hex')
    return {
      session: '14e353d61400000b', request_id, at_ms: now, audio: sound,
      ref: {
        session: '14e353d61400000b', type: 'audio/webm', seconds: 1,
        bytes: sound.length, sha256,
      },
    }
  }
  try {
    const standalone = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
    expect(standalone.keep(recording('request-1', audio))).toBe(true)
    await standalone.settled()
    const shown = path.join(day, file)
    fs.writeFileSync(path.join(day, 'copy.tmp'), audio)
    fs.renameSync(path.join(day, 'copy.tmp'), shown)
    fs.rmSync(path.join(directory, 'blobs'), { recursive: true, force: true })
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(outside, sha), audio)
    fs.symlinkSync(outside, path.join(directory, 'blobs'))

    const host = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: () => undefined,
    })
    expect(host.keep(recording('request-2', new Uint8Array(16).fill(7)))).toBe(true)
    await host.settled()

    fs.writeFileSync(path.join(outside, sha), 'CHANGED OUTSIDE')
    expect(fs.readFileSync(shown)).toEqual(audio)
    expect(fs.readFileSync(path.join(root, 'blobs', sha))).toEqual(audio)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a linked voice folder keeps its outside index untouched when tidied', async () => {
  const root = folder()
  try {
    const outside = path.join(root, 'outside')
    const directory = path.join(root, 'telemetry', 'voice')
    fs.mkdirSync(path.dirname(directory), { recursive: true })
    const old_ms = now - 2 * day_ms
    const first = new VoiceKeep({ directory: outside, now_ms: () => old_ms, log: () => undefined })
    expect(first.keep({ ...note('a'.repeat(64)), at_ms: old_ms })).toBe(true)
    await first.settled()
    const { sqlite_open } = await import('../runtime/sqlite')
    const read = () => {
      const db = sqlite_open(path.join(outside, 'notes.sqlite'))
      try {
        return db.prepare('SELECT day, line FROM notes ORDER BY rowid').all()
      } finally {
        db.close()
      }
    }
    const before = read()
    expect(before).toHaveLength(1)
    const day = path.join(outside, String(before[0]!.day))
    const kept = fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8')
    fs.symlinkSync(outside, directory)
    const later = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
    later.tidy()
    await later.settled()
    expect(fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8')).toBe(kept)
    expect(read()).toEqual(before)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('opening a later day mends the restored recording notes line', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-notes-line-')))
  const directory = path.join(root, 'telemetry', 'voice')
  const session = '14e353d61400000b'
  const sound = (fill: number) =>
    Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(60, fill)])
  const recording = (request_id: string, at_ms: number, fill: number): VoiceNote => {
    const audio = sound(fill)
    return {
      session, request_id, at_ms, audio,
      ref: {
        session, type: 'audio/webm', seconds: 1, bytes: audio.length,
        sha256: createHash('sha256').update(audio).digest('hex'),
      },
    }
  }
  const first = recording('request-one', now, 1)
  const second = recording('request-two', now + day_ms, 2)
  try {
    const first_keeper = new VoiceKeep({
      directory, blob_root: root, now_ms: () => first.at_ms, log: () => undefined,
    })
    expect(first_keeper.keep(first)).toBe(true)
    await first_keeper.settled()
    const day = path.join(directory, telemetry_day(first.at_ms))
    fs.rmSync(path.join(day, `${first.request_id}-${first.ref.sha256}.webm`))
    fs.writeFileSync(path.join(day, 'notes.jsonl'), '')

    const later = new VoiceKeep({
      directory, blob_root: root, now_ms: () => second.at_ms, log: () => undefined,
    })
    expect(later.keep(second)).toBe(true)
    await later.settled()
    expect(fs.existsSync(path.join(day, `${first.request_id}-${first.ref.sha256}.webm`))).toBe(true)
    const lines = fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8')
      .trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
    expect(lines.map((line) => line.sha256)).toEqual([first.ref.sha256])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a lost shared blobs folder is repaired from surviving day recordings', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-keep-')))
  const directory = path.join(root, 'telemetry', 'voice')
  const session = '14e353d61400000b'
  const at_ms = now
  const recording = (request_id: string, fill: number): VoiceNote => {
    const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(60, fill)])
    return {
      session, request_id, at_ms, audio,
      ref: {
        session, type: 'audio/webm' as const, seconds: 1,
        bytes: audio.length, sha256: createHash('sha256').update(audio).digest('hex'),
      },
    }
  }
  const first = recording('request-one', 1)
  const second = recording('request-two', 2)
  try {
    const keeper = new VoiceKeep({
      directory, blob_root: root, now_ms: () => at_ms, log: () => undefined,
    })
    expect(keeper.keep(first)).toBe(true)
    await keeper.settled()
    const day = path.join(directory, telemetry_day(at_ms))
    expect(fs.existsSync(path.join(day, `${first.request_id}-${first.ref.sha256}.webm`))).toBe(true)
    expect([...fs.readFileSync(path.join(root, 'blobs', first.ref.sha256))])
      .toEqual([...first.audio])
    fs.rmSync(path.join(root, 'blobs'), { recursive: true, force: true })

    const restarted = new VoiceKeep({
      directory, blob_root: root, now_ms: () => at_ms, log: () => undefined,
    })
    expect(restarted.keep(second)).toBe(true)
    await restarted.settled()

    const blob = path.join(root, 'blobs', first.ref.sha256)
    expect(fs.existsSync(blob)).toBe(true)
    expect([...fs.readFileSync(blob)]).toEqual([...first.audio])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('resending a kept voice recording repairs a damaged blob and day file', async () => {
  const root = folder()
  const directory = path.join(root, 'telemetry', 'voice')
  const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 5)])
  const sha = createHash('sha256').update(audio).digest('hex')
  const note: VoiceNote = {
    session: '14e353d61400000b', request_id: 'request-1', at_ms: now, audio,
    ref: {
      session: '14e353d61400000b', type: 'audio/webm', seconds: 2.5,
      bytes: audio.length, sha256: sha,
    },
  }
  const blob = path.join(root, 'blobs', sha)
  const day_file = path.join(directory, telemetry_day(now), `request-1-${sha}.webm`)
  try {
    const first = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: () => undefined,
    })
    expect(first.keep(note)).toBe(true)
    await first.settled()
    expect(fs.readFileSync(day_file)).toEqual(audio)

    const damaged = Buffer.from(audio)
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1
    fs.writeFileSync(blob, damaged)
    fs.writeFileSync(day_file, damaged)

    const restarted = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: () => undefined,
    })
    expect(restarted.keep(note)).toBe(true)
    await restarted.settled()
    expect(fs.readFileSync(blob)).toEqual(audio)
    expect(fs.readFileSync(day_file)).toEqual(audio)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a damaged old row never replaces the good line of its recording', async () => {
  const root = folder()
  const directory = path.join(root, 'telemetry', 'voice')
  const day = path.join(directory, telemetry_day(now))
  const notes = path.join(day, 'notes.jsonl')
  const first = note(createHash('sha256').update(new Uint8Array(64).fill(7)).digest('hex'))
  const second_audio = new Uint8Array(64).fill(9)
  const second = {
    ...note(createHash('sha256').update(second_audio).digest('hex')),
    audio: second_audio,
  }
  try {
    const standalone = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
    expect(standalone.keep(first)).toBe(true)
    await standalone.settled()
    const original = JSON.parse(fs.readFileSync(notes, 'utf8').trim()) as { file: string }
    const { sqlite_open } = await import('../runtime/sqlite')
    const old = sqlite_open(path.join(directory, 'notes.sqlite'))
    try {
      const row = old.prepare('SELECT line FROM notes').get() as { line: string }
      const damaged = JSON.parse(row.line) as Record<string, unknown>
      delete damaged.file
      old.prepare('UPDATE notes SET line = ? WHERE rowid = 1').run(JSON.stringify(damaged))
    } finally {
      old.close()
    }
    const host = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: () => undefined,
    })
    expect(host.keep(second)).toBe(true)
    await host.settled()
    const saved = fs.readFileSync(notes, 'utf8').trim().split('\n')
      .map((line) => JSON.parse(line) as { sha256?: string; file?: string })
    const kept = saved.find((line) => line.sha256 === first.ref.sha256)
    expect(kept?.file).toBe(original.file)
    expect(fs.existsSync(path.join(day, original.file))).toBe(true)
    expect(fs.existsSync(path.join(directory, 'notes.sqlite'))).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a lost day folder keeps its recording on the next day', async () => {
  const directory = folder()
  const early = now - day_ms
  const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(60, 5)])
  const sha = createHash('sha256').update(audio).digest('hex')
  const first: VoiceNote = {
    session: '14e353d61400000b',
    request_id: 'request-1',
    at_ms: early,
    audio,
    ref: {
      session: '14e353d61400000b', type: 'audio/webm', seconds: 2.5,
      bytes: audio.length, sha256: sha,
    },
  }
  try {
    const initial = new VoiceKeep({
      directory, now_ms: () => early, log: () => undefined,
    })
    expect(initial.keep(first)).toBe(true)
    await initial.settled()
    const lost = path.join(directory, telemetry_day(early))
    fs.rmSync(lost, { recursive: true, force: true })

    const later = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
    expect(later.keep(note('b'.repeat(64), 16))).toBe(true)
    await later.settled()

    const saved = path.join(directory, 'blobs', sha)
    expect(fs.existsSync(saved)).toBe(true)
    expect(fs.readFileSync(saved)).toEqual(audio)
    expect(fs.readFileSync(path.join(lost, `request-1-${sha}.webm`))).toEqual(audio)
    const lines = fs.readFileSync(path.join(lost, 'notes.jsonl'), 'utf8').trim().split('\n')
    expect(lines.map((line) => JSON.parse(line).sha256)).toEqual([sha])
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('startup tidy and board opening keep the shared blob of a lost day file', async () => {
  const root = folder()
  const directory = path.join(root, 'telemetry', 'voice')
  const day = path.join(directory, telemetry_day(now))
  const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(60, 4)])
  const sha = createHash('sha256').update(audio).digest('hex')
  const file = `request-lost-${sha}.webm`
  const line = JSON.stringify({
    t: now, session: '14e353d61400000b', request_id: 'request-lost', file,
    type: 'audio/webm', seconds: 2.5, bytes: audio.length, sha256: sha,
  })
  try {
    const seed = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: () => undefined,
    })
    expect(seed.keep(note('a'.repeat(64)))).toBe(true)
    await seed.settled()
    fs.mkdirSync(day, { recursive: true })
    fs.writeFileSync(path.join(root, 'blobs', sha), audio)
    fs.appendFileSync(path.join(day, 'notes.jsonl'), `${line}\n`)

    const keeper = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: () => undefined,
    })
    keeper.tidy()
    await keeper.settled()
    expect(fs.existsSync(path.join(root, 'blobs', sha))).toBe(true)

    const { disk_open } = await import('./storage')
    const disk = disk_open(root)
    disk.board_active(true)
    disk.board_active(false)
    expect(fs.existsSync(path.join(root, 'blobs', sha))).toBe(true)

    const read = blob_files.read_text_sync
    const fault = spyOn(blob_files, 'read_text_sync').mockImplementation((target: string) => {
      if (target === path.join(day, 'notes.jsonl')) {
        throw Object.assign(new Error('EIO'), { code: 'EIO' })
      }
      return read(target)
    })
    keeper.tidy()
    await keeper.settled()
    fault.mockRestore()
    expect(fs.existsSync(path.join(root, 'blobs', sha))).toBe(true)

    expect(keeper.keep(note('b'.repeat(64)))).toBe(true)
    await keeper.settled()
    expect(fs.existsSync(path.join(day, file))).toBe(true)
    expect(fs.readFileSync(path.join(day, file))).toEqual(audio)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a standalone day missing its day file restores its line and blob', async () => {
  const directory = folder()
  const day = path.join(directory, telemetry_day(now))
  const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(60, 5)])
  const sha = createHash('sha256').update(audio).digest('hex')
  const file = `request-1-${sha}.webm`
  const line = JSON.stringify({
    t: now, session: '14e353d61400000b', request_id: 'request-1', file,
    type: 'audio/webm', seconds: 2.5, bytes: audio.length, sha256: sha,
  })
  try {
    fs.mkdirSync(path.join(directory, 'blobs'), { recursive: true })
    fs.writeFileSync(path.join(directory, 'blobs', sha), audio)
    fs.mkdirSync(day, { recursive: true })
    fs.writeFileSync(path.join(day, 'notes.jsonl'), `${line}\n`)

    const keep = new VoiceKeep({ directory, now_ms: () => now, log: () => undefined })
    expect(keep.keep(note('b'.repeat(64), 16))).toBe(true)
    await keep.settled()

    const lines = fs.readFileSync(path.join(day, 'notes.jsonl'), 'utf8').trim().split('\n')
    expect(lines.map((text) => JSON.parse(text).sha256)).toEqual([sha, 'b'.repeat(64)])
    expect(fs.readFileSync(path.join(day, file))).toEqual(audio)
    expect(fs.readFileSync(path.join(directory, 'blobs', sha))).toEqual(audio)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a day folder dated after today counts toward the total voice limit', async () => {
  const root = folder()
  const directory = path.join(root, 'telemetry', 'voice')
  const seed_day = (at_ms: number, size: number, id: number) => {
    const day = telemetry_day(at_ms)
    const day_folder = path.join(directory, day)
    fs.mkdirSync(day_folder, { recursive: true })
    const sha = createHash('sha256').update(`sound-${id}`).digest('hex')
    const file = `request-${id}-${sha}.webm`
    const sound = path.join(day_folder, file)
    fs.writeFileSync(sound, '')
    fs.truncateSync(sound, size)
    const line = JSON.stringify({
      t: at_ms, session: '14e353d61400000b', request_id: `request-${id}`, file,
      type: 'audio/webm', seconds: 1, bytes: size, sha256: sha,
    })
    fs.writeFileSync(path.join(day_folder, 'notes.jsonl'), `${line}\n`)
  }
  const used_bytes = () => fs.readdirSync(directory)
    .filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name))
    .reduce((total, day) => total + fs.readdirSync(path.join(directory, day))
      .reduce((sum, name) => sum + fs.statSync(path.join(directory, day, name)).size, 0), 0)
  try {
    const mib = 1024 * 1024
    seed_day(now, 100 * mib, 1)
    seed_day(now - day_ms, 120 * mib, 2)
    seed_day(now - 2 * day_ms, 120 * mib, 3)
    seed_day(now - 3 * day_ms, 120 * mib, 4)
    seed_day(now + day_ms, 120 * mib, 5)
    expect(120 * mib).toBeLessThanOrEqual(voice_day_bytes_max)

    const keep = new VoiceKeep({
      directory, blob_root: root, now_ms: () => now, log: () => undefined,
    })
    keep.tidy()
    await keep.settled()

    expect(used_bytes()).toBeLessThanOrEqual(voice_kept_bytes_max)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
