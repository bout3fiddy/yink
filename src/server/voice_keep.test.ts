import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { telemetry_day } from './telemetry_store'
import { VoiceKeep, voice_day_bytes_max, voice_days_kept, voice_prune } from './voice_keep'

const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'voice-keep-'))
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

test('over its bytes, the oldest days go first', async () => {
  const directory = folder()
  const today = telemetry_day(now)
  const days = [3, 2, 1].map((n) => telemetry_day(now - n * day_ms))
  for (const day of [...days, today]) fs.mkdirSync(path.join(directory, day))
  // Three days of 200 MB each in sparse files: with today's room, only the newest fits.
  for (const day of days) {
    const file = path.join(directory, day, 'big.webm')
    fs.writeFileSync(file, '')
    fs.truncateSync(file, 200 * 1024 * 1024)
  }
  expect(voice_day_bytes_max).toBeLessThan(200 * 1024 * 1024)
  await voice_prune(directory, today, () => undefined)
  expect(fs.readdirSync(directory).sort()).toEqual([days[2]!, today])
})
