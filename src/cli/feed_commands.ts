import fs from 'node:fs'
import path from 'node:path'
import { feed_dir_check, feed_dir_ensure } from '../runtime/feed_fs'
import {
  sqlite_open_readonly,
  sqlite_work_run,
  type QueryWork,
  type Sqlite,
} from '../runtime/sqlite'
import {
  compile_readonly_sql,
  data_bound_read,
  data_meta_problem,
  data_widget_read,
  feed_batch_max,
  feed_name_valid,
  feed_rows_max,
  feed_sql_bytes_max,
  state_defaults_read,
  type SqlRow,
  type SqlValue,
  type WidgetKind,
} from '../shared/data_feed'
import { native_edit_bytes_max } from '../shared/native_scene'
import { data_directory } from './board_process'
import type { Options } from './commands'
import { exit_codes, failure, success, type Outcome } from './output'
import { file_read_bounded, stdin_read_bounded } from './proposal_reader'

export type FeedOptions = Options & {
  readonly feed?: string
  readonly sql?: string
  readonly params?: string
  readonly sample?: string
  readonly edit?: string
  readonly scene?: string
}

type CheckEntry = {
  shape: string
  field: string
  feed: string
  ok: boolean
  row_count?: number
  columns?: string[]
  sample?: SqlRow[]
  warnings?: string[]
  error?: string
}

type TableSchema = {
  name: string
  kind: string
  rows: number
  columns: { name: string; type: string; notnull: boolean; pk: boolean }[]
  sample: SqlRow[]
}

const query_help = { action: 'fix_usage' as const, command: 'yink feed-query --help' }
const scene_file_bytes_max = 64 * 1024 * 1024
const feed_schema_objects_max = 64

function feeds_dir(): string {
  return path.join(data_directory(), 'feeds')
}

function feeds_folder_guard(dir: string): void {
  let entry: fs.Stats | undefined
  try { entry = fs.lstatSync(dir, { throwIfNoEntry: false }) } catch { entry = undefined }
  if (entry?.isFile()) return
  feed_dir_check(dir)
}

function sentence(text: string): string {
  const trimmed = text.trim()
  if (trimmed === '') return 'Unexpected error.'
  return trimmed.endsWith('.') ? trimmed : `${trimmed}.`
}

function normalize_row(raw: Record<string, unknown>): SqlRow {
  const row = Object.create(null) as Record<string, SqlValue>
  for (const [k, v] of Object.entries(raw)) {
    if (v === null || v === undefined) row[k] = null
    else if (typeof v === 'string' || typeof v === 'number') row[k] = v
    else if (typeof v === 'bigint') row[k] = Number(v)
    else if (typeof v === 'boolean') row[k] = v ? 1 : 0
    else row[k] = String(v)
  }
  return row
}

function quote_ident(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

function list_tables_brief(db_path: string): string[] {
  const query =
    "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')" +
    " AND substr(lower(name), 1, 7) <> 'sqlite_' ORDER BY name"
  try {
    const db = sqlite_open_readonly(db_path)
    try {
      return db
        .prepare(query)
        .all()
        .map((r) => String(r.name ?? ''))
        .filter(Boolean)
    } finally {
      db.close()
    }
  } catch {
    return []
  }
}

function parse_sample_limit(
  raw: string | undefined,
  fallback: number,
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: fallback }
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0 || n > 10) {
    return { ok: false, error: '--sample must be a whole number from 0 to 10.' }
  }
  return { ok: true, value: n }
}

function parse_params(
  raw: string | undefined,
): { ok: true; value: Record<string, SqlValue> } | { ok: false; error: string } {
  if (!raw || raw.trim() === '') return { ok: true, value: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, error: '--params must be valid JSON (e.g. \'{"window":"7d"}\').' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '--params must be a JSON object.' }
  }
  const out = Object.create(null) as Record<string, SqlValue>
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === 'number' && !Number.isFinite(v)) {
      return { ok: false, error: `--params.${k} must be a finite number.` }
    }
    if (v === null || typeof v === 'string' || typeof v === 'number') out[k] = v
    else return { ok: false, error: `--params.${k} must be a string, number, or null.` }
  }
  return { ok: true, value: out }
}

