// The release runs under Node or Bun. Only this small common surface is
// used, including the positional bindings supported by both runtimes.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { assert } from '../shared/assert'
import { runtime } from './runtime'
import { feed_read_use } from './feed_fs'

type Value = string | number | Uint8Array | null
type Row = Record<string, Value>
const statements_per_disk_max = 64
export type Sqlite = {
  exec(sql: string): void
  prepare(sql: string): {
    all(...params: Value[]): Row[]
    iterate(...params: Value[]): IterableIterator<Row>
    get(...params: Value[]): Row | null | undefined
    run(...params: Value[]): unknown
  }
  close(): void
}

type RawStatement = {
  all(...params: Value[]): Record<string, unknown>[]
  iterate(...params: Value[]): IterableIterator<Record<string, unknown>>
  get(...params: Value[]): Record<string, unknown> | null | undefined
  run(...params: Value[]): unknown
  setReadBigInts?: (enabled: boolean) => void
}

function reading_statement(raw: RawStatement): ReturnType<Sqlite['prepare']> {
  if (typeof raw.setReadBigInts !== 'function') {
    return raw as unknown as ReturnType<Sqlite['prepare']>
  }
  raw.setReadBigInts(true)
  const normalize = (row: Record<string, unknown>): Row => {
    for (const key of Object.keys(row)) {
      const value = row[key]
      if (typeof value === 'bigint') row[key] = Number(value)
    }
    return row as Row
  }
  return {
    all: (...params) => raw.all(...params).map(normalize),
    get: (...params) => {
      const row = raw.get(...params)
      return row === null || row === undefined ? row : normalize(row)
    },
    iterate: (...params) =>
      (function* () {
        for (const row of raw.iterate(...params)) yield normalize(row)
      })(),
    run: (...params) => raw.run(...params),
  }
}

export function sqlite_open(file: string): Sqlite {
  const load = createRequire(import.meta.url)
  const name = runtime === 'bun' ? 'bun:sqlite' : 'node:sqlite'
  const driver = load(name)
  const Database = runtime === 'bun' ? driver.Database : driver.DatabaseSync
  const db = new Database(file)
  // A simulated disk keeps the same connection across restarts. Reuse its compiled
  // statements while each new room still reads and migrates the actual rows.
  const statements = new Map<string, ReturnType<Sqlite['prepare']>>()
  return {
    exec: db.exec.bind(db),
    close: db.close.bind(db),
    prepare(sql) {
      const cached = statements.get(sql)
      if (cached) return cached
      const statement = reading_statement(db.prepare(sql))
      if (file === ':memory:' && statements.size < statements_per_disk_max) {
        statements.set(sql, statement)
      }
      return statement
    },
  }
}

export function sqlite_open_readonly(file: string): Sqlite {
  const db = feed_read_use(file, (open_path, verify) => {
    const load = createRequire(import.meta.url)
    const name = runtime === 'bun' ? 'bun:sqlite' : 'node:sqlite'
    const driver = load(name)
    const Database = runtime === 'bun' ? driver.Database : driver.DatabaseSync
    const raw = runtime === 'bun'
      ? new Database(open_path, { readonly: true })
      : new Database(open_path, { readOnly: true })
    const made: Sqlite = {
      exec: raw.exec.bind(raw),
      close: raw.close.bind(raw),
      prepare: (sql) => reading_statement(raw.prepare(sql) as RawStatement),
    }
    made.exec('PRAGMA query_only = ON')
    made.exec('PRAGMA busy_timeout = 1000')
    if (!verify()) {
      made.close()
      throw new Error('Feed file is not available.')
    }
    return made
  })
  if (db === null) throw new Error('Feed file is not available.')
  return db
}

export function sqlite_write(db: Sqlite, change: () => void): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    change()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

type QueryValue = string | number | null
type QueryRow = Readonly<Record<string, QueryValue>>
export type QueryWork = {
  readonly sql: string; readonly args: readonly QueryValue[]; readonly rows_max: number
}
export type QueryOutcome = { readonly ok: true; readonly rows: readonly QueryRow[] } |
  { readonly ok: false; readonly error: string }

export const query_timeout_ms = 1000

