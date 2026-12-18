// The release runs under Node or Bun. Only this small common surface is
// used, including the positional bindings supported by both runtimes.
import { createRequire } from 'node:module'
import { runtime } from './runtime'

type Value = string | number | Uint8Array | null
type Row = Record<string, Value>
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
  return new Database(file)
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