function read_text_or_stdin(
  file_path: string,
  bytes_max: number,
): { ok: true; text: string } | { ok: false; error: string } {
  if (file_path === '-') {
    const read = stdin_read_bounded(bytes_max)
    if (read.kind === 'read') return { ok: true, text: new TextDecoder().decode(read.bytes) }
    return {
      ok: false,
      error:
        read.kind === 'too_large'
          ? `the input is over the ${bytes_max} byte limit.`
          : 'the input cannot be read.',
    }
  }

  const read = file_read_bounded(path.resolve(file_path), bytes_max)
  if (read.kind === 'read') return { ok: true, text: new TextDecoder().decode(read.bytes) }
  return {
    ok: false,
    error:
      read.kind === 'too_large'
        ? `the file is over the ${bytes_max} byte limit.`
        : 'the file cannot be read.',
  }
}

export function feed_list(): Outcome {
  const dir = feeds_dir()
  let entries: string[]
  try {
    entries = feed_dir_check(dir) ? fs.readdirSync(dir) : []
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const text = msg.includes(dir) ? msg : `Could not read feeds directory ${dir}: ${msg}`
    return failure('feed_error', sentence(text), {
      action: 'ask_human',
      message: `Check that ${dir} is a directory this user can read.`,
    })
  }
  const feeds: {
    name: string
    path: string
    bytes: number
    updated_ms: number
    tables: string[]
  }[] = []

  for (const file of entries.sort()) {
    if (!file.endsWith('.sqlite')) continue
    const name = file.slice(0, -'.sqlite'.length)
    if (!feed_name_valid(name)) continue
    const full = path.join(dir, file)
    try {
      const st = fs.lstatSync(full, { throwIfNoEntry: false })
      if (st === undefined || !st.isFile() || st.nlink !== 1) continue
      const wal = fs.lstatSync(`${full}-wal`, { throwIfNoEntry: false })
      let updated_ms = Math.round(st.mtimeMs)
      if (wal !== undefined && wal.isFile() && wal.nlink === 1) {
        updated_ms = Math.max(updated_ms, Math.round(wal.mtimeMs))
      }
      feeds.push({
        name,
        path: full,
        bytes: st.size,
        updated_ms,
        tables: list_tables_brief(full),
      })
    } catch {
    }
  }

  const human =
    feeds.length === 0
      ? `No SQLite feeds in ${dir}.`
      : feeds
          .map((f) => {
            const list = f.tables.join(', ') || 'none'
            const kb = Math.round(f.bytes / 1024)
            return `${f.name}  (${f.tables.length} tables: ${list})  ${kb} KB`
          })
          .join('\n')

  return success(
    'feed_list',
    human,
    feeds.map((f) => f.name).join('\n'),
    { directory: dir, feeds },
  )
}

export function feed_path(options: FeedOptions): Outcome {
  const name = options.feed?.trim() ?? ''
  if (!name || !feed_name_valid(name)) {
    return failure(
      'usage_error',
      '--feed must be 1 to 64 lowercase letters, digits, hyphens, or underscores.',
      { action: 'fix_usage', command: 'yink feed-path --help' },
    )
  }
  const dir = feeds_dir()
  try {
    feed_dir_ensure(dir)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return failure('feed_error', sentence(`Could not create feeds directory ${dir}: ${msg}`), {
      action: 'ask_human',
      message: `Check that ${dir} is a directory this user can write.`,
    })
  }
  const full = path.join(dir, `${name}.sqlite`)
  const exists = fs.existsSync(full)
  return success('feed_path', full, full, { feed: name, path: full, exists })
}

type TableSchemaRead = { ok: true; table: TableSchema } | { ok: false; error: string }

function read_table_schema(
  full: string,
  tname: string,
  kind: string,
  sample_limit: number,
): TableSchemaRead {
  const qname = quote_ident(tname)
  const items: QueryWork[] = [
    {
      sql: 'SELECT name, type, "notnull", pk FROM pragma_table_xinfo(?)',
      args: [tname],
      rows_max: 4096,
    },
    { sql: `SELECT COUNT(*) AS n FROM ${qname}`, args: [], rows_max: 1 },
  ]
  if (sample_limit > 0) {
    items.push({
      sql: `SELECT * FROM ${qname} LIMIT ?`,
      args: [sample_limit],
      rows_max: sample_limit,
    })
  }
  const outcomes = sqlite_work_run(full, items)
  if (outcomes === null) return { ok: false, error: 'Query failed.' }
  const info = outcomes[0]!
  if (!info.ok) return { ok: false, error: info.error }
  const count = outcomes[1]!
  if (!count.ok) return { ok: false, error: count.error }
  const sampled = sample_limit > 0 ? outcomes[2]! : { ok: true as const, rows: [] }
  if (!sampled.ok) return { ok: false, error: sampled.error }
  const columns = info.rows.map((c) => ({
    name: String(c.name ?? ''),
    type: String(c.type ?? ''),
    notnull: Number(c.notnull ?? 0) === 1,
    pk: Number(c.pk ?? 0) > 0,
  }))
  const rows = Number(count.rows[0]?.n ?? 0)
  const sample = sampled.rows.slice(0, sample_limit).map((r) => normalize_row(r))
  return { ok: true, table: { name: tname, kind, rows, columns, sample } }
}

