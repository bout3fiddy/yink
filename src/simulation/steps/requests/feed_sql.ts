// Questions to a file of numbers, as people and agents write them for a dashboard: one SELECT,
// with values left open by name. What each must give is asked of SQLite itself, with the same file.

import { Database } from 'bun:sqlite'
import { feed_rows_max, type SqlValue } from '../../../shared/data_feed'
import { pick } from '../../outside/chance'
import { choices_sql, plot_rows, stone_rows, widget_rows } from '../../pen/kinds_text'
import type { Prng } from '../../prng'

export type Question = {
  readonly sql: string
  readonly params: Readonly<Record<string, SqlValue>>
}
type Row = Record<string, unknown>
// Null when it cannot be answered.
export type Rows = readonly Row[] | null

// The headings of a list exported from elsewhere, which become the names of columns.
export const heads = ['Total (USD)', 'it\'s done', 'from:to', 'größe', 'order', 'a;b', 'updated at']
export const days = ['mon', 'tue', 'wed', '10:30', 'it\'s sunday', '']

const quoted = (name: string) => `"${name}"`
// The ways SQLite takes a name in.
function named(prng: Prng, name: string): string {
  const plainly = /^[a-z_]+$/.test(name) && name !== 'order'
  return pick(prng, [quoted, quoted, (one: string) => `[${one}]`, (one: string) => `\`${one}\``,
    (one: string) => plainly ? one : quoted(one)])(name)
}

const text = (words: string) => `'${words.replaceAll('\'', '\'\'')}'`

type Part = { readonly sql: string; readonly params?: Record<string, SqlValue> }

function where_some(prng: Prng): Part {
  const day = pick(prng, days)
  return pick<() => Part>(prng, [
    () => ({ sql: '' }), () => ({ sql: '' }),
    () => ({ sql: 'WHERE day = :day', params: { day } }),
    () => ({ sql: 'WHERE (:day IS NULL OR day = :day)',
      params: { day: prng.chance(0.5) ? null : day } }),
    () => ({ sql: 'WHERE :which = \'\' OR day = :which', params: { which: day } }),
    () => ({ sql: `WHERE day <> ${text(day)} AND n>=:min`, params: { min: prng.between(-5, 50) } }),
    // As a page has it, where all that is picked is words.
    () => ({ sql: 'WHERE n >= CAST(:min AS INTEGER)', params: { min: String(prng.below(50)) } }),
    // One nobody gave a value for.
    () => ({ sql: 'WHERE :nobody IS NULL' }),
    () => ({ sql: 'WHERE what LIKE :like', params: { like: `%${pick(prng, ['a', 'o', '%'])}%` } }),
    () => ({ sql: 'WHERE usd IS NOT NULL' }),
  ])()
}

function columns_some(prng: Prng): string {
  const head = named(prng, pick(prng, heads))
  return pick(prng, [
    '*', 'day, what, n', 'what AS label, usd AS total', `${head} AS value, day AS label`, head,
    `COUNT(*) AS value, ${text('runs, all: 100%')} AS label`,
    'SUM(usd) AS value, MAX(n) AS "the most"', 'replace(what, \'a\', \'b\') AS label, n',
    `CASE WHEN n > 9 THEN 'rose' ELSE 'green' END AS tone, ${text('it\'s 10:30')} AS sub`,
    'n * 1.0 / NULLIF((SELECT MAX(n) FROM runs), 0) AS ratio, ' +
      'printf(\'%d of %s\', n, day) AS label',
    'day || \' · \' || COALESCE(what, \'–\') AS label',
    'n, SUM(n) OVER (ORDER BY rowid) AS y', 'typeof(n) AS a, 1 AS a, length(what) AS "l"',
  ])
}

const remark = (prng: Prng) => pick(prng, [' ', ' ', ' ', '\n', '\n  ', ' -- of the day: :day\n',
  ' /* it\'s all; :of them */ ', '\t'])

