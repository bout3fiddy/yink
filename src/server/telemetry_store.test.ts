import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  telemetry_body_bytes_max,
  telemetry_path,
  telemetry_record_parse,
  type TelemetryRecord,
} from '../shared/telemetry'
import {
  TelemetryStore,
  telemetry_day,
  telemetry_day_bytes_max,
  telemetry_file,
  telemetry_kept_bytes_max,
  telemetry_prune,
  telemetry_records_per_minute_max,
} from './telemetry_store'
import type { Attempt } from '../shared/line_history'
import { telemetry_route } from './http_telemetry'

const noon = new Date(2026, 11, 16, 12).getTime()
const folder = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'taps-')), 'telemetry')
const tap = (t: number, name = 'Settings'): TelemetryRecord =>
  ({ t, ev: 'tap', page: 'a1b2c3d4', dev: 'ipad', scr: 'home/overview', name, kind: 'disc' })
const lines = (directory: string, day = telemetry_day(noon)) =>
  fs.readFileSync(path.join(directory, telemetry_file(day)), 'utf8').trim().split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>)

function store_at(directory: string, clock: { now: number }) {
  const logged: string[] = []
  const log = (line: string) => logged.push(line)
  const store = new TelemetryStore({ directory, now_ms: () => clock.now, log })
  return { store, logged }
}

test('how long the microphone took to start is kept with its step', () => {
  const sent = { t: noon, ev: 'microphone', page: 'a1b2c3d4', dev: 'phone', scr: 'board' }
  expect(telemetry_record_parse({ ...sent, name: 'opened', ms: 640.4 }, noon)).toMatchObject({
    ev: 'microphone', name: 'opened', ms: 640,
  })
  expect(telemetry_record_parse({ ...sent, name: 'opened', ms: -1 }, noon)).toBeNull()
})

test('records are kept one a line in the file of their day, the next day in its own', async () => {
  const directory = folder()
  const clock = { now: noon }
  const { store } = store_at(directory, clock)

  expect(store.accept([tap(noon), tap(noon + 1)], 0)).toEqual({ kind: 'kept', kept: 2, refused: 0 })
  await store.settled()
  expect(lines(directory).map((one) => one.name)).toEqual(['Settings', 'Settings'])

  clock.now = noon + 24 * 60 * 60 * 1000
  store.accept([tap(clock.now, 'Back')], 3)
  await store.settled()
  const tomorrow = lines(directory, telemetry_day(clock.now))
  expect(tomorrow.map((one) => one.ev)).toEqual(['tap', 'dropped'])
  expect(tomorrow[1]!.n).toBe(3)
  expect(lines(directory)).toHaveLength(2)
})

test('a minute takes its most records, the rest are refused and counted, then none', async () => {
  const directory = folder()
  const clock = { now: noon }
  const { store } = store_at(directory, clock)
  const many = Array.from({ length: telemetry_records_per_minute_max - 1 }, (_, i) => tap(noon + i))

  expect(store.accept(many, 0)).toMatchObject({ kind: 'kept', refused: 0 })
  expect(store.accept([tap(noon), tap(noon)], 0)).toEqual({ kind: 'kept', kept: 1, refused: 1 })
  expect(store.accept([tap(noon)], 0)).toEqual({ kind: 'busy' })

  clock.now += 60_000
  expect(store.accept([tap(clock.now)], 0)).toMatchObject({ kind: 'kept', kept: 1 })
  await store.settled()
  expect(lines(directory).filter((one) => one.ev === 'tap')).toHaveLength(
    telemetry_records_per_minute_max + 1,
  )
})

