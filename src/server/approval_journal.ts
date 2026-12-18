// The first guest approval upgrades this board's journal. The checksum still
// covers the complete envelope in order. Each request occupies one row, with
// its draft and retry keys uniquely indexed inside the same transaction.
import fs from 'node:fs'
import path from 'node:path'
import { sqlite_open, sqlite_write, type Sqlite } from '../runtime/sqlite'
import { assert } from '../shared/assert'
import { events_count_max } from '../shared/whiteboard'

const magic = Buffer.from('SQLite format 3\0')
export const journal_schema = `
  CREATE TABLE journal (id INTEGER PRIMARY KEY CHECK(id = 1), header BLOB, metadata TEXT);
  CREATE TABLE events (id TEXT PRIMARY KEY, position INTEGER NOT NULL, entry TEXT NOT NULL);
  CREATE UNIQUE INDEX receipt ON events(json_extract(entry, '$.request_id'));
  CREATE UNIQUE INDEX decision ON events(json_extract(entry, '$.approval.draft'));
  PRAGMA user_version=1;
`

export function journal_sqlite(file: string): boolean {
  assert(path.isAbsolute(file), 'journal paths are absolute')
  assert(path.basename(file) === 'events.state', 'only the event journal changes format')
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isFile()) throw Error('Invalid event journal.')
  const fd = fs.openSync(file, 'r')
  try {
    const bytes = Buffer.alloc(magic.length)
    fs.readSync(fd, bytes)
    return bytes.equals(magic)
  } finally {
    fs.closeSync(fd)
  }
}

