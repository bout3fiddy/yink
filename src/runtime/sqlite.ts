// The release runs under Node or Bun. Only this small common surface is
// used, including the positional bindings supported by both runtimes.
import { createRequire } from 'node:module'
import { runtime } from './runtime'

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

export function sqlite_open(file: string): Sqlite {
  const load = createRequire(import.meta.url)
  const name = runtime === 'bun' ? 'bun:sqlite' : 'node:sqlite'
  const driver = load(name)
  const Database = runtime === 'bun' ? driver.Database : driver.DatabaseSync
  const db = new Database(file)
  // A simulated disk keeps the same connection across restarts. Reuse its compiled
  // statements while each new room still reads and migrates the actual rows.
  if (file !== ':memory:') return db
  const statements = new Map<string, ReturnType<Sqlite['prepare']>>()
  return {
    exec: db.exec.bind(db),
    close: db.close.bind(db),
    prepare(sql) {
      const cached = statements.get(sql)
      if (cached) return cached
      const statement = db.prepare(sql)
      if (statements.size < statements_per_disk_max) statements.set(sql, statement)
      return statement
    },
  }
}

export function sqlite_open_readonly(file: string): Sqlite {
  const load = createRequire(import.meta.url)
  const name = runtime === 'bun' ? 'bun:sqlite' : 'node:sqlite'
  const driver = load(name)
  const db: Sqlite =
    runtime === 'bun'
      ? new driver.Database(file, { readonly: true })
      : new driver.DatabaseSync(file, { readOnly: true })
  db.exec('PRAGMA query_only = ON')
  db.exec('PRAGMA busy_timeout = 1000')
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