test('a day stops at its bytes, saying once that it is full', async () => {
  const directory = folder()
  fs.mkdirSync(directory, { recursive: true })
  const file = path.join(directory, telemetry_file(telemetry_day(noon)))
  fs.writeFileSync(file, `${'x'.repeat(telemetry_day_bytes_max - 10)}\n`)
  const clock = { now: noon }
  const { store } = store_at(directory, clock)

  store.accept([tap(noon)], 0)
  clock.now += 60_000
  store.accept([tap(clock.now)], 0)
  await store.settled()

  const text = fs.readFileSync(file, 'utf8')
  expect(text.endsWith('"ev":"full"}\n')).toBe(true)
  expect(text.match(/"full"/g)).toHaveLength(1)
  expect(fs.statSync(file).size).toBeLessThan(telemetry_day_bytes_max + 100)
})

test('days past those kept go, then the oldest until the bytes kept are bounded', async () => {
  const directory = folder()
  fs.mkdirSync(directory, { recursive: true })
  const today = telemetry_day(noon)
  const day_ago = (n: number) => telemetry_day(new Date(2026, 11, 16 - n, 12).getTime())
  const write = (day: string, bytes: number) =>
    fs.writeFileSync(path.join(directory, telemetry_file(day)), 'x'.repeat(bytes))

  write(day_ago(20), 10)
  write(day_ago(14), 10)
  write(day_ago(13), 10)
  write(today, 10)
  fs.writeFileSync(path.join(directory, 'notes.txt'), 'kept')
  await telemetry_prune(directory, today, () => undefined)
  expect(fs.readdirSync(directory).sort()).toEqual(
    [telemetry_file(day_ago(13)), telemetry_file(today), 'notes.txt'].sort(),
  )

  const big = telemetry_kept_bytes_max / 4
  for (const n of [1, 2, 3, 4]) write(day_ago(n), big)
  await telemetry_prune(directory, today, () => undefined)
  const left = fs.readdirSync(directory).filter((name) => name.startsWith('taps-')).sort()
  expect(left).toEqual([telemetry_file(day_ago(3)), telemetry_file(day_ago(2)),
    telemetry_file(day_ago(1)), telemetry_file(today)].sort())
})

test('a write that fails is told and passed by, and the store takes the next', async () => {
  const blocker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'taps-')), 'file')
  fs.writeFileSync(blocker, '')
  const clock = { now: noon }
  const { store, logged } = store_at(path.join(blocker, 'telemetry'), clock)

  expect(store.accept([tap(noon)], 0).kind).toBe('kept')
  await store.settled()
  expect(logged[0]).toStartWith('telemetry: not kept')
  expect(store.accept([tap(noon)], 0).kind).toBe('kept')
  await store.settled()
})

const url = `http://localhost${telemetry_path}`
const posted = (body: string, type = 'application/json') => {
  const length = String(new TextEncoder().encode(body).byteLength)
  const headers = { 'content-type': type, 'content-length': length }
  return new Request(url, { method: 'POST', headers, body })
}

test('the route keeps known fields only, and counts records not of the shape', async () => {
  const directory = folder()
  const { store } = store_at(directory, { now: noon })
  const records = [
    { ...tap(noon), words: 'typed by the person', board: 'fec92a25ee000001' },
    { ...tap(noon), ev: 'scribble' },
    { ...tap(noon), name: 'n'.repeat(200) },
    { ...tap(noon + 5 * 24 * 60 * 60 * 1000), name: 'Line\none' },
  ]
  const response = await telemetry_route(posted(JSON.stringify({ records })), store, () => noon)

  expect(response.status).toBe(204)
  await store.settled()
  const kept = lines(directory)
  expect(kept).toHaveLength(3)
  expect(kept[0]).toEqual({ ...tap(noon), board: 'fec92a25ee000001' })
  expect(kept[1]).toMatchObject({ t: noon, name: 'Line one' })
  expect(kept[2]).toMatchObject({ ev: 'dropped', n: 2 })
})

