import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { compile_readonly_sql, type SqlValue } from './data_feed'

function run_feed_sql(
  sql: string,
  params: Readonly<Record<string, SqlValue>> = {},
):
  | { readonly ok: true; readonly rows: readonly Record<string, unknown>[] }
  | { readonly ok: false; readonly error: string } {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE t (
      "a:b" INTEGER,
      "c;d" INTEGER,
      "it's" INTEGER,
      "g\`h" INTEGER,
      "a--b" INTEGER,
      label TEXT
    );
    INSERT INTO t VALUES (1, 2, 7, 4, 9, 'plain');
  `)
  try {
    const compiled = compile_readonly_sql(sql, params)
    if (!compiled.ok) return { ok: false, error: compiled.error }
    try {
      const rows = db.query(compiled.sql).all(...compiled.args)
      return { ok: true, rows: rows.map((row) => ({ ...(row as Record<string, unknown>) })) }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  } finally {
    db.close()
  }
}

test('quoted identifiers of every SQLite quoting style keep their text', () => {
  expect(run_feed_sql('SELECT "a:b" AS v FROM t')).toEqual({ ok: true, rows: [{ v: 1 }] })
  expect(run_feed_sql('SELECT [a:b] AS v FROM t')).toEqual({ ok: true, rows: [{ v: 1 }] })
  expect(run_feed_sql('SELECT `a:b` AS v FROM t')).toEqual({ ok: true, rows: [{ v: 1 }] })
  expect(run_feed_sql('SELECT [c;d] AS v FROM t')).toEqual({ ok: true, rows: [{ v: 2 }] })
  expect(run_feed_sql('SELECT `c;d` AS v FROM t')).toEqual({ ok: true, rows: [{ v: 2 }] })
  expect(run_feed_sql("SELECT [it's] AS v FROM t")).toEqual({ ok: true, rows: [{ v: 7 }] })
  expect(
    run_feed_sql("SELECT [it's] AS v FROM t WHERE label = :label", { label: 'plain' }),
  ).toEqual({ ok: true, rows: [{ v: 7 }] })
  expect(
    run_feed_sql("SELECT `it's` AS v FROM t WHERE label = :label", { label: 'plain' }),
  ).toEqual({ ok: true, rows: [{ v: 7 }] })
  expect(run_feed_sql('SELECT `g``h` AS v FROM t')).toEqual({ ok: true, rows: [{ v: 4 }] })
  expect(run_feed_sql('SELECT [a--b] AS v FROM t')).toEqual({ ok: true, rows: [{ v: 9 }] })
  expect(run_feed_sql("SELECT [x'] , load_extension('x')] FROM t")).toEqual({
    ok: false,
    error: 'Disallowed SQL keyword in read-only feed query.',
  })
})

test('read-only and statement rules hold with bracket and backtick quoting', () => {
  expect(run_feed_sql('SELECT [label] FROM t')).toEqual({ ok: true, rows: [{ label: 'plain' }] })
  expect(run_feed_sql('SELECT [label] FROM t; DROP TABLE t')).toEqual({
    ok: false,
    error: 'Multiple statements (or trailing semicolons) are not allowed.',
  })
  expect(run_feed_sql('SELECT * FROM t WHERE [label] = :label', { label: 'plain' })).toEqual({
    ok: true,
    rows: [{ 'a:b': 1, 'c;d': 2, "it's": 7, 'g`h': 4, 'a--b': 9, label: 'plain' }],
  })
  expect(run_feed_sql('DELETE FROM t')).toEqual({
    ok: false,
    error: 'Only read-only SELECT or WITH queries are allowed.',
  })
})