function from_runs(prng: Prng): Question {
  const gap = () => remark(prng)
  const { sql: where, params = {} } = where_some(prng)
  const last = pick(prng, ['', 'ORDER BY rowid', 'ORDER BY rowid DESC LIMIT 5', 'LIMIT :most',
    'ORDER BY n DESC, rowid LIMIT 500'])
  return {
    sql: `SELECT${gap()}${columns_some(prng)}${gap()}FROM runs${gap()}${where}${gap()}${last}`,
    params: { ...params, ...(last.includes(':most') && { most: prng.between(0, 300) }) },
  }
}

// Of the file that every run has, as widgets ask it.
const spent_all = [...Object.values(widget_rows).flat(), ...Object.values(plot_rows).flat(),
  ...stone_rows, choices_sql]

export function question_some(prng: Prng, kind: 'runs' | 'spent' = 'runs'): Question {
  if (kind === 'spent') {
    return { sql: pick(prng, spent_all), params: { day: pick(prng, [null, '', 'mon', 'tue']) } }
  }
  if (prng.chance(0.75)) return from_runs(prng)
  return pick<Question>(prng, [
    { sql: 'WITH a AS (SELECT day, SUM(n) AS n FROM runs GROUP BY day) ' +
      'SELECT * FROM a ORDER BY day',
      params: {} },
    { sql: 'with recursive c(x) as (select 1 union all select x + 1 from c where x < :to) ' +
      'select x, x * x as y from c', params: { to: prng.between(1, 260) } },
    { sql: '\n  select no from changes', params: {} },
    { sql: 'SELECT (SELECT no FROM changes) AS value, \'changes\' AS label', params: {} },
    { sql: 'SELECT * FROM totals ORDER BY day', params: {} },
    { sql: 'SELECT name, type FROM sqlite_master ORDER BY name', params: {} },
    { sql: 'SELECT r.day, t.n AS value FROM runs r JOIN totals t USING (day) ORDER BY r.rowid',
      params: {} },
    { sql: 'SELECT :a AS a, :b AS b, :a AS c', params: { a: pick(prng, days), b: 1.5 } },
    { sql: 'SELECT 9e999 AS big, 9007199254740993 AS many, x\'00ff\' AS raw', params: {} },
  ])
}

// Bytes have no place in what a page is told: how they are given is not looked at.
const not_looked_at = '(bytes)'
const told = (row: Row): Row => Object.fromEntries(Object.entries(row).map(([name, value]) =>
  [name, value instanceof Uint8Array ? not_looked_at : value]))

const names_in = (sql: string) => [...new Set([...sql.matchAll(/:([A-Za-z_]\w*)/g)]
  .map(([, name]) => name!))]

function answered(db: Database, { sql, params }: Question): Rows {
  try {
    const given = Object.fromEntries(names_in(sql)
      .map((name) => [`:${name}`, params[name] ?? null]))
    const rows = db.query(sql).all(given) as Row[]
    return JSON.parse(JSON.stringify(rows.slice(0, feed_rows_max).map(told))) as Row[]
  } catch {
    return null
  }
}

// What a file holds, for each question. A file that is not there answers nothing.
export function answers_of(file: Uint8Array | null, questions: readonly Question[]): Rows[] {
  if (file === null) return questions.map(() => null)
  const db = file.length === 0 ? new Database(':memory:') : Database.deserialize(file)
  try {
    return questions.map((one) => answered(db, one))
  } finally {
    db.close()
  }
}

// Whether an answer is what the file holds.
export function rows_same(answer: Rows, held: Rows): boolean {
  if (answer === null || held === null) return answer === held
  if (answer.length !== held.length) return false
  return held.every((row, at) => {
    const looked = Object.fromEntries(Object.entries(answer[at]!).map(([name, value]) =>
      [name, row[name] === not_looked_at ? not_looked_at : value]))
    return JSON.stringify(looked) === JSON.stringify(row)
  })
}