type FeedSchemaRead = { ok: true; tables: TableSchema[] } | { ok: false; error: string }

function read_feed_schema(full: string, sample_limit: number): FeedSchemaRead {
  let db: Sqlite | undefined
  let objs: Record<string, unknown>[]
  try {
    db = sqlite_open_readonly(full)
    const query =
      "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view')" +
      " AND substr(lower(name), 1, 7) <> 'sqlite_' ORDER BY name LIMIT ?"
    objs = db.prepare(query).all(feed_schema_objects_max + 1)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    db?.close()
  }
  if (objs.length > feed_schema_objects_max) {
    return {
      ok: false,
      error: `Feed has more than ${feed_schema_objects_max} tables or views.`,
    }
  }
  const tables: TableSchema[] = []
  for (const o of objs) {
    const read = read_table_schema(full, String(o.name), String(o.type), sample_limit)
    if (!read.ok) return { ok: false, error: read.error }
    tables.push(read.table)
  }
  return { ok: true, tables }
}

export function feed_schema(options: FeedOptions): Outcome {
  const name = options.feed?.trim() ?? ''
  if (!name || !feed_name_valid(name)) {
    return failure('usage_error', 'Pass --feed <name>.', {
      action: 'fix_usage',
      command: 'yink feed-schema --help',
    })
  }

  const sample = parse_sample_limit(options.sample, 3)
  if (!sample.ok) {
    return failure('usage_error', sample.error, {
      action: 'fix_usage',
      command: 'yink feed-schema --help',
    })
  }

  const dir = feeds_dir()
  try {
    feeds_folder_guard(dir)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return failure('feed_error', sentence(msg), {
      action: 'ask_human',
      message: `Check that ${dir} is a directory this user can read.`,
    })
  }
  const full = path.join(dir, `${name}.sqlite`)
  if (!fs.existsSync(full)) {
    return failure('feed_not_found', `Feed "${name}" does not exist at ${full}.`, {
      action: 'run',
      command: 'yink feed-list --json',
    })
  }

  const read = read_feed_schema(full, sample.value)
  if (!read.ok) {
    return failure('feed_error', sentence(`Could not read schema of "${name}": ${read.error}`), {
      action: 'run',
      command: 'yink feed-list --json',
    })
  }
  const tables = read.tables
  const human = tables
    .map((t) => {
      const cols = t.columns.map((c) => `${c.name}${c.type ? `:${c.type}` : ''}`).join(', ')
      return `${t.name} (${t.rows} rows)\n  columns: ${cols}`
    })
    .join('\n')

  return success(
    'feed_schema',
    human || `Feed "${name}" has no tables yet.`,
    tables.map((t) => t.name).join('\n'),
    { feed: name, path: full, tables },
  )
}

type SingleSqlResult =
  | {
      ok: true
      rows: SqlRow[]
      columns: string[]
      truncated: boolean
      param_names: readonly string[]
    }
  | { ok: false; error: string }