const runner_source = `
const fs = require('node:fs'), path = require('node:path'), bun = typeof Bun !== 'undefined';
const driver = require(bun ? 'bun:sqlite' : 'node:sqlite');
const Db = bun ? driver.Database : driver.DatabaseSync;
const plain = (st) => !!(st && st.isFile() && st.nlink === 1 &&
  (process.getuid === undefined || st.uid === process.getuid()) && (st.mode & 0o022) === 0);
const checked = (file) => {
  if (!fs.lstatSync(path.dirname(file)).isDirectory()) return null;
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0);
  const fd = fs.openSync(file, flags);
  const st = fs.fstatSync(fd);
  if (!plain(st)) return null;
  for (const s of ['-wal', '-shm', '-journal']) {
    const side = fs.lstatSync(file + s, { throwIfNoEntry: false });
    if (side && !plain(side)) return null;
  }
  const held = process.platform === 'darwin' ? '/.vol/' + st.dev + '/' + st.ino
    : '/proc/self/fd/' + fd;
  return { fd, path: fs.existsSync(held) ? held : file };
};
const ask = JSON.parse(fs.readFileSync(0, 'utf8'));
const opened = checked(ask.file);
if (opened === null) {
  for (let i = 0; i < ask.items.length; i += 1) {
    console.log(JSON.stringify({ i, ok: false, error: 'Feed file is not available.' }));
  }
} else {
  const db = bun ? new Db(opened.path, { readonly: true })
    : new Db(opened.path, { readOnly: true });
  db.exec('PRAGMA query_only = ON'); db.exec('PRAGMA busy_timeout = 1000');
    const norm = (v) => v === null || v === undefined ? null
      : typeof v === 'string' || typeof v === 'number' ? v
      : typeof v === 'bigint' ? Number(v) : typeof v === 'boolean' ? (v ? 1 : 0) : String(v);
    for (let i = 0; i < ask.items.length; i += 1) {
      const item = ask.items[i];
      try {
        const rows = [];
        const statement = db.prepare(item.sql);
        if (typeof statement.setReadBigInts === 'function') statement.setReadBigInts(true);
        for (const raw of statement.iterate(...item.args)) {
          const row = Object.create(null);
          for (const [k, v] of Object.entries(raw)) row[k] = norm(v);
          rows.push(row); if (rows.length === item.rows_max) break;
        }
        console.log(JSON.stringify({ i, ok: true, rows }));
      } catch (err) {
        const message = String(err?.message || err).slice(0, 240);
        console.log(JSON.stringify({ i, ok: false, error: message }));
      }
    }
  db.close();
  fs.closeSync(opened.fd);
}
`

export function sqlite_work_run(
  file: string, items: readonly QueryWork[],
): readonly QueryOutcome[] | null {
  assert(file.length > 0, 'a bounded query names a database file')
  assert(items.length > 0, 'a bounded batch holds a query')
  let ran: ReturnType<typeof spawnSync> | null = null
  try {
    ran = spawnSync(process.execPath, ['-e', runner_source], {
      input: JSON.stringify({ file, items }), encoding: 'utf8',
      timeout: query_timeout_ms, maxBuffer: 64 * 1024 * 1024,
    })
  } catch {}
  if (ran === null) return null
  const code = (ran.error as { readonly code?: string } | undefined)?.code
  if (code !== undefined && code !== 'ETIMEDOUT' && code !== 'ENOBUFS') return null
  const outcomes = items.map((): QueryOutcome => ({
    ok: false, error: code === 'ETIMEDOUT' ? 'Query did not finish in time.' : 'Query failed.',
  }))
  for (const line of (typeof ran.stdout === 'string' ? ran.stdout : '').split('\n')) {
    if (line.length === 0) continue
    let told: Record<string, unknown>
    try { told = JSON.parse(line) as Record<string, unknown> } catch { continue }
    const i = told.i
    if (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= items.length) continue
    if (told.ok === true && Array.isArray(told.rows)) {
      outcomes[i] = { ok: true, rows: told.rows as QueryRow[] }
    } else if (told.ok === false && typeof told.error === 'string') {
      outcomes[i] = { ok: false, error: told.error.slice(0, 240) }
    }
  }
  assert(outcomes.length === items.length, 'every query in the batch has an outcome')
  return outcomes
}
