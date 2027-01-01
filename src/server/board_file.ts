import { NodeSqliteWrapper, SQLiteSyncStorage, type RoomSnapshot } from '@tldraw/sync-core'
import { TLDOCUMENT_ID, type TLRecord } from '@tldraw/tlschema'
import path from 'node:path'
import { sqlite_open, sqlite_write, type Sqlite } from '../runtime/sqlite'
import { wyhash } from '../runtime/runtime'
import { assert, AssertionError } from '../shared/assert'
import type { RevisionJournal } from './native_edit_revision'
import { meta_record_migrate } from './canvas_records'
import { revision_rows_read, revision_rows_write, revision_schema } from './revision_rows'
import {
  journal_board_clear, journal_board_migrate_v1, journal_board_read, journal_board_schema,
  journal_board_write, journal_file_present, journal_file_size, journal_open, journal_tables_write,
  JournalDamage, type JournalState,
} from './approval_journal'
import {
  board_file_limits, BoardFileError, envelope_decode, envelope_encode, header_size_bytes_max,
  StorageError,
} from './storage'

export const board_file_name = 'board.sqlite'
export const board_file_version = 4
export const push_receipts_max = 256
const outcome_chars_max = 64 * 1024
const push_store_id = /^[a-zA-Z0-9_-]{21}$/
const checkpoint_bytes = 4 * 1024 * 1024
export const board_file_held = ['events.state', 'takes.state', 'asks.state'] as const
export type HeldName = (typeof board_file_held)[number]
export const board_file_holds = (name: string): name is HeldName =>
  board_file_held.some((held) => held === name)
type Mirror = 'board.snapshot' | 'native.journal'
export type OldFiles = {
  mirror_header?(name: Mirror): string | null
  before_canvas_commit?(): void
  canvas_committed?(): void
  header(name: HeldName): string | null
  read(name: HeldName): Uint8Array | null
  write(name: HeldName, bytes: Uint8Array, approval: boolean): void
  restore(name: HeldName, bytes: Uint8Array | null): void
}

const receipt_schema = `
  CREATE TABLE canvas_receipts (store TEXT PRIMARY KEY, clock INTEGER NOT NULL, outcomes TEXT);
`
const schema = `
  CREATE TABLE stamp (name TEXT PRIMARY KEY, header TEXT, bytes INTEGER NOT NULL);
  CREATE TABLE files (name TEXT PRIMARY KEY, bytes BLOB NOT NULL,
    CHECK(name IN ('takes.state', 'asks.state', 'events.state')));
  ${journal_board_schema}
  ${revision_schema}
  ${receipt_schema}
  PRAGMA user_version=${board_file_version};
`

const base_tables = ['stamp', 'files', 'journal', 'events'] as const
const journal_v2_tables = ['event_crops', 'event_messages'] as const
const revision_tables = ['revisions', 'revision_meta'] as const
const canvas_tables = ['canvas_documents', 'canvas_tombstones', 'canvas_metadata'] as const
const stamp_names = new Set<string>([...board_file_held, 'board.snapshot', 'native.journal'])

type BoardLayout = {
  readonly receipts: 'absent' | 'unscoped' | 'current'
  readonly has_chat_retired: boolean
  readonly canvas: boolean
  readonly digest: boolean
  readonly stamps: Map<string, string | null>
}

function board_layout_check(db: Sqlite, version: number): BoardLayout {
  assert(version >= 1 && version <= board_file_version, 'known board version')
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
  const tables = new Set(rows.map((row) => String(row.name)))
  const has = (required: readonly string[]) => required.every((name) => tables.has(name))
  if (!has(base_tables)) throw Error('Incomplete board file.')
  const cols = db.prepare('PRAGMA table_info(journal)').all().map((col) => String(col.name))
  const has_chat_retired = cols.includes('chat_retired')
  if (version >= 2) {
    if (!has_chat_retired || !has(journal_v2_tables) || !has(revision_tables)) {
      throw Error('Incomplete board file.')
    }
  } else if (has_chat_retired) {
    if (!has(journal_v2_tables)) throw Error('Incomplete board file.')
  } else if (tables.has('event_crops') || tables.has('event_messages')) {
    throw Error('Incomplete board file.')
  }
  let receipts: BoardLayout['receipts'] = 'absent'
  if (tables.has('canvas_receipts')) {
    const columns = db.prepare('PRAGMA table_xinfo(canvas_receipts)').all()
    const [store, clock, outcomes] = columns
    if (store?.name !== 'store' || store.type !== 'TEXT' || store.notnull ||
        clock?.name !== 'clock' || clock.type !== 'INTEGER' || clock.notnull !== 1 ||
        columns.some(c => c.hidden || c.pk !== (c === store ? 1 : 0))) {
      throw Error('Invalid canvas receipts.')
    }
    if (version === 1 && columns.length === 2) receipts = 'unscoped'
    else if (version !== 2 && columns.length === 3 && outcomes?.name === 'outcomes' &&
             outcomes.type === 'TEXT' && !outcomes.notnull) receipts = 'current'
    else throw Error('Unknown canvas receipts.')
  } else if (version >= 3) throw Error('Missing canvas receipts.')
  const stamp_rows = db.prepare('SELECT name, header FROM stamp LIMIT ?').all(stamp_names.size + 1)
  if (stamp_rows.length > stamp_names.size) throw Error('Incomplete board file.')
  const stamps = new Map<string, string | null>()
  for (const row of stamp_rows) {
    const name = typeof row.name === 'string' ? row.name : ''
    const header = row.header === null || typeof row.header === 'string' ? row.header : undefined
    if (!stamp_names.has(name) || header === undefined) throw Error('Invalid board file stamp.')
    stamps.set(name, header)
  }
  for (const name of board_file_held) {
    if (!stamps.has(name)) throw Error('Missing board file stamp.')
  }
  if (stamps.has('board.snapshot') && !has(canvas_tables)) throw Error('Incomplete canvas tables.')
  if (stamps.has('native.journal') && !has(revision_tables)) {
    throw Error('Incomplete revision tables.')
  }
  const canvas = has(canvas_tables)
  const digest_columns = canvas
    ? (['canvas_documents', 'canvas_tombstones', 'canvas_metadata'] as const).map((table) =>
        db.prepare(`PRAGMA table_info(${table})`).all().find((column) => column.name === 'digest'))
    : []
  if (digest_columns.some((column) => column !== undefined && column.type !== 'TEXT') ||
      (digest_columns.some(Boolean) && !digest_columns.every(Boolean))) {
    throw Error('Invalid canvas digest.')
  }
  assert(stamps.size >= board_file_held.length, 'every held file has a stamp')
  return {
    receipts, has_chat_retired, canvas, digest: canvas && digest_columns.every(Boolean), stamps,
  }
}

