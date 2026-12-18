// BoardFile.tla. One release owns a board at a time. A read never creates or repairs
// it. If 1.13.0 wrote anything, or a previous write stopped after replacing an old
// file, the next write imports all three together with the new contents.
import fs from 'node:fs'
import path from 'node:path'
import { sqlite_open, sqlite_write, type Sqlite } from '../runtime/sqlite'
import { assert, AssertionError } from '../shared/assert'
import {
  journal_board_clear, journal_board_read, journal_board_schema, journal_board_write,
  journal_open, journal_tables_write, type JournalState,
} from './approval_journal'
import { board_file_limits, header_size_bytes_max, StorageError } from './storage'

export const board_file_name = 'board.sqlite'
export const board_file_held = ['events.state', 'takes.state', 'asks.state'] as const
export type HeldName = (typeof board_file_held)[number]
export const board_file_holds = (name: string): name is HeldName =>
  board_file_held.some((held) => held === name)
export type OldFiles = {
  header(name: HeldName): string | null
  read(name: HeldName): Uint8Array | null
  write(name: HeldName, bytes: Uint8Array, approval: boolean): void
}

const schema = `
  CREATE TABLE stamp (name TEXT PRIMARY KEY, header TEXT, bytes INTEGER NOT NULL);
  CREATE TABLE files (name TEXT PRIMARY KEY, bytes BLOB NOT NULL,
    CHECK(name IN ('takes.state', 'asks.state', 'events.state')));
  ${journal_board_schema}
`

// A null header stamps absence. An incomplete header never matches a stamp.
export function board_file_header(bytes: Uint8Array): string {
  const end = bytes.subarray(0, header_size_bytes_max).indexOf(10)
  return end < 0 ? '' : new TextDecoder().decode(bytes.subarray(0, end))
}

type Change = { bytes: Uint8Array; approval: boolean; journal?: JournalState }

export function board_file_open(directory: string, old: OldFiles): BoardFile {
  assert(directory === ':memory:' || path.isAbsolute(directory), 'a board has a definite home')
  const file = directory === ':memory:' ? directory : path.join(directory, board_file_name)
  return new BoardFile(file, old)
}

export type { BoardFile }
class BoardFile {
  private db?: Sqlite
  private state: 'empty' | 'stale' | 'current' = 'empty'
  private pending?: Map<HeldName, Change>
  private closed = false

  constructor(private readonly file: string, private readonly old: OldFiles) {
    if (file === ':memory:') return
    assert(path.basename(file) === board_file_name, 'each board has one database')
    try {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false })
      if (!stat) return
      if (!stat.isFile() || stat.nlink !== 1) throw Error('Invalid board file.')
      const db = journal_open(file)
      this.db = db
      const version = db.prepare('PRAGMA user_version').get()?.user_version
      // An interrupted first transaction can leave an empty database.
      if (version === 0 && !db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get()) return
      if (version !== 1) throw Error('Unknown board file version.')
      const stamps = db.prepare('SELECT name, header FROM stamp LIMIT ?')
        .all(board_file_held.length + 1)
      if (stamps.length !== board_file_held.length) throw Error('Incomplete board file.')

      this.state = 'current'
      for (const name of board_file_held) {
        const stamp = stamps.find((one) => one.name === name)
        if (!stamp) throw Error('Missing board file stamp.')
        if (stamp.header === '' || stamp.header !== old.header(name)) this.state = 'stale'
      }
    } catch (cause) {
      this.close()
      if (cause instanceof StorageError || cause instanceof AssertionError) throw cause
      throw new StorageError('Damaged board file.', { cause })
    }
  }

  read(name: HeldName): Uint8Array | null {
    assert(!this.closed, 'reads end when the board file closes')
    assert(board_file_holds(name), 'only a held name can reach the old reader')
    const change = this.pending?.get(name)
    if (change) return new Uint8Array(change.bytes)
    if (this.state !== 'current') return this.old.read(name)

    const db = this.db
    assert(db !== undefined, 'a current board has a committed database')
    try {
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
    } catch (cause) {
      if (cause instanceof AssertionError) throw cause
      throw new StorageError('Damaged board file.', { cause })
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

  // Flat nesting. No file is touched until the outer work succeeds, and each name
  // is written at most once, in the order the caller first wrote it.
  transaction<T>(work: () => T): T {
    assert(!this.closed, 'transactions end when the board file closes')
    if (this.pending) {
      const result = work()
      assert(!(result instanceof Promise), 'nested work finishes before the outer commit')
      return result
    }
    const pending = new Map<HeldName, Change>()
    this.pending = pending
    try {
      const result = work()
      assert(!(result instanceof Promise), 'a board transaction is synchronous')
      if (pending.size === 0) return result
      assert(pending.size <= board_file_held.length, 'writes are bounded by the names held')
      if (!this.db) {
        assert(this.state === 'empty', 'only the first write can create a database')
        this.db = this.file === ':memory:' ? sqlite_open(this.file) : journal_open(this.file, true)
      }
      const db = this.db
      if (this.state === 'empty' && this.file !== ':memory:') {
        db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
      }

      let complete = true
      sqlite_write(db, () => {
        if (this.state === 'empty') db.exec(schema)
        if (this.state !== 'current') {
          for (const name of board_file_held) {
            if (pending.has(name)) continue
            let bytes
            try {
              bytes = this.old.read(name)
            } catch (error) {
              // Home can still use chat with an unreadable asks file. Leave that file
              // alone and the board stale, so its reader sees the original error.
              if (name === 'events.state' || !(error instanceof StorageError)) throw error
              bytes = null
              complete = false
            }
            this.store(db, name, bytes)
          }
        }
        for (const [name, change] of pending) this.store(db, name, change.bytes, change.journal)

        // Check every row and unique index before replacing anything 1.13.0 sees.
        // From this point a crash may leave an old file ahead of its stamp.
        if (this.state === 'current') this.state = 'stale'
        for (const [name, change] of pending) {
          this.old.write(name, change.bytes, change.approval)
        }
      })
      this.state = complete ? 'current' : 'stale'
      return result
    } finally {
      this.pending = undefined
    }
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
    assert(!this.pending, 'close outside a transaction')
    this.db?.close()
    this.db = undefined
    this.closed = true
  }
}
