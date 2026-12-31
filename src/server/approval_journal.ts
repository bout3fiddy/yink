import fs from 'node:fs'
import path from 'node:path'
import { sqlite_open, sqlite_write, type Sqlite } from '../runtime/sqlite'
import { assert, AssertionError } from '../shared/assert'
import { agent_messages_max } from '../shared/board_chat'
import { pictures_count_max } from '../shared/chat_crop'
import { events_count_max } from '../shared/whiteboard'

const magic = Buffer.from('SQLite format 3\0')
const crop_entries_max = events_count_max * (1 + pictures_count_max)

const journal_schema = `
  CREATE TABLE journal (id INTEGER PRIMARY KEY CHECK(id = 1), header BLOB, metadata TEXT);
  CREATE TABLE events (id TEXT PRIMARY KEY, position INTEGER NOT NULL, entry TEXT NOT NULL);
  CREATE UNIQUE INDEX receipt ON events(json_extract(entry, '$.request_id'));
  CREATE UNIQUE INDEX decision ON events(json_extract(entry, '$.approval.draft'));
  PRAGMA user_version=1;
`

export const journal_board_schema = `
  CREATE TABLE journal (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    header BLOB,
    metadata TEXT,
    chat_retired INTEGER
  );
  CREATE TABLE events (id TEXT PRIMARY KEY, position INTEGER NOT NULL, entry TEXT NOT NULL);
  CREATE UNIQUE INDEX receipt ON events(json_extract(entry, '$.request_id'));
  CREATE UNIQUE INDEX decision ON events(json_extract(entry, '$.approval.draft'));
  CREATE TABLE event_crops (name TEXT PRIMARY KEY, position INTEGER NOT NULL, body TEXT NOT NULL);
  CREATE TABLE event_messages (seq INTEGER PRIMARY KEY, entry TEXT NOT NULL);
`

const journal_board_v1_upgrade = `
  ALTER TABLE journal ADD COLUMN chat_retired INTEGER;
  CREATE TABLE event_crops (name TEXT PRIMARY KEY, position INTEGER NOT NULL, body TEXT NOT NULL);
  CREATE TABLE event_messages (seq INTEGER PRIMARY KEY, entry TEXT NOT NULL);
`

export type JournalEvent = { readonly id: string; [key: string]: unknown }
export type JournalMessage = { readonly answer_seq: number; [key: string]: unknown }
export type JournalState = {
  readonly events: readonly JournalEvent[]
  readonly crops: ReadonlyMap<string, string>
  readonly messages: readonly JournalMessage[]
  readonly chat_retired_through_ms: number | null
  readonly meta: Record<string, unknown>
}

export function journal_assemble(state: JournalState): Record<string, unknown> {
  assert(state.events.length <= events_count_max, 'event count is bounded')
  assert(
    (state.messages.length > 0) === (state.chat_retired_through_ms !== null),
    'agent messages carry their retirement watermark',
  )
  return {
    events: state.events,
    ...(state.crops.size > 0 && { crops: Object.fromEntries(state.crops) }),
    ...(state.messages.length > 0 && {
      agent_chat: {
        messages: state.messages,
        retired_through_ms: state.chat_retired_through_ms,
      },
    }),
    ...state.meta,
  }
}

export type JournalOwn = { readonly dev: number; readonly ino: number }

export class JournalDamage extends Error {}
export class JournalRefusal extends Error {}

const journal_refusal_codes = new Set([3, 5, 6, 8, 10, 14])
const journal_refusal_names =
  /^(SQLITE_(PERM|BUSY|LOCKED|READONLY|IOERR|CANTOPEN)|EACCES|EPERM|EIO|EBUSY)$/