const text_encoder = new TextEncoder()
const metadata_select = `SELECT migrationVersion, documentClock, tombstoneHistoryStartsAtClock,
  schema, digest, (SELECT COUNT(*) FROM canvas_documents) AS document_count,
  (SELECT COUNT(*) FROM canvas_tombstones) AS tombstone_count FROM canvas_metadata`
const hash_hex = (bytes: Uint8Array): string => {
  assert(bytes instanceof Uint8Array, 'a digest reads bytes')
  return wyhash(bytes).toString(16).padStart(16, '0')
}
function row_digest(kind: 'd' | 't', id: unknown, clock: unknown, state?: unknown): string {
  if (typeof id !== 'string' || typeof clock !== 'number' || !Number.isSafeInteger(clock) ||
      clock < 0 || (kind === 'd' && !(state instanceof Uint8Array))) {
    throw Error('Invalid canvas row.')
  }
  assert(id.length > 0, 'a canvas row has an id')
  assert(clock >= 0, 'a canvas row clock is not negative')
  const head = hash_hex(text_encoder.encode(`${kind}\n${id}\n${clock}`))
  return kind === 'd' ? `${head}:${hash_hex(state as Uint8Array)}` : head
}
function canvas_metadata_digest(meta: Record<string, unknown> | null | undefined): string {
  if (!meta || typeof meta.schema !== 'string') throw Error('Missing canvas schema.')
  assert(meta.document_count !== undefined && meta.tombstone_count !== undefined, 'row counts')
  return hash_hex(text_encoder.encode(JSON.stringify([
    meta.migrationVersion, meta.documentClock, meta.tombstoneHistoryStartsAtClock, meta.schema,
    meta.document_count, meta.tombstone_count,
  ])))
}
function canvas_digest_columns_add(db: Sqlite): boolean {
  assert(db !== undefined, 'canvas columns belong to a database')
  let added = false
  for (const table of ['canvas_documents', 'canvas_tombstones', 'canvas_metadata']) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all()
    if (columns.some((column) => column.name === 'digest')) continue
    db.exec(`ALTER TABLE ${table} ADD COLUMN digest TEXT`)
    added = true
  }
  return added
}

export function board_file_header(bytes: Uint8Array): string {
  const end = bytes.subarray(0, header_size_bytes_max).indexOf(10)
  return end < 0 ? '' : new TextDecoder().decode(bytes.subarray(0, end))
}

const import_kinds = {
  'events.state': 'events', 'takes.state': 'takes', 'asks.state': 'asks',
} as const
const imported_whole = (name: HeldName, bytes: Uint8Array): boolean =>
  envelope_decode(bytes, import_kinds[name]).ok
const journal_damaged = (cause: unknown): cause is StorageError =>
  cause instanceof StorageError && cause.cause instanceof JournalDamage

type Change = { bytes: Uint8Array; approval: boolean; journal?: JournalState }
type MirrorPriors = {
  readonly files: (Uint8Array | null)[]
  readonly headers: (string | null)[]
}
type MirrorRepair = {
  readonly store: boolean
  readonly files: readonly [HeldName, Uint8Array | null][]
}
type Canvas = { storage: SQLiteSyncStorage<TLRecord>; changed(): void; failed(): void }

export function board_file_open(directory: string, old: OldFiles): BoardFile {
  assert(directory === ':memory:' || path.isAbsolute(directory), 'a board has a definite home')
  const file = directory === ':memory:' ? directory : path.join(directory, board_file_name)
  return new BoardFile(file, old)
}

