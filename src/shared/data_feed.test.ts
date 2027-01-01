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

test('malformed bound metadata is not read as a drawable stone', async () => {
  const { data_bound_read, data_meta_problem } = await import('./data_feed')
  const sound = {
    bind: { feed: 'sample', sql: 'SELECT 1 AS label', select_value: 'an-item', scale: 2 },
  }
  expect(data_meta_problem(sound)).toBeNull()
  expect(data_bound_read(sound)).not.toBeNull()
  const malformed = [
    { select_value: { text: 'name' } },
    { sql: 'DELETE FROM items' },
    { sql: 'SELECT 1 AS label; DROP TABLE t' },
    { scale: 40 },
    { scale: 0.1 },
    { tap_set: ['a'] },
    { params: 'x' },
    { go_view: 7 },
    { select_key: 4 },
  ].map((more) => ({
    bind: { feed: 'sample', sql: 'SELECT 1 AS label', ...more },
  }))
  for (const meta of malformed) {
    expect(data_meta_problem(meta)).not.toBeNull()
    expect(data_bound_read(meta)).toBeNull()
  }
})

test('a keyword inside a quoted token is never read as an executable keyword', () => {
  const db = new Database(':memory:')
  db.exec('CREATE TABLE k ("update" INTEGER, "delete" INTEGER, "create" INTEGER, label TEXT);')
  db.exec("INSERT INTO k VALUES (7, 9, 3, 'plain');")
  try {
    const compiled = compile_readonly_sql(
      'SELECT "update" AS a, [delete] AS b, `create` AS c FROM k WHERE label = :label',
      { label: 'plain' },
    )
    expect(compiled.ok).toBe(true)
    if (compiled.ok) {
      expect(compiled.sql.trim()).toBe(
        'SELECT "update" AS a, [delete] AS b, `create` AS c FROM k WHERE label = ?',
      )
      expect(db.query(compiled.sql).all(...compiled.args)).toEqual([{ a: 7, b: 9, c: 3 }])
    }
    expect(run_feed_sql("SELECT label FROM t WHERE label = 'update'")).toEqual({
      ok: true,
      rows: [],
    })
    expect(compile_readonly_sql('DELETE FROM k').ok).toBe(false)
    expect(compile_readonly_sql("SELECT load_extension('x') FROM k").ok).toBe(false)
  } finally {
    db.close()
  }
})

test('read-only SQL accepts keyword identifiers and safe CTE and CAST uses', () => {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE settings (
      replace INTEGER, attach TEXT, detach TEXT, pragma TEXT,
      vacuum INTEGER, reindex INTEGER, load_extension TEXT, "updateé" INTEGER
    );
    INSERT INTO settings VALUES (7, 'on', 'off', 'plain', 1, 2, 'value', 9);
  `)
  try {
    const queries = [
      'SELECT replace, attach, detach, pragma, vacuum, reindex, load_extension, ' +
        'updateé FROM settings',
      'WITH load_extension(a) AS (SELECT 1) SELECT a FROM load_extension',
      'SELECT a FROM (WITH load_extension(a) AS (SELECT 1) SELECT a FROM load_extension)',
      'WITH x AS (WITH load_extension(a) AS (SELECT 1) SELECT a FROM load_extension) ' +
        'SELECT * FROM x',
      'SELECT CAST(1 AS foo load_extension(10)) AS v',
      'SELECT CAST(1 AS load_extension(10, 20)) AS v',
    ]
    for (const sql of queries) {
      const compiled = compile_readonly_sql(sql)
      expect(compiled.ok).toBe(true)
      if (!compiled.ok) continue
      expect(db.query(compiled.sql).all(...compiled.args)).toHaveLength(1)
    }
    expect(compile_readonly_sql("SELECT load_extension('x')").ok).toBe(false)
    expect(compile_readonly_sql('WITH x AS (SELECT 1) DELETE FROM settings').ok).toBe(false)
  } finally {
    db.close()
  }
})

test('named parameters with parenthesized TCL suffix bind as one value', () => {
  const db = new Database(':memory:')
  try {
    const queries = [
      ['SELECT :a(b) AS v', { 'a(b)': 7 }, 'a(b)'],
      ['SELECT :a::b(c:d) AS v', { 'a::b(c:d)': 9 }, 'a::b(c:d)'],
      ['SELECT :a() AS v', { 'a()': 3 }, 'a()'],
      ['SELECT :a(b:c) AS v', { 'a(b:c)': 5 }, 'a(b:c)'],
      ['SELECT :a(b)AS v, :c(d) AS w', { 'a(b)': 1, 'c(d)': 2 }, 'a(b)'],
    ]
    for (const [sql, params, name] of queries as [
      string,
      Record<string, number>,
      string,
    ][]) {
      const compiled = compile_readonly_sql(sql, params)
      expect(compiled.ok).toBe(true)
      if (!compiled.ok) continue
      expect(compiled.param_names).toContain(name)
      expect(db.query(compiled.sql).all(...compiled.args)).toHaveLength(1)
    }
    expect(compile_readonly_sql('SELECT :a(b) AS v', { 'a(b)': 7 })).toEqual({
      ok: true,
      sql: 'SELECT ? AS v',
      args: [7],
      param_names: ['a(b)'],
    })
  } finally {
    db.close()
  }
})

test('dollar and at named parameters bind their values', () => {
  const db = new Database(':memory:')
  try {
    const compiled = compile_readonly_sql('SELECT $day AS v, @kind AS w', {
      day: 'mon',
      kind: 2,
    })
    expect(compiled.ok).toBe(true)
    if (compiled.ok) {
      expect(compiled.param_names).toEqual(['day', 'kind'])
      expect(db.query(compiled.sql).all(...compiled.args)).toEqual([{ v: 'mon', w: 2 }])
    }
    expect(compile_readonly_sql('SELECT ? AS v', {}).ok).toBe(false)
    expect(compile_readonly_sql('SELECT ?1 AS v', {}).ok).toBe(false)
    expect(compile_readonly_sql('SELECT foo$bar FROM (SELECT 1 AS foo$bar)').ok).toBe(true)
  } finally {
    db.close()
  }
})

test('non-finite numbers in string-map metadata are refused', async () => {
  const { data_meta_problem } = await import('./data_feed')
  expect(data_meta_problem({ state_defaults: { day: 'mon' } })).toBeNull()
  expect(
    data_meta_problem({ bind: { feed: 'sample', sql: 'SELECT 1 AS label', tap_set: { x: 1 } } }),
  ).toBeNull()
  const edit = JSON.parse('{"state_defaults":{"x":1e999}}') as {
    state_defaults: { x: number }
  }
  expect(data_meta_problem(edit)).not.toBeNull()
  expect(
    data_meta_problem({ bind: { feed: 'sample', sql: 'SELECT 1 AS label',
      tap_set: { x: Infinity } } }),
  ).not.toBeNull()
  expect(
    data_meta_problem({
      widget: {
        kind: 'list',
        feed: 'sample',
        sql: 'SELECT 1 AS label',
        controls: [{ key: 'day', options: [{ value: 'a', label: 'A', reset: { x: Infinity } }] }],
      },
    }),
  ).not.toBeNull()
})
