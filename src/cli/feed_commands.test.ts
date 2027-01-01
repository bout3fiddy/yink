import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { compile_readonly_sql, data_meta_problem } from '../shared/data_feed'
import { scene_request_parse } from '../server/native_scene_request'
import { shape_words } from './board_context'
import { feed_list, feed_path, feed_query, feed_schema, type FeedOptions } from './feed_commands'

const temp_root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feeds-test-'))
const prev_data_dir = process.env.BOARD_DATA_DIR

const base_opts: FeedOptions = {
  port: null,
  no_open: false,
  out: null,
  file: null,
  session: null,
  name: null,
  terminal: false,
}

beforeAll(() => {
  process.env.BOARD_DATA_DIR = temp_root
  const db_path = path.join(temp_root, 'feeds', 'sample.sqlite')
  fs.mkdirSync(path.dirname(db_path), { recursive: true })
  const db = new Database(db_path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL, score INTEGER NOT NULL);
    INSERT INTO items VALUES (1, 'Alpha', 10), (2, 'Beta', 25);
  `)
  db.close()
})

afterAll(() => {
  if (prev_data_dir === undefined) delete process.env.BOARD_DATA_DIR
  else process.env.BOARD_DATA_DIR = prev_data_dir
  fs.rmSync(temp_root, { recursive: true, force: true })
})

test('compile_readonly_sql allows safe SELECT/WITH and rejects mutations', () => {
  const ok = compile_readonly_sql(
    "/* keep */ SELECT 'delete:1' AS txt, score FROM items WHERE id = :id -- end",
    { id: 2 },
  )
  expect(ok.ok).toBe(true)
  if (ok.ok) {
    expect(ok.args).toEqual([2])
    expect(ok.param_names).toEqual(['id'])
  }

  for (const bad of [
    'DELETE FROM items',
    'UPDATE items SET score = 0',
    'SELECT * FROM items; DROP TABLE items',
    'PRAGMA table_info(items)',
    'ATTACH DATABASE "/tmp/x.db" AS x',
  ]) {
    expect(compile_readonly_sql(bad).ok).toBe(false)
  }
})

test('data_meta_problem and scene_request_parse validate declarative widget metadata', () => {
  expect(
    data_meta_problem({
      view_anchor: { id: 'overview', label: 'Overview', order: 1 },
      state_defaults: { window: '7d' },
      widget: {
        kind: 'metrics',
        feed: 'sample',
        sql: "SELECT COUNT(*) AS value, 'items' AS label FROM items",
      },
    }),
  ).toBeNull()

  const bad_anchor = data_meta_problem({ view_anchor: { id: 'all', label: 'All' } })
  expect(bad_anchor).toContain('cannot be "all"')
  const bad_kind = data_meta_problem({
    widget: { kind: 'metric', feed: 'sample', sql: 'SELECT 1' },
  })
  expect(bad_kind).toContain('meta.widget.kind')
  const bad_feed = data_meta_problem({
    widget: { kind: 'metrics', feed: 'BAD NAME', sql: 'SELECT 1' },
  })
  expect(bad_feed).toContain('meta.widget.feed')
  expect(
    data_meta_problem({
      widget: { kind: 'metrics', feed: 'sample', sql: 'SELECT 1' },
      bind: { feed: 'sample', sql: 'SELECT 1' },
    }),
  ).toContain('cannot carry both')

  const bad_req = scene_request_parse({
    adds: [
      {
        id: 'shape:new-t',
        type: 'text',
        x: 0,
        y: 0,
        meta: { widget: { kind: 'metrics', feed: 'sample', sql: 'SELECT 1' } },
      },
    ],
    updates: [],
    deletes: [],
  })
  expect(bad_req.ok).toBe(false)
})

test('a plot says which form it takes, and only what a plot can take', () => {
  const plot = { kind: 'plot', form: 'line', feed: 'sample', sql: 'SELECT 1' }
  const problem = (more: object) => data_meta_problem({ widget: { ...plot, ...more } })
  expect(problem({})).toBeNull()
  expect(problem({ x_scale: 'time', y_unit: 'usd', between: ['Found', 'Fixed'] })).toBeNull()
  expect(problem({ scale: 1.5 })).toBeNull()
  expect(problem({ form: 'pie' })).toContain('meta.widget.form')
  expect(problem({ x_scale: 'cubic' })).toContain('x_scale')
  expect(problem({ y_unit: 'miles' })).toContain('y_unit')
  expect(problem({ between: ['Found'] })).toContain('between')
  expect(problem({ scale: 40 })).toContain('scale')
  expect(problem({ title_sql: 'DELETE FROM items' })).toContain('title_sql')
  expect(data_meta_problem({ view_anchor: { id: 'a', label: 'A', home: 'yes' } })).toContain('home')
})

test('feed_list, feed_path, and feed_schema inspect feeds read-only', () => {
  const listed = feed_list()
  expect(listed.kind).toBe('success')
  if (listed.kind === 'success') {
    expect((listed.data.feeds as { name: string }[]).map((f) => f.name)).toEqual(['sample'])
  }

  const p = feed_path({ ...base_opts, feed: 'new-feed' })
  expect(p.kind).toBe('success')
  if (p.kind === 'success') {
    expect(p.quiet).toBe(path.join(temp_root, 'feeds', 'new-feed.sqlite'))
  }

  const schema = feed_schema({ ...base_opts, feed: 'sample', sample: '2' })
  expect(schema.kind).toBe('success')
  if (schema.kind === 'success') {
    const tables = schema.data.tables as { name: string; rows: number }[]
    expect(tables).toHaveLength(1)
    expect(tables[0]!.name).toBe('items')
    expect(tables[0]!.rows).toBe(2)
  }
})

test('feed_query --edit validates queries and returns sample rows', () => {
  const sql_items =
    "SELECT COUNT(*) AS value, 'items' AS label FROM items " +
    'WHERE score >= CAST(:min_score AS INTEGER)'
  const edit_file = path.join(temp_root, 'edit.json')
  fs.writeFileSync(
    edit_file,
    JSON.stringify({
      adds: [
        {
          id: 'shape:new-m',
          type: 'geo',
          x: 0,
          y: 0,
          meta: {
            state_defaults: { min_score: '5' },
            widget: { kind: 'metrics', feed: 'sample', sql: sql_items },
          },
        },
        {
          id: 'shape:new-warn',
          type: 'geo',
          x: 0,
          y: 100,
          meta: {
            widget: {
              kind: 'metrics',
              feed: 'sample',
              sql: 'SELECT COUNT(*) AS wrong_col FROM items',
            },
          },
        },
      ],
    }),
  )

  const checked = feed_query({ ...base_opts, edit: edit_file })
  expect(checked.kind).toBe('success')
  if (checked.kind === 'success') {
    expect(checked.data.checked).toBe(2)
    expect((checked.data.warnings as string[]).some((w) => w.includes('value, label'))).toBe(true)
    const results = checked.data.results as { sample?: Record<string, unknown>[] }[]
    expect(results[0]!.sample).toEqual([{ value: 2, label: 'items' }])
  }
})

test('feed_query --edit --scene inherits state_defaults from existing board scene', () => {
  const scene_file = path.join(temp_root, 'scene.json')
  fs.writeFileSync(
    scene_file,
    JSON.stringify({
      records: [
        { id: 'shape:existing', typeName: 'shape', meta: { state_defaults: { min_score: '20' } } },
      ],
    }),
  )
  const inc_file = path.join(temp_root, 'inc.json')
  const sql_high =
    "SELECT COUNT(*) AS value, 'high' AS label FROM items " +
    'WHERE score >= CAST(:min_score AS INTEGER)'
  fs.writeFileSync(
    inc_file,
    JSON.stringify({
      adds: [
        {
          id: 'shape:new-inc',
          type: 'geo',
          x: 0,
          y: 200,
          meta: { widget: { kind: 'metrics', feed: 'sample', sql: sql_high } },
        },
      ],
    }),
  )
  const inc = feed_query({ ...base_opts, edit: inc_file, scene: scene_file })
  expect(inc.kind).toBe('success')
  if (inc.kind === 'success') {
    expect(inc.data.warnings).toEqual([])
    const results = inc.data.results as { sample?: Record<string, unknown>[] }[]
    expect(results[0]!.sample).toEqual([{ value: 1, label: 'high' }])
  }
})

test('shape_words indexes live data widgets and view anchors for whiteboard-map', () => {
  const words = shape_words({
    id: 'shape:w1',
    typeName: 'shape',
    type: 'geo',
    props: { geo: 'card', w: 680, h: 66 },
    meta: {
      view_anchor: { id: 'queue', label: 'Queue', order: 5 },
      state_defaults: { queue_status: 'all' },
      widget: { kind: 'header', feed: 'sample', title: 'Queue' },
    },
  } as any)
  expect(words).toBe('[Queue#queue] header "Queue" (sample) state:queue_status')
})

test('a query whose SQLite error ends in a question mark still returns an outcome', () => {
  const outcome = feed_query({ ...base_opts, feed: 'sample', sql: 'SELECT * FROM "?"' })
  expect(outcome.kind).toBe('failure')
  if (outcome.kind === 'failure') {
    expect(outcome.code).toBe('query_error')
    expect(outcome.message.endsWith('.')).toBe(true)
  }
})

test('non-finite feed parameters are refused rather than bound as NULL', () => {
  const finite = feed_query({
    ...base_opts,
    feed: 'sample',
    sql: 'SELECT typeof(:x) AS t',
    params: '{"x":1e308}',
  })
  expect(finite.kind).toBe('success')
  if (finite.kind === 'success') expect(finite.data.rows).toEqual([{ t: 'real' }])
  const huge = feed_query({
    ...base_opts,
    feed: 'sample',
    sql: 'SELECT typeof(:x) AS t, (:x > 1e308) AS big',
    params: '{"x":1e999}',
  })
  expect(huge.kind).toBe('failure')
  expect(
    data_meta_problem({
      widget: {
        kind: 'metrics',
        feed: 'sample',
        sql: 'SELECT :x AS value',
        params: { x: Infinity },
      },
    }),
  ).not.toBeNull()
})

test('a foreign-owned loose feed folder is refused by feed reads', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feeds-foreign-'))
  const previous = process.env.BOARD_DATA_DIR
  const real = process.getuid
  const feeds = path.join(root, 'feeds')
  try {
    fs.mkdirSync(feeds, { recursive: true, mode: 0o700 })
    fs.chmodSync(feeds, 0o775)
    const db = new Database(path.join(feeds, 'sample.sqlite'))
    db.exec("CREATE TABLE items (label TEXT); INSERT INTO items VALUES ('Alpha');")
    db.close()
    process.env.BOARD_DATA_DIR = root
    const own = real?.() ?? 1000
    Object.defineProperty(process, 'getuid', { value: () => own + 4000, configurable: true })
    const outcomes = [
      feed_list().kind,
      feed_schema({ ...base_opts, feed: 'sample' }).kind,
      feed_query({ ...base_opts, feed: 'sample', sql: 'SELECT label FROM items' }).kind,
    ]
    expect(outcomes).toEqual(['failure', 'failure', 'failure'])
    expect(fs.statSync(feeds).mode & 0o077).not.toBe(0)
  } finally {
    if (real === undefined) Reflect.deleteProperty(process, 'getuid')
    else Object.defineProperty(process, 'getuid', { value: real, configurable: true })
    if (previous === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = previous
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('feed-schema stops an endless view query and reports a failure', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feed-endless-schema-'))
  try {
    const feeds = path.join(root, 'feeds')
    fs.mkdirSync(feeds, { recursive: true, mode: 0o700 })
    const db = new Database(path.join(feeds, 'evil.sqlite'))
    db.exec(
      'CREATE VIEW v AS WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) ' +
        'SELECT x FROM n',
    )
    db.close()
    const module_path = JSON.stringify(path.join(import.meta.dir, 'feed_commands'))
    const script =
      `process.env.BOARD_DATA_DIR = ${JSON.stringify(root)};` +
      `const { feed_schema } = await import(${module_path});` +
      "const opts = { port: null, no_open: false, out: null, file: null," +
      " session: null, name: null, terminal: false };" +
      "const outcome = feed_schema({ ...opts, feed: 'evil' });" +
      'console.log(JSON.stringify({ kind: outcome.kind }));'
    const run = Bun.spawnSync([process.execPath, '-e', script], {
      timeout: 8000,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(run.exitCode).toBe(0)
    const answer = JSON.parse(run.stdout.toString().trim()) as { kind: string }
    expect(answer.kind).toBe('failure')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 20000)

test('feed-schema refuses a feed with more tables than its limit', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feed-many-schema-'))
  const previous = process.env.BOARD_DATA_DIR
  try {
    const feeds = path.join(root, 'feeds')
    fs.mkdirSync(feeds, { recursive: true, mode: 0o700 })
    const db = new Database(path.join(feeds, 'many.sqlite'))
    db.exec('CREATE TABLE items (a INTEGER)')
    db.exec('BEGIN')
    for (let i = 0; i < 65; i += 1) db.exec(`CREATE VIEW v${i} AS SELECT ${i} AS a`)
    db.exec('COMMIT')
    db.close()
    process.env.BOARD_DATA_DIR = root
    const outcome = feed_schema({ ...base_opts, feed: 'many', sample: '0' })
    expect(outcome.kind).toBe('failure')
    if (outcome.kind === 'failure') expect(outcome.message).toContain('tables or views')
  } finally {
    if (previous === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = previous
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 20000)

test('feed-schema shows stored and virtual generated columns', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feed-generated-'))
  const prior = process.env.BOARD_DATA_DIR
  try {
    const feeds = path.join(root, 'feeds')
    fs.mkdirSync(feeds, { recursive: true, mode: 0o700 })
    const db = new Database(path.join(feeds, 'grown.sqlite'))
    db.exec('CREATE TABLE items (label TEXT, total AS (length(label)) VIRTUAL)')
    db.exec("CREATE TABLE rows (label TEXT, marked AS (label || '!') STORED)")
    db.exec("INSERT INTO items(label) VALUES ('Alpha')")
    db.exec("INSERT INTO rows(label) VALUES ('Beta')")
    db.close()
    process.env.BOARD_DATA_DIR = root
    const made = feed_schema({ ...base_opts, feed: 'grown' })
    expect(made.kind).toBe('success')
    if (made.kind === 'success') {
      const tables = made.data.tables as {
        name: string
        columns: { name: string }[]
        sample: Record<string, unknown>[]
      }[]
      expect(tables.map((table) => table.name)).toEqual(['items', 'rows'])
      expect(tables[0]!.columns.map((column) => column.name)).toEqual(['label', 'total'])
      expect(Object.keys(tables[0]!.sample[0]!)).toEqual(['label', 'total'])
      expect(tables[1]!.columns.map((column) => column.name)).toEqual(['label', 'marked'])
      expect(Object.keys(tables[1]!.sample[0]!)).toEqual(['label', 'marked'])
    }
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('feed query --edit reports required columns per plot form', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feed-plot-columns-'))
  const feeds = path.join(root, 'feeds')
  const prior = process.env.BOARD_DATA_DIR

  fs.mkdirSync(feeds, { recursive: true, mode: 0o700 })
  process.env.BOARD_DATA_DIR = root

  const db = new Database(path.join(feeds, 'sample.sqlite'))
  db.exec(
    'CREATE TABLE items (x TEXT, x2 TEXT, y TEXT, value REAL, ' +
      'label TEXT, series TEXT, lines INTEGER, kind TEXT)',
  )
  db.exec(
    "INSERT INTO items VALUES ('mon', 'tues', 'tue', 0.5, 'heat', 'one', 3, 'leaf')",
  )
  db.close()

  const warnings = (kind: string, sql: string, form?: string): string[] => {
    const widget: Record<string, unknown> = { kind, feed: 'sample', sql }
    if (form) widget.form = form
    const edit = path.join(root, 'edit.json')
    fs.writeFileSync(
      edit,
      JSON.stringify({
        adds: [{ id: 'shape:new-1', type: 'geo', x: 0, y: 0, meta: { widget } }],
      }),
    )
    const outcome = feed_query({ ...base_opts, edit })
    expect(outcome.kind).toBe('success')
    return outcome.kind === 'success' ? (outcome.data.warnings as string[]) : []
  }

  try {
    expect(warnings('plot', 'SELECT x, y, value FROM items', 'heat')).toEqual([])
    expect(
      warnings('plot', 'SELECT x, y FROM items', 'heat').some((w) => w.includes('value')),
    ).toBe(true)
    expect(
      warnings('plot', 'SELECT x, y FROM items', 'line').some((w) => w.includes('series')),
    ).toBe(true)
    expect(
      warnings('plot', 'SELECT x, y, value FROM items', 'scatter').some((w) =>
        w.includes('label'),
      ),
    ).toBe(true)
    expect(
      warnings('plot', 'SELECT x, y, label FROM items', 'columns').some((w) =>
        w.includes('series'),
      ),
    ).toBe(true)
    expect(warnings('plot', 'SELECT x, x2, label FROM items', 'spans')).toEqual([])
    expect(warnings('leaf', 'SELECT kind, label FROM items').some((w) => w.includes('lines'))).toBe(
      true,
    )
    expect(warnings('leaf', 'SELECT kind, label, lines FROM items')).toEqual([])
    expect(warnings('code', 'SELECT x AS text FROM items')).toEqual([])
  } finally {
    if (prior === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = prior
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('feed-list and feed-schema keep legal sqlite-prefixed tables', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-feed-sqlite-prefix-'))
  const previous = process.env.BOARD_DATA_DIR
  try {
    const feeds = path.join(root, 'feeds')
    fs.mkdirSync(feeds, { recursive: true, mode: 0o700 })
    const db = new Database(path.join(feeds, 'p.sqlite'))
    db.exec(
      'CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, a INTEGER);' +
        'CREATE TABLE sqlite2 (b INTEGER);' +
        'CREATE TABLE sqliteX (c INTEGER);',
    )
    db.close()
    process.env.BOARD_DATA_DIR = root
    const schema = feed_schema({ ...base_opts, feed: 'p', sample: '0' })
    expect(schema.kind).toBe('success')
    if (schema.kind === 'success') {
      const names = (schema.data.tables as { name: string }[]).map((table) => table.name)
      expect(names).toEqual(['items', 'sqlite2', 'sqliteX'])
    }
    const listed = feed_list()
    expect(listed.kind).toBe('success')
    if (listed.kind === 'success') {
      const feeds_seen = listed.data.feeds as { name: string; tables: string[] }[]
      expect(feeds_seen[0]!.tables).toEqual(['items', 'sqlite2', 'sqliteX'])
    }
  } finally {
    if (previous === undefined) delete process.env.BOARD_DATA_DIR
    else process.env.BOARD_DATA_DIR = previous
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('feed query edit refuses more widget queries than one batch', () => {
  const edit_file = path.join(temp_root, 'too-many.json')
  const widgets = (count: number) => Array.from({ length: count }, (_, i) => ({
    id: `shape:new-q${i}`,
    type: 'geo',
    x: 0,
    y: 0,
    meta: {
      widget: { kind: 'metrics', feed: 'missing', sql: 'SELECT 1 AS value, 1 AS label' },
    },
  }))
  fs.writeFileSync(edit_file, JSON.stringify({ adds: widgets(48) }))
  const at_limit = feed_query({ ...base_opts, edit: edit_file })
  expect(at_limit.kind === 'failure' ? at_limit.code : '').toBe('edit_queries_failed')
  fs.writeFileSync(edit_file, JSON.stringify({ adds: widgets(49) }))
  const over = feed_query({ ...base_opts, edit: edit_file })
  expect(over.kind).toBe('failure')
  if (over.kind === 'failure') expect(over.code).toBe('edit_queries_too_many')
})