function push_receipts(db: Sqlite) {
  const read = db.prepare('SELECT clock, outcomes FROM canvas_receipts WHERE store=?')
  const save = db.prepare('INSERT OR REPLACE INTO canvas_receipts VALUES(?, ?, ?)')
  const prune = db.prepare(`DELETE FROM canvas_receipts WHERE rowid <= (
    SELECT rowid FROM canvas_receipts ORDER BY rowid DESC LIMIT 1 OFFSET ?)`)
  return {
    getPushStream(meta: { holder: string }, store: unknown) {
      if (typeof store !== 'string' || !push_store_id.test(store)) return
      const key = meta.holder + ':' + store
      const outcomes: Record<number, unknown[]> = {}
      return {
        id: store,
        holder: meta.holder,
        full: false,
        read() {
          const row = read.get(key)
          if (!row) return { nextClientClock: 0 }
          const { clock, outcomes } = row
          assert(typeof clock === 'number' && Number.isSafeInteger(clock), 'exact push clock')
          assert(clock >= 0 && clock < Number.MAX_SAFE_INTEGER, 'the next clock fits')
          const nextClientClock = clock + 1
          if (typeof outcomes !== 'string') {
            return { nextClientClock, lastCommittedClientClock: clock }
          }
          return { nextClientClock, pushOutcomes: JSON.parse(outcomes) }
        },
        write(clock: number, first: number, outcome: unknown[] | undefined) {
          assert(Number.isSafeInteger(clock) && clock >= 0, 'the room accepted the next clock')
          if (!Number.isSafeInteger(first) || first < 0 || first > clock) first = 0
          for (const n of Object.keys(outcomes).map(Number)) {
            if (n < first) delete outcomes[n]
          }
          if (outcome) outcomes[clock] = outcome
          const text = Object.keys(outcomes).length ? JSON.stringify(outcomes) : null
          save.run(key, clock, text)
          prune.run(push_receipts_max)
          this.full = (text?.length ?? 0) >= outcome_chars_max
        },
      }
    },
  }
}

export type { BoardFile }
class BoardFile {
  private db?: Sqlite
  private state: 'empty' | 'stale' | 'current' = 'empty'
  private pending?: Map<HeldName, Change>
  private canvas?: Canvas
  private mirror_repair: MirrorRepair | null = null
  private damaged = false
  private closed = false

  constructor(private readonly file: string, private readonly old: OldFiles) {
    if (file === ':memory:') return
    assert(path.basename(file) === board_file_name, 'each board has one database')
    try {
      if (!journal_file_present(file)) return
      const db = journal_open(file)
      this.db = db
      const version = db.prepare('PRAGMA user_version').get()?.user_version
      if (version === 0 && !db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get()) return
      if (typeof version !== 'number' || !Number.isInteger(version) ||
          version < 1 || version > board_file_version) {
        throw Error('Unknown board file version.')
      }
      const layout = board_layout_check(db, version)
      if (version < board_file_version || (layout.canvas && !layout.digest)) {
        sqlite_write(db, () => {
          if (!layout.has_chat_retired) {
            journal_board_migrate_v1(db, board_file_limits['events.state'])
          }
          if (version === 1) db.exec(revision_schema)
          if (layout.receipts === 'absent') db.exec(receipt_schema)
          if (layout.receipts === 'unscoped') {
            db.exec('ALTER TABLE canvas_receipts ADD COLUMN outcomes TEXT')
          }
          if (version === 3) {
            db.exec(`UPDATE canvas_receipts SET outcomes=json_remove(outcomes, '$.pushRewrites')
              WHERE json_type(outcomes, '$.pushRewrites') IS NOT NULL`)
          }
          if (layout.canvas && !layout.digest) {
            canvas_digest_columns_add(db)
            this.canvas_digest_refresh(db, -1)
          }
          db.exec(`PRAGMA user_version=${board_file_version}`)
        })
      }
      this.state = 'current'
      for (const name of board_file_held) {
        const header = layout.stamps.get(name)
        let actual: string | null = null
        try {
          actual = old.header(name)
        } catch (cause) {
          if (!journal_damaged(cause)) throw cause
          actual = ''
        }
        if (header === '' || header !== actual) this.state = 'stale'
      }
    } catch (cause) {
      this.close()
      if (cause instanceof StorageError || cause instanceof AssertionError) throw cause
      throw new BoardFileError('Damaged board file.', { cause })
    }
  }

  private old_read(name: HeldName): Uint8Array | null {
    let bytes: Uint8Array | null = null
    try {
      bytes = this.old.read(name)
    } catch (cause) {
      if (!journal_damaged(cause) || !this.db || !this.held_whole(this.db, name)) throw cause
      return this.stored(this.db, name)
    }
    if (bytes !== null && imported_whole(name, bytes)) return bytes
    if (!this.db || !this.held_whole(this.db, name)) return bytes
    return this.stored(this.db, name)
  }

  private old_header(name: HeldName): string | null {
    const bytes = this.old_read(name)
    return bytes === null ? null : board_file_header(bytes)
  }

  read(name: HeldName): Uint8Array | null {
    assert(!this.closed, 'reads end when the board file closes')
    if (this.damaged) throw new BoardFileError('Damaged board file.')
    assert(board_file_holds(name), 'only a held name can reach the old reader')
    const change = this.pending?.get(name)
    if (change) return new Uint8Array(change.bytes)
    if (this.state !== 'current') return this.old_read(name)

    const db = this.db
    assert(db !== undefined, 'a current board has a committed database')
    try {
      return this.stored(db, name)
    } catch (cause) {
      if (cause instanceof AssertionError) throw cause
      throw new BoardFileError('Damaged board file.', { cause })
    }
  }

