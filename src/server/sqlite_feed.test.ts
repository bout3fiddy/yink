import { afterAll, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SqliteFeedStore } from './sqlite_feed'
import { feed_rows_max } from '../shared/data_feed'

const temp_dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-sqlite-feed-test-'))

afterAll(() => {
  fs.rmSync(temp_dir, { recursive: true, force: true })
})

test('SqliteFeedStore queries read-only and pushes rev pings on external WAL updates', async () => {
  const db_path = path.join(temp_dir, 'live.sqlite')
  const writer = new Database(db_path)
  writer.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE metrics (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
    INSERT INTO metrics VALUES ('jobs', 5);
  `)

  const store = new SqliteFeedStore(temp_dir)
  try {
    const initial = store.query_batch('live', [
      { id: 'q1', sql: 'SELECT v FROM metrics WHERE k = :k', params: { k: 'jobs' } },
      { id: 'q2', sql: 'DELETE FROM metrics' },
    ])
    expect(initial.results.q1).toEqual({ ok: true, rows: [{ v: 5 }] })
    expect(initial.results.q2?.ok).toBe(false)

    const pings: number[] = []
    const unsub = store.subscribe('live', (p) => pings.push(p.rev))

    writer.prepare("UPDATE metrics SET v = 9 WHERE k = 'jobs'").run()

    const deadline = Date.now() + 3500
    while (pings.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 80))
    }
    unsub()

    expect(pings.length).toBeGreaterThanOrEqual(1)
    const after = store.query_batch('live', [
      { id: 'q1', sql: 'SELECT v FROM metrics WHERE k = :k', params: { k: 'jobs' } },
    ])
    expect(after.results.q1).toEqual({ ok: true, rows: [{ v: 9 }] })
  } finally {
    store.close()
    writer.close()
  }
})

test('SqliteFeedStore does not evaluate rows beyond the response bound', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feed-bound-'))
  const database = new Database(path.join(directory, 'live.sqlite'))
  database.exec('CREATE TABLE seed (n INTEGER)')
  database.close()
  const store = new SqliteFeedStore(directory)
  try {
    const sql = `WITH RECURSIVE nums(n) AS (
      SELECT 1
      UNION ALL
      SELECT n + 1 FROM nums WHERE n < ${feed_rows_max + 1}
    )
    SELECT CASE
      WHEN n > ${feed_rows_max} THEN json('not json')
      ELSE n
    END AS n FROM nums`
    const response = store.query_batch('live', [{ id: 'first', sql }])
    expect(response.results.first).toEqual({
      ok: true,
      rows: Array.from({ length: feed_rows_max }, (_, index) => ({ n: index + 1 })),
    })
  } finally {
    store.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
