// When each device's own line (direct.ts) opened, closed or could not be had, kept across
// restarts: server.log begins again at every start and says no times, so a phone that lost its
// computer left nothing to look at. The start of each run is written too, since a restart
// closes every line. A device is named by a few letters of a digest, enough to tell two apart;
// no address is kept, and nothing of what a line carried. The oldest records go first.
// Read it with `cat <data>/direct_log.jsonl`.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import { history_ms } from '../shared/line_history'
import { folder_use, private_file_read, text_write } from '../cli/context_files'
import type { LineEvent } from './direct'

export const direct_log_name = 'direct_log.jsonl'
export const direct_log_records_max = 1000

const mark_chars = 6
// A reason may be all characters JSON writes as six.
const why_chars_max = 120
const record_chars_max = 1024
const log_bytes_max = 2 * direct_log_records_max * record_chars_max

function device_mark(token: string): string {
  assert(/^[0-9a-f]{64}$/.test(token), 'a device is known by its token')
  const mark = createHash('sha256').update(token).digest('hex').slice(0, mark_chars)
  assert(mark.length === mark_chars, 'a mark tells two devices apart')
  return mark
}

// Writes the run's start, and returns what writes each event. A record that cannot be written
// costs the record, never the line; it is said once.
export function direct_log_keep(
  directory: string,
  now_ms: () => number,
  log: (line: string) => void,
) {
  assert(path.isAbsolute(directory), 'the log is kept in the data directory')
  assert(Number.isFinite(now_ms()), 'each record has its time')
  const hold = <T>(use: (file: string) => T): T =>
    folder_use([directory], (held) => use(path.join(held, direct_log_name)))
  let count = 0
  let next = -Infinity
  let said = false

  const failed = (error: unknown) => {
    if (!said) log(`direct: the log was not kept: ${(error as Error).message.slice(0, 120)}`)
    said = true
    return false
  }

  // Swept by the existing peer timer even on days no device tries to connect.
  const prune = () => {
    const now = now_ms()
    if (now < next && count < 2 * direct_log_records_max) return
    try {
      const records = hold(records_read)
      const current = retained(records, now)
      if (current.length !== records.length) hold((file) => records_replace(file, current))
      count = current.length
      assert(count < 2 * direct_log_records_max, 'rotation bounds the retained records')
      next = Infinity
      for (const line of current) next = Math.min(next, record_time(line) + history_ms)
    } catch (error) {
      next = now + 60_000
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failed(error)
    }
  }

  const write = (record: object) => {
    prune()
    if (count >= 2 * direct_log_records_max) return false
    const line = `${JSON.stringify({ at: new Date(now_ms()).toISOString(), ...record })}\n`
    assert(line.length <= record_chars_max, 'a record is one short line')
    assert(line.indexOf('\n') === line.length - 1, 'a record is one line')
    try {
      hold((file) => log_append(file, line))
      count += 1
      next = Math.min(next, record_time(line) + history_ms)
      if (count >= 2 * direct_log_records_max) prune()
      return true
    } catch (error) {
      return failed(error)
    }
  }

  write({ what: 'started' })
  const keep = ({ device, why, ...event }: LineEvent) =>
    write({ device: device_mark(device), ...event, why: why?.slice(0, why_chars_max) })
  return Object.assign(keep, { prune })
}

function log_append(file: string, line: string): void {
  assert(line.endsWith('\n'), 'a record is written whole')
  const constants = fs.constants
  const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT |
    constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0)
  const descriptor = fs.openSync(file, flags, 0o600)

  try {
    const stat = fs.fstatSync(descriptor)
    const uid = process.getuid?.()
    const plain = stat.isFile() && stat.nlink === 1 && (uid === undefined || stat.uid === uid)
    if (!plain || (stat.mode & 0o077) !== 0 || stat.size > log_bytes_max) {
      throw new Error('the log is not a private file')
    }
    assert(Buffer.byteLength(line) <= record_chars_max * 4, 'a record stays short')
    fs.writeSync(descriptor, line)
  } finally {
    fs.closeSync(descriptor)
  }
}

function records_read(file: string): string[] {
  assert(path.basename(file) === direct_log_name, 'only the log is read here')
  return private_file_read(file, log_bytes_max).split('\n').filter((line) => line !== '')
}

function record_time(line: string): number {
  assert(typeof line === 'string', 'the log holds JSON lines')
  try {
    const record = JSON.parse(line)
    const at = Date.parse(record.at)
    return Math.min(at, record.attempt?.start ?? at)
  } catch {
    return NaN
  }
}

function retained(records: string[], now: number): string[] {
  assert(Number.isFinite(now), 'expiry uses wall time')
  const valid = records.filter((line) => record_time(line) > now - history_ms)
  return valid.length >= 2 * direct_log_records_max ? valid.slice(-direct_log_records_max) : valid
}

function records_replace(file: string, kept: string[]): void {
  assert(path.isAbsolute(file), 'the log is trimmed where it is kept')
  assert(kept.length < 2 * direct_log_records_max, 'the replacement fits')
  const text = kept.length ? kept.join('\n') + '\n' : ''
  text_write(file, text)
}