  private stored(db: Sqlite, name: HeldName): Uint8Array | null {
    assert(db === this.db, 'stored reads belong to this board database')
    assert(board_file_holds(name), 'only held names live in the board tables')
    const limit = board_file_limits[name]
    const row = db.prepare(`
      SELECT stamp.header, stamp.bytes AS size, files.bytes AS body FROM stamp
      LEFT JOIN files USING(name) WHERE name = ?
        AND stamp.bytes BETWEEN 0 AND ?
        AND (files.bytes IS NULL OR length(files.bytes) = stamp.bytes)
    `).get(name, limit)
    if (!row) throw Error('Missing board file stamp.')
    if (row.header === null && row.size === 0 && row.body === null) return null
    const bytes = name === 'events.state' && row.body === null
      ? journal_board_read(db, limit) : row.body
    if (!(bytes instanceof Uint8Array) || bytes.length !== row.size ||
        board_file_header(bytes) !== row.header) {
      throw Error('Incomplete board file.')
    }
    return bytes
  }

  private held_whole(db: Sqlite, name: HeldName): boolean {
    assert(db === this.db, 'whole copies live in this board')
    assert(board_file_holds(name), 'whole copies live under a held name')
    try {
      return this.stored(db, name) !== null
    } catch (error) {
      if (error instanceof AssertionError) throw error
      return false
    }
  }

  write(name: HeldName, bytes: Uint8Array, approval = false): void {
    if (!this.pending) return this.transaction(() => this.write(name, bytes, approval))

    assert(board_file_holds(name), 'only board data enters the board file')
    assert(!approval || name === 'events.state', 'only the event journal changes format')
    assert(bytes.length > 0, 'a replacement cannot erase an envelope')
    assert(bytes.length <= board_file_limits[name], 'the next opening can read the whole write')
    approval ||= !!this.pending.get(name)?.approval
    this.pending.set(name, { bytes: new Uint8Array(bytes), approval })
  }

  write_journal(state: JournalState, bytes: Uint8Array, approval = false): void {
    if (!this.pending) return this.transaction(() => this.write_journal(state, bytes, approval))

    assert(bytes.length > 0, 'a journal write cannot erase its envelope')
    assert(bytes.length <= board_file_limits['events.state'], 'the journal fits its bound')
    approval ||= !!this.pending.get('events.state')?.approval
    this.pending.set('events.state', { bytes: new Uint8Array(bytes), approval, journal: state })
  }

  private mirror_current(name: Mirror, header?: string | null): boolean {
    if (!this.db || this.state === 'empty') return false
    const stamp = this.db.prepare('SELECT header FROM stamp WHERE name=?').get(name)
    if (!stamp) return false
    assert(!!this.old.mirror_header, 'a mirrored room has a header reader')
    if (header === undefined) header = this.old.mirror_header(name)
    return header === null || header === '' || stamp.header === header
  }

  revisions_read(): Uint8Array | null {
    assert(!this.closed, 'revision reads end with the board file')
    try {
      if (!this.canvas && !this.mirror_current('native.journal')) return null
      assert(!!this.db, 'a current journal has a database')
      const bytes = revision_rows_read(this.db)
      const decoded = envelope_decode(bytes, 'native')
      if (!decoded.ok) throw Error(decoded.reason)
      return bytes
    } catch (cause) {
      if (cause instanceof AssertionError) throw cause
      throw new BoardFileError('Damaged revisions.', { cause })
    }
  }

  revisions_open(journal: RevisionJournal, bytes: Uint8Array): boolean {
    assert(!!this.db && !!this.pending, 'import belongs to the opening transaction')
    assert(!!this.old.mirror_header, 'the journal copy can be inspected')
    const header = this.old.mirror_header('native.journal')
    const settled = board_file_header(bytes)
    if (!this.mirror_current('native.journal', header) || header !== settled) {
      revision_rows_write(this.db, journal, settled)
      if (header) {
        const size = Buffer.byteLength(header) + 1 + Number(header.split(' ')[4])
        this.db.prepare("INSERT OR REPLACE INTO stamp VALUES('native.journal', ?, ?)")
          .run(header, size)
      }
    }
    return header !== settled
  }

  revisions_write(journal: RevisionJournal, previous: RevisionJournal, bytes: Uint8Array): void {
    assert(!!this.db && !!this.pending, 'the receipt joins the room transaction')
    assert(!!this.canvas, 'only a live room can append a revision')
    const clock = this.canvas.storage.getClock()
    assert(clock === journal.clock_observed, 'the receipt observes this room change')
    revision_rows_write(this.db, journal, board_file_header(bytes), previous)
  }

