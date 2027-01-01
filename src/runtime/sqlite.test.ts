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

test('on Node a feed query binds safe integer params like Bun', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-sqlite-params-'))
  const database = new Database(path.join(directory, 'runs.sqlite'))
  database.exec(
    "CREATE TABLE runs (day TEXT NOT NULL, n INTEGER NOT NULL);" +
      " INSERT INTO runs VALUES ('2024', 10), ('1970', -3);",
  )
  database.close()
  const store = new SqliteFeedStore(directory)
  const original = process.execPath
  const node = Bun.which('node')
  expect(typeof node).toBe('string')
  try {
    for (const exec of [original, node!]) {
      process.execPath = exec
      const results = store.query_batch('runs', [
        { id: 'match', sql: 'SELECT day FROM runs WHERE day = :year', params: { year: 2024 } },
        { id: 'negative', sql: 'SELECT n FROM runs WHERE n = :n', params: { n: -3 } },
        { id: 'zero', sql: "SELECT :n || 'px' AS label", params: { n: 0 } },
        { id: 'kind', sql: 'SELECT typeof(:n) AS kind', params: { n: 7 } },
        { id: 'real', sql: 'SELECT typeof(:n) AS kind', params: { n: 1.5 } },
      ]).results
      expect(results.match).toEqual({ ok: true, rows: [{ day: '2024' }] })
      expect(results.negative).toEqual({ ok: true, rows: [{ n: -3 }] })
      expect(results.zero).toEqual({ ok: true, rows: [{ label: '0px' }] })
      expect(results.kind).toEqual({ ok: true, rows: [{ kind: 'integer' }] })
      expect(results.real).toEqual({ ok: true, rows: [{ kind: 'real' }] })
    }
  } finally {
    process.execPath = original
    store.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('feed queries accept double-quoted string literals on Node and Bun', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-sqlite-double-quote-'))
  const database = new Database(path.join(directory, 'runs.sqlite'))
  database.exec("CREATE TABLE runs (day TEXT NOT NULL); INSERT INTO runs VALUES ('2024');")
  database.close()
  const store = new SqliteFeedStore(directory)
  const original = process.execPath
  const node = Bun.which('node')
  expect(typeof node).toBe('string')
  try {
    for (const exec of [original, node!]) {
      process.execPath = exec
      const results = store.query_batch('runs', [
        { id: 'match', sql: 'SELECT day FROM runs WHERE day = "2024"' },
        { id: 'literal', sql: 'SELECT "hello" AS word' },
      ]).results
      expect(results.match).toEqual({ ok: true, rows: [{ day: '2024' }] })
      expect(results.literal).toEqual({ ok: true, rows: [{ word: 'hello' }] })
    }
  } finally {
    process.execPath = original
    store.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