function run_single_sql(
  feed: string,
  sql: string,
  params: Readonly<Record<string, SqlValue>>,
): SingleSqlResult {
  const compiled = compile_readonly_sql(sql, params)
  if (!compiled.ok) return { ok: false, error: compiled.error }

  const dir = feeds_dir()
  try {
    feeds_folder_guard(dir)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  const full = path.join(dir, `${feed}.sqlite`)
  if (!fs.existsSync(full)) return { ok: false, error: `Feed "${feed}" not found at ${full}.` }

  const bounded = sqlite_work_run(full, [
    { sql: compiled.sql, args: compiled.args, rows_max: feed_rows_max + 1 },
  ])
  if (bounded !== null) {
    const one = bounded[0]!
    if (!one.ok) return { ok: false, error: one.error }
    const rows = one.rows.slice(0, feed_rows_max) as SqlRow[]
    const columns = rows.length > 0 ? Object.keys(rows[0]!) : []
    const truncated = one.rows.length > feed_rows_max
    return { ok: true, rows, columns, truncated, param_names: compiled.param_names }
  }

  let db: Sqlite | undefined
  try {
    db = sqlite_open_readonly(full)
    const rows: SqlRow[] = []
    let truncated = false
    for (const raw of db.prepare(compiled.sql).iterate(...compiled.args)) {
      if (rows.length === feed_rows_max) {
        truncated = true
        break
      }
      rows.push(normalize_row(raw))
    }
    const columns = rows.length > 0 ? Object.keys(rows[0]!) : []
    return { ok: true, rows, columns, truncated, param_names: compiled.param_names }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    db?.close()
  }
}

type ColumnRole = WidgetKind | 'bind' | 'options' | 'footer' | 'plot_title'

const expected_columns_by_kind: Record<Exclude<ColumnRole, 'plot'>, readonly string[]> = {
  header: ['title'],
  callout: ['text'],
  metrics: ['value', 'label'],
  meters: ['label', 'value_text', 'ratio'],
  list: ['label'],
  detail: ['title'],
  bars: ['label', 'total'],
  table: ['label', 'count', 'ratio', 'pct'],
  dials: ['label', 'value_text', 'ratio'],
  track: ['label', 'state'],
  code: ['text'],
  leaf: ['kind', 'label', 'lines'],
  plot_title: ['title'],
  bind: ['label'],
  options: ['value', 'label'],
  footer: ['big_val', 'big_label'],
}

function expected_columns(role: ColumnRole, form?: string): readonly string[] {
  if (role === 'plot') {
    if (form === 'scatter') return ['x', 'y', 'label']
    if (form === 'columns') return ['x', 'y', 'series']
    if (form === 'heat') return ['x', 'y', 'value']
    if (form === 'spans') return ['x', 'x2', 'label']
    return ['x', 'y', 'series']
  }
  return expected_columns_by_kind[role]
}

function column_warnings(
  role: ColumnRole,
  columns: readonly string[],
  form?: string,
): string[] {
  if (columns.length === 0) return []
  const expected = expected_columns(role, form)
  const missing = expected.filter((c) => !columns.includes(c))
  return missing.length > 0
    ? [`${role} expects column(s): ${missing.join(', ')} (got: ${columns.join(', ')})`]
    : []
}

function load_scene_defaults(
  scene_path: string,
): { ok: true; defaults: Record<string, SqlValue> } | { ok: false; outcome: Outcome } {
  const loaded = read_text_or_stdin(scene_path, scene_file_bytes_max)
  if (!loaded.ok) {
    return {
      ok: false,
      outcome: failure(
        'file_error',
        sentence(`Could not read --scene file: ${loaded.error}`),
        query_help,
      ),
    }
  }
  try {
    const parsed = JSON.parse(loaded.text) as Record<string, unknown>
    const recs = Array.isArray(parsed.records) ? parsed.records : []
    const defaults = Object.create(null) as Record<string, SqlValue>
    for (const item of recs) {
      const rec =
        item && typeof item === 'object' && 'record' in item
          ? (item as Record<string, unknown>).record
          : item
      if (rec && typeof rec === 'object') {
        const d = state_defaults_read((rec as Record<string, unknown>).meta)
        if (d) Object.assign(defaults, d)
      }
    }
    return { ok: true, defaults }
  } catch {
    return {
      ok: false,
      outcome: failure('usage_error', '--scene file is not valid JSON.', query_help),
    }
  }
}

function extract_edit_records(edit_obj: Record<string, unknown>): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = []
  if (Array.isArray(edit_obj.adds)) {
    for (const r of edit_obj.adds) {
      if (r && typeof r === 'object') records.push(r as Record<string, unknown>)
    }
  }
  if (Array.isArray(edit_obj.updates)) {
    for (const u of edit_obj.updates) {
      if (u && typeof u === 'object' && (u as Record<string, unknown>).record) {
        records.push((u as Record<string, unknown>).record as Record<string, unknown>)
      }
    }
  }
  return records
}

function record_query_count(rec: Record<string, unknown>): number {
  const meta = rec.meta
  if (!meta || typeof meta !== 'object') return 0
  if (data_meta_problem(meta)) return 0
  let count = 0
  const widget = data_widget_read(meta)
  if (widget) {
    if (widget.sql) count += 1
    if (widget.footer_sql) count += 1
    if (widget.title_sql) count += 1
    for (const control of widget.controls ?? []) if (control.options_sql) count += 1
  }
  if (data_bound_read(meta)) count += 1
  return count
}

