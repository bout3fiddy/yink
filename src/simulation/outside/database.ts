// SQLite over the simulated disk. The database itself is the real SQLite, held in memory; what is
// simulated is where its file is, who else has it open, and what a crash leaves of it. A program
// sees the two files SQLite keeps beside a database in WAL mode, and finds them after a crash.

import { Database } from 'bun:sqlite'
import path from 'node:path'
import { assert } from '../../shared/assert'
import { written, type FileNode, type Files } from './files'
import type { Caller } from './files_api'

const rows_at_once_max = 20_000
const writes = /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|VACUUM|REINDEX)\b/i
const pragma = /^\s*PRAGMA\s+(\w+)\s*(?:=\s*([\w'"-]+)|\(\s*([\w'"-]+)\s*\))?\s*;?\s*$/i
const own_pragmas = new Set([
  'journal_mode', 'synchronous', 'data_version', 'query_only', 'busy_timeout', 'wal_checkpoint',
  'wal_autocheckpoint',
])
// A page of the file SQLite writes ahead to, for each change it holds.
const wal_header_bytes = 32
const wal_frame_bytes = 4120
const wal_frames_max = 1000

function sqlite_error(code: string, errno: number, message: string): Error {
  return Object.assign(new Error(message), { name: 'SQLiteError', code, errno, byteOffset: -1 })
}

// The file as it was at a moment, and when the last change in it was made.
type State = { readonly at_ms: number; readonly changed_ms: number; readonly bytes: Uint8Array }
// How far apart those are that a power cut may leave: each is a copy.
const states_apart_ms = 20_000

// One database file, whoever has it open.
export class SharedDatabase {
  readonly db: Database
  opens = 0
  commits = 0
  wal = false
  // Until when a program changes all of it at once. Nobody else reads or writes it meanwhile.
  locked_until_ms = 0
  // What a power cut may leave: the state before the first change not yet forced to the disk, and
  // later ones. The system writes each by itself once its last change is old enough.
  private states: State[] = []
  private changed_ms = Number.NEGATIVE_INFINITY
  private read_at: { commits: number; bytes: Uint8Array } | null = null

  constructor(private readonly node: FileNode, private readonly first: Uint8Array) {
    this.db = first.length === 0 ? new Database(':memory:') : Database.deserialize(first)
  }

  // The file as it is: the one that was opened, to the byte, until something is written.
  bytes(): Uint8Array {
    if (this.commits === 0) return this.first
    if (this.read_at?.commits !== this.commits) {
      const bytes = this.pages() === 0 ? new Uint8Array(0) : new Uint8Array(this.db.serialize())
      this.read_at = { commits: this.commits, bytes }
    }
    return this.read_at!.bytes
  }

  private pages(): number {
    try {
      const row = this.db.query('PRAGMA page_count').get() as { page_count: number } | null
      return row?.page_count ?? 0
    } catch {
      return 0
    }
  }

  size(): number {
    return this.bytes().length
  }

  // Somebody writes the file itself: it is a plain file from here on.
  detach(): void {
    const bytes = this.bytes().slice()
    this.node.database = null
    this.node.bytes_set(bytes)
    if (this.opens === 0) this.db.close()
  }

  // Called before a change.
  unsynced_soon(now_ms: number): void {
    const { changed_ms, states } = this
    this.changed_ms = now_ms
    if (this.db.inTransaction) return
    const last = states.at(-1)
    if (last !== undefined && Math.abs(now_ms - last.at_ms) <= states_apart_ms) return
    states.push({ at_ms: now_ms, changed_ms, bytes: this.bytes().slice() })
    while (states.length > 1 && written(now_ms, states[1]!.changed_ms)) states.shift()
  }

  synced(): void {
    this.states = []
  }

  power_lost(keep_all: boolean, now_ms: number): void {
    const left = [...this.states].reverse()
      .find((state) => written(now_ms, state.changed_ms)) ?? this.states[0]
    if (left === undefined || keep_all || written(now_ms, this.changed_ms)) return this.synced()
    const next = new SharedDatabase(this.node, left.bytes)
    next.wal = this.wal
    this.node.database = next
    this.db.close()
  }
}

type Row = Record<string, unknown>
type Statement = {
  all(...params: unknown[]): Row[]
  get(...params: unknown[]): Row | null
  run(...params: unknown[]): unknown
  values(...params: unknown[]): unknown[][]
  iterate(...params: unknown[]): IterableIterator<Row>
  finalize(): void
}

// `closing` is told how to let go when the program stops.
type Given = { files: Files; caller: Caller; closing: (close: () => void) => void }
type Options = number | Record<string, unknown>

// One database as a program has it open.
class OpenDatabase {
  readonly shared: SharedDatabase
  private readonly files: Files
  private readonly caller: Caller
  private readonly file: string
  private readonly place: { folder: FileNode; name: string; node: FileNode } | null = null
  private readonly readonly: boolean
  private query_only = false
  // How long it waits for a program that has the file to itself.
  private patience_ms = 0
  private full_sync = true
  private in_change = false
  private state: 'open' | 'closed' = 'open'
  private seen_commits = 0
  private own_commits = 0

  constructor(given: Given, file = ':memory:', options: Options = {}, readonly exact = false) {
    this.files = given.files
    this.caller = given.caller
    this.caller.check()
    this.file = file
    this.readonly = typeof options === 'object' && options.readonly === true
    if (file === ':memory:' || file === '') {
      this.shared = new SharedDatabase(this.files.node_new('file', 0o600, this.caller.uid),
        new Uint8Array(0))
    } else {
      this.place = this.found(path.resolve(this.caller.cwd, file))
      const { node } = this.place
      node.database ??= new SharedDatabase(node, node.bytes())
      this.shared = node.database
    }
    this.shared.opens += 1
    this.seen_commits = this.shared.commits
    if (this.shared.wal) this.beside_open()
    given.closing(() => this.let_go(true))
  }

  private found(file: string): { folder: FileNode; name: string; node: FileNode } {
    const cannot = () => sqlite_error('SQLITE_CANTOPEN', 14, 'unable to open database file')
    let at
    try {
      at = this.files.find(file, this.caller.uid, 'open')
    } catch {
      throw cannot()
    }
    if (at.node?.kind === 'folder' || at.node?.kind === 'link') throw cannot()
    if (at.node !== null) return { folder: at.folder, name: at.name, node: at.node }
    if (this.readonly) throw cannot()
    this.caller.changing('create', file, true)
    const node = this.files.node_new('file', 0o644 & ~this.caller.umask, this.caller.uid)
    this.files.entry_set(at.folder, at.name, node)
    this.caller.changed('create', file)
    return { folder: at.folder, name: at.name, node }
  }

  // SQLite's two files beside a database in WAL mode, there while anyone has it open.
  private beside_open(): void {
    if (this.place === null) return
    for (const suffix of ['-wal', '-shm']) {
      const name = this.place.name + suffix
      if (this.place.folder.entries!.has(name)) continue
      const node = this.files.node_new('file', 0o600, this.caller.uid)
      this.files.entry_set(this.place.folder, name, node)
    }
  }

  private beside_grown(empty = false): void {
    const wal = this.place?.folder.entries!.get(`${this.place.name}-wal`)
    if (wal === undefined || this.place === null) return
    const frames = empty ? 0 : Math.min(wal_frames_max, this.shared.commits % wal_frames_max + 1)
    wal.bytes_set(new Uint8Array(empty ? 0 : wal_header_bytes + frames * wal_frame_bytes))
    this.files.contents_changed(wal, this.place.folder, `${this.place.name}-wal`)
  }

  get inTransaction(): boolean {
    return this.in_change
  }

  get filename(): string {
    return this.file
  }

  private usable(): void {
    this.caller.check()
    if (this.state === 'closed') {
      throw new Error('Cannot use a closed database')
    }
  }

  // Another program has the file to itself: this one waits, and then gives up.
  private turn_wait(): void {
    const { locked_until_ms } = this.shared
    if (this.place === null || locked_until_ms === 0) return
    if (this.caller.waits?.(locked_until_ms, this.patience_ms) !== false) return
    throw sqlite_error('SQLITE_BUSY', 5, 'database is locked')
  }

  // A disk that fails ends the transaction, and undoes all of it: SQLite does so by itself.
  private undone(): void {
    if (this.in_change && this.shared.db.inTransaction) this.shared.db.run('ROLLBACK')
    this.in_change = false
  }

  // Makes one change to the file, whole or not at all.
  private commit<T>(make: () => T): T {
    if (this.place !== null) {
      if (!this.full_sync) this.shared.unsynced_soon(this.files.date_ms())
      try {
        this.caller.changing('commit', this.file, true)
      } catch (error) {
        this.undone()
        const { code } = error as NodeJS.ErrnoException
        if (code === 'ENOSPC') {
          throw sqlite_error('SQLITE_FULL', 13, 'database or disk is full')
        }
        if (code === 'EIO') throw sqlite_error('SQLITE_IOERR_WRITE', 778, 'disk I/O error')
        throw error
      }
    }
    const made = make()
    this.shared.commits += 1
    this.own_commits += 1
    if (this.place !== null) {
      const { node, folder, name } = this.place
      if (this.full_sync) this.shared.synced()
      if (this.shared.wal) this.beside_grown()
      else this.files.contents_changed(node, folder, name)
      this.caller.changed('commit', this.file)
    }
    return made
  }

  private own_pragma(name: string, value: string | undefined): Row | null {
    const { shared } = this
    if (name === 'journal_mode') {
      if (value?.toLowerCase() === 'wal' && this.place !== null) {
        shared.wal = true
        this.beside_open()
      } else if (value !== undefined && this.place !== null) shared.wal = false
      const plain = this.place === null ? 'memory' : 'delete'
      return { journal_mode: shared.wal ? 'wal' : plain }
    }
    if (name === 'synchronous') {
      if (value === undefined) return { synchronous: this.full_sync ? 2 : 1 }
      this.full_sync = /^(full|extra|2|3)$/i.test(value)
      return null
    }
    if (name === 'query_only') {
      if (value === undefined) return { query_only: this.query_only ? 1 : 0 }
      this.query_only = /^(on|1|true)$/i.test(value)
      return null
    }
    if (name === 'busy_timeout' && value !== undefined) this.patience_ms = Number(value)
    if (name === 'data_version') {
      this.turn_wait()
      return { data_version: 1 + shared.commits - this.seen_commits - this.own_commits }
    }
    if (name === 'wal_checkpoint') {
      shared.synced()
      this.beside_grown(true)
      return { busy: 0, log: 0, checkpointed: 0 }
    }
    return { [name === 'busy_timeout' ? 'timeout' : name]: Number(value ?? 0) }
  }

  // One statement, with what is simulated of it done here and the rest by SQLite.
  private run_one<T>(sql: string, make: () => T): T {
    this.usable()
    if (!this.in_change) this.turn_wait()
    if (/^\s*BEGIN\b/i.test(sql)) {
      if (this.in_change) {
        throw sqlite_error('SQLITE_ERROR', 1, 'cannot start a transaction within a transaction')
      }
      if (!this.full_sync && this.place !== null) this.shared.unsynced_soon(this.files.date_ms())
      assert(!this.shared.db.inTransaction, 'two programs do not change one database at once')
      const made = make()
      this.in_change = true
      return made
    }
    if (/^\s*(COMMIT|END)\b/i.test(sql)) {
      const made = this.commit(make)
      this.in_change = false
      return made
    }
    if (/^\s*ROLLBACK\b(?!\s+TO)/i.test(sql)) {
      const made = make()
      this.in_change = false
      return made
    }
    if (!writes.test(sql) && !/^\s*PRAGMA\s+user_version\s*=/i.test(sql)) return make()
    if (this.readonly || this.query_only) {
      throw sqlite_error('SQLITE_READONLY', 8, 'attempt to write a readonly database')
    }
    return this.in_change ? make() : this.commit(make)
  }

  exec(sql: string, ...params: unknown[]): unknown {
    const several = /^\s*PRAGMA/i.test(sql) && sql.replace(/;\s*$/, '').includes(';')
    if (several) {
      for (const one of sql.split(';')) if (one.trim() !== '') this.exec(one)
      return undefined
    }
    const asked = pragma.exec(sql)
    if (asked !== null && own_pragmas.has(asked[1]!.toLowerCase())) {
      this.usable()
      return this.own_pragma(asked[1]!.toLowerCase(), asked[2] ?? asked[3])
    }
    return this.run_one(sql, () => this.shared.db.run(sql, ...(params as [])))
  }

  run(sql: string, ...params: unknown[]): unknown {
    return this.exec(sql, ...params)
  }

  prepare(sql: string): Statement {
    this.usable()
    const asked = pragma.exec(sql)
    if (asked !== null && own_pragmas.has(asked[1]!.toLowerCase())) {
      const answer = () => {
        this.usable()
        return this.own_pragma(asked[1]!.toLowerCase(), asked[2] ?? asked[3])
      }
      const rows = () => [answer()].filter((row): row is Row => row !== null)
      return {
        all: rows, get: answer, run: answer, values: () => rows().map((row) => Object.values(row)),
        iterate: () => rows()[Symbol.iterator]() as IterableIterator<Row>, finalize: () => {},
      }
    }
    const real = this.shared.db.query(sql)
    real.safeIntegers(this.exact)
    const call = <T>(make: () => T) => this.run_one(sql, make)
    return {
      all: (...params) => call(() => real.all(...(params as [])) as Row[]),
      get: (...params) => call(() => (real.get(...(params as [])) ?? null) as Row | null),
      run: (...params) => call(() => real.run(...(params as []))),
      values: (...params) => call(() => real.values(...(params as [])) as unknown[][]),
      // Read at once: a program that changes the table meanwhile reads what was there. A question
      // may have no end of answers, of which whoever asks takes the first.
      iterate: (...params) => call(() => {
        const rows: Row[] = []
        for (const row of real.iterate(...(params as []))) {
          if (rows.push(row as Row) === rows_at_once_max) break
        }
        return rows
      })[Symbol.iterator]() as IterableIterator<Row>,
      finalize: () => {},
    }
  }

  query(sql: string): Statement {
    return this.prepare(sql)
  }

  serialize(): Buffer {
    this.usable()
    return Buffer.from(this.shared.bytes())
  }

  transaction<A extends unknown[], T>(work: (...args: A) => T): (...args: A) => T {
    return (...args) => {
      this.exec('BEGIN')
      try {
        const made = work(...args)
        this.exec('COMMIT')
        return made
      } catch (error) {
        this.exec('ROLLBACK')
        throw error
      }
    }
  }

  close(): void {
    this.caller.check()
    this.let_go(false)
  }

  // The program closed it, or stopped with it open: then nothing half done is left, but the
  // files beside it are.
  private let_go(crashed: boolean): void {
    if (this.state === 'closed') return
    this.state = 'closed'
    const { shared } = this
    this.undone()
    shared.opens -= 1
    if (this.place === null) return shared.db.close()
    if (shared.opens > 0 || crashed || !shared.wal) return
    shared.synced()
    for (const suffix of ['-wal', '-shm']) {
      const name = this.place.name + suffix
      if (this.place.folder.entries!.has(name)) this.files.entry_remove(this.place.folder, name)
    }
  }
}

// What `bun:sqlite` gives a program.
export function database_class(
  files: Files, caller: Caller, closing: (close: () => void) => void,
) {
  return class SimulatedDatabase extends OpenDatabase {
    constructor(file?: string, options?: Options) {
      super({ files, caller, closing }, file, options)
    }
  }
}

// What `node:sqlite` gives a program. Rows and errors look otherwise than Bun's, and a number too
// large to be held exactly is an error.

function node_told<T>(make: () => T): T {
  try {
    return make()
  } catch (error) {
    const { code, errno, message } = error as Partial<Record<string, unknown>>
    if (typeof code !== 'string' || !code.startsWith('SQLITE_')) throw error
    throw Object.assign(new Error(String(message)), {
      code: 'ERR_SQLITE_ERROR', errcode: errno, errstr: message,
    })
  }
}

function node_row(row: Row): Row {
  const made = Object.create(null) as Row
  for (const [name, value] of Object.entries(row)) {
    const exact = typeof value !== 'bigint' ? value : Number(value)
    if (typeof value === 'bigint' && !Number.isSafeInteger(exact)) {
      const message = `Value is too large to be represented as a JavaScript number: ${value}`
      throw Object.assign(new RangeError(message), { code: 'ERR_OUT_OF_RANGE' })
    }
    made[name] = exact
  }
  return made
}

const node_closed = (what: string) =>
  Object.assign(new Error(what), { code: 'ERR_INVALID_STATE' })

export function database_node_class(
  files: Files, caller: Caller, closing: (close: () => void) => void,
) {
  return class DatabaseSync {
    private readonly under: OpenDatabase
    private open = true

    constructor(file: string, { readOnly = false }: { readOnly?: boolean } = {}) {
      this.under = node_told(() =>
        new OpenDatabase({ files, caller, closing }, file, { readonly: readOnly }, true))
      this.under.shared.db.run('PRAGMA foreign_keys = ON')
    }

    private check(what = 'database is not open'): void {
      caller.check()
      if (!this.open) throw node_closed(what)
    }

    get isOpen() { return this.open }
    get isTransaction() { return this.under.inTransaction }

    exec(sql: string): void {
      this.check()
      node_told(() => this.under.exec(sql))
    }

    prepare(sql: string) {
      this.check()
      const statement = node_told(() => this.under.prepare(sql))
      const call = <T>(make: () => T): T => {
        this.check('statement has been finalized')
        return node_told(make)
      }
      const all = (...params: unknown[]) => call(() => statement.all(...params).map(node_row))
      return {
        all,
        get: (...params: unknown[]) => call(() => {
          const row = statement.get(...params)
          return row === null ? undefined : node_row(row)
        }),
        run: (...params: unknown[]) => call(() => statement.run(...params)),
        iterate: (...params: unknown[]) => call(() =>
          [...statement.iterate(...params)].map(node_row))[Symbol.iterator](),
        sourceSQL: sql,
      }
    }

    close(): void {
      this.check()
      this.open = false
      this.under.close()
    }
  }
}

// For looking at what a computer holds: every row of every table, by name.
export function database_rows(node: FileNode, file: string): Record<string, Row[]> {
  const shared = node.database ?? new SharedDatabase(node, node.bytes())
  const tables = shared.db
    .query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as
    { name: string }[]
  const rows: Record<string, Row[]> = {}
  for (const { name } of tables) {
    if (name.startsWith('sqlite_')) continue
    rows[name] = shared.db.query(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all() as Row[]
  }
  assert(file.length > 0, 'a database is read by its name')
  if (node.database === null) shared.db.close()
  return rows
}