  private canvas_digest_refresh(db: Sqlite, since_clock: number): void {
    assert(db === this.db, 'the canvas digest belongs to this board database')
    assert(!this.closed, 'canvas digests end when the board file closes')
    for (const [kind, table, clock] of [
      ['d', 'canvas_documents', 'lastChangedClock'],
      ['t', 'canvas_tombstones', 'clock'],
    ] as const) {
      const rows = db.prepare(`SELECT id, ${clock}${kind === 'd' ? ', state' : ''} FROM ${table}
        WHERE ${clock} > ?`)
      const update = db.prepare(`UPDATE ${table} SET digest=? WHERE id=?`)
      for (const row of rows.iterate(since_clock)) {
        const digest = row_digest(kind, row.id, row[clock], row.state)
        assert(typeof row.id === 'string', 'a canvas row has an id')
        update.run(digest, row.id)
      }
    }
    const meta = db.prepare(metadata_select).get()
    const digest = canvas_metadata_digest(meta)
    if (meta?.digest !== digest) db.prepare('UPDATE canvas_metadata SET digest=?').run(digest)
  }

  private canvas_digest_verify(db: Sqlite): void {
    assert(db === this.db, 'the canvas digest belongs to this board database')
    assert(!this.closed, 'canvas digests end when the board file closes')
    const documents = db.prepare(`SELECT id, state, lastChangedClock, digest FROM canvas_documents`)
    for (const row of documents.iterate()) {
      if (row.digest === row_digest('d', row.id, row.lastChangedClock, row.state)) continue
      throw Error('Canvas document digest mismatch.')
    }
    const tombstones = db.prepare('SELECT id, clock, digest FROM canvas_tombstones')
    for (const row of tombstones.iterate()) {
      if (row.digest === row_digest('t', row.id, row.clock)) continue
      throw Error('Canvas tombstone digest mismatch.')
    }
    const meta = db.prepare(metadata_select).get()
    if (typeof meta?.digest !== 'string' || meta.digest !== canvas_metadata_digest(meta)) {
      throw Error('Canvas metadata digest mismatch.')
    }
  }

  private canvas_document_migrate(db: Sqlite, state: unknown): void {
    const bytes = text_encoder.encode(JSON.stringify(state))
    const row = db.prepare(
      `SELECT state, lastChangedClock FROM canvas_documents WHERE id=?`,
    ).get(TLDOCUMENT_ID)
    if (!row || !(row.state instanceof Uint8Array) || typeof row.lastChangedClock !== 'number') {
      throw Error('Missing canvas document.')
    }
    if (Buffer.compare(row.state, bytes) === 0) return
    const digest = row_digest('d', TLDOCUMENT_ID, row.lastChangedClock, bytes)
    db.prepare(`UPDATE canvas_documents SET state=?, digest=? WHERE id=?`)
      .run(bytes, digest, TLDOCUMENT_ID)
  }

  private canvas_meta_migrate(db: Sqlite): void {
    assert(db === this.db, 'the canvas metadata belongs to this board database')
    const rows = db.prepare(`
      SELECT id, state, lastChangedClock FROM canvas_documents
      WHERE json_type(CAST(state AS TEXT), '$.meta') IS NOT NULL
        AND json_type(CAST(state AS TEXT), '$.meta') <> 'object'
    `).iterate()
    const update = db.prepare(`UPDATE canvas_documents SET state=?, digest=? WHERE id=?`)
    const decode = new TextDecoder('utf-8', { fatal: true })
    for (const row of rows) {
      if (!(row.state instanceof Uint8Array) || typeof row.id !== 'string' ||
          typeof row.lastChangedClock !== 'number') throw Error('Invalid canvas record.')
      const state = JSON.parse(decode.decode(row.state)) as Record<string, unknown>
      assert(state.id === row.id, 'a repaired record keeps its id')
      const bytes = text_encoder.encode(JSON.stringify(meta_record_migrate(state)))
      update.run(bytes, row_digest('d', row.id, row.lastChangedClock, bytes), row.id)
    }
  }

  canvas_records_count(): number {
    assert(!this.closed && !!this.db && !!this.canvas, 'counts belong to an open canvas')
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM canvas_documents').get()
    assert(typeof row?.count === 'number' && row.count >= 0, 'the canvas counts its rows')
    return row.count
  }

  canvas_read(): Uint8Array | null {
    assert(!this.closed, 'canvas reads end with the board file')
    try {
      if (!this.canvas && !this.mirror_current('board.snapshot')) return null
      const db = this.db
      assert(db !== undefined, 'a current snapshot has a board file')
      this.canvas_digest_verify(db)
      const meta = db.prepare('SELECT * FROM canvas_metadata').get()
      if (!meta || typeof meta.schema !== 'string') throw Error('Missing canvas schema.')
      let records: string
      if (this.canvas) {
        const row = db.prepare(`
          SELECT coalesce(group_concat('{"state":' || CAST(state AS TEXT)
            || ',"lastChangedClock":' || lastChangedClock || '}'), '') AS records
          FROM canvas_documents
        `).get()
        if (typeof row?.records !== 'string') throw Error('Missing canvas records.')
        records = '[' + row.records + ']'
      } else {
        const decode = new TextDecoder('utf-8', { fatal: true })
        const rows = db.prepare('SELECT id, state, lastChangedClock FROM canvas_documents')
        const documents: RoomSnapshot['documents'] = []
        for (const row of rows.iterate()) {
          if (!(row.state instanceof Uint8Array)) throw Error('Invalid canvas record.')
          const state = JSON.parse(decode.decode(row.state))
          if (state.id !== row.id) throw Error('Mismatched canvas record.')
          documents.push({ state, lastChangedClock: row.lastChangedClock as number })
        }
        records = JSON.stringify(documents)
      }
      const deleted = db.prepare('SELECT id, clock FROM canvas_tombstones ORDER BY clock')
      const tombstones = Object.fromEntries(deleted.all().map(row => [row.id, row.clock]))
      const schema = JSON.parse(meta.schema)
      const payload = new TextEncoder().encode(
        `{"tombstoneHistoryStartsAtClock":${JSON.stringify(meta.tombstoneHistoryStartsAtClock)},` +
        `"documentClock":${JSON.stringify(meta.documentClock)},"documents":${records},` +
        `"tombstones":${JSON.stringify(tombstones)},"schema":${JSON.stringify(schema)}}`,
      )
      return envelope_encode({ kind: 'board', label: '-', payload })
    } catch (cause) {
      if (cause instanceof AssertionError) throw cause
      throw new BoardFileError('Damaged canvas.', { cause })
    }
  }