function edit_query_total(records: readonly Record<string, unknown>[]): number {
  let total = 0
  for (const rec of records) {
    total += record_query_count(rec)
    if (total > feed_batch_max) return total
  }
  return total
}

function check_shape_query(
  shape: string,
  field: string,
  feed: string,
  sql: string,
  role: ColumnRole,
  params: Readonly<Record<string, SqlValue>>,
  sample_limit: number,
  checks: CheckEntry[],
  warnings: string[],
  form?: string,
): void {
  const res = run_single_sql(feed, sql, params)
  if (!res.ok) {
    checks.push({ shape, field, feed, ok: false, error: res.error })
    return
  }
  const entry_warn: string[] = []
  for (const p of res.param_names) {
    if (!Object.prototype.hasOwnProperty.call(params, p)) {
      entry_warn.push(`:${p} has no default in meta.state_defaults or params (bound as NULL)`)
    }
  }
  if (res.rows.length === 0 && role !== 'callout') {
    entry_warn.push('query returned 0 rows with default state')
  }
  entry_warn.push(...column_warnings(role, res.columns, form))
  for (const msg of entry_warn) warnings.push(`${shape} ${field}: ${msg}`)
  checks.push({
    shape,
    field,
    feed,
    ok: true,
    row_count: res.rows.length,
    columns: res.columns,
    ...(sample_limit > 0 ? { sample: res.rows.slice(0, sample_limit) } : {}),
    ...(entry_warn.length > 0 ? { warnings: entry_warn } : {}),
  })
}

function check_record_queries(
  rec: Record<string, unknown>,
  merged_state: Readonly<Record<string, SqlValue>>,
  sample_limit: number,
  checks: CheckEntry[],
  warnings: string[],
): void {
  const id = typeof rec.id === 'string' ? rec.id : '(unnamed)'
  const meta = rec.meta
  if (!meta || typeof meta !== 'object') return

  const meta_err = data_meta_problem(meta)
  if (meta_err) {
    checks.push({ shape: id, field: 'meta', feed: '', ok: false, error: meta_err })
    return
  }

  const w = data_widget_read(meta)
  if (w) {
    const params = { ...merged_state, ...(w.params ?? {}) }
    if (w.sql) {
      check_shape_query(
        id, 'meta.widget.sql', w.feed, w.sql, w.kind, params, sample_limit, checks, warnings,
        w.form,
      )
    }
    if (w.footer_sql) {
      check_shape_query(
        id, 'meta.widget.footer_sql', w.feed, w.footer_sql, 'footer',
        params, sample_limit, checks, warnings,
      )
    }
    if (w.title_sql) {
      check_shape_query(
        id, 'meta.widget.title_sql', w.feed, w.title_sql, 'plot_title',
        params, sample_limit, checks, warnings,
      )
    }
    w.controls?.forEach((c, idx) => {
      if (c.options_sql) {
        const f = `meta.widget.controls[${idx}].options_sql`
        check_shape_query(
          id, f, w.feed, c.options_sql, 'options', params, sample_limit, checks, warnings,
        )
      }
    })
  }

  const b = data_bound_read(meta)
  if (b) {
    const params = { ...merged_state, ...(b.params ?? {}) }
    check_shape_query(
      id, 'meta.bind.sql', b.feed, b.sql, 'bind', params, sample_limit, checks, warnings,
    )
  }
}