function journal_failure(cause: unknown): Error {
  if (cause instanceof AssertionError || cause instanceof JournalDamage ||
      cause instanceof JournalRefusal) return cause
  const sqlite = cause as { code?: unknown; errno?: unknown; errcode?: unknown } | null
  const refused = cause instanceof Error && cause.message === 'Invalid SQLite file.' ||
    journal_refusal_names.test(String(sqlite?.code)) ||
    [sqlite?.errno, sqlite?.errcode].some((value) =>
      typeof value === 'number' && journal_refusal_codes.has(value & 0xff))
  const kind = refused ? JournalRefusal : JournalDamage
  return new kind(refused ? 'Refused event journal.' : 'Damaged event journal.', { cause })
}

export function journal_sqlite(file: string, expected: JournalOwn | null = null): boolean {
  assert(path.isAbsolute(file), 'journal paths are absolute')
  assert(path.basename(file) === 'events.state', 'only the event journal changes format')
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isFile() || stat.nlink !== 1) throw Error('Invalid event journal.')
  if (expected !== null && (expected.dev !== stat.dev || expected.ino !== stat.ino)) {
    throw Error('Invalid event journal.')
  }
  const fd = fs.openSync(file, 'r')
  try {
    const held = fs.fstatSync(fd)
    const now = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!held.isFile() || held.nlink !== 1 || held.dev !== stat.dev || held.ino !== stat.ino ||
        now === undefined || !now.isFile() || now.nlink !== 1 ||
        now.dev !== stat.dev || now.ino !== stat.ino) {
      throw Error('Invalid event journal.')
    }
    const bytes = Buffer.alloc(magic.length)
    const read = fs.readSync(fd, bytes, 0, bytes.length, 0)
    return read === magic.length && bytes.equals(magic)
  } finally {
    fs.closeSync(fd)
  }
}

export function journal_file_present(file: string): boolean {
  return journal_file_size(file) !== null
}

export function journal_file_size(file: string): number | null {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile() || stat.nlink !== 1) throw Error('Invalid SQLite file.')
  return stat.size
}

type JournalPin = { readonly fd: number; readonly path: string; readonly own: JournalOwn }

function journal_pin(file: string, expected: JournalOwn | null): JournalPin {
  assert(file.length > 0, 'a pinned database is named')
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (stat === undefined || !stat.isFile() || stat.nlink !== 1) {
    throw Error('Invalid SQLite file.')
  }
  const own = { dev: stat.dev, ino: stat.ino }
  if (expected !== null && (expected.dev !== own.dev || expected.ino !== own.ino)) {
    throw Error('Invalid SQLite file.')
  }
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  const fd = fs.openSync(file, flags)
  try {
    const held = fs.fstatSync(fd)
    if (!held.isFile() || held.nlink !== 1 || held.dev !== own.dev || held.ino !== own.ino) {
      throw Error('Invalid SQLite file.')
    }
    const through = `/proc/self/fd/${fd}`
    return {
      fd,
      path: process.platform === 'linux' && fs.existsSync(through) ? through : file,
      own,
    }
  } catch (error) {
    fs.closeSync(fd)
    throw error
  }
}

function journal_sidecar(file: string): fs.Stats | null {
  assert(file.length > 0, 'a sidecar is named')
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (stat === undefined) return null
  if (!stat.isFile() || stat.nlink !== 1) throw Error('Invalid SQLite file.')
  return stat
}

function journal_open_pinned(
  file: string, create: boolean, expected: JournalOwn | null,
): Sqlite {
  assert(path.isAbsolute(file), 'a pinned database is absolute')
  const sides = ['-journal', '-wal', '-shm'].map((suffix) => {
    const side = journal_sidecar(file + suffix)
    return { suffix, stat: side }
  })
  let mutex: JournalPin | null = null
  if (create) fs.closeSync(fs.openSync(file, 'wx', 0o600))
  mutex = journal_pin(file, create ? null : expected)
  let db: Sqlite | undefined
  try {
    db = sqlite_open(mutex.path)
    const named = journal_sidecar(file)
    if (named === null || named.dev !== mutex.own.dev || named.ino !== mutex.own.ino) {
      throw Error('Invalid SQLite file.')
    }
    for (const side of sides) {
      const now = journal_sidecar(file + side.suffix)
      if (side.stat !== null && (now === null ||
          now.dev !== side.stat.dev || now.ino !== side.stat.ino)) {
        throw Error('Invalid SQLite file.')
      }
    }
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;')
    return db
  } catch (error) {
    db?.close()
    throw error
  } finally {
    fs.closeSync(mutex.fd)
  }
}