test('the route refuses anything but a bounded batch, posted, keeping none', async () => {
  const directory = folder()
  const { store } = store_at(directory, { now: noon })
  const big = JSON.stringify({ records: [], pad: 'a'.repeat(telemetry_body_bytes_max) })
  const many = JSON.stringify({ records: Array.from({ length: 101 }, () => tap(noon)) })
  const route = (request: Request) => telemetry_route(request, store, () => noon)
  const refusals = await Promise.all([
    route(new Request(url)),
    route(posted('[1, 2]')),
    route(posted('{"records": 3}')),
    route(posted('{')),
    route(posted('{"records": []}', 'text/plain')),
    route(posted(big)),
    route(posted(many)),
  ])

  expect(refusals.map((response) => response.status)).toEqual([405, 400, 400, 400, 415, 413, 400])
  await store.settled()
  expect(fs.existsSync(directory)).toBe(false)
})

test('the route says busy past the minute; a Mac with no store keeps nothing', async () => {
  const { store } = store_at(folder(), { now: noon })
  const batch = JSON.stringify({ records: Array.from({ length: 100 }, () => tap(noon)) })
  const statuses: number[] = []

  for (let i = 0; i < telemetry_records_per_minute_max / 100 + 1; i++) {
    statuses.push((await telemetry_route(posted(batch), store, () => noon)).status)
  }

  expect(statuses.at(-2)).toBe(204)
  expect(statuses.at(-1)).toBe(429)
  expect((await telemetry_route(posted(batch), undefined, () => noon)).status).toBe(204)
  await store.settled()
})

test('a minute caps batches carrying only malformed or dropped records', async () => {
  const { store } = store_at(folder(), { now: noon })
  const bad = JSON.stringify({ records: [{ ev: 'nonsense' }], dropped: 1 })
  const statuses: number[] = []

  for (let i = 0; i <= telemetry_records_per_minute_max; i++) {
    statuses.push((await telemetry_route(posted(bad), store, () => noon)).status)
  }

  expect(statuses.filter((status) => status === 204)).toHaveLength(
    telemetry_records_per_minute_max,
  )
  expect(statuses.at(-1)).toBe(429)
  await store.settled()
})

test('mixed valid and malformed batches stay within the per-minute line bound', async () => {
  const directory = folder()
  const { store } = store_at(directory, { now: noon })
  const mixed = JSON.stringify({ records: [tap(noon), { ev: 'nonsense' }] })
  const statuses: number[] = []

  for (let i = 0; i < telemetry_records_per_minute_max / 2; i++) {
    statuses.push((await telemetry_route(posted(mixed), store, () => noon)).status)
  }

  expect(statuses.every((status) => status === 204)).toBe(true)
  expect((await telemetry_route(posted(mixed), store, () => noon)).status).toBe(429)
  await store.settled()
  expect(lines(directory)).toHaveLength(telemetry_records_per_minute_max)
})

test('connection reports share the budget and strip unknown fields', async () => {
  const { store } = store_at(folder(), { now: noon })
  const failed = {
    start: noon - 1200, ms: 1000, stage: 'checks', why: 'turned_away', meeting: 'abcdef00',
    status: 200, dev: 'ipad', sent: 4, got: 0, heard: 0,
  } as const
  const recovered = { ...failed, start: noon - 50, ms: 50, stage: 'open', why: 'open' } as const
  const sent = (failures: unknown[]) => posted(JSON.stringify({ failures, recovered }))
  const route = (failures: unknown[]) =>
    telemetry_route(sent(failures), store, () => noon, (batch, open) => {
      expect(batch).toEqual([failed])
      expect(open).toEqual(recovered)
      return true
    })
  for (const bad of [
    { why: 'private words' }, { meeting: '192.0.2.1' }, { sent: -1 }, { start: 0 },
    { dev: 'another device' }, { stage: 'constructor' },
  ]) {
    expect((await route([{ ...failed, ...bad }])).status).toBe(400)
  }
  expect((await route(Array(17).fill(failed))).status).toBe(400)
  const speed = { steps: { offer: 3, path: 90 }, came: 'sight', came_ms: 7, way: 'hh', trip_ms: 4 }
  const odd = { steps: { offer: -1, words: 1 }, came: 'home', way: '192.0.2.1', trip_ms: 'x' }
  for (const [given, kept] of [[speed, speed], [odd, {}]] as const) {
    const up = JSON.stringify({ failures: [], recovered: { ...recovered, ...given } })
    const answer = await telemetry_route(posted(up), store, () => noon, (batch, open) => {
      expect(batch).toEqual([])
      expect(open).toEqual({ ...recovered, ...kept } as Attempt)
      return true
    })
    expect(answer.headers.get('x-yink-history')).toBe('kept')
  }
  const ok = await route([{ ...failed, text: 'private words', address: '192.0.2.1' }])
  expect(ok.headers.get('x-yink-history')).toBe('kept')
  const lost = await telemetry_route(sent([failed]), store, () => noon, () => false)
  expect(lost.headers.has('x-yink-history')).toBe(false)
  expect(lost.status).toBe(503)
  expect(store.reserve_history(telemetry_records_per_minute_max - 18)).toBe(true)
  expect((await route([failed])).status).toBe(429)
})