  canvas_open<T>(
    snapshot: RoomSnapshot,
    discarded: readonly string[],
    notify: Pick<Canvas, 'changed' | 'failed'>,
    connect: (storage: SQLiteSyncStorage<TLRecord>) => T,
  ): T {
    assert(!this.canvas && !this.pending, 'a board opens one room outside any other write')
    assert(!!this.old.mirror_header, 'the board can inspect the 1.13.0 copy')
    const clock = snapshot.documentClock
    assert(clock !== undefined && Number.isSafeInteger(clock), 'the restart clock is exact')
    assert(snapshot.clock === clock, 'the old and new clocks start on the same timeline')
    assert(snapshot.tombstoneHistoryStartsAtClock === clock, 'older pages must fully resync')
    assert(!Object.keys(snapshot.tombstones ?? {}).length, 'no pre-restart deletion is replayed')
    const current = this.mirror_current('board.snapshot')
    const header = current ? null : this.old.mirror_header('board.snapshot')
    const open = () => this.transaction(() => {
      const db = this.db
      assert(db !== undefined, 'the room opens inside the board transaction')
      if (current) this.canvas_digest_verify(db)
      const sql = new NodeSqliteWrapper(db, { tablePrefix: 'canvas_' })
      db.exec('PRAGMA wal_autocheckpoint=0')
      sql.transaction = (work) => this.transaction(work, 'room')
      const storage = new SQLiteSyncStorage<TLRecord>({
        sql, snapshot: current ? undefined : snapshot,
      })
      const added = canvas_digest_columns_add(db)
      const prior_clock = storage.getClock()
      Object.assign(storage, push_receipts(db))
      const transact = storage.transaction.bind(storage)
      storage.transaction = (work, options) => options?.id === 'TLSyncRoom.txn'
        ? this.transaction(() => transact(work, options), 'push')
        : transact(work, options)
      if (current) {
        const document = snapshot.documents.find(({ state }) => state.id === TLDOCUMENT_ID)
        assert(document !== undefined, 'a board snapshot holds its document')
        this.canvas_document_migrate(db, document.state)
      }
      if (!current) {
        db.exec('DELETE FROM canvas_receipts')
        assert(!!header, 'a first import has a validated envelope')
        const size = new TextEncoder().encode(header).length + 1 + Number(header.split(' ')[4])
        db.prepare("INSERT OR REPLACE INTO stamp VALUES('board.snapshot', ?, ?)").run(header, size)
      } else if (discarded.length) {
        const remove = db.prepare('DELETE FROM canvas_documents WHERE id=?')
        for (const id of discarded) remove.run(id)
      }
      if (current) this.canvas_meta_migrate(db)
      assert(!current || clock > storage.getClock(), 'a restart advances the stored clock')
      db.prepare(`UPDATE canvas_metadata
        SET documentClock=?, tombstoneHistoryStartsAtClock=?`).run(clock, clock)
      db.exec('DELETE FROM canvas_tombstones')
      assert(storage.getClock() === clock, 'migration starts at the persisted restart clock')
      this.canvas = { storage, ...notify }
      const result = connect(storage)
      this.canvas_digest_refresh(db, !current || added ? -1 : prior_clock)
      return result
    }, 'open')
    try {
      return open()
    } catch (cause) {
      if (cause instanceof AssertionError || cause instanceof StorageError) throw cause
      throw new BoardFileError('Damaged canvas.', { cause })
    }
  }

  private checkpoint(db: Sqlite): void {
    assert(db === this.db && !!this.canvas, 'only a live room defers checkpoints')
    if (this.file === ':memory:') return
    const bytes = journal_file_size(this.file + '-wal') ?? 0
    if (bytes >= checkpoint_bytes) db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  }

  mirror_stamp(name: Mirror, bytes: Uint8Array): void {
    if (!this.canvas) return
    assert(!!this.db && !this.pending, 'the copy follows a committed canvas')
    const header = board_file_header(bytes)
    assert(header.length > 0, 'a copy has a complete header')
    this.checkpoint(this.db)
    this.db.prepare('UPDATE stamp SET header=?, bytes=? WHERE name=?')
      .run(header, bytes.length, name)
  }

  canvas_close(): void {
    assert(!this.pending, 'a room closes outside a transaction')
    if (!this.canvas) return
    const storage = this.canvas.storage as unknown as { pruneTombstones: { cancel(): void } }
    storage.pruneTombstones.cancel()
    this.canvas = undefined
  }