export function journal_open(
  file: string, create = false, expected: JournalOwn | null = null,
): Sqlite {
  assert(path.isAbsolute(file), 'the database belongs to an absolute board directory')
  assert(!create || path.basename(file) !== 'events.state', 'first approval goes to staging')
  return journal_open_pinned(file, create, expected)
}

function journal_version(db: Sqlite): void {
  const version = db.prepare('PRAGMA user_version').get()?.user_version
  if (version === 1) return
  if (version === 0) throw new JournalDamage('Damaged journal version.')
  throw new JournalRefusal('Unknown journal version.')
}

export function journal_read(
  file: string, limit: number, header = false, expected: JournalOwn | null = null,
): Uint8Array {
  assert(limit > 0, 'a journal has a positive byte budget')
  assert(path.basename(file) === 'events.state', 'a staging file is never read as committed')
  let db: Sqlite | undefined
  try {
    db = journal_open(file, false, expected)
    journal_version(db)
    if (!header) return journal_rows_read(db, limit)
    const row = db.prepare('SELECT header FROM journal WHERE id=1').get()
    if (!(row?.header instanceof Uint8Array)) throw Error('Missing journal envelope.')
    return row.header
  } catch (cause) {
    throw journal_failure(cause)
  } finally {
    db?.close()
  }
}

function journal_rows_read(db: Sqlite, limit: number): Uint8Array {
  assert(limit > 0, 'a journal has a positive byte budget')
  const row = db.prepare('SELECT header, metadata FROM journal WHERE id=1').get()
  if (!(row?.header instanceof Uint8Array) || typeof row.metadata !== 'string') {
    throw Error('Missing journal envelope.')
  }

  const head_size = row.header.length + Buffer.byteLength(row.metadata)
  if (head_size > limit) throw Error('Oversized journal.')
  const { events } = events_read_rows(db, limit, head_size)
  const meta = JSON.parse(row.metadata)
  if (Object.hasOwn(meta, 'events')) throw Error('Duplicate event sequence.')
  const payload = JSON.stringify({ events, ...meta })
  const bytes = Buffer.concat([row.header, Buffer.from(payload)])
  if (bytes.length > limit) throw Error('Oversized journal.')
  assert(bytes.length > row.header.length, 'the payload includes the event sequence')
  return bytes
}

function events_read_rows(db: Sqlite, limit: number, size_start: number) {
  assert(limit > 0 && size_start >= 0, 'row reading stays within the journal budget')
  const entries = db.prepare('SELECT entry FROM events ORDER BY position LIMIT ?')
  const events: JournalEvent[] = []
  let size = size_start
  for (const { entry } of entries.iterate(events_count_max + 1)) {
    if (events.length === events_count_max) throw Error('Too many requests.')
    if (typeof entry !== 'string') throw Error('Invalid request row.')
    size += Buffer.byteLength(entry)
    if (size > limit) throw Error('Oversized journal.')
    events.push(JSON.parse(entry) as JournalEvent)
  }
  assert(events.length <= events_count_max, 'read events fit the journal bound')
  assert(size >= size_start, 'reading rows only uses up the budget')
  assert(size <= limit, 'read events fit the byte budget')
  return { events, size }
}