test('a linked day file is refused, an ordinary one is written and counted whole', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taps-link-'))
  try {
    const directory = path.join(root, 'telemetry')
    const outside = path.join(root, 'outside.txt')
    fs.mkdirSync(directory)
    fs.writeFileSync(outside, 'outside\n')
    const day_file = path.join(directory, telemetry_file(telemetry_day(noon)))
    fs.symlinkSync(outside, day_file)
    const { store, logged } = store_at(directory, { now: noon })

    expect(store.accept([tap(noon)], 0)).toEqual({ kind: 'kept', kept: 1, refused: 0 })
    await store.settled()
    expect(fs.readFileSync(outside, 'utf8')).toBe('outside\n')
    expect(fs.existsSync(day_file)).toBe(true)

    fs.unlinkSync(day_file)
    const own = path.join(root, 'own.txt')
    fs.writeFileSync(own, '')
    fs.linkSync(own, day_file)
    expect(store.accept([tap(noon)], 0)).toEqual({ kind: 'kept', kept: 1, refused: 0 })
    await store.settled()
    expect(fs.readFileSync(own, 'utf8')).toBe('')
    expect(fs.readFileSync(outside, 'utf8')).toBe('outside\n')

    fs.unlinkSync(day_file)
    expect(store.accept([tap(noon)], 0)).toEqual({ kind: 'kept', kept: 1, refused: 0 })
    await store.settled()
    expect(fs.lstatSync(day_file).isFile()).toBe(true)
    expect(fs.statSync(day_file).nlink).toBe(1)
    expect(fs.readFileSync(day_file, 'utf8')).toContain('"ev":"tap"')

    fs.rmSync(directory, { recursive: true })
    const elsewhere = path.join(root, 'elsewhere')
    fs.mkdirSync(elsewhere)
    fs.symlinkSync(elsewhere, directory)
    expect(store.accept([tap(noon)], 0)).toEqual({ kind: 'kept', kept: 1, refused: 0 })
    await store.settled()
    expect(fs.readdirSync(elsewhere)).toEqual([])
    expect(logged.some((line) => line.startsWith('telemetry: not kept'))).toBe(true)

    fs.rmSync(directory, { force: true })
    fs.writeFileSync(directory, 'a file here')
    expect(store.accept([tap(noon)], 0)).toEqual({ kind: 'kept', kept: 1, refused: 0 })
    await store.settled()
    expect(fs.statSync(directory).isFile()).toBe(true)

    fs.rmSync(directory, { force: true })
    fs.mkdirSync(directory)
    expect(store.accept([tap(noon)], 0)).toEqual({ kind: 'kept', kept: 1, refused: 0 })
    await store.settled()
    const written_again = path.join(directory, telemetry_file(telemetry_day(noon)))
    expect(fs.statSync(written_again).size).toBeGreaterThan(0)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a linked telemetry folder named with a trailing separator is left untouched', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taps-link-sep-'))
  try {
    const outside = path.join(root, 'outside')
    fs.mkdirSync(outside)
    const old = path.join(outside, telemetry_file('2020-01-01'))
    fs.writeFileSync(old, 'keep me\n')
    const directory = path.join(root, 'telemetry')
    fs.symlinkSync(outside, directory)
    const { store, logged } = store_at(directory + path.sep, { now: noon })

    expect(store.accept([tap(noon)], 0)).toEqual({ kind: 'kept', kept: 1, refused: 0 })
    await store.settled()
    expect(fs.existsSync(directory)).toBe(true)
    expect(fs.readdirSync(outside)).toEqual([telemetry_file('2020-01-01')])
    expect(fs.readFileSync(old, 'utf8')).toBe('keep me\n')
    expect(logged.some((line) => line.startsWith('telemetry: not kept'))).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a linked data folder keeps telemetry from being written or pruned outside', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taps-linked-data-'))
  try {
    const outside = path.join(root, 'outside')
    const data = path.join(root, 'data')
    const outside_telemetry = path.join(outside, 'telemetry')
    fs.mkdirSync(outside_telemetry, { recursive: true })
    const old_day = path.join(outside_telemetry, telemetry_file('2020-01-01'))
    fs.writeFileSync(old_day, 'kept outside\n')
    fs.symlinkSync(outside, data)
    const logged: string[] = []
    const store = new TelemetryStore({
      directory: path.join(data, 'telemetry'),
      now_ms: () => noon,
      log: (line) => logged.push(line),
    })

    expect(store.accept([tap(noon)], 0)).toEqual({ kind: 'kept', kept: 1, refused: 0 })
    await store.settled()

    expect(fs.existsSync(old_day)).toBe(true)
    expect(fs.readdirSync(outside_telemetry)).toEqual([telemetry_file('2020-01-01')])
    expect(logged.some((line) => line.startsWith('telemetry: not kept'))).toBe(true)
    expect(fs.existsSync(path.join(data, 'telemetry', telemetry_file(telemetry_day(noon)))))
      .toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a cut-short telemetry write does not swallow the next record', async () => {
  const directory = folder()
  fs.mkdirSync(directory, { recursive: true })
  const file = path.join(directory, telemetry_file(telemetry_day(noon)))
  const first = `${JSON.stringify(tap(noon, 'First'))}\n`
  const cut = JSON.stringify(tap(noon, 'Second')).slice(0, 12)
  fs.writeFileSync(file, `${first}${cut}`)
  const { store } = store_at(directory, { now: noon })
  expect(store.accept([tap(noon, 'Third')], 0)).toEqual({ kind: 'kept', kept: 1, refused: 0 })
  await store.settled()
  const names = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
    try {
      return (JSON.parse(line) as { name?: string }).name ?? '?'
    } catch {
      return '<damaged>'
    }
  })
  expect(names).toEqual(['First', 'Third'])
})


test('future-dated tap files count toward the kept total', async () => {
  const directory = folder()
  fs.mkdirSync(directory, { recursive: true })
  const day_ms = 24 * 60 * 60 * 1000
  try {
    for (let ahead = 1; ahead <= 14; ahead += 1) {
      const day = telemetry_day(noon + ahead * day_ms)
      const file = path.join(directory, telemetry_file(day))
      fs.writeFileSync(file, '')
      fs.truncateSync(file, telemetry_day_bytes_max)
    }
    const { store } = store_at(directory, { now: noon })
    expect(store.accept([tap(noon)], 0)).toEqual({ kind: 'kept', kept: 1, refused: 0 })
    await store.settled()
    const kept = fs.readdirSync(directory)
      .filter((name) => name.startsWith('taps-'))
      .reduce((total, name) => total + fs.statSync(path.join(directory, name)).size, 0)
    expect(kept).toBeLessThanOrEqual(telemetry_kept_bytes_max)
  } finally {
    fs.rmSync(path.dirname(directory), { recursive: true, force: true })
  }
})