function load_edit_json(
  edit_path: string,
): { ok: true; value: Record<string, unknown> } | { ok: false; outcome: Outcome } {
  const loaded = read_text_or_stdin(edit_path, native_edit_bytes_max)
  if (!loaded.ok) {
    return {
      ok: false,
      outcome: failure(
        'file_error',
        sentence(`Could not read --edit file: ${loaded.error}`),
        query_help,
      ),
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(loaded.text)
  } catch {
    return {
      ok: false,
      outcome: failure('usage_error', '--edit file is not valid JSON.', query_help),
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      outcome: failure(
        'usage_error',
        '--edit file must be a JSON object with adds/updates.',
        query_help,
      ),
    }
  }
  return { ok: true, value: parsed as Record<string, unknown> }
}

function feed_query_edit(
  edit_path: string,
  override_params: Readonly<Record<string, SqlValue>>,
  sample_limit: number,
  scene_path?: string,
): Outcome {
  const loaded = load_edit_json(edit_path)
  if (!loaded.ok) return loaded.outcome

  const defaults = Object.create(null) as Record<string, SqlValue>
  if (scene_path) {
    const sc = load_scene_defaults(scene_path)
    if (!sc.ok) return sc.outcome
    Object.assign(defaults, sc.defaults)
  }

  const records = extract_edit_records(loaded.value)
  for (const r of records) {
    const d = state_defaults_read(r.meta)
    if (d) Object.assign(defaults, d)
  }
  const merged_state: Record<string, SqlValue> = { ...defaults, ...override_params }

  if (edit_query_total(records) > feed_batch_max) {
    return failure(
      'edit_queries_too_many',
      `The edit has more than ${feed_batch_max} feed queries; check it in smaller edits.`,
      query_help,
      exit_codes.failure,
      { state: merged_state, checked: 0, failed: 0, warnings: [], results: [] },
    )
  }

  const checks: CheckEntry[] = []
  const warnings: string[] = []
  for (const rec of records) {
    check_record_queries(rec, merged_state, sample_limit, checks, warnings)
  }

  const failed = checks.filter((c) => !c.ok)
  if (failed.length > 0) {
    const summary = failed.map((f) => `${f.shape} (${f.field}): ${f.error}`).join('; ')
    return failure(
      'edit_queries_failed',
      sentence(`${failed.length} of ${checks.length} queries failed: ${summary}`),
      query_help,
      exit_codes.failure,
      {
        state: merged_state,
        checked: checks.length,
        failed: failed.length,
        warnings,
        results: checks,
      },
    )
  }

  const suffix = warnings.length > 0 ? ` (${warnings.length} warning(s))` : ''
  const human =
    checks.length === 0
      ? 'No meta.widget or meta.bind shapes found in edit file.'
      : `All ${checks.length} feed queries passed${suffix}.`

  return success('edit_queries_ok', human, String(checks.length), {
    state: merged_state,
    checked: checks.length,
    warnings,
    results: checks,
  })
}

function read_query_sql(
  options: FeedOptions,
): { ok: true; sql: string } | { ok: false; outcome: Outcome } {
  if (options.file) {
    const loaded = read_text_or_stdin(options.file, feed_sql_bytes_max)
    if (!loaded.ok) {
      const msg = sentence(`Could not read --file: ${loaded.error}`)
      return { ok: false, outcome: failure('file_error', msg, query_help) }
    }
    return { ok: true, sql: loaded.text }
  }
  if (options.sql === '-') {
    const loaded = read_text_or_stdin('-', feed_sql_bytes_max)
    if (!loaded.ok) {
      const msg = sentence(`Could not read SQL from stdin: ${loaded.error}`)
      return { ok: false, outcome: failure('file_error', msg, query_help) }
    }
    return { ok: true, sql: loaded.text }
  }
  if (options.sql) return { ok: true, sql: options.sql }
  return {
    ok: false,
    outcome: failure('usage_error', 'Pass --sql <query>, --sql -, or --file <path>.', query_help),
  }
}

export function feed_query(options: FeedOptions): Outcome {
  const params_parsed = parse_params(options.params)
  if (!params_parsed.ok) return failure('usage_error', sentence(params_parsed.error), query_help)

  if (options.edit) {
    const sample = parse_sample_limit(options.sample, 2)
    if (!sample.ok) return failure('usage_error', sample.error, query_help)
    return feed_query_edit(options.edit, params_parsed.value, sample.value, options.scene)
  }

  const name = options.feed?.trim() ?? ''
  if (!name || !feed_name_valid(name)) {
    return failure(
      'usage_error',
      'Pass --feed <name> with --sql or --file, or pass --edit <edit.json>.',
      query_help,
    )
  }

  const sql_res = read_query_sql(options)
  if (!sql_res.ok) return sql_res.outcome

  const res = run_single_sql(name, sql_res.sql, params_parsed.value)
  if (!res.ok) {
    return failure('query_error', sentence(res.error), {
      action: 'fix_usage',
      command: `yink feed-schema --feed ${name} --json`,
    })
  }

  const human =
    res.rows.length === 0 ? '(0 rows)' : res.rows.map((r) => JSON.stringify(r)).join('\n')

  return success('feed_query', human, JSON.stringify(res.rows), {
    feed: name,
    row_count: res.rows.length,
    truncated: res.truncated,
    columns: res.columns,
    rows: res.rows,
  })
}