export function journal_board_read(db: Sqlite, limit: number): Uint8Array {
  assert(limit > 0, 'a journal has a positive byte budget')
  const row = db.prepare('SELECT header, metadata, chat_retired FROM journal WHERE id=1').get()
  if (!(row?.header instanceof Uint8Array) || typeof row.metadata !== 'string') {
    throw Error('Missing journal envelope.')
  }
  if (row.chat_retired !== null && !Number.isSafeInteger(row.chat_retired)) {
    throw Error('Invalid journal message watermark.')
  }

  let size = row.header.length + Buffer.byteLength(row.metadata)
  if (size > limit) throw Error('Oversized journal.')
  const events_read = events_read_rows(db, limit, size)
  size = events_read.size

  const crops = new Map<string, string>()
  const crop_rows = db.prepare('SELECT name, body FROM event_crops ORDER BY position LIMIT ?')
  for (const { name, body } of crop_rows.iterate(crop_entries_max + 1)) {
    if (crops.size === crop_entries_max) throw Error('Too many crop entries.')
    if (typeof name !== 'string' || typeof body !== 'string') throw Error('Invalid crop row.')
    size += Buffer.byteLength(name) + Buffer.byteLength(body)
    if (size > limit) throw Error('Oversized journal.')
    crops.set(name, body)
  }

  const messages: JournalMessage[] = []
  const msg_rows = db.prepare('SELECT entry FROM event_messages ORDER BY seq LIMIT ?')
  for (const { entry } of msg_rows.iterate(agent_messages_max + 1)) {
    if (messages.length === agent_messages_max) throw Error('Too many agent messages.')
    if (typeof entry !== 'string') throw Error('Invalid agent message row.')
    size += Buffer.byteLength(entry)
    if (size > limit) throw Error('Oversized journal.')
    messages.push(JSON.parse(entry) as JournalMessage)
  }

  assert(crops.size <= crop_entries_max, 'read crops fit the journal bound')
  assert(messages.length <= agent_messages_max, 'read messages fit the journal bound')

  const chat_retired = row.chat_retired as number | null
  if ((messages.length > 0) !== (chat_retired !== null)) {
    throw Error('Invalid journal message state.')
  }
  const meta = JSON.parse(row.metadata)
  if (!meta || typeof meta !== 'object' || Array.isArray(meta) ||
      Object.hasOwn(meta, 'events') || Object.hasOwn(meta, 'crops') ||
      Object.hasOwn(meta, 'agent_chat')) {
    throw Error('Duplicate journal section.')
  }
  const assembled = journal_assemble({
    events: events_read.events,
    crops,
    messages,
    chat_retired_through_ms: chat_retired,
    meta: meta as Record<string, unknown>,
  })
  const bytes = Buffer.concat([row.header, Buffer.from(JSON.stringify(assembled))])
  if (bytes.length > limit) throw Error('Oversized journal.')
  assert(bytes.length > row.header.length, 'the payload includes the event sequence')
  return bytes
}

type TableSpec =
  | {
      readonly table: 'events'
      readonly key: 'id'
      readonly value: 'entry'
      readonly limit: number
    }
  | {
      readonly table: 'event_crops'
      readonly key: 'name'
      readonly value: 'body'
      readonly limit: number
    }

const events_table: TableSpec = {
  table: 'events', key: 'id', value: 'entry', limit: events_count_max,
}
const crops_table: TableSpec = {
  table: 'event_crops', key: 'name', value: 'body', limit: crop_entries_max,
}

