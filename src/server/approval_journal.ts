// The first guest approval upgrades this board's journal. The checksum still
// covers the complete envelope in order. Each request occupies one row, with
// its draft and retry keys uniquely indexed inside the same transaction.
import fs from 'node:fs'
import path from 'node:path'
import { sqlite_open, type Sqlite } from '../runtime/sqlite'
import { assert } from '../shared/assert'
import { events_count_max } from '../shared/whiteboard'

const magic = Buffer.from('SQLite format 3\0')
const schema = `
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

function open(file: string): Sqlite {
  // A crash can leave a rollback journal. SQLite recovers it on first read.
  for (const suffix of ['-journal', '-wal', '-shm']) {
    const part = fs.lstatSync(file + suffix, { throwIfNoEntry: false })
    if (part && !part.isFile()) throw Error('Invalid journal companion.')
  }
  assert(path.isAbsolute(file), 'the database belongs to an absolute board directory')
  const db = sqlite_open(file)
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function journal_read(file: string, limit: number): Uint8Array {
  assert(limit > 0, 'a journal has a positive byte budget')
  assert(path.basename(file) === 'events.state', 'a staging file is never read as committed')
  const db = open(file)
  try {
    const row = db.prepare('SELECT header, metadata FROM journal WHERE id=1').get()
    if (!(row?.header instanceof Uint8Array) || typeof row.metadata !== 'string') {
      throw Error('Missing journal envelope.')
    }

    const entries = db.prepare('SELECT entry FROM events ORDER BY position LIMIT ?')
      .all(events_count_max + 1)
    if (entries.length > events_count_max) throw Error('Too many requests.')

    const events = entries.map(({ entry }) => {
      if (typeof entry !== 'string') throw Error('Invalid request row.')
      return JSON.parse(entry)
    })
    const meta = JSON.parse(row.metadata)
    if (Object.hasOwn(meta, 'events')) throw Error('Duplicate event sequence.')
    const payload = JSON.stringify({ events, ...meta })
    const bytes = Buffer.concat([row.header, Buffer.from(payload)])
    if (bytes.length > limit) throw Error('Oversized journal.')
    return bytes
  } finally {
    db.close()
  }
}

function replace(db: Sqlite, bytes: Uint8Array, first: boolean) {
  const start = bytes.indexOf(10) + 1
  assert(start > 0, 'an envelope has a header')
  const { events, ...rest } = JSON.parse(new TextDecoder().decode(bytes.subarray(start)))
  assert(Array.isArray(events) && events.length <= events_count_max, 'bounded event rows')
  db.exec('BEGIN IMMEDIATE')
  try {
    if (first) db.exec(schema)
    db.prepare('INSERT OR REPLACE INTO journal VALUES(1, ?, ?)')
      .run(bytes.subarray(0, start), JSON.stringify(rest))
    // Rotation can remove an answered request from the middle. Key by
    // identity, so moving a surviving request never collides with itself.
    const ids = events.map((event) => event.id)
    assert(new Set(ids).size === events.length, 'every row has its own identity')
    db.prepare('DELETE FROM events WHERE id NOT IN (SELECT value FROM json_each(?))')
      .run(JSON.stringify(ids))
    const put = db.prepare(`
      INSERT INTO events VALUES(?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET entry=excluded.entry, position=excluded.position
      WHERE entry <> excluded.entry OR position <> excluded.position
    `)
    for (const [position, event] of events.entries()) {
      put.run(event.id, position, JSON.stringify(event))
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function journal_save(file: string, bytes: Uint8Array, first: boolean): void {
  const name = first ? 'events.state.tmp' : 'events.state'
  assert(path.basename(file) === name, 'only a staging file can be replaced at creation')
  assert(bytes.length > magic.length, 'the event envelope includes its header')
  if (first) {
    fs.rmSync(file, { force: true })
    fs.rmSync(file + '-journal', { force: true })
    fs.closeSync(fs.openSync(file, 'wx', 0o600))
  }

  const db = open(file)
  try {
    replace(db, bytes, first)
    assert(fs.statSync(file).size > magic.length, 'a committed database has a header and pages')
  } finally {
    db.close()
  }
}