  transaction<T>(work: () => T, kind: 'files' | 'open' | 'room' | 'push' = 'files'): T {
    assert(!this.closed, 'transactions end when the board file closes')
    if (this.damaged) throw new BoardFileError('Damaged board file.')
    const push = kind === 'push'
    assert(!push || (!!this.canvas && !this.pending), 'a page push owns its transaction')
    if (this.pending) {
      const result = work()
      assert(!(result instanceof Promise), 'nested work finishes before the outer commit')
      return result
    }
    const pending = new Map<HeldName, Change>()
    this.pending = pending
    const room = this.canvas
    const opening = kind === 'open'
    let changed = false, result!: T
    try {
      if (!room && !opening) {
        result = work()
        assert(!(result instanceof Promise), 'a board transaction is synchronous')
        if (!pending.size) return result
      }
      if (!this.db) {
        assert(this.state === 'empty', 'only the first write can create a database')
        this.db = this.file === ':memory:' ? sqlite_open(this.file) : journal_open(this.file, true)
      }
      const db = this.db
      if (this.state === 'empty' && this.file !== ':memory:') {
        db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
      }
      if (room && kind === 'files') this.checkpoint(db)
      let complete = this.state === 'current'
      try {
        if (push) db.exec('PRAGMA synchronous=NORMAL')
        sqlite_write(db, () => {
          if (this.state === 'empty') db.exec(schema)
          if (room || opening) {
            const before = room?.storage.getClock()
            result = work()
            assert(!(result instanceof Promise), 'a room transaction is synchronous')
            const after = room?.storage.getClock()
            assert(before === undefined || after! >= before, 'a room write never rewinds the clock')
            changed = opening || before !== after
            if (room) this.canvas_digest_refresh(db, before ?? -1)
            if (changed) this.old.before_canvas_commit?.()
          }
          assert(!push || !pending.size, 'a page push cannot write events, asks or takes')
          if (pending.size || opening) complete = this.files_write(db, pending)
        })
      } finally {
        if (push) db.exec('PRAGMA synchronous=FULL')
      }
      this.state = complete ? 'current' : 'stale'
      this.pending = undefined
      assert(!changed || !!this.canvas, 'a canvas commit has a room to read back')
      assert(opening || room === this.canvas, 'a transaction cannot replace its own room')
      if (changed) this.old.canvas_committed?.()
    } catch (error) {
      const repair = this.mirror_repair
      this.mirror_repair = null
      if (repair) this.mirrors_repair(repair)
      const code = error instanceof Error && 'code' in error ? String(error.code) : ''
      if (changed || code.includes('SQLITE')) room?.failed()
      throw error
    } finally {
      this.pending = undefined
    }
    if (changed) room?.changed()
    return result
  }

  private files_write(db: Sqlite, pending: Map<HeldName, Change>): boolean {
    assert(pending.size <= board_file_held.length, 'writes are bounded by the names held')
    let complete = true
    const entries = [...pending]
    const prior_state = this.state
    const priors = entries.length > 1 ? this.priors_read(db, entries) : null
    assert(!priors || priors.headers.length === entries.length, 'every mirror has a prior header')
    if (this.state !== 'current') {
      for (const name of board_file_held) {
        if (pending.has(name)) continue
        let bytes
        try {
          bytes = this.old.read(name)
        } catch (error) {
          if (!(error instanceof StorageError)) throw error
          if (name === 'events.state' && (!journal_damaged(error) ||
              this.state === 'empty' || !this.held_whole(db, name))) throw error
          bytes = null
        }
        if (bytes === null || !imported_whole(name, bytes)) {
          if (this.state !== 'empty' && this.held_whole(db, name)) continue
          bytes = null
          complete = false
        }
        this.store(db, name, bytes)
      }
    }
    for (const [name, change] of entries) this.store(db, name, change.bytes, change.journal)

    if (entries.length && this.state === 'current') this.state = 'stale'
    for (let i = 0; i < entries.length; i++) {
      const [name, change] = entries[i]!
      try {
        this.old.write(name, change.bytes, change.approval)
      } catch (error) {
        if (priors) {
          const { restored, repair } = this.mirrors_undo(entries, priors, i)
          if (restored) this.state = prior_state
          if (repair.length) {
            this.mirror_repair = {
              store: prior_state !== 'current',
              files: repair.map((index) => [entries[index]![0], priors.files[index]!] as const),
            }
          }
        }
        throw error
      }
    }
    return complete
  }

  private priors_read(db: Sqlite, entries: readonly [HeldName, Change][]): MirrorPriors {
    assert(entries.length > 1, 'only multi-file transactions capture rollback copies')
    assert(entries.length <= board_file_held.length, 'rollback copies stay bounded')
    const files: (Uint8Array | null)[] = []
    const headers: (string | null)[] = []
    for (let i = 0; i < entries.length; i++) {
      const [name] = entries[i]!
      if (i < entries.length - 1) {
        const bytes = this.state === 'current' ? this.stored(db, name) : this.old_read(name)
        files.push(bytes)
        headers.push(bytes === null ? null : board_file_header(bytes))
      } else if (this.state === 'current') {
        const row = db.prepare('SELECT header FROM stamp WHERE name=?').get(name)
        assert(row !== null && row !== undefined, 'every held file has a stamp when current')
        headers.push((row.header ?? null) as string | null)
      } else {
        headers.push(this.old_header(name))
      }
    }
    return { files, headers }
  }