function ordered_rows_sync(
  db: Sqlite,
  spec: TableSpec,
  items: readonly (readonly [string, string])[],
): void {
  assert(items.length <= spec.limit, 'ordered rows fit their bound')
  const { table, key, value, limit } = spec
  const rows = db
    .prepare(`SELECT ${key}, position, ${value} FROM ${table} ORDER BY position LIMIT ?`)
    .all(limit + 1)
  if (rows.length > limit) throw Error(`Too many ${table} rows.`)
  if (rows.length === 0 && items.length === 0) return

  const prior = rows.map((row) => {
    const id = row[key]
    const body = row[value]
    if (typeof id !== 'string' || !Number.isSafeInteger(row.position) || typeof body !== 'string') {
      throw Error(`Invalid ${table} row.`)
    }
    return { key: id, position: row.position as number, body }
  })
  const by_key = new Map(prior.map((row) => [row.key, row]))
  const keep = new Set(items.map(([id]) => id))
  const gone = db.prepare(`DELETE FROM ${table} WHERE ${key} = ?`)
  for (const row of prior) {
    if (!keep.has(row.key)) gone.run(row.key)
  }

  let max_pos = prior.length > 0 ? Math.max(-1, prior.at(-1)!.position) : -1
  let last_pos = Number.NEGATIVE_INFINITY
  let preserved = max_pos < Number.MAX_SAFE_INTEGER - limit
  const positions: number[] = []
  for (const [id] of items) {
    const existing = by_key.get(id)?.position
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

  assert(!preserved || positions.length === items.length, 'every row kept in place has a position')
  const add = db.prepare(`INSERT INTO ${table} VALUES(?, ?, ?)`)
  const edit = db.prepare(`UPDATE ${table} SET position = ?, ${value} = ? WHERE ${key} = ?`)
  for (const [index, [id, body]] of items.entries()) {
    const position = preserved ? positions[index]! : index
    const prev = by_key.get(id)
    if (prev === undefined) add.run(id, position, body)
    else if (prev.position !== position || prev.body !== body) edit.run(position, body, id)
  }
  assert(keep.size === items.length, 'every keyed row id is distinct')
}

export function journal_tables_write(db: Sqlite, header: Uint8Array, state: JournalState): void {
  assert(header.length > 0 && header.at(-1) === 10, 'a journal header ends with a newline')
  assert(state.events.length <= events_count_max, 'event count is bounded')
  assert(state.messages.length <= agent_messages_max, 'agent messages fit their bound')
  db.prepare('INSERT OR REPLACE INTO journal VALUES(1, ?, ?, ?)')
    .run(header, JSON.stringify(state.meta), state.chat_retired_through_ms)
  ordered_rows_sync(
    db, events_table, state.events.map((event) => [event.id, JSON.stringify(event)]),
  )
  ordered_rows_sync(db, crops_table, [...state.crops])

  const rows = db.prepare('SELECT seq, entry FROM event_messages ORDER BY seq LIMIT ?')
    .all(agent_messages_max + 1)
  if (rows.length > agent_messages_max) throw Error('Too many agent messages.')
  if (rows.length === 0 && state.messages.length === 0) return

  const by_seq = new Map<number, string>()
  for (const row of rows) {
    if (!Number.isSafeInteger(row.seq) || typeof row.entry !== 'string') {
      throw Error('Invalid agent message row.')
    }
    by_seq.set(row.seq as number, row.entry)
  }
  const keep = new Set(state.messages.map((message) => message.answer_seq))
  const gone = db.prepare('DELETE FROM event_messages WHERE seq = ?')
  for (const seq of by_seq.keys()) {
    if (!keep.has(seq)) gone.run(seq)
  }
  const add = db.prepare('INSERT INTO event_messages VALUES(?, ?)')
  const edit = db.prepare('UPDATE event_messages SET entry = ? WHERE seq = ?')
  for (const message of state.messages) {
    const entry = JSON.stringify(message)
    const prev = by_seq.get(message.answer_seq)
    if (prev === undefined) add.run(message.answer_seq, entry)
    else if (prev !== entry) edit.run(entry, message.answer_seq)
  }
  assert(keep.size === state.messages.length, 'each agent message has one answer number')
}

export function journal_board_write(db: Sqlite, bytes: Uint8Array): boolean {
  const start = bytes.indexOf(10) + 1
  if (!start) return false
  const payload = new TextDecoder().decode(bytes.subarray(start))
  if (!payload.startsWith('{"events":[')) return false
  let saved: Record<string, unknown>
  try {
    saved = JSON.parse(payload)
  } catch {
    return false
  }
  const { events, crops: raw_crops, agent_chat: raw_chat, ...meta } = saved
  if (!Array.isArray(events) || events.length > events_count_max) return false
  if (!events.every((e) => e && typeof e === 'object' && typeof e.id === 'string')) return false
  if (new Set(events.map((event) => event.id)).size !== events.length) return false

  const crops = new Map<string, string>()
  if (raw_crops !== undefined) {
    if (!raw_crops || typeof raw_crops !== 'object' || Array.isArray(raw_crops)) return false
    const entries = Object.entries(raw_crops)
    if (entries.length === 0 || entries.length > crop_entries_max) return false
    for (const [name, value] of entries) {
      if (typeof value !== 'string') return false
      crops.set(name, value)
    }
  }

  let messages: JournalMessage[] = []
  let chat_retired_through_ms: number | null = null
  if (raw_chat !== undefined) {
    if (!raw_chat || typeof raw_chat !== 'object' || Array.isArray(raw_chat)) return false
    const chat = raw_chat as Record<string, unknown>
    if (Object.keys(chat).length !== 2 || !Array.isArray(chat.messages) ||
        chat.messages.length === 0 || chat.messages.length > agent_messages_max ||
        !Number.isSafeInteger(chat.retired_through_ms)) {
      return false
    }
    let prev = Number.NEGATIVE_INFINITY
    for (const message of chat.messages) {
      if (!message || typeof message !== 'object' || Array.isArray(message)) return false
      const seq = (message as { answer_seq?: unknown }).answer_seq
      if (!Number.isSafeInteger(seq) || (seq as number) <= prev) return false
      prev = seq as number
    }
    messages = chat.messages as JournalMessage[]
    chat_retired_through_ms = chat.retired_through_ms as number
  }

  const state: JournalState = {
    events: events as JournalEvent[],
    crops,
    messages,
    chat_retired_through_ms,
    meta,
  }
  if (JSON.stringify(journal_assemble(state)) !== payload) return false
  assert(start > 0 && start < bytes.length, 'the envelope has both header and payload')
  assert(state.events.length === events.length, 'parsed events match the envelope')
  journal_tables_write(db, bytes.subarray(0, start), state)
  return true
}

export function journal_board_clear(db: Sqlite): void {
  assert(db !== undefined, 'clearing requires an open board database')
  db.exec(
    'DELETE FROM events; DELETE FROM event_crops; DELETE FROM event_messages; DELETE FROM journal',
  )
  assert(!db.prepare('SELECT 1 FROM journal LIMIT 1').get(), 'journal tables are empty')
}

export function journal_board_migrate_v1(db: Sqlite, limit: number): void {
  assert(limit > 0, 'migration stays within the journal byte budget')
  const has_row = Boolean(db.prepare('SELECT 1 FROM journal WHERE id=1').get())
  const bytes = has_row ? journal_rows_read(db, limit) : null
  db.exec(journal_board_v1_upgrade)
  if (bytes !== null && !journal_board_write(db, bytes)) {
    db.prepare("INSERT OR REPLACE INTO files VALUES('events.state', ?)").run(bytes)
    journal_board_clear(db)
  }
  const cols = db.prepare('PRAGMA table_info(journal)').all()
  assert(cols.some((col) => col.name === 'chat_retired'), 'migrated journal has chat_retired')
}

function journal_rows_write(db: Sqlite, bytes: Uint8Array): boolean {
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
  ordered_rows_sync(db, events_table, events.map((event) => [event.id, JSON.stringify(event)]))
  return true
}

export function journal_save(
  file: string, bytes: Uint8Array, first: boolean, strict = true,
): boolean {
  const name = first ? 'events.state.tmp' : 'events.state'
  assert(path.basename(file) === name, 'only a staging file can be replaced at creation')
  assert(bytes.length > magic.length, 'the event envelope includes its header')
  if (first) {
    fs.rmSync(file, { force: true })
    fs.rmSync(file + '-journal', { force: true })
  }

  let db: Sqlite | undefined
  let saved = false
  try {
    db = journal_open(file, first)
    if (!first) journal_version(db)
    sqlite_write(db, () => {
      if (first) db!.exec(journal_schema)
      saved = journal_rows_write(db!, bytes)
      assert(!strict || saved, 'only the current journal goes to SQLite')
    })
    assert(!saved || fs.statSync(file).size > magic.length,
      'a committed database has a header and pages')
  } catch (cause) {
    throw journal_failure(cause)
  } finally {
    db?.close()
  }
  return saved
}
