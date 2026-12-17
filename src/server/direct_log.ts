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
import type { LineEvent } from './direct'

export const direct_log_name = 'direct_log.jsonl'
export const direct_log_records_max = 1000

const mark_chars = 6
// A reason may be all characters JSON writes as six.
const why_chars_max = 120
const record_chars_max = 1024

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
): (event: LineEvent) => void {
  assert(path.isAbsolute(directory), 'the log is kept in the data directory')
  assert(Number.isFinite(now_ms()), 'each record has its time')
  const file = path.join(directory, direct_log_name)
  let count = records_count(file)
  let said = false

  const write = (record: object) => {
    const line = `${JSON.stringify({ at: new Date(now_ms()).toISOString(), ...record })}\n`
    assert(line.length <= record_chars_max, 'a record is one short line')
    assert(line.indexOf('\n') === line.length - 1, 'a record is one line')
    try {
      fs.appendFileSync(file, line, { mode: 0o600 })
      count += 1
      if (count >= 2 * direct_log_records_max) count = records_trim(file)
      assert(count < 2 * direct_log_records_max, 'the log stays small')
    } catch (error) {
      if (!said) log(`direct: the log was not kept: ${(error as Error).message.slice(0, 120)}`)
      said = true
    }
  }

  write({ what: 'started' })
  return ({ device, why, ...event }) =>
    write({ device: device_mark(device), ...event, why: why?.slice(0, why_chars_max) })
}

function records_read(file: string): string[] {
  assert(path.basename(file) === direct_log_name, 'only the log is read here')
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '')
}

function records_count(file: string): number {
  assert(path.isAbsolute(file), 'the log is counted where it is kept')
  try {
    return records_read(file).length
  } catch {
    // None kept yet.
    return 0
  }
}

function records_trim(file: string): number {
  assert(path.isAbsolute(file), 'the log is trimmed where it is kept')
  const kept = records_read(file).slice(-direct_log_records_max)
  fs.writeFileSync(`${file}.tmp`, `${kept.join('\n')}\n`, { mode: 0o600 })
  fs.renameSync(`${file}.tmp`, file)
  assert(kept.length <= direct_log_records_max, 'the oldest went')
  return kept.length
}
