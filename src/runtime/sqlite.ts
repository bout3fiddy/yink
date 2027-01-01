import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { assert } from '../shared/assert'
import { runtime } from './runtime'

type Value = string | number | Uint8Array | null
type BindValue = Value | bigint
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
  all(...params: BindValue[]): Record<string, unknown>[]
  iterate(...params: BindValue[]): IterableIterator<Record<string, unknown>>
  get(...params: BindValue[]): Record<string, unknown> | null | undefined
  run(...params: BindValue[]): unknown
  setReadBigInts?: (enabled: boolean) => void
}

function bound_values(params: readonly Value[]): BindValue[] {
  if (runtime === 'bun') return params.slice()
  return params.map((value) =>
    typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0)
      ? BigInt(value)
      : value,
  )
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
    all: (...params) => raw.all(...bound_values(params)).map(normalize),
    get: (...params) => {
      const row = raw.get(...bound_values(params))
      return row === null || row === undefined ? row : normalize(row)
    },
    iterate: (...params) =>
      (function* () {
        for (const row of raw.iterate(...bound_values(params))) yield normalize(row)
      })(),
    run: (...params) => raw.run(...bound_values(params)),
  }
}

export function sqlite_open(file: string): Sqlite {
  const load = createRequire(import.meta.url)
  const name = runtime === 'bun' ? 'bun:sqlite' : 'node:sqlite'
  const driver = load(name)
  const Database = runtime === 'bun' ? driver.Database : driver.DatabaseSync
  const db = runtime === 'bun'
    ? new Database(file)
    : new Database(file, { enableDoubleQuotedStringLiterals: true })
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

const sqlite_side_files = ['-wal', '-shm', '-journal'] as const
type FeedOwn = { readonly dev: number; readonly ino: number }

function feed_refused(file: string): string {
  return `${file} is not an ordinary feed file.`
}

function feed_lstat(file: string): fs.Stats | undefined {
  try { return fs.lstatSync(file, { throwIfNoEntry: false }) } catch { return undefined }
}

function ordinary_file(file: string): FeedOwn | null {
  const flags = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW
  let descriptor: number
  try {
    descriptor = fs.openSync(file, flags)
  } catch {
    return null
  }
  try {
    const stat = fs.fstatSync(descriptor)
    return stat.isFile() && stat.nlink === 1 ? { dev: stat.dev, ino: stat.ino } : null
  } finally {
    fs.closeSync(descriptor)
  }
}

function sqlite_feed_own(file: string): FeedOwn | null {
  assert(file.length > 0, 'a database file is named')
  const folder = feed_lstat(path.dirname(file))
  if (folder === undefined || !folder.isDirectory()) return null
  const beside = sqlite_side_files.every((side) => {
    const side_stat = feed_lstat(`${file}${side}`)
    return side_stat === undefined || (side_stat.isFile() && side_stat.nlink === 1)
  })
  if (!beside) return null
  return ordinary_file(file)
}

export function sqlite_open_readonly(file: string): Sqlite {
  const load = createRequire(import.meta.url)
  const name = runtime === 'bun' ? 'bun:sqlite' : 'node:sqlite'
  const driver = load(name)
  const own = sqlite_feed_own(file)
  if (own === null) throw new Error(feed_refused(file))
  const db: Sqlite =
    runtime === 'bun'
      ? new driver.Database(file, { readonly: true })
      : new driver.DatabaseSync(file, {
          readOnly: true,
          enableDoubleQuotedStringLiterals: true,
        })
  const kept = sqlite_feed_own(file)
  if (kept === null || kept.dev !== own.dev || kept.ino !== own.ino) {
    db.close()
    throw new Error(feed_refused(file))
  }
  db.exec('PRAGMA query_only = ON')
  db.exec('PRAGMA busy_timeout = 1000')
  return {
    exec: db.exec.bind(db),
    close: db.close.bind(db),
    prepare: (sql) => reading_statement(db.prepare(sql) as RawStatement),
  }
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
const ask = JSON.parse(fs.readFileSync(0, 'utf8'));
const flags = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW;
const own = (file) => {
  let fd;
  try { fd = fs.openSync(file, flags); } catch (error) { return null; }
  try {
    const st = fs.fstatSync(fd);
    return st.isFile() && st.nlink === 1 ? st.dev + ':' + st.ino : null;
  } finally { fs.closeSync(fd); }
};
const feed_lstat = (file) => {
  try { return fs.lstatSync(file, { throwIfNoEntry: false }); } catch (error) { return undefined; }
};
const folder_kept = () => {
  const at = feed_lstat(path.dirname(ask.file));
  return at !== undefined && at.isDirectory();
};
const sides_kept = () => ['-wal', '-shm', '-journal'].every((side) => {
  const at = feed_lstat(ask.file + side);
  return at === undefined || (at.isFile() && at.nlink === 1);
});
const refused = () => {
  const error = ask.file + ' is not an ordinary feed file.';
  for (let i = 0; i < ask.items.length; i += 1)
    console.log(JSON.stringify({ i, ok: false, error }));
};
const norm = (v) => v === null || v === undefined ? null
  : typeof v === 'string' || typeof v === 'number' ? v
  : typeof v === 'bigint' ? Number(v) : typeof v === 'boolean' ? (v ? 1 : 0) : String(v);
const bind = (args) => bun ? args : args.map((v) =>
  typeof v === 'number' && Number.isSafeInteger(v) && !Object.is(v, -0) ? BigInt(v) : v);
const seen = folder_kept() && sides_kept() ? own(ask.file) : null;
if (seen === null) {
  refused();
} else {
const db = bun ? new Db(ask.file, { readonly: true })
  : new Db(ask.file, { readOnly: true, enableDoubleQuotedStringLiterals: true });
db.exec('PRAGMA query_only = ON'); db.exec('PRAGMA busy_timeout = 1000');
if (own(ask.file) !== seen || !folder_kept() || !sides_kept()) {
  db.close(); refused();
} else {
for (let i = 0; i < ask.items.length; i += 1) {
  const item = ask.items[i];
  try {
    const rows = [];
    const statement = db.prepare(item.sql);
    if (typeof statement.setReadBigInts === 'function') statement.setReadBigInts(true);
    for (const raw of statement.iterate(...bind(item.args))) {
      const row = Object.create(null);
      for (const [k, v] of Object.entries(raw)) row[k] = norm(v);
      rows.push(row); if (rows.length === item.rows_max) break;
    }
    console.log(JSON.stringify({ i, ok: true, rows }));
  } catch (err) {
    console.log(JSON.stringify({ i, ok: false, error: String(err?.message || err).slice(0, 240) }));
  }
}
db.close();
} }
`

export function sqlite_work_run(
  file: string, items: readonly QueryWork[],
): readonly QueryOutcome[] | null {
  assert(file.length > 0, 'a bounded query names a database file')
  assert(items.length > 0, 'a bounded batch holds a query')
  if (sqlite_feed_own(file) === null) {
    const error = feed_refused(file)
    return items.map((): QueryOutcome => ({ ok: false, error }))
  }
  const bad_numbers = items.map((item) =>
    item.args.some((arg) => typeof arg === 'number' && !Number.isFinite(arg)),
  )
  const runnable: QueryWork[] = []
  const places: number[] = []
  for (let i = 0; i < items.length; i += 1) {
    if (bad_numbers[i]) continue
    runnable.push(items[i]!)
    places.push(i)
  }
  const bad_note = 'Query arguments must be finite numbers or text.'
  if (runnable.length === 0) {
    return items.map((): QueryOutcome => ({ ok: false, error: bad_note }))
  }
  let ran: ReturnType<typeof spawnSync> | null = null
  try {
    ran = spawnSync(process.execPath, ['-e', runner_source], {
      input: JSON.stringify({ file, items: runnable }), encoding: 'utf8',
      timeout: query_timeout_ms, maxBuffer: 64 * 1024 * 1024,
    })
  } catch {}
  if (ran === null) return null
  const code = (ran.error as { readonly code?: string } | undefined)?.code
  if (code !== undefined && code !== 'ETIMEDOUT' && code !== 'ENOBUFS') return null
  const outcomes = items.map((_, i): QueryOutcome => ({
    ok: false,
    error: bad_numbers[i]
      ? bad_note
      : code === 'ETIMEDOUT' ? 'Query did not finish in time.' : 'Query failed.',
  }))
  for (const line of (typeof ran.stdout === 'string' ? ran.stdout : '').split('\n')) {
    if (line.length === 0) continue
    let told: Record<string, unknown>
    try { told = JSON.parse(line) as Record<string, unknown> } catch { continue }
    const at = told.i
    if (typeof at !== 'number' || !Number.isInteger(at) || at < 0 || at >= runnable.length) {
      continue
    }
    const i = places[at]!
    if (told.ok === true && Array.isArray(told.rows)) {
      outcomes[i] = { ok: true, rows: told.rows as QueryRow[] }
    } else if (told.ok === false && typeof told.error === 'string') {
      outcomes[i] = { ok: false, error: told.error.slice(0, 240) }
    }
  }
  assert(outcomes.length === items.length, 'every query in the batch has an outcome')
  return outcomes
}
