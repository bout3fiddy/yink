import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SqliteFeedStore } from '../server/sqlite_feed'

test('bounded query rows read as numbers on Node for large integers', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-sqlite-bigint-'))
  const database = new Database(path.join(directory, 'live.sqlite'))
  database.exec(`
    CREATE TABLE metrics (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
    INSERT INTO metrics VALUES ('big', 9223372036854775807);
    INSERT INTO metrics VALUES ('low', -9223372036854775808);
    INSERT INTO metrics VALUES ('small', 7);
  `)
  database.close()
  const store = new SqliteFeedStore(directory)
  const original = process.execPath
  const node = Bun.which('node')
  expect(typeof node).toBe('string')
  try {
    process.execPath = node!
    const response = store.query_batch('live', [
      { id: 'big', sql: `SELECT v FROM metrics WHERE k = 'big'` },
      { id: 'low', sql: `SELECT v FROM metrics WHERE k = 'low'` },
      { id: 'small', sql: `SELECT v FROM metrics WHERE k = 'small'` },
    ])
    expect(response.results.big).toEqual({ ok: true, rows: [{ v: 9223372036854776000 }] })
    expect(response.results.low).toEqual({ ok: true, rows: [{ v: -9223372036854776000 }] })
    expect(response.results.small).toEqual({ ok: true, rows: [{ v: 7 }] })
  } finally {
    process.execPath = original
    store.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