  private mirrors_undo(
    entries: readonly [HeldName, Change][],
    priors: MirrorPriors,
    failed: number,
  ): { restored: boolean; repair: number[] } {
    assert(failed >= 0 && failed < entries.length, 'the failing mirror is in the batch')
    assert(priors.files.length === entries.length - 1, 'every earlier mirror has a prior copy')
    const [failed_name, failed_change] = entries[failed]!
    let header_ok = false
    let current_header: string | null = null
    try {
      current_header = this.old.header(failed_name)
      header_ok = true
    } catch (error) {
      if (error instanceof AssertionError) throw error
    }
    const prior_header = priors.headers[failed]!
    const target_header = board_file_header(failed_change.bytes)
    const last = failed === entries.length - 1
    if (last && prior_header !== target_header && header_ok && current_header === target_header) {
      return { restored: false, repair: [] }
    }
    let restored = header_ok && current_header === prior_header
    const end = !last && !restored ? failed : failed - 1
    if (!last && !restored) restored = true
    const repair: number[] = []
    for (let i = end; i >= 0; i--) {
      const [name] = entries[i]!
      try {
        this.old.restore(name, priors.files[i]!)
      } catch (error) {
        if (error instanceof AssertionError) throw error
        restored = false
        repair.push(i)
      }
    }
    return { restored, repair }
  }

  private mirrors_repair(repair: MirrorRepair): void {
    const db = this.db
    let kept = db !== undefined && !repair.store
    if (db && repair.store) {
      try {
        sqlite_write(db, () => {
          if (this.state === 'empty') {
            db.exec(schema)
            for (const name of board_file_held) {
              const prior = repair.files.find(([held]) => held === name)
              let bytes = prior ? prior[1] : this.old.read(name)
              if (bytes !== null && !imported_whole(name, bytes)) bytes = null
              this.store(db, name, bytes)
            }
          } else {
            for (const [name, bytes] of repair.files) this.store(db, name, bytes)
          }
        })
        kept = true
        if (this.state === 'empty') this.state = 'current'
      } catch (error) {
        if (error instanceof AssertionError) throw error
      }
    }
    let failed = !kept
    for (const [name] of repair.files) {
      try {
        this.old.restore(name, null)
      } catch (error) {
        if (error instanceof AssertionError) throw error
        failed = true
      }
    }
    if (failed) {
      const lost = new Map(repair.files)
      for (const [name, bytes] of repair.files) {
        if (db !== undefined && this.mirror_resolved(db, name, bytes)) lost.delete(name)
      }
      if (db && lost.size) {
        try {
          sqlite_write(db, () => {
            const remove = db.prepare('DELETE FROM stamp WHERE name=?')
            for (const [name] of lost) remove.run(name)
          })
        } catch (error) {
          if (error instanceof AssertionError) throw error
        }
      }
      if (lost.size) this.damaged = true
    }
  }

  private mirror_resolved(db: Sqlite, name: HeldName, priors: Uint8Array | null): boolean {
    assert(db === this.db, 'repair safety belongs to this board database')
    let kept: Uint8Array | null = null
    try {
      kept = this.stored(db, name)
    } catch (error) {
      if (error instanceof AssertionError) throw error
      return false
    }
    if (kept === null ? priors !== null
        : priors === null || Buffer.compare(kept, priors) !== 0) return false
    let bytes: Uint8Array | null = null
    try {
      bytes = this.old_read(name)
    } catch (error) {
      if (error instanceof AssertionError) throw error
      return false
    }
    if (bytes === null || !imported_whole(name, bytes)) return true
    return priors !== null && Buffer.compare(bytes, priors) === 0
  }

  private store(
    db: Sqlite,
    name: HeldName,
    bytes: Uint8Array | null,
    journal?: JournalState,
  ): void {
    assert(db === this.db, 'the stamp and contents belong to the same board')
    assert(this.pending !== undefined, 'every row belongs to a transaction')
    assert(this.state !== 'current' || this.pending.has(name), 'only changed files are replaced')
    const header = bytes && board_file_header(bytes)
    db.prepare('INSERT OR REPLACE INTO stamp VALUES(?, ?, ?)')
      .run(name, header, bytes?.length ?? 0)

    if (name === 'events.state') {
      if (bytes && journal) {
        const end = bytes.indexOf(10) + 1
        assert(end > 0 && end < bytes.length, 'the journal envelope has header and payload')
        journal_tables_write(db, bytes.subarray(0, end), journal)
        db.exec("DELETE FROM files WHERE name='events.state'")
        return
      }
      if (bytes && journal_board_write(db, bytes)) {
        db.exec("DELETE FROM files WHERE name='events.state'")
        return
      }
      journal_board_clear(db)
    }
    if (bytes) db.prepare('INSERT OR REPLACE INTO files VALUES(?, ?)').run(name, bytes)
    else db.prepare('DELETE FROM files WHERE name=?').run(name)
  }

  close(): void {
    assert(!this.closed, 'a board file is closed once')
    this.canvas_close()
    this.db?.close()
    this.db = undefined
    this.closed = true
  }
}