export function journal_open(file: string, create = false): Sqlite {
  // A crash can leave a rollback journal. SQLite recovers it on first read.
  for (const suffix of ['-journal', '-wal', '-shm']) {
    const part = fs.lstatSync(file + suffix, { throwIfNoEntry: false })
    if (part && (!part.isFile() || part.nlink !== 1)) throw Error('Invalid journal companion.')
  }
  assert(path.isAbsolute(file), 'the database belongs to an absolute board directory')
  assert(!create || path.basename(file) !== 'events.state', 'first approval goes to staging')
  if (create) fs.closeSync(fs.openSync(file, 'wx', 0o600))
  const db = sqlite_open(file)
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function journal_read(file: string, limit: number, header = false): Uint8Array {
  assert(limit > 0, 'a journal has a positive byte budget')
  assert(path.basename(file) === 'events.state', 'a staging file is never read as committed')
  const db = journal_open(file)
  try {
    if (!header) return journal_rows_read(db, limit)
    const row = db.prepare('SELECT header FROM journal WHERE id=1').get()
    if (!(row?.header instanceof Uint8Array)) throw Error('Missing journal envelope.')
    return row.header
  } finally {
    db.close()
  }
}

export function journal_rows_read(db: Sqlite, limit: number): Uint8Array {
  assert(limit > 0, 'a journal has a positive byte budget')
  const row = db.prepare('SELECT header, metadata FROM journal WHERE id=1').get()
  if (!(row?.header instanceof Uint8Array) || typeof row.metadata !== 'string') {
    throw Error('Missing journal envelope.')
  }

  const entries = db.prepare('SELECT entry FROM events ORDER BY position LIMIT ?')
  const events = []
  let size = row.header.length + Buffer.byteLength(row.metadata)
  for (const { entry } of entries.iterate(events_count_max + 1)) {
    if (events.length === events_count_max) throw Error('Too many requests.')
    if (typeof entry !== 'string') throw Error('Invalid request row.')
    size += Buffer.byteLength(entry)
    if (size > limit) throw Error('Oversized journal.')
    events.push(JSON.parse(entry))
  }
  const meta = JSON.parse(row.metadata)
  if (Object.hasOwn(meta, 'events')) throw Error('Duplicate event sequence.')
  const payload = JSON.stringify({ events, ...meta })
  const bytes = Buffer.concat([row.header, Buffer.from(payload)])
  if (bytes.length > limit) throw Error('Oversized journal.')
  assert(bytes.length > row.header.length, 'the payload includes the event sequence')
  return bytes
}

type PositionRow = { readonly key: string; readonly position: number }

function preserved_positions(
  prior: readonly PositionRow[],
  keys: readonly string[],
  limit: number,
): number[] {
  assert(keys.length <= limit, 'ordered rows fit their bound')
  assert(prior.length <= limit, 'stored rows fit their bound')
  const by_key = new Map(prior.map((row) => [row.key, row.position]))
  let max_pos = prior.length > 0 ? Math.max(-1, prior.at(-1)!.position) : -1
  let last_pos = Number.NEGATIVE_INFINITY
  const positions: number[] = []
  let preserved = max_pos < Number.MAX_SAFE_INTEGER - limit

  for (const key of keys) {
    const existing = by_key.get(key)
    if (existing !== undefined) {
      if (existing <= last_pos) {
        preserved = false
        break
      }
      positions.push(existing)
      last_pos = existing
    } else {
      max_pos = Math.max(max_pos, last_pos) + 1
      positions.push(max_pos)
      last_pos = max_pos
    }
  }

  const ordered = preserved ? positions : keys.map((_, index) => index)
  assert(ordered.length === keys.length, 'every row gets a position')
  return ordered
}

// Keep surviving rows at their existing positions so rotation deletes the outgoing
// request and appends the incoming one without rewriting its neighbours.
function events_sync(db: Sqlite, events: readonly { readonly id: string }[]): void {
  assert(events.length <= events_count_max, 'the set of retained request ids fits')
  const rows = db.prepare('SELECT id, position, entry FROM events ORDER BY position LIMIT ?')
    .all(events_count_max + 1)
  if (rows.length > events_count_max) throw Error('Too many requests.')

  const prior = rows.map((row) => {
    if (typeof row.id !== 'string' || !Number.isSafeInteger(row.position) ||
        typeof row.entry !== 'string') {
      throw Error('Invalid request row.')
    }
    return { key: row.id, position: row.position as number, entry: row.entry }
  })
  const by_id = new Map(prior.map((row) => [row.key, row]))
  const keep = new Set(events.map((event) => event.id))
  const gone = db.prepare('DELETE FROM events WHERE id = ?')
  for (const row of prior) {
    if (!keep.has(row.key)) gone.run(row.key)
  }

  const positions = preserved_positions(prior, events.map((event) => event.id), events_count_max)
  const add = db.prepare('INSERT INTO events VALUES(?, ?, ?)')
  const edit = db.prepare('UPDATE events SET position = ?, entry = ? WHERE id = ?')
  for (const [index, event] of events.entries()) {
    const position = positions[index]!
    const entry = JSON.stringify(event)
    const prev = by_id.get(event.id)
    if (prev === undefined) add.run(event.id, position, entry)
    else if (prev.position !== position || prev.entry !== entry) {
      edit.run(position, entry, event.id)
    }
  }
  assert(keep.size === events.length, 'every event id is distinct')
}

// Share the format and both unique indexes with the board file. A legacy envelope may
// have no row identities yet, or a different JSON spelling covered by its checksum.
// In that case the board file keeps its exact bytes until BoardEvents next replaces it.
export function journal_rows_write(db: Sqlite, bytes: Uint8Array): boolean {
  const start = bytes.indexOf(10) + 1
  if (!start) return false
  const payload = new TextDecoder().decode(bytes.subarray(start))
  if (!payload.startsWith('{"events":[')) return false
  let saved
  try {
    saved = JSON.parse(payload)
  } catch {
    return false
  }
  const { events, ...rest } = saved
  if (!Array.isArray(events) || !events.every((e) => typeof e?.id === 'string')) return false
  if (JSON.stringify({ events, ...rest }) !== payload) return false

  if (events.length > events_count_max) return false
  const ids = events.map((event) => event.id)
  if (new Set(ids).size !== events.length) return false
  assert(start > 0 && start < bytes.length, 'the envelope has both header and payload')
  db.prepare('INSERT OR REPLACE INTO journal VALUES(1, ?, ?)')
    .run(bytes.subarray(0, start), JSON.stringify(rest))
  events_sync(db, events)
  return true
}

export function journal_save(file: string, bytes: Uint8Array, first: boolean): void {
  const name = first ? 'events.state.tmp' : 'events.state'
  assert(path.basename(file) === name, 'only a staging file can be replaced at creation')
  assert(bytes.length > magic.length, 'the event envelope includes its header')
  if (first) {
    fs.rmSync(file, { force: true })
    fs.rmSync(file + '-journal', { force: true })
  }

  const db = journal_open(file, first)
  try {
    sqlite_write(db, () => {
      if (first) db.exec(journal_schema)
      const saved = journal_rows_write(db, bytes)
      assert(saved, 'only the current journal goes to SQLite')
    })
    assert(fs.statSync(file).size > magic.length, 'a committed database has a header and pages')
  } finally {
    db.close()
  }
}
